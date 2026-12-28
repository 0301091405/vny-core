import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    EmbedBuilder,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle
} from 'discord.js';
import { BRAND_ICON, BRAND_NAME, EMBED_COLOR } from '../config.js';
import { getGuildConfig, patchGuildConfig } from '../store.js';
import { canRunAdminSetup } from '../utils/auth.js';
import { TICKET_CATEGORIES } from './categories.js';

export const DEFAULT_GREETING = {
    title: 'Ticket #{id} — {category}',
    description: [
        'Hello {user},',
        '',
        'A staff member will be with you shortly.',
        '',
        '{form}'
    ].join('\n'),
    color: EMBED_COLOR,
    footer: 'VNY TOOLS Tickets'
};

export function getTicketGreetingConfig() {
    const saved = getGuildConfig().ticketGreeting || {};
    return { ...DEFAULT_GREETING, ...saved };
}

export function parseColor(input, fallback = EMBED_COLOR) {
    if (!input) return fallback;
    const hex = String(input).trim().replace(/^#/, '').replace(/^0x/i, '');
    if (!/^[0-9a-fA-F]{6}$/.test(hex)) return fallback;
    return parseInt(hex, 16);
}

export function formLines(ticket) {
    return Object.entries(ticket.form || {}).map(([k, v]) => `**${k}:** ${v}`).join('\n');
}

export function fillPlaceholders(text, ticket) {
    const cat = TICKET_CATEGORIES[ticket.category];
    const staff = getGuildConfig().staffRoleId;
    return String(text || '')
        .replaceAll('{id}', String(ticket.id).padStart(4, '0'))
        .replaceAll('{category}', cat?.label || ticket.category)
        .replaceAll('{user}', `<@${ticket.userId}>`)
        .replaceAll('{form}', formLines(ticket) || '')
        .replaceAll('{staff}', staff ? `<@&${staff}>` : 'staff');
}

export function renderTicketGreeting(ticket) {
    const cfg = { ...getTicketGreetingConfig(), ...(ticket.greeting || {}) };
    return {
        title: fillPlaceholders(cfg.title, ticket).slice(0, 256),
        description: fillPlaceholders(cfg.description, ticket).slice(0, 4096),
        color: cfg.color || EMBED_COLOR,
        footer: (cfg.footer || DEFAULT_GREETING.footer).slice(0, 2048)
    };
}

function designerComponents() {
    return [
        new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('ticket:greeting:text').setLabel('Edit text').setStyle(ButtonStyle.Primary),
            new ButtonBuilder().setCustomId('ticket:greeting:style').setLabel('Color').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId('ticket:greeting:reset').setLabel('Reset template').setStyle(ButtonStyle.Secondary)
        ),
        new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('ticket:greeting:preview').setLabel('Preview').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId('ticket:greeting:save').setLabel('Save template').setStyle(ButtonStyle.Success)
        )
    ];
}

function previewEmbed() {
    const cfg = getTicketGreetingConfig();
    return new EmbedBuilder()
        .setTitle(cfg.title)
        .setDescription([
            cfg.description,
            '',
            '_Placeholders: `{user}` `{category}` `{id}` `{form}` `{staff}`_'
        ].join('\n').slice(0, 4096))
        .setColor(cfg.color || EMBED_COLOR)
        .setFooter({ text: cfg.footer || DEFAULT_GREETING.footer, iconURL: BRAND_ICON });
}

export function buildGreetingDesignerPayload() {
    return {
        content: [
            '**Ticket message designer**',
            'This is the embed posted **inside** a ticket after it opens.',
            'Edit → Preview → **Save template**. New tickets use this. Staff can still edit a live ticket with **Edit message**.'
        ].join('\n'),
        embeds: [previewEmbed()],
        components: designerComponents()
    };
}

export async function openGreetingDesigner(channel) {
    const sent = await channel.send(buildGreetingDesignerPayload());
    await patchGuildConfig({
        greetingDesignerChannelId: channel.id,
        greetingDesignerMessageId: sent.id
    });
    return sent;
}

async function refreshGreetingDesigner(interaction) {
    const cfg = getGuildConfig();
    const channel = interaction.channel
        || (cfg.greetingDesignerChannelId ? await interaction.client.channels.fetch(cfg.greetingDesignerChannelId).catch(() => null) : null);
    if (!channel || !cfg.greetingDesignerMessageId) return openGreetingDesigner(interaction.channel);
    const msg = await channel.messages.fetch(cfg.greetingDesignerMessageId).catch(() => null);
    if (!msg) return openGreetingDesigner(channel);
    await msg.edit(buildGreetingDesignerPayload()).catch(() => {});
    return msg;
}

export async function startGreetingDesigner(interaction) {
    if (!canRunAdminSetup(interaction.member)) {
        return interaction.reply({ content: 'Not authorized.', ephemeral: true }).catch(() => {});
    }
    await interaction.deferReply({ ephemeral: true });
    await openGreetingDesigner(interaction.channel);
    return interaction.editReply('Ticket message designer opened in this channel.');
}

export function isGreetingCustomId(id) {
    return typeof id === 'string' && id.startsWith('ticket:greeting:');
}

export async function handleGreetingButton(interaction) {
    if (!canRunAdminSetup(interaction.member)) {
        return interaction.reply({ content: 'Not authorized.', ephemeral: true }).catch(() => {});
    }
    const action = interaction.customId.split(':')[2];
    const cfg = getTicketGreetingConfig();

    if (action === 'text') {
        const modal = new ModalBuilder()
            .setCustomId('ticket:greeting:textmodal')
            .setTitle('Edit ticket message')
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
                        .setLabel('Description ({user} {form} {category} {id})')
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
        const hex = `#${(cfg.color || EMBED_COLOR).toString(16).padStart(6, '0')}`;
        const modal = new ModalBuilder()
            .setCustomId('ticket:greeting:stylemodal')
            .setTitle('Ticket message color')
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
                )
            );
        return interaction.showModal(modal);
    }

    if (action === 'reset') {
        await patchGuildConfig({ ticketGreeting: { ...DEFAULT_GREETING } });
        await refreshGreetingDesigner(interaction);
        return interaction.reply({ content: 'Reset to default ticket message.', ephemeral: true }).catch(() => {});
    }

    if (action === 'preview' || action === 'save') {
        await refreshGreetingDesigner(interaction);
        return interaction.reply({
            content: action === 'save' ? 'Template saved. New tickets will use this embed.' : 'Preview updated above.',
            ephemeral: true,
            embeds: [previewEmbed()]
        }).catch(() => {});
    }
}

export async function handleGreetingModal(interaction) {
    if (!canRunAdminSetup(interaction.member)) {
        return interaction.reply({ content: 'Not authorized.', ephemeral: true }).catch(() => {});
    }
    const kind = interaction.customId.split(':')[2];
    const current = getTicketGreetingConfig();

    if (kind === 'textmodal') {
        await patchGuildConfig({
            ticketGreeting: {
                ...current,
                title: interaction.fields.getTextInputValue('title').trim(),
                description: interaction.fields.getTextInputValue('description').trim(),
                footer: interaction.fields.getTextInputValue('footer').trim()
            }
        });
    }
    if (kind === 'stylemodal') {
        await patchGuildConfig({
            ticketGreeting: {
                ...current,
                color: parseColor(interaction.fields.getTextInputValue('color'), current.color)
            }
        });
    }
    await refreshGreetingDesigner(interaction);
    return interaction.reply({ content: 'Ticket message saved. Preview updated.', ephemeral: true }).catch(() => {});
}
