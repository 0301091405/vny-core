/**
 * Suggestion system — users submit suggestions via a modal form.
 *
 * /suggest send    — Opens the suggestion modal
 * /suggest setup   — Set the suggestions channel (admin)
 */

import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ChannelType,
    EmbedBuilder,
    ModalBuilder,
    SlashCommandBuilder,
    TextInputBuilder,
    TextInputStyle
} from 'discord.js';
import { BRAND_ICON, BRAND_NAME, EMBED_COLOR, SUGGEST_CHANNEL_ID } from '../config.js';
import { getGuildConfig, getStore, mutate, patchGuildConfig } from '../store.js';
import { createLimiter } from '../../web/lib/limit.js';
import { canRunAdminSetup, isStaffMember } from '../utils/auth.js';
import { plainLinks } from '../utils/text.js';

const maySuggest = createLimiter(3, 10 * 60_000);

// ── Slash command definitions ──

export const suggestionCommands = [
    new SlashCommandBuilder()
        .setName('suggest')
        .setDescription('Suggestions')
        .addSubcommand((s) => s
            .setName('send')
            .setDescription('Submit a suggestion'))
        .addSubcommand((s) => s
            .setName('setup')
            .setDescription('Set the suggestions channel')
            .addChannelOption((o) => o.setName('channel').setDescription('Channel').addChannelTypes(ChannelType.GuildText).setRequired(true)))
];

// ── Custom ID helpers ──

export function isSuggestCustomId(id) {
    return typeof id === 'string' && id.startsWith('suggest:');
}

// ── Modal builder ──

function buildSuggestionModal() {
    const modal = new ModalBuilder()
        .setCustomId('suggest:submit')
        .setTitle('Submit a Suggestion');

    const ideaInput = new TextInputBuilder()
        .setCustomId('suggest:idea')
        .setLabel('Your Suggestion')
        .setPlaceholder('What would you like to suggest?')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setMaxLength(1500);

    const reasonInput = new TextInputBuilder()
        .setCustomId('suggest:reason')
        .setLabel('Why should we do this?')
        .setPlaceholder('Explain why this would be a good addition...')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setMaxLength(1000);

    modal.addComponents(
        new ActionRowBuilder().addComponents(ideaInput),
        new ActionRowBuilder().addComponents(reasonInput)
    );

    return modal;
}

// ── Embed builders ──

function suggestionEmbed(rec) {
    const colors = { pending: EMBED_COLOR, approved: 0x2ECC71, denied: 0xE74C3C };
    const embed = new EmbedBuilder()
        .setTitle(`Suggestion #${rec.id} — ${rec.status}`)
        .setDescription(rec.idea)
        .setColor(colors[rec.status] || EMBED_COLOR)
        .addFields(
            { name: 'Submitter', value: 'Anonymous', inline: true },
            ...(rec.reviewerId ? [{ name: 'Reviewed by', value: `<@${rec.reviewerId}>`, inline: true }] : [])
        )
        .setFooter({ text: `${BRAND_NAME} • Suggestions`, iconURL: BRAND_ICON })
        .setTimestamp(rec.createdAt);

    if (rec.reason) {
        embed.addFields({ name: 'Why', value: rec.reason });
    }

    return embed;
}

function reviewRow(id, disabled) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`suggest:approve:${id}`).setLabel('Approve').setStyle(ButtonStyle.Success).setDisabled(disabled),
        new ButtonBuilder().setCustomId(`suggest:deny:${id}`).setLabel('Deny').setStyle(ButtonStyle.Danger).setDisabled(disabled)
    );
}

// ── Slash command handler ──

export async function handleSuggestSlash(interaction) {
    const sub = interaction.options.getSubcommand();

    if (sub === 'setup') {
        if (!canRunAdminSetup(interaction.member)) {
            return interaction.reply({ content: 'Not authorized.', ephemeral: true });
        }
        const channel = interaction.options.getChannel('channel');
        await patchGuildConfig({ suggestionChannelId: channel.id });
        return interaction.reply({ content: `Suggestions go to <#${channel.id}>.`, ephemeral: true });
    }

    // sub === 'send' — show the modal
    const channelId = getGuildConfig().suggestionChannelId || SUGGEST_CHANNEL_ID;
    if (!channelId) {
        return interaction.reply({
            content: 'Suggestions are not set up. Staff: `/suggest setup`.',
            ephemeral: true
        });
    }

    // Lock command to suggestion channel only
    if (interaction.channelId !== channelId) {
        return interaction.reply({
            content: `This command can only be used in <#${channelId}>.`,
            ephemeral: true
        });
    }

    return interaction.showModal(buildSuggestionModal());
}

// ── Modal submit handler ──

export async function handleSuggestModal(interaction) {
    if (interaction.customId !== 'suggest:submit') return;

    const channelId = getGuildConfig().suggestionChannelId || SUGGEST_CHANNEL_ID;
    if (!channelId) {
        return interaction.reply({
            content: 'Suggestion channel is not configured.',
            ephemeral: true
        });
    }

    const channel = await interaction.guild.channels.fetch(channelId).catch(() => null);
    if (!channel) {
        return interaction.reply({ content: 'Suggestion channel is missing.', ephemeral: true });
    }

    if (!maySuggest(interaction.user.id)) {
        return interaction.reply({ content: 'You sent several suggestions already. Try again in ten minutes.', ephemeral: true });
    }

    const idea = plainLinks(interaction.fields.getTextInputValue('suggest:idea').trim()).slice(0, 1500);
    const reason = plainLinks(interaction.fields.getTextInputValue('suggest:reason').trim()).slice(0, 1000);

    let id;
    await mutate((data) => {
        data.suggestionCounter = (data.suggestionCounter || 0) + 1;
        id = data.suggestionCounter;
        if (!data.suggestions) data.suggestions = {};
        data.suggestions[id] = {
            id,
            userId: interaction.user.id,
            idea,
            reason,
            status: 'pending',
            createdAt: Date.now(),
            channelId,
            messageId: '',
            reviewerId: null
        };
    });

    const rec = getStore().suggestions[id];
    const msg = await channel.send({
        embeds: [suggestionEmbed(rec)],
        components: [reviewRow(id, false)]
    });
    await mutate((data) => {
        if (data.suggestions[id]) data.suggestions[id].messageId = msg.id;
    });

    return interaction.reply({
        content: `Suggestion #${id} submitted to <#${channelId}>.`,
        ephemeral: true
    });
}

// ── Button handler ──

export async function handleSuggestButton(interaction) {
    if (!isStaffMember(interaction.member)) {
        return interaction.reply({ content: 'Staff only.', ephemeral: true });
    }
    const [, action, idStr] = interaction.customId.split(':');
    const id = idStr;
    const rec = getStore().suggestions?.[id];
    if (!rec) return interaction.reply({ content: 'Suggestion missing.', ephemeral: true });
    if (rec.status !== 'pending') return interaction.reply({ content: 'Already reviewed.', ephemeral: true });

    await mutate((data) => {
        const row = data.suggestions[id];
        if (!row) return;
        row.status = action === 'approve' ? 'approved' : 'denied';
        row.reviewerId = interaction.user.id;
    });
    const updated = getStore().suggestions[id];
    await interaction.update({
        embeds: [suggestionEmbed(updated)],
        components: [reviewRow(id, true)]
    });
}
