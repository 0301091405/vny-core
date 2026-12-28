import { PermissionFlagsBits } from 'discord.js';
import {
    MENTION_FLOOD_THRESHOLD,
    SPAM_MESSAGE_THRESHOLD,
    SPAM_REPEAT_THRESHOLD,
    SPAM_TIMEOUT_MS,
    SPAM_WINDOW_MS
} from '../config.js';
import { isStaffMember } from '../utils/auth.js';
import { trackInterval } from '../utils/intervals.js';
import { sendLog } from './logs.js';

const buckets = new Map();

// BUG-5 fix: Evict stale entries every 10 minutes to prevent unbounded growth
trackInterval(setInterval(() => {
    const now = Date.now();
    for (const [userId, state] of buckets) {
        const latest = state.times.length > 0 ? state.times[state.times.length - 1] : 0;
        if (now - latest > SPAM_WINDOW_MS * 2) {
            buckets.delete(userId);
        }
    }
}, 10 * 60 * 1000));

function bucket(userId) {
    if (!buckets.has(userId)) {
        buckets.set(userId, { times: [], lastContent: '', repeats: 0 });
    }
    return buckets.get(userId);
}

export async function handleAutomod(message, { edited = false } = {}) {
    if (!message.guild || message.author.bot) return false;
    const member = message.member ?? await message.guild.members.fetch(message.author.id).catch(() => null);
    if (!member || isStaffMember(member)) return false;
    if (!message.channel.permissionsFor(message.guild.members.me)?.has(PermissionFlagsBits.ManageMessages)) {
        return false;
    }

    const content = (message.content || '').trim();
    const now = Date.now();
    const state = bucket(message.author.id);
    // Edits are checked for what they say, they do not count as new messages.
    if (!edited) {
        state.times = state.times.filter((t) => now - t < SPAM_WINDOW_MS);
        state.times.push(now);

        if (content && content === state.lastContent) state.repeats += 1;
        else {
            state.lastContent = content;
            state.repeats = 1;
        }
    }

    const invite = /(?:https?:\/\/)?(?:www\.)?(?:discord\.gg|discord\.com\/invite|discordapp\.com\/invite)\/[\w-]+/i.test(content);
    const mentionCount = message.mentions.users.size + message.mentions.roles.size;
    const burst = !edited && state.times.length >= SPAM_MESSAGE_THRESHOLD;
    const repeat = !edited && state.repeats >= SPAM_REPEAT_THRESHOLD && content.length > 0;
    const mentionFlood = mentionCount >= MENTION_FLOOD_THRESHOLD;
    const letters = content.replace(/[^a-zA-Z]/g, '');
    const caps = letters.length >= 12 && (letters.replace(/[^A-Z]/g, '').length / letters.length) >= 0.8;

    if (!invite && !burst && !repeat && !mentionFlood && !caps) return false;

    const reasons = [];
    if (invite) reasons.push('discord invite');
    if (burst) reasons.push('message flood');
    if (repeat) reasons.push('repeated message');
    if (mentionFlood) reasons.push('mention flood');
    if (caps) reasons.push('caps flood');
    const reason = reasons.join(', ');

    await message.delete().catch(() => {});

    if (burst || mentionFlood) {
        const canTimeout = message.channel.permissionsFor(message.guild.members.me)?.has(PermissionFlagsBits.ModerateMembers);
        if (canTimeout) {
            await member.timeout(SPAM_TIMEOUT_MS, `Automod: ${reason}`).catch(() => {});
        }
    }

    await sendLog(message.guild, 'mod', {
        title: 'Automod',
        description: `Action taken against <@${message.author.id}> in <#${message.channel.id}>`,
        fields: [
            { name: 'Reason', value: reason, inline: true },
            { name: 'Content', value: (content || '[empty]').slice(0, 1000), inline: false }
        ],
        color: 0xE67E22,
        user: message.author
    });

    return true;
}
