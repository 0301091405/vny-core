import { AuditLogEvent, Events } from 'discord.js';
import { handleAutomod } from '../moderation/automod.js';
import { isLogChannel, sendLog } from '../moderation/logs.js';
import { getTicket } from '../store.js';
import { recordSnipe } from '../utility/index.js';
import { isQuiet } from '../utils/quietDelete.js';

const messageCache = new Map();
const MAX_CACHE = 10000;

export function cacheMessage(message) {
    if (!message || !message.id) return;
    if (messageCache.size >= MAX_CACHE) {
        const oldestKey = messageCache.keys().next().value;
        messageCache.delete(oldestKey);
    }
    const attachments = message.attachments?.size
        ? Array.from(message.attachments.values()).map((a) => ({ name: a.name || 'attachment', url: a.url || a.proxyURL }))
        : (Array.isArray(message.attachments) ? message.attachments : []);

    messageCache.set(message.id, {
        id: message.id,
        channelId: message.channelId,
        guildId: message.guildId || message.guild?.id,
        author: message.author ? {
            id: message.author.id,
            tag: message.author.tag || message.author.username,
            username: message.author.username,
            bot: !!message.author.bot,
            displayAvatarURL: message.author.displayAvatarURL?.({ size: 128 }) || null
        } : null,
        content: message.content || '',
        attachments,
        createdAt: message.createdTimestamp || Date.now()
    });
}

export function getCachedMessage(id) {
    return messageCache.get(id) || null;
}

function snippet(text) {
    const value = text || '[empty]';
    return value.length > 1000 ? `${value.slice(0, 1000)}…` : value;
}

function formatContent(content, attachments = []) {
    const text = (content || '').trim();
    const attList = Array.isArray(attachments)
        ? attachments.map((a) => (typeof a === 'string' ? a : (a.name ? `${a.name} (${a.url})` : a.url))).join(', ')
        : (attachments?.size ? Array.from(attachments.values()).map((a) => a.name || a.url).join(', ') : '');

    if (!text && !attList) return '[empty / no text]';
    if (text && attList) return `${snippet(text)}\n**Attachments:** ${attList}`;
    if (attList) return `**Attachments:** ${attList}`;
    return snippet(text);
}

export function bindMessageLogs(client) {
    // NOTE: cacheMessage is called from messageCreate.js — no duplicate listener needed here

    client.on(Events.MessageDelete, async (raw) => {
        try {
            if (isQuiet(raw.id)) return;
            const cached = getCachedMessage(raw.id);
            const channelId = raw.channelId;
            const guildId = raw.guildId || cached?.guildId;
            const guild = raw.guild
                || (guildId ? client.guilds.cache.get(guildId) : null)
                || (guildId ? await client.guilds.fetch(guildId).catch(() => null) : null);

            if (!guild) return;
            if (isLogChannel(channelId, guild)) return;

            const author = raw.author || cached?.author || null;
            if (author?.bot) return;

            const content = raw.content || cached?.content || '';
            const attachments = raw.attachments?.size
                ? Array.from(raw.attachments.values())
                : (cached?.attachments || []);

            recordSnipe({
                guild,
                channelId,
                content,
                author,
                createdTimestamp: raw.createdTimestamp || cached?.createdAt || Date.now(),
                attachments
            });

            // Check audit logs to see if a moderator deleted the message
            let executorText = '';
            try {
                await new Promise((resolve) => setTimeout(resolve, 600));
                const auditLogs = await guild.fetchAuditLogs({
                    type: AuditLogEvent.MessageDelete,
                    limit: 4
                }).catch(() => null);

                if (auditLogs) {
                    const entry = auditLogs.entries.find((e) =>
                        e.extra?.channel?.id === channelId &&
                        (author ? e.target?.id === author.id : true) &&
                        Date.now() - e.createdTimestamp < 6000
                    );
                    if (entry && entry.executor) {
                        executorText = `\n**Deleted by:** <@${entry.executor.id}> (${entry.executor.tag || entry.executor.username})`;
                    }
                }
            } catch {
                // ignore audit log query failure
            }

            const authorTag = author ? (author.tag || author.username || author.id) : 'Unknown User';
            const authorMention = author ? `<@${author.id}> (${authorTag})` : 'Unknown User';

            const fields = [
                { name: 'Content', value: formatContent(content, attachments), inline: false }
            ];
            if (cached?.createdAt) {
                fields.push({ name: 'Sent', value: `<t:${Math.floor(cached.createdAt / 1000)}:R>`, inline: true });
            }

            await sendLog(guild, 'message', {
                title: 'Message deleted',
                description: `In <#${channelId}> by ${authorMention}${executorText}`,
                fields,
                color: 0xE74C3C,
                user: author
            });
        } catch (err) {
            console.error('[!] Message delete log error:', err.message);
        }
    });

    client.on(Events.MessageUpdate, async (oldRaw, newRaw) => {
        try {
            const cachedOld = getCachedMessage(oldRaw.id);
            const oldContent = oldRaw.content || cachedOld?.content || '';
            const newContent = newRaw.content || '';

            cacheMessage(newRaw);

            const guild = newRaw.guild
                || (newRaw.guildId ? client.guilds.cache.get(newRaw.guildId) : null)
                || (newRaw.guildId ? await client.guilds.fetch(newRaw.guildId).catch(() => null) : null);

            if (!guild) return;
            const author = newRaw.author || cachedOld?.author;
            if (author?.bot) return;
            if (isLogChannel(newRaw.channelId, guild)) return;
            if (oldContent === newContent) return;
            // A clean message could otherwise be edited into an invite link.
            if (newRaw.author && !getTicket(newRaw.channelId)) await handleAutomod(newRaw, { edited: true });

            const authorTag = author ? (author.tag || author.username || author.id) : 'Unknown User';
            const authorMention = author ? `<@${author.id}>` : authorTag;

            await sendLog(guild, 'message', {
                title: 'Message edited',
                description: `In <#${newRaw.channelId}> by ${authorMention}\n[Jump to Message](${newRaw.url})`,
                fields: [
                    { name: 'Before', value: formatContent(oldContent, cachedOld?.attachments), inline: false },
                    { name: 'After', value: formatContent(newContent, newRaw.attachments), inline: false }
                ],
                color: 0xF1C40F,
                user: author
            });
        } catch (err) {
            console.error('[!] Message update log error:', err.message);
        }
    });

    client.on(Events.MessageBulkDelete, async (messages, channel) => {
        try {
            const guild = channel?.guild;
            if (!guild || isLogChannel(channel.id, guild)) return;

            let executorText = '';
            try {
                await new Promise((resolve) => setTimeout(resolve, 600));
                const auditLogs = await guild.fetchAuditLogs({
                    type: AuditLogEvent.MessageBulkDelete,
                    limit: 1
                }).catch(() => null);
                const entry = auditLogs?.entries?.first();
                if (entry && entry.extra?.channel?.id === channel.id && Date.now() - entry.createdTimestamp < 6000) {
                    executorText = ` by <@${entry.executor.id}> (${entry.executor.tag || entry.executor.username})`;
                }
            } catch {
                // ignore
            }

            await sendLog(guild, 'message', {
                title: 'Bulk messages deleted',
                description: `**${messages.size}** messages were purged in <#${channel.id}>${executorText}`,
                color: 0xC0392B
            });
        } catch (err) {
            console.error('[!] Message bulk delete log error:', err.message);
        }
    });
}
