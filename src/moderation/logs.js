import { ChannelType, EmbedBuilder, PermissionFlagsBits } from 'discord.js';
import {
    BRAND_ICON,
    BRAND_NAME,
    EMBED_COLOR,
    JOIN_LOG_CHANNEL_ID,
    LEAVE_LOG_CHANNEL_ID,
    MESSAGE_LOG_CHANNEL_ID,
    MOD_LOG_CHANNEL_ID,
    TICKET_LOG_CHANNEL_ID
} from '../config.js';
import { getGuildConfig, patchGuildConfig } from '../store.js';

export const LOG_TYPES = {
    join: {
        key: 'joinLogChannelId',
        name: 'join-logs',
        topic: 'Member join logs',
        footer: 'Join Log',
        fallbackId: JOIN_LOG_CHANNEL_ID,
        match: (name) => /join|giri[sş]/i.test(name)
    },
    leave: {
        key: 'leaveLogChannelId',
        name: 'leave-logs',
        topic: 'Member leave logs',
        footer: 'Leave Log',
        fallbackId: LEAVE_LOG_CHANNEL_ID,
        match: (name) => /leave|left|çıkış|cikis/i.test(name)
    },
    message: {
        key: 'messageLogChannelId',
        name: 'message-logs',
        topic: 'Message edit and delete logs',
        footer: 'Message Log',
        fallbackId: MESSAGE_LOG_CHANNEL_ID,
        match: (name) => /message|mesaj/i.test(name)
    },
    mod: {
        key: 'modLogChannelId',
        name: 'mod-logs',
        topic: 'Warn, ban, kick, timeout, automod, raid',
        footer: 'Mod Log',
        fallbackId: MOD_LOG_CHANNEL_ID,
        match: (name) => /mod-log|mod_log|modlogs|ceza|audit/i.test(name)
    },
    ticket: {
        key: 'ticketLogChannelId',
        name: 'ticket-logs',
        topic: 'Ticket claim, close, rating',
        footer: 'Ticket Log',
        fallbackId: TICKET_LOG_CHANNEL_ID,
        match: (name) => /ticket-log|ticket_log/i.test(name)
    }
};

function staffOverwrites(guild, staffId) {
    const overwrites = [
        { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
        { id: guild.members.me.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.AttachFiles] }
    ];
    if (staffId) {
        overwrites.push({
            id: staffId,
            allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory]
        });
    }
    return overwrites;
}

export function resolveLogChannelId(type, guild) {
    const meta = LOG_TYPES[type];
    if (!meta) return '';
    const cfg = getGuildConfig();
    if (cfg[meta.key]) return cfg[meta.key];
    if (meta.fallbackId) return meta.fallbackId;

    if (guild) {
        const found = guild.channels.cache.find((c) => c && c.isTextBased() && meta.match(c.name));
        if (found) {
            patchGuildConfig({ [meta.key]: found.id }).catch(() => {});
            return found.id;
        }
    }

    if (type !== 'mod') {
        return resolveLogChannelId('mod', guild);
    }
    return MOD_LOG_CHANNEL_ID || '';
}

export function isLogChannel(channelId, guild) {
    if (!channelId) return false;
    const cfg = getGuildConfig();
    if (Object.values(LOG_TYPES).some((meta) => cfg[meta.key] === channelId)) return true;
    if (guild) {
        const ch = guild.channels.cache.get(channelId);
        if (ch && Object.values(LOG_TYPES).some((meta) => meta.match(ch.name))) return true;
    }
    return false;
}

export async function autoBindLogChannels(guild) {
    if (!guild) return;
    const channels = await guild.channels.fetch().catch(() => guild.channels.cache);
    const patch = {};
    const cfg = getGuildConfig();

    for (const [type, meta] of Object.entries(LOG_TYPES)) {
        const configuredId = cfg[meta.key] || meta.fallbackId;
        if (configuredId && channels.has(configuredId)) {
            patch[meta.key] = configuredId;
            continue;
        }
        const found = channels.find((c) => c && c.isTextBased() && meta.match(c.name));
        if (found) {
            patch[meta.key] = found.id;
            console.log(`[+] Auto-bound ${type} log channel: #${found.name} (${found.id})`);
        }
    }

    if (!cfg.transcriptChannelId) {
        const envTrans = process.env.TRANSCRIPT_LOG_CHANNEL_ID;
        if (envTrans && channels.has(envTrans)) {
            patch.transcriptChannelId = envTrans;
        } else {
            const foundTrans = channels.find((c) => c && c.isTextBased() && /transcript/i.test(c.name));
            if (foundTrans) {
                patch.transcriptChannelId = foundTrans.id;
                console.log(`[+] Auto-bound ticket transcripts: #${foundTrans.name} (${foundTrans.id})`);
            }
        }
    }

    if (!cfg.welcomeChannelId) {
        const envWelcome = process.env.WELCOME_CHANNEL_ID;
        if (envWelcome && channels.has(envWelcome)) {
            patch.welcomeChannelId = envWelcome;
        } else {
            const foundWelcome = channels.find((c) => c && c.isTextBased() && /welcome|giri[sş]|hoşgeldin|hosgeldin/i.test(c.name));
            if (foundWelcome) {
                patch.welcomeChannelId = foundWelcome.id;
                console.log(`[+] Auto-bound welcome channel: #${foundWelcome.name} (${foundWelcome.id})`);
            }
        }
    }

    if (Object.keys(patch).length) {
        await patchGuildConfig(patch);
    }
}

export async function ensureLogChannels(guild, staffId) {
    const cfg = getGuildConfig();
    let category = null;
    if (cfg.logCategoryId) {
        category = await guild.channels.fetch(cfg.logCategoryId).catch(() => null);
    }
    if (!category) {
        category = guild.channels.cache.find((c) => c.type === ChannelType.GuildCategory && (/logs/i.test(c.name)))
            || await guild.channels.create({
                name: 'LOGS',
                type: ChannelType.GuildCategory,
                permissionOverwrites: staffOverwrites(guild, staffId)
            });
    }

    const ids = { logCategoryId: category.id };
    for (const [type, meta] of Object.entries(LOG_TYPES)) {
        let channel = cfg[meta.key]
            ? await guild.channels.fetch(cfg[meta.key]).catch(() => null)
            : null;
        if (!channel) {
            channel = guild.channels.cache.find((c) => c && c.isTextBased() && meta.match(c.name))
                || await guild.channels.create({
                    name: meta.name,
                    type: ChannelType.GuildText,
                    parent: category.id,
                    topic: meta.topic,
                    permissionOverwrites: staffOverwrites(guild, staffId)
                });
        } else if (channel.parentId !== category.id) {
            await channel.setParent(category.id, { lockPermissions: false }).catch(() => {});
        }
        ids[meta.key] = channel.id;
    }

    await patchGuildConfig(ids);
    return ids;
}

export async function sendLog(guild, type, { title, description, fields = [], color = EMBED_COLOR, user }) {
    if (!guild) return;
    const meta = LOG_TYPES[type] || LOG_TYPES.mod;
    const channelId = resolveLogChannelId(type, guild) || resolveLogChannelId('mod', guild);
    if (!channelId) {
        console.warn(`[!] Cannot resolve log channel for "${type}" in guild "${guild.name}"`);
        return;
    }
    const channel = guild.channels.cache.get(channelId) || await guild.channels.fetch(channelId).catch(() => null);
    if (!channel) {
        console.warn(`[!] Log channel ${channelId} (${type}) not accessible in guild "${guild.name}"`);
        return;
    }

    const embed = new EmbedBuilder()
        .setTitle(title)
        .setDescription(description || null)
        .setColor(color)
        .setFooter({ text: `${BRAND_NAME} • ${meta.footer}`, iconURL: BRAND_ICON })
        .setTimestamp();

    if (fields.length) embed.addFields(fields);
    if (user) {
        embed.setAuthor({
            name: `${user.tag || user.username || user.id}`,
            iconURL: user.displayAvatarURL?.({ size: 128 }) || undefined
        });
    }

    try {
        await channel.send({ embeds: [embed] });
    } catch (err) {
        console.error(`[!] Failed to send ${type} log to #${channel.name}:`, err.message);
    }
}

export async function sendModLog(guild, payload) {
    return sendLog(guild, 'mod', payload);
}

export async function sendTicketLog(guild, embed) {
    const channelId = resolveLogChannelId('ticket', guild) || resolveLogChannelId('mod', guild);
    if (!guild || !channelId) return;
    const channel = guild.channels.cache.get(channelId) || await guild.channels.fetch(channelId).catch(() => null);
    if (!channel) return;
    try {
        await channel.send({ embeds: [embed] });
    } catch (err) {
        console.error('[!] Failed to send ticket log:', err.message);
    }
}
