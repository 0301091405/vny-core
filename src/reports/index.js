/**
 * Report system — users submit cheat reports (issues, bugs, bans)
 * via a modal form. Proof screenshot is optional (sent as a follow-up).
 *
 * /report          — Opens the report modal
 * /report setup    — Set the reports channel (admin)
 */

import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ChannelType,
    EmbedBuilder,
    ModalBuilder,
    PermissionFlagsBits,
    SlashCommandBuilder,
    TextInputBuilder,
    TextInputStyle
} from 'discord.js';
import {
    BRAND_ICON,
    BRAND_NAME,
    EMBED_COLOR,
    REPORT_CHANNEL_ID,
    REPORT_COOLDOWN_MS
} from '../config.js';
import { getGuildConfig, getStore, mutate, patchGuildConfig } from '../store.js';
import { canRunAdminSetup } from '../utils/auth.js';
import { deleteQuietly } from '../utils/quietDelete.js';
import { plainLinks } from '../utils/text.js';

// ── Slash command definitions ──

export const reportCommands = [
    new SlashCommandBuilder()
        .setName('report')
        .setDescription('Report an issue, bug, or ban')
        .addSubcommand((s) => s
            .setName('send')
            .setDescription('Submit a new report'))
        .addSubcommand((s) => s
            .setName('setup')
            .setDescription('Set the reports channel (Admin)')
            .addChannelOption((o) => o
                .setName('channel')
                .setDescription('Channel for reports')
                .addChannelTypes(ChannelType.GuildText)
                .setRequired(true)))
];

// ── Custom ID helpers ──

export function isReportCustomId(id) {
    return typeof id === 'string' && id.startsWith('report:');
}

// ── Modal builder ──

function buildReportModal() {
    const modal = new ModalBuilder()
        .setCustomId('report:submit')
        .setTitle('Submit a Report');

    const typeInput = new TextInputBuilder()
        .setCustomId('report:type')
        .setLabel('Report Type')
        .setPlaceholder('Bug, Issue, Ban, Crash, Other')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(50);

    const productInput = new TextInputBuilder()
        .setCustomId('report:product')
        .setLabel('Product')
        .setPlaceholder('e.g. Fortnite')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(50);

    const descriptionInput = new TextInputBuilder()
        .setCustomId('report:description')
        .setLabel('Description')
        .setPlaceholder('Describe your issue in detail. What happened? What did you expect?')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setMaxLength(1500);

    const stepsInput = new TextInputBuilder()
        .setCustomId('report:steps')
        .setLabel('Steps to Reproduce (if applicable)')
        .setPlaceholder('1. Open the cheat\n2. Go to settings\n3. ...')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(false)
        .setMaxLength(1000);

    modal.addComponents(
        new ActionRowBuilder().addComponents(typeInput),
        new ActionRowBuilder().addComponents(productInput),
        new ActionRowBuilder().addComponents(descriptionInput),
        new ActionRowBuilder().addComponents(stepsInput)
    );

    return modal;
}

// ── Report cooldown (1 report per 24h, per user) ──

function getLastReportAt(userId) {
    const store = getStore();
    if (!store.lastReportAt) return 0;
    return store.lastReportAt[userId] || 0;
}

function getReportCooldownRemaining(userId) {
    const last = getLastReportAt(userId);
    if (!last) return 0;
    const remaining = REPORT_COOLDOWN_MS - (Date.now() - last);
    return remaining > 0 ? remaining : 0;
}

function formatRemaining(ms) {
    const hours = Math.floor(ms / 3_600_000);
    const minutes = Math.floor((ms % 3_600_000) / 60_000);
    const parts = [];
    if (hours > 0) parts.push(`${hours}h`);
    if (minutes > 0 || hours === 0) parts.push(`${minutes}m`);
    return parts.join(' ') || '0m';
}

// ── Slash command handler ──

export async function handleReportSlash(interaction) {
    const sub = interaction.options.getSubcommand();

    if (sub === 'setup') {
        if (!canRunAdminSetup(interaction.member)) {
            return interaction.reply({ content: 'Not authorized.', ephemeral: true });
        }
        const channel = interaction.options.getChannel('channel');
        await patchGuildConfig({ reportChannelId: channel.id });
        return interaction.reply({
            content: `Reports will be sent to <#${channel.id}>.`,
            ephemeral: true
        });
    }

    // sub === 'send'
    const channelId = getGuildConfig().reportChannelId || REPORT_CHANNEL_ID;
    if (!channelId) {
        return interaction.reply({
            content: 'Reports are not set up yet. Ask an admin to run `/report setup`.',
            ephemeral: true
        });
    }

    // Lock command to report channel only
    if (interaction.channelId !== channelId) {
        return interaction.reply({
            content: `This command can only be used in <#${channelId}>.`,
            ephemeral: true
        });
    }

    // Cooldown — 1 report per 24h (pre-modal check for fast feedback)
    const cooldownRemaining = getReportCooldownRemaining(interaction.user.id);
    if (cooldownRemaining > 0) {
        return interaction.reply({
            content: `You can submit another report in **${formatRemaining(cooldownRemaining)}** (1 report per 24h).`,
            ephemeral: true
        });
    }

    return interaction.showModal(buildReportModal());
}

// ── Modal submit handler ──

export async function handleReportModal(interaction) {
    if (interaction.customId !== 'report:submit') return;

    const channelId = getGuildConfig().reportChannelId || REPORT_CHANNEL_ID;
    if (!channelId) {
        return interaction.reply({
            content: 'Reports channel is not configured.',
            ephemeral: true
        });
    }

    const channel = await interaction.guild.channels.fetch(channelId).catch(() => null);
    if (!channel) {
        return interaction.reply({
            content: 'Reports channel not found. Ask an admin to reconfigure.',
            ephemeral: true
        });
    }

    const type = plainLinks(interaction.fields.getTextInputValue('report:type').trim());
    const product = plainLinks(interaction.fields.getTextInputValue('report:product').trim());
    const description = plainLinks(interaction.fields.getTextInputValue('report:description').trim());
    const steps = plainLinks(interaction.fields.getTextInputValue('report:steps')?.trim() || '') || null;

    // Cooldown — source of truth check (modal submit)
    const cooldownRemaining = getReportCooldownRemaining(interaction.user.id);
    if (cooldownRemaining > 0) {
        return interaction.reply({
            content: `You already submitted a report recently. You can submit another in **${formatRemaining(cooldownRemaining)}**.`,
            ephemeral: true
        });
    }

    // Generate report ID
    let reportId;
    await mutate((data) => {
        if (!data.reports) data.reports = {};
        data.reportCounter = (data.reportCounter || 0) + 1;
        reportId = data.reportCounter;
        data.reports[reportId] = {
            id: reportId,
            userId: interaction.user.id,
            type,
            product,
            description,
            steps,
            status: 'open',
            createdAt: Date.now(),
            channelId,
            messageId: '',
            proofUrl: null,
            reviewerId: null,
            reviewNote: null
        };

        // Record cooldown timestamp
        if (!data.lastReportAt) data.lastReportAt = {};
        data.lastReportAt[interaction.user.id] = Date.now();
    });

    // Build report embed — anonymous: submitter identity never shown
    const embed = new EmbedBuilder()
        .setTitle(`Report #${reportId} — ${type}`)
        .setColor(0xE67E22)
        .setAuthor({ name: 'Anonymous' })
        .addFields(
            { name: 'Product', value: product, inline: true },
            { name: 'Type', value: type, inline: true },
            { name: 'Status', value: 'Open', inline: true },
            { name: 'Description', value: description.slice(0, 1024) }
        )
        .setFooter({ text: `${BRAND_NAME} • Reports`, iconURL: BRAND_ICON })
        .setTimestamp();

    if (steps) {
        embed.addFields({ name: 'Steps to Reproduce', value: steps.slice(0, 1024) });
    }

    // Review buttons
    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`report:ack:${reportId}`)
            .setLabel('Acknowledge')
            .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
            .setCustomId(`report:resolve:${reportId}`)
            .setLabel('Resolve')
            .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
            .setCustomId(`report:dismiss:${reportId}`)
            .setLabel('Dismiss')
            .setStyle(ButtonStyle.Danger)
    );

    const msg = await channel.send({ embeds: [embed], components: [row] });
    await mutate((data) => {
        if (data.reports?.[reportId]) data.reports[reportId].messageId = msg.id;
    });

    // Ask user for optional proof
    await interaction.reply({
        content: `Report #${reportId} submitted.\n\nIf you have proof (screenshot), send it as an image in this channel within the next 2 minutes and I'll attach it to your report.`,
        ephemeral: true
    });

    // Listen for a proof image from this user (2 min window)
    const filter = (m) =>
        m.author.id === interaction.user.id &&
        m.attachments.size > 0 &&
        m.attachments.some((a) => a.contentType?.startsWith('image/'));

    try {
        const collected = await interaction.channel.awaitMessages({
            filter,
            max: 1,
            time: 120_000,
            errors: ['time']
        });

        const proofMsg = collected.first();
        const proofAttachment = proofMsg.attachments.find((a) => a.contentType?.startsWith('image/'));
        if (proofAttachment) {
            await mutate((data) => {
                if (data.reports?.[reportId]) {
                    data.reports[reportId].proofUrl = proofAttachment.url;
                }
            });

            // Update the embed with proof
            embed.setImage(proofAttachment.url);
            embed.addFields({ name: 'Proof', value: '[Attached]' });
            await msg.edit({ embeds: [embed], components: [row] }).catch(() => {});

            // The proof message carries the submitter's identity — remove it
            // once the CDN URL is captured, and out of the message log too, so
            // anonymity holds end to end.
            await deleteQuietly(proofMsg);
        }
    } catch {
        // No proof provided within 2 minutes — that's fine
    }
}

// ── Button handler ──

export async function handleReportButton(interaction) {
    const [, action, idStr] = interaction.customId.split(':');
    const reportId = parseInt(idStr, 10);

    const report = getStore().reports?.[reportId];
    if (!report) {
        return interaction.reply({ content: 'Report not found.', ephemeral: true });
    }

    if (!canRunAdminSetup(interaction.member)) {
        return interaction.reply({ content: 'Staff only.', ephemeral: true });
    }

    const statusMap = {
        ack: 'acknowledged',
        resolve: 'resolved',
        dismiss: 'dismissed'
    };
    const colorMap = {
        acknowledged: 0x3498DB,
        resolved: 0x2ECC71,
        dismissed: 0x95A5A6
    };

    const newStatus = statusMap[action];
    if (!newStatus) return;

    await mutate((data) => {
        if (data.reports?.[reportId]) {
            data.reports[reportId].status = newStatus;
            data.reports[reportId].reviewerId = interaction.user.id;
        }
    });

    const updated = getStore().reports[reportId];

    // Rebuild embed
    const embed = EmbedBuilder.from(interaction.message.embeds[0])
        .setColor(colorMap[newStatus] || EMBED_COLOR)
        .spliceFields(
            2, 1,
            { name: 'Status', value: newStatus.charAt(0).toUpperCase() + newStatus.slice(1), inline: true }
        );

    if (!embed.data.fields?.some((f) => f.name === 'Reviewed by')) {
        embed.addFields({ name: 'Reviewed by', value: `<@${interaction.user.id}>`, inline: true });
    }

    const disabledRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`report:ack:${reportId}`)
            .setLabel('Acknowledge')
            .setStyle(ButtonStyle.Primary)
            .setDisabled(true),
        new ButtonBuilder()
            .setCustomId(`report:resolve:${reportId}`)
            .setLabel('Resolve')
            .setStyle(ButtonStyle.Success)
            .setDisabled(true),
        new ButtonBuilder()
            .setCustomId(`report:dismiss:${reportId}`)
            .setLabel('Dismiss')
            .setStyle(ButtonStyle.Danger)
            .setDisabled(true)
    );

    await interaction.update({ embeds: [embed], components: [disabledRow] });
}
