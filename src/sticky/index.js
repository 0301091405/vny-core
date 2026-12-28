/**
 * Sticky instruction messages for the command-only channels.
 *
 * Discord has no pin-to-bottom, so "sticky" means: the instruction message is
 * re-posted whenever it is no longer the last message in its channel. The
 * check runs on an interval; detection is an exact content match, which keeps
 * this stateless — a wiped store cannot produce duplicates because lookup is
 * content-based, not id-based.
 *
 * When the wording changes, the old wording still references the channel's
 * command, so any bot message mentioning that command which is not the
 * current text is swept as stale.
 */

import { REPORT_CHANNEL_ID, RESET_CHANNEL_ID, SUGGEST_CHANNEL_ID } from '../config.js';
import { trackInterval } from '../utils/intervals.js';

const STICKY_MESSAGES = [
    {
        channelId: RESET_CHANNEL_ID,
        content: '**Reset your HWID**\nUse `/reset` with your license key. Works once every 24 hours.',
        mentions: '`/reset`'
    },
    {
        channelId: REPORT_CHANNEL_ID,
        content: '**Found a bug or got banned?**\nUse `/report send`. Reports are anonymous, one per 24 hours.',
        mentions: '`/report send`'
    },
    {
        channelId: SUGGEST_CHANNEL_ID,
        content: '**Have an idea for the server or the tools?**\nUse `/suggest send`, your suggestion stays anonymous.',
        mentions: '`/suggest send`'
    }
];

async function ensureSticky(client, sticky, force) {
    const { channelId, content, mentions } = sticky;
    if (!channelId) return;

    const channel = await client.channels.fetch(channelId).catch((e) => {
        console.warn(`[sticky] fetch #${channelId} failed: ${e.message}`);
        return null;
    });
    if (!channel || !channel.isTextBased()) {
        console.warn(`[sticky] #${channelId} skipped: ${channel ? `not a text channel (type ${channel.type})` : 'unavailable'}`);
        return;
    }

    const recent = await channel.messages.fetch({ limit: 10 }).catch((e) => {
        console.warn(`[sticky] history #${channelId} failed: ${e.message}`);
        return null;
    });
    if (!recent) return;

    // Current-format stickies: exact content match, oldest first.
    const mineAll = recent.filter((m) => m.author.id === client.user.id && m.content === content);
    const mine = mineAll.first();
    // Stale stickies: any bot message referencing this channel's command that
    // is not the current wording (older phrasings, emoji era, dash era).
    const stale = recent.filter((m) => m.author.id === client.user.id
        && m.content !== content
        && m.content.includes(mentions));
    const lastMessage = recent.first();

    console.log(`[sticky] #${channel.id}: mine=${mine ? mine.id : 'none'} mineCount=${mineAll.size} stale=${stale.size} last=${lastMessage ? lastMessage.id : 'none'}`);

    // Sweep historical duplicates and stale wordings — keep at most one.
    for (const dup of [...mineAll.values()].slice(1)) {
        await dup.delete().catch((e) => console.warn(`[sticky] dup delete failed: ${e.message}`));
    }
    for (const old of stale.values()) {
        await old.delete().catch((e) => console.warn(`[sticky] stale delete failed: ${e.message}`));
    }

    if (mine && lastMessage && mine.id === lastMessage.id) {
        // In place. On boot (force) the sticky is deleted and resent fresh
        // instead of being left as-is.
        if (force) {
            await mine.delete().catch((e) => console.warn(`[sticky] boot delete failed: ${e.message}`));
            await channel.send({ content })
                .then(() => console.log(`[sticky] resent fresh in #${channel.id}`))
                .catch((err) => console.warn(`[!] Sticky post failed in <#${channelId}>: ${err.message}`));
        }
        return;
    }

    // Delete the stale sticky (it drifted up the channel) before re-posting.
    if (mine) {
        await mine.delete().catch((e) => console.warn(`[sticky] stale delete failed: ${e.message}`));
    }

    await channel.send({ content })
        .then(() => console.log(`[sticky] posted in #${channel.id}`))
        .catch((err) => console.warn(`[!] Sticky post failed in <#${channelId}>: ${err.message}`));
}

export function startStickyMessages(client) {
    const active = STICKY_MESSAGES.filter((s) => s.channelId);
    if (!active.length) return;

    const run = (force) => {
        for (const sticky of active) {
            ensureSticky(client, sticky, force).catch((e) => {
                console.warn(`[sticky] cycle error #${sticky.channelId}: ${e.message}`);
            });
        }
    };

    run(true); // boot — delete and resend, fresh timestamp every deploy
    trackInterval(setInterval(() => run(false), 60_000));
    console.log(`[+] Sticky messages active in ${active.length} channel(s)`);
}
