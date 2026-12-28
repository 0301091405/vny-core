import { EmbedBuilder, Events } from 'discord.js';
import { BRAND_ICON, BRAND_NAME, EMBED_COLOR } from '../config.js';
import { getStore, mutate } from '../store.js';

const cache = new Map();
const FAKE_AGE_MS = 7 * 24 * 60 * 60 * 1000;

async function snapshot(guild) {
    const map = new Map();
    const invites = await guild.invites.fetch().catch(() => null);
    if (invites) {
        for (const inv of invites.values()) {
            map.set(inv.code, {
                uses: inv.uses ?? 0,
                inviterId: inv.inviterId || inv.inviter?.id || null
            });
        }
    }
    if (guild.vanityURLCode) {
        const vanity = await guild.fetchVanityData().catch(() => null);
        map.set('VANITY', {
            uses: vanity?.uses ?? 0,
            inviterId: null
        });
    }
    return map;
}

export async function cacheGuildInvites(guild) {
    cache.set(guild.id, await snapshot(guild));
}

function bumpStat(data, inviterId, field, delta = 1) {
    if (!inviterId) return;
    if (!data.inviteStats[inviterId]) data.inviteStats[inviterId] = { joins: 0, left: 0, fake: 0 };
    data.inviteStats[inviterId][field] = (data.inviteStats[inviterId][field] || 0) + delta;
}

export async function trackMemberJoin(member) {
    const oldSnap = cache.get(member.guild.id) || new Map();
    const newSnap = await snapshot(member.guild);
    cache.set(member.guild.id, newSnap);

    let used = null;
    for (const [code, row] of newSnap) {
        const prev = oldSnap.get(code);
        if (!prev && row.uses > 0) used = { code, ...row };
        else if (prev && row.uses > prev.uses) used = { code, ...row };
    }

    const createdTime = member.user?.createdTimestamp || (member.id ? Number(BigInt(member.id) >> 22n) + 1420070400000 : Date.now());
    const fake = Date.now() - createdTime < FAKE_AGE_MS;
    const inviterId = used?.inviterId || null;
    const code = used?.code || 'unknown';

    await mutate((data) => {
        if (!data.inviteStats) data.inviteStats = {};
        if (!data.inviteJoins) data.inviteJoins = {};
        data.inviteJoins[member.id] = { code, inviterId, at: Date.now(), fake };
        bumpStat(data, inviterId, 'joins');
        if (fake) bumpStat(data, inviterId, 'fake');
    });

    return { code, inviterId, fake };
}

export async function trackMemberLeave(member) {
    await mutate((data) => {
        if (!data.inviteJoins) data.inviteJoins = {};
        if (!data.inviteStats) data.inviteStats = {};
        const rec = data.inviteJoins[member.id];
        if (rec?.inviterId) bumpStat(data, rec.inviterId, 'left');
    });
}

export function readInviteStats(store, userId) {
    const stats = store.inviteStats?.[userId] || { joins: 0, left: 0, fake: 0 };
    const regular = Math.max(0, (stats.joins || 0) - (stats.left || 0) - (stats.fake || 0));
    return {
        joins: stats.joins || 0,
        left: stats.left || 0,
        fake: stats.fake || 0,
        regular: Math.max(0, regular)
    };
}

export function inviteLeaderboard(store, limit = 10) {
    const stats = store.inviteStats || {};
    return Object.entries(stats)
        .map(([id, s]) => ({
            id,
            joins: s.joins || 0,
            left: s.left || 0,
            fake: s.fake || 0,
            net: (s.joins || 0) - (s.left || 0)
        }))
        .sort((a, b) => b.net - a.net || b.joins - a.joins)
        .slice(0, limit);
}

export function bindInvites(client) {
    client.on(Events.InviteCreate, async (invite) => {
        if (invite.guild) await cacheGuildInvites(invite.guild);
    });
    client.on(Events.InviteDelete, async (invite) => {
        if (invite.guild) await cacheGuildInvites(invite.guild);
    });
}

export async function handleInvitesSlash(interaction) {
    const sub = interaction.options.getSubcommand();
    const store = getStore();

    if (sub === 'leaderboard') {
        const top = inviteLeaderboard(store, 10);
        const lines = top.length
            ? top.map((row, i) => `**${i + 1}.** <@${row.id}> — **${row.net}** net (${row.joins} in / ${row.left} left)`).join('\n')
            : 'No invite data yet.';
        return interaction.reply({
            embeds: [new EmbedBuilder()
                .setTitle('Invite leaderboard')
                .setDescription(lines)
                .setColor(EMBED_COLOR)
                .setFooter({ text: BRAND_NAME, iconURL: BRAND_ICON })]
        });
    }

    const user = interaction.options.getUser('user') || interaction.user;
    const stats = readInviteStats(store, user.id);
    return interaction.reply({
        embeds: [new EmbedBuilder()
            .setTitle(`Invites — ${user.tag}`)
            .setDescription(`Joins: **${stats.joins}**\nLeft: **${stats.left}**\nFake (<7d): **${stats.fake}**\nNet: **${stats.joins - stats.left}**`)
            .setColor(EMBED_COLOR)
            .setThumbnail(user.displayAvatarURL())
            .setFooter({ text: BRAND_NAME, iconURL: BRAND_ICON })]
    });
}
