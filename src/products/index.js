import { EmbedBuilder, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { BRAND_ICON, BRAND_NAME, EMBED_COLOR } from '../config.js';
import { getGuildConfig, getStore, mutate, patchGuildConfig } from '../store.js';
import { canRunAdminSetup } from '../utils/auth.js';
import { STATUS_COLORS, STATUS_LABELS } from '../utils/embeds.js';

const STATUS_META = Object.fromEntries(
    Object.entries(STATUS_LABELS).map(([k, label]) => [k, { label, color: STATUS_COLORS[k] }])
);

export const productCommands = [
    new SlashCommandBuilder()
        .setName('statusboard')
        .setDescription('Post a self-updating product status board')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addSubcommand((s) => s.setName('publish').setDescription('Post the live status board in this channel'))
];

function statusLine(name, row) {
    const meta = STATUS_META[row.status] || STATUS_META.undetected;
    const time = Number.isFinite(row.updatedAt)
        ? `<t:${Math.floor(row.updatedAt / 1000)}:R>`
        : '—';
    return `**${name}** — \`${meta.label}\` (${time})`;
}

export function buildStatusBoardEmbed() {
    const products = getStore().products || {};
    const entries = Object.entries(products);
    const lines = entries.length
        ? entries.map(([name, row]) => statusLine(name, row)).join('\n')
        : 'No products tracked yet. Use `/status` to add one.';

    return new EmbedBuilder()
        .setTitle(`${BRAND_NAME} — Product Status`)
        .setDescription(lines)
        .setColor(EMBED_COLOR)
        .setFooter({ text: `${BRAND_NAME} • Live status board`, iconURL: BRAND_ICON })
        .setTimestamp();
}

export async function upsertProductStatus(product, status) {
    await mutate((data) => {
        if (!data.products) data.products = {};
        data.products[product] = { status, updatedAt: Date.now() };
    });
}

export async function refreshStatusBoard(client) {
    const cfg = getGuildConfig();
    if (!cfg.statusBoardChannelId || !cfg.statusBoardMessageId) return;
    const channel = await client.channels.fetch(cfg.statusBoardChannelId).catch(() => null);
    if (!channel) return;
    const msg = await channel.messages.fetch(cfg.statusBoardMessageId).catch(() => null);
    if (!msg) return;
    await msg.edit({ embeds: [buildStatusBoardEmbed()] }).catch(() => {});
}

export async function handleStatusBoardSlash(interaction) {
    if (!canRunAdminSetup(interaction.member)) {
        return interaction.reply({ content: 'Not authorized.', ephemeral: true });
    }
    const sent = await interaction.channel.send({ embeds: [buildStatusBoardEmbed()] });
    await patchGuildConfig({
        statusBoardChannelId: interaction.channel.id,
        statusBoardMessageId: sent.id
    });
    return interaction.reply({ content: 'Status board published here. `/status` will keep it updated.', ephemeral: true });
}
