import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    EmbedBuilder
} from 'discord.js';
import { BRAND_ICON, BRAND_NAME, EMBED_COLOR } from '../config.js';
import { getStore, mutate } from '../store.js';
import { isStaffMember } from '../utils/auth.js';
import { formatDuration, parseDuration } from '../utils/time.js';
import { trackInterval } from '../utils/intervals.js';

function giveawayEmbed(g) {
    const status = g.ended ? 'Ended' : `Ends <t:${Math.floor(g.endsAt / 1000)}:R>`;
    return new EmbedBuilder()
        .setTitle(`Giveaway — ${g.prize}`)
        .setDescription([
            `**Prize:** ${g.prize}`,
            `**Winners:** ${g.winners}`,
            `**Host:** <@${g.hostId}>`,
            `**Entries:** ${g.entries.length}`,
            g.requiredRoleId ? `**Required role:** <@&${g.requiredRoleId}>` : null,
            `**${status}**`
        ].filter(Boolean).join('\n'))
        .setColor(g.ended ? 0x95A5A6 : EMBED_COLOR)
        .setFooter({ text: `${BRAND_NAME} • Giveaway`, iconURL: BRAND_ICON })
        .setTimestamp(g.endsAt);
}

function enterRow(id, ended) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`giveaway:join:${id}`)
            .setLabel(ended ? 'Ended' : 'Enter')
            .setStyle(ended ? ButtonStyle.Secondary : ButtonStyle.Success)
            .setDisabled(Boolean(ended))
    );
}

function pickWinners(entries, count) {
    const pool = [...new Set(entries)];
    const winners = [];
    while (pool.length && winners.length < count) {
        const i = Math.floor(Math.random() * pool.length);
        winners.push(pool.splice(i, 1)[0]);
    }
    return winners;
}

export async function startGiveaway(interaction) {
    const prize = interaction.options.getString('prize');
    const durationRaw = interaction.options.getString('duration');
    const winners = interaction.options.getInteger('winners') || 1;
    const channel = interaction.options.getChannel('channel') || interaction.channel;
    const ms = parseDuration(durationRaw);
    if (!ms || ms < 10_000) {
        return interaction.reply({ content: 'Duration like `10m`, `1h`, `1d` (min 10s).', ephemeral: true });
    }

    const id = `${Date.now().toString(36)}${Math.floor(Math.random() * 1000).toString(36)}`;
    const requiredRole = interaction.options.getRole('required_role');
    const record = {
        id,
        prize,
        winners,
        hostId: interaction.user.id,
        channelId: channel.id,
        messageId: '',
        entries: [],
        ended: false,
        endsAt: Date.now() + ms,
        winnerIds: [],
        requiredRoleId: requiredRole?.id || null
    };

    const msg = await channel.send({
        embeds: [giveawayEmbed(record)],
        components: [enterRow(id, false)]
    });
    record.messageId = msg.id;

    await mutate((data) => {
        if (!data.giveaways) data.giveaways = {};
        data.giveaways[id] = record;
    });

    return interaction.reply({
        content: `Giveaway started in <#${channel.id}> (${formatDuration(ms)}).`,
        ephemeral: true
    });
}

export async function handleGiveawayButton(interaction) {
    const id = interaction.customId.split(':')[2];
    const g = getStore().giveaways?.[id];
    if (!g || g.ended) {
        return interaction.reply({ content: 'This giveaway has ended.', ephemeral: true });
    }
    const already = g.entries.includes(interaction.user.id);
    if (!already && g.requiredRoleId && !interaction.member?.roles.cache.has(g.requiredRoleId)) {
        return interaction.reply({ content: `You need <@&${g.requiredRoleId}> to enter.`, ephemeral: true });
    }
    // Answer first: Discord gives up after 3 seconds.
    await interaction.reply({ content: already ? 'You left the giveaway.' : 'You entered the giveaway.', ephemeral: true });
    await mutate((data) => {
        const rec = data.giveaways[id];
        if (!rec || rec.ended) return;
        if (rec.entries.includes(interaction.user.id)) {
            rec.entries = rec.entries.filter((x) => x !== interaction.user.id);
        } else {
            rec.entries.push(interaction.user.id);
        }
    });
    const updated = getStore().giveaways[id];
    await interaction.message.edit({
        embeds: [giveawayEmbed(updated)],
        components: [enterRow(id, false)]
    }).catch(() => {});
}

export async function finishGiveaway(client, id, { reroll = false } = {}) {
    const g = getStore().giveaways?.[id];
    if (!g) return null;
    const winnerIds = pickWinners(g.entries, g.winners);
    await mutate((data) => {
        const rec = data.giveaways[id];
        if (!rec) return;
        rec.ended = true;
        rec.winnerIds = winnerIds;
    });
    const ended = getStore().giveaways[id];
    const channel = await client.channels.fetch(ended.channelId).catch(() => null);
    if (!channel) return ended;
    const msg = ended.messageId ? await channel.messages.fetch(ended.messageId).catch(() => null) : null;
    if (msg) {
        await msg.edit({
            embeds: [giveawayEmbed(ended)],
            components: [enterRow(id, true)]
        }).catch(() => {});
    }
    const mention = winnerIds.length
        ? winnerIds.map((uid) => `<@${uid}>`).join(', ')
        : 'No valid entries.';
    await channel.send({
        content: reroll
            ? `Reroll for **${ended.prize}**: ${mention}`
            : `Giveaway ended — **${ended.prize}**\nWinners: ${mention}`
    }).catch((err) => console.error('[!] Giveaway announcement failed:', err.message));
    return ended;
}

export async function handleGiveawaySlash(interaction) {
    const sub = interaction.options.getSubcommand();
    if (sub !== 'list' && !isStaffMember(interaction.member)) {
        return interaction.reply({ content: 'Not authorized.', ephemeral: true });
    }
    if (sub === 'start') return startGiveaway(interaction);
    if (sub === 'list') {
        const open = Object.values(getStore().giveaways || {}).filter((g) => !g.ended).slice(0, 10);
        const lines = open.map((g) => `**${g.prize}** — <#${g.channelId}> ends <t:${Math.floor(g.endsAt / 1000)}:R> (${g.entries.length} entries)`);
        return interaction.reply({
            ephemeral: true,
            embeds: [new EmbedBuilder()
                .setTitle('Active giveaways')
                .setDescription(lines.join('\n') || 'None')
                .setColor(EMBED_COLOR)]
        });
    }

    const messageId = interaction.options.getString('message_id');
    const store = getStore();
    const found = Object.values(store.giveaways || {}).find((g) => g.messageId === messageId || g.id === messageId);
    if (!found) return interaction.reply({ content: 'Giveaway not found.', ephemeral: true });

    if (sub === 'end') {
        if (found.ended) return interaction.reply({ content: 'Already ended.', ephemeral: true });
        await finishGiveaway(interaction.client, found.id);
        return interaction.reply({ content: 'Giveaway ended.', ephemeral: true });
    }
    if (sub === 'reroll') {
        if (!found.ended) return interaction.reply({ content: 'End it first.', ephemeral: true });
        await finishGiveaway(interaction.client, found.id, { reroll: true });
        return interaction.reply({ content: 'Rerolled.', ephemeral: true });
    }
}

export function startGiveawayLoop(client) {
    trackInterval(setInterval(async () => {
        const now = Date.now();
        const open = Object.values(getStore().giveaways || {}).filter((g) => !g.ended && g.endsAt <= now);
        for (const g of open) {
            await finishGiveaway(client, g.id).catch(() => {});
        }
    }, 10_000));
}
