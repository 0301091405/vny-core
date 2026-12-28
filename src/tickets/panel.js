import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    ActionRowBuilder,
    AttachmentBuilder,
    ButtonBuilder,
    ButtonStyle,
    EmbedBuilder,
    ModalBuilder,
    StringSelectMenuBuilder,
    TextInputBuilder,
    TextInputStyle,
    UserSelectMenuBuilder
} from 'discord.js';
import { BRAND_ICON, EMBED_COLOR } from '../config.js';
import { getGuildConfig, patchGuildConfig } from '../store.js';
import { canRunAdminSetup } from '../utils/auth.js';
import { TICKET_CATEGORIES } from './categories.js';
import { parseColor } from './greeting.js';
import { canView, ensurePanelVisible } from './repair.js';

const PANEL_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LOGO_FILE = join(PANEL_ROOT, 'vny-logo-transparent.png');
const LOGO_ATTACHMENT_NAME = 'vny-logo.png';

export const DEFAULT_PANEL = {
    title: 'VNY Tools Support Center',
    description: [
        'Welcome to **VNY Tools** support. Pick a department from the menu below and your ticket opens instantly.',
        '',
        '> Need a hand? Staff and the on-duty bot watch every ticket around the clock.',
        '',
        '🛒 **Purchase**',
        'Orders, licenses and payment questions.',
        '🛠 **Support**',
        'Technical help, bugs and loader issues.',
        '🔑 **HWID Reset**',
        'Locked out after a hardware change? Start here.',
        '🎬 **Media**',
        'Clips, content and partnership requests.',
        '',
        '**Before you open one**',
        '• One ticket per subject',
        '• Describe the issue in detail, it saves a roundtrip',
        '• Bought through a reseller? Contact them first'
    ].join('\n'),
    color: EMBED_COLOR,
    footer: 'VNY TOOLS • Pick a department below to begin',
    thumbnail: '',
    mostActiveUserId: ''
};

export function getPanelEmbedConfig() {
    const saved = getGuildConfig().panelEmbed || {};
    return { ...DEFAULT_PANEL, ...saved };
}

function buildPanelDescription(cfg) {
    const parts = [cfg.description || DEFAULT_PANEL.description];
    if (cfg.mostActiveUserId) {
        parts.push('', '**Most Active Support**', `<@${cfg.mostActiveUserId}>`);
    }
    return parts.join('\n').slice(0, 4096);
}

export function buildPanelEmbed(attachmentName) {
    const cfg = getPanelEmbedConfig();
    const embed = new EmbedBuilder()
        .setTitle((cfg.title || DEFAULT_PANEL.title).slice(0, 256))
        .setDescription(buildPanelDescription(cfg))
        .setColor(cfg.color || EMBED_COLOR)
        .setFooter({
            text: (cfg.footer || DEFAULT_PANEL.footer).slice(0, 2048),
            iconURL: cfg.thumbnail || BRAND_ICON
        });
    // Thumbnail precedence: designer-set image, else the transparent logo
    // attached to the message itself, else the brand icon.
    const thumb = (cfg.thumbnail && cfg.thumbnail !== 'none')
        ? cfg.thumbnail
        : (attachmentName || BRAND_ICON);
    embed.setThumbnail(thumb);
    return embed;
}

function categorySelect(customId, placeholder) {
    return new StringSelectMenuBuilder()
        .setCustomId(customId)
        .setPlaceholder(placeholder)
        .addOptions(Object.values(TICKET_CATEGORIES).map((c) => ({
            label: c.label,
            value: c.key,
            description: c.description.slice(0, 100)
        })));
}

export function buildPanelPayload() {
    let logo;
    try {
        logo = new AttachmentBuilder(readFileSync(LOGO_FILE), { name: LOGO_ATTACHMENT_NAME });
    } catch {
        logo = null;
    }

    const embed = buildPanelEmbed(logo ? `attachment://${LOGO_ATTACHMENT_NAME}` : null);
    const payload = {
        embeds: [embed],
        components: [
            new ActionRowBuilder().addComponents(
                categorySelect('ticket:open', 'Pick a department to open a ticket')
            )
        ]
    };
    if (logo) payload.files = [logo];
    return payload;
}

function designerComponents() {
    return [
        new ActionRowBuilder().addComponents(
            categorySelect('ticket:design:previewselect', 'Preview only — does not open a ticket')
        ),
        new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('ticket:design:text').setLabel('Edit text').setStyle(ButtonStyle.Primary),
            new ButtonBuilder().setCustomId('ticket:design:style').setLabel('Color / image').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId('ticket:design:support').setLabel('Most active').setStyle(ButtonStyle.Secondary)
        ),
        new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('ticket:design:reset').setLabel('Reset template').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId('ticket:design:preview').setLabel('Preview').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId('ticket:design:publish').setLabel('Publish panel').setStyle(ButtonStyle.Success)
        )
    ];
}

export function buildDesignerPayload() {
    return {
        content: [
            '**Ticket panel designer**',
            'Edit the embed below, hit **Preview**, then **Publish panel**.',
            'Publish posts this exact embed + category menu to the panel channel.'
        ].join('\n'),
        embeds: [buildPanelEmbed()],
        components: designerComponents()
    };
}

export async function openTicketDesigner(channel) {
    const sent = await channel.send(buildDesignerPayload());
    await patchGuildConfig({
        designerChannelId: channel.id,
        designerMessageId: sent.id
    });
    return sent;
}

async function refreshDesigner(interaction) {
    const cfg = getGuildConfig();
    const channel = interaction.channel
        || (cfg.designerChannelId ? await interaction.client.channels.fetch(cfg.designerChannelId).catch(() => null) : null);
    if (!channel || !cfg.designerMessageId) {
        return openTicketDesigner(interaction.channel);
    }
    const msg = await channel.messages.fetch(cfg.designerMessageId).catch(() => null);
    if (!msg) return openTicketDesigner(channel);
    await msg.edit(buildDesignerPayload()).catch(() => {});
    return msg;
}

export async function startTicketDesigner(interaction) {
    if (!canRunAdminSetup(interaction.member)) {
        return interaction.reply({ content: 'Not authorized.', ephemeral: true }).catch(() => {});
    }
    await interaction.deferReply({ ephemeral: true });
    await openTicketDesigner(interaction.channel);
    return interaction.editReply('Designer opened in this channel. Edit → Preview → Publish.');
}

export async function handleDesignerButton(interaction) {
    if (!canRunAdminSetup(interaction.member)) {
        return interaction.reply({ content: 'Not authorized.', ephemeral: true }).catch(() => {});
    }
    const action = interaction.customId.split(':')[2];

    if (action === 'text') {
        const cfg = getPanelEmbedConfig();
        const modal = new ModalBuilder()
            .setCustomId('ticket:design:textmodal')
            .setTitle('Edit panel text')
            .addComponents(
                new ActionRowBuilder().addComponents(
                    new TextInputBuilder()
                        .setCustomId('title')
                        .setLabel('Title')
                        .setStyle(TextInputStyle.Short)
                        .setRequired(true)
                        .setMaxLength(256)
                        .setValue((cfg.title || '').slice(0, 256))
                ),
                new ActionRowBuilder().addComponents(
                    new TextInputBuilder()
                        .setCustomId('description')
                        .setLabel('Description (markdown, rules, etc.)')
                        .setStyle(TextInputStyle.Paragraph)
                        .setRequired(true)
                        .setMaxLength(3900)
                        .setValue((cfg.description || '').slice(0, 3900))
                ),
                new ActionRowBuilder().addComponents(
                    new TextInputBuilder()
                        .setCustomId('footer')
                        .setLabel('Footer')
                        .setStyle(TextInputStyle.Short)
                        .setRequired(true)
                        .setMaxLength(200)
                        .setValue((cfg.footer || '').slice(0, 200))
                )
            );
        return interaction.showModal(modal);
    }

    if (action === 'style') {
        const cfg = getPanelEmbedConfig();
        const hex = `#${(cfg.color || EMBED_COLOR).toString(16).padStart(6, '0')}`;
        const modal = new ModalBuilder()
            .setCustomId('ticket:design:stylemodal')
            .setTitle('Color and image')
            .addComponents(
                new ActionRowBuilder().addComponents(
                    new TextInputBuilder()
                        .setCustomId('color')
                        .setLabel('Embed color hex')
                        .setStyle(TextInputStyle.Short)
                        .setRequired(true)
                        .setMaxLength(10)
                        .setValue(hex)
                        .setPlaceholder('#3362dd')
                ),
                new ActionRowBuilder().addComponents(
                    new TextInputBuilder()
                        .setCustomId('thumbnail')
                        .setLabel('Thumbnail URL (none = hide)')
                        .setStyle(TextInputStyle.Short)
                        .setRequired(false)
                        .setMaxLength(400)
                        .setValue(cfg.thumbnail === 'none' ? 'none' : (cfg.thumbnail || BRAND_ICON).slice(0, 400))
                )
            );
        return interaction.showModal(modal);
    }

    if (action === 'support') {
        return interaction.reply({
            content: 'Select the **Most Active Support** user. They appear under the rules.',
            ephemeral: true,
            components: [
                new ActionRowBuilder().addComponents(
                    new UserSelectMenuBuilder()
                        .setCustomId('ticket:design:active')
                        .setPlaceholder('Most active support')
                        .setMinValues(1)
                        .setMaxValues(1)
                )
            ]
        });
    }

    if (action === 'reset') {
        await patchGuildConfig({ panelEmbed: { ...DEFAULT_PANEL } });
        await refreshDesigner(interaction);
        return interaction.reply({ content: 'Reset to the VNY ticket template.', ephemeral: true }).catch(() => {});
    }

    if (action === 'preview') {
        await refreshDesigner(interaction);
        return interaction.reply({
            content: 'Preview updated above — this is exactly what members will see (menu is preview-only until Publish).',
            ephemeral: true,
            embeds: [buildPanelEmbed()]
        }).catch(() => {});
    }

    if (action === 'publish') {
        // Never publish into a channel members cannot read: that is the classic
        // "ticket menu does nothing" report, because the button is not there
        // for them. fall back through the repair path when the target is blind.
        const cfg = getGuildConfig();
        const wantedId = cfg.panelChannelId || interaction.channelId;
        let channel = await interaction.client.channels.fetch(wantedId).catch(() => interaction.channel);

        if (channel) {
            const everyone = await interaction.guild.roles.fetch(interaction.guild.id).catch(() => null);
            const humans = [...interaction.guild.members.cache.values()].filter((m) => !m.user.bot);
            const probes = humans
                .sort((a, b) => a.roles.cache.size - b.roles.cache.size)
                .slice(0, 12);
            const readable = everyone && probes.some((m) => canView(channel, m, everyone));
            if (readable === false) {
                const repaired = await ensurePanelVisible(interaction.guild, buildPanelPayload);
                if (repaired?.channel && repaired.channel.id !== channel.id) {
                    return interaction.reply({
                        content: [
                            `<#${channel.id}> is not readable by members, so the panel was not published there.`,
                            `Panel published to <#${repaired.channel.id}> instead.`,
                            `Update \`panelChannelId\` or run \`/ticket setup panel_channel:<#${repaired.channel.id}>\` to silence this.`
                        ].join('\n'),
                        ephemeral: true
                    }).catch(() => {});
                }
            }
        }

        const posted = await channel.send(buildPanelPayload());
        await patchGuildConfig({ panelChannelId: channel.id, panelMessageId: posted.id });
        return interaction.reply({
            content: `Panel published in <#${channel.id}>.`,
            ephemeral: true
        }).catch(() => {});
    }
}

export async function handleDesignerModal(interaction) {
    if (!canRunAdminSetup(interaction.member)) {
        return interaction.reply({ content: 'Not authorized.', ephemeral: true }).catch(() => {});
    }
    const kind = interaction.customId.split(':')[2];
    const current = getPanelEmbedConfig();

    if (kind === 'textmodal') {
        await patchGuildConfig({
            panelEmbed: {
                ...current,
                title: interaction.fields.getTextInputValue('title').trim(),
                description: interaction.fields.getTextInputValue('description').trim(),
                footer: interaction.fields.getTextInputValue('footer').trim()
            }
        });
    }

    if (kind === 'stylemodal') {
        const thumbRaw = (interaction.fields.getTextInputValue('thumbnail') || '').trim();
        await patchGuildConfig({
            panelEmbed: {
                ...current,
                color: parseColor(interaction.fields.getTextInputValue('color'), current.color),
                thumbnail: thumbRaw || current.thumbnail
            }
        });
    }

    await refreshDesigner(interaction);
    return interaction.reply({ content: 'Embed saved. Preview is updated in the designer message.', ephemeral: true }).catch(() => {});
}

export async function handleDesignerUserSelect(interaction) {
    if (!canRunAdminSetup(interaction.member)) {
        return interaction.reply({ content: 'Not authorized.', ephemeral: true }).catch(() => {});
    }
    const user = interaction.users.first();
    const current = getPanelEmbedConfig();
    await patchGuildConfig({
        panelEmbed: {
            ...current,
            mostActiveUserId: user ? user.id : ''
        }
    });
    await refreshDesigner(interaction);
    return interaction.update({
        content: user ? `Most Active Support set to <@${user.id}>. Preview updated.` : 'Most Active Support cleared.',
        components: []
    }).catch(() => {});
}

export function isDesignerCustomId(id) {
    return typeof id === 'string' && id.startsWith('ticket:design:');
}
