import { createDb } from '../../web/lib/db.js';
import { CODES, createDiscord } from '../../web/lib/discord.js';
import { grantRole, logEvent, refreshMember, restoreMember, TOKEN_COLUMNS } from '../../web/lib/members.js';
import {
    DISCORD_CLIENT_ID,
    DISCORD_CLIENT_SECRET,
    GUILD_ID,
    TOKEN,
    VERIFY_ROLE_ID,
    VERIFY_SECRET,
    VERIFY_SITE_URL,
    VERIFY_SUPABASE_KEY,
    VERIFY_SUPABASE_URL
} from '../config.js';

const TICK_MS = 20_000;
const FAILED_MS = 5 * 60_000;
const REFRESH_MS = 30 * 60_000;
const SYNC_MS = 6 * 60 * 60_000;
const REFRESH_BATCH = 100;
const ADD_GAP_MS = 1000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const verifyReady = Boolean(
    GUILD_ID && VERIFY_SUPABASE_URL && VERIFY_SUPABASE_KEY && VERIFY_SECRET && VERIFY_SITE_URL && DISCORD_CLIENT_ID && DISCORD_CLIENT_SECRET
);

export function createContext(overrides = {}) {
    return {
        guildId: GUILD_ID,
        secret: VERIFY_SECRET,
        db: createDb({ url: VERIFY_SUPABASE_URL, serviceKey: VERIFY_SUPABASE_KEY }),
        discord: createDiscord({
            botToken: TOKEN, clientId: DISCORD_CLIENT_ID, clientSecret: DISCORD_CLIENT_SECRET, maxWaitMs: 120_000
        }),
        ...overrides
    };
}

export const ctx = verifyReady ? createContext() : null;

let settings = null;
let restoringGuild = null;

export const isRestoring = (guildId) => restoringGuild === guildId;
// Stays true while verification is paused or the database is unreachable, so
// nothing else starts handing the role out.
export const isVerificationRole = (roleId) => Boolean(verifyReady || settings) && (settings?.role_id || VERIFY_ROLE_ID) === roleId;

export async function loadSettings(c = ctx) {
    settings = await c.db.one('verify_settings', { id: 'eq.1' });
    return settings;
}

export async function saveSettings(patch, c = ctx) {
    await c.db.update('verify_settings', { id: 'eq.1' }, { ...patch, updated_at: new Date().toISOString() }, 'id');
    return loadSettings(c);
}

// A verified member who comes back gets the role again without a new sign-in.
export async function welcomeBack(userId, c = ctx) {
    const row = await c.db.one('verify_members', { user_id: `eq.${userId}`, select: 'user_id,role_state' });
    if (!row) return false;
    await c.db.update('verify_members', { user_id: `eq.${userId}` }, { in_guild: true, left_at: null }, 'user_id');
    if (row.role_state === 'removed') return false;
    if (await c.db.one('verify_blocks', { user_id: `eq.${userId}`, select: 'user_id' })) return false;
    const { role_id: roleId } = settings || await loadSettings(c);
    return (await grantRole(c, userId, roleId, 'Verified member rejoined')).role_state === 'granted';
}

export const markLeft = (userId, c = ctx) =>
    c.db.update('verify_members', { user_id: `eq.${userId}` }, { in_guild: false, left_at: new Date().toISOString() }, 'user_id');

// 'failed' covers setup mistakes such as the role order, so it is retried too,
// only less often.
export async function retryRoles(c = ctx, state = 'pending') {
    const { role_id: roleId } = settings || await loadSettings(c);
    if (!roleId) return;
    const rows = await c.db.select('verify_members', { role_state: `eq.${state}`, in_guild: 'is.true', select: 'user_id', limit: '20' });
    for (const row of rows) await grantRole(c, row.user_id, roleId, 'Verified');
}

// Discord access tokens last a week. Renewing them a day early keeps every
// member restorable and shows early who has removed the app.
export async function refreshDueTokens(c = ctx, gapMs = 500) {
    const rows = await c.db.select('verify_members', {
        status: 'eq.active',
        token_expires_at: `lt.${new Date(Date.now() + 24 * 60 * 60_000).toISOString()}`,
        select: TOKEN_COLUMNS, order: 'token_expires_at', limit: String(REFRESH_BATCH)
    });
    for (const row of rows) {
        try {
            await refreshMember(c, row);
        } catch (err) {
            console.error('[!] Token refresh:', err.message);
            // Wrong client secret or a Discord outage: the rest would fail too.
            if (err.status === 401 || err.status === 429 || !err.status) return;
        }
        await sleep(gapMs);
    }
}

// Corrects joins and leaves that happened while the bot was offline.
export async function syncPresence(c = ctx) {
    const present = new Set();
    for (let after = '0'; ;) {
        const { data } = await c.discord.bot(`/guilds/${c.guildId}/members?limit=1000&after=${after}`);
        for (const member of data) present.add(member.user.id);
        if (data.length < 1000) break;
        after = data.at(-1).user.id;
    }
    for (let after = '0'; ;) {
        const rows = await c.db.select('verify_members', { user_id: `gt.${after}`, select: 'user_id,in_guild', order: 'user_id', limit: '1000' });
        for (const inGuild of [true, false]) {
            const ids = rows.filter((row) => row.in_guild !== inGuild && present.has(row.user_id) === inGuild).map((row) => row.user_id);
            for (let i = 0; i < ids.length; i += 100) {
                await c.db.update('verify_members', { user_id: `in.(${ids.slice(i, i + 100).join(',')})` },
                    { in_guild: inGuild, left_at: inGuild ? null : new Date().toISOString() }, 'user_id');
            }
        }
        if (rows.length < 1000) break;
        after = rows.at(-1).user_id;
    }
}

// Progress lives in the database, so a restarted bot continues where it stopped.
export async function runRestore(c = ctx, gapMs = ADD_GAP_MS) {
    const job = await c.db.one('verify_restore_jobs', { status: 'in.(pending,running)' });
    if (!job) return null;
    if (job.status === 'pending') {
        const claimed = await c.db.update('verify_restore_jobs', { id: `eq.${job.id}`, status: 'eq.pending' },
            { status: 'running', started_at: new Date().toISOString() }, 'id');
        if (!claimed.length) return null;
    }
    const finish = async (status, error = null) => {
        const changed = await c.db.update('verify_restore_jobs', { id: `eq.${job.id}`, status: 'eq.running' },
            { status, error, finished_at: new Date().toISOString() }, 'id');
        if (changed.length) await logEvent(c.db, { type: `restore_${status}`, detail: error ? `${job.target_guild_name}: ${error}` : job.target_guild_name });
        return status;
    };

    restoringGuild = job.target_guild_id;
    try {
        for (;;) {
            const items = await c.db.select('verify_restore_items', { job_id: `eq.${job.id}`, status: 'eq.pending', select: 'user_id', order: 'user_id', limit: '10' });
            if (!items.length) return await finish('done');
            const current = await c.db.one('verify_restore_jobs', { id: `eq.${job.id}`, select: 'status' });
            if (current?.status !== 'running') return 'cancelled';
            for (const { user_id: userId } of items) {
                const [row, block] = await Promise.all([
                    c.db.one('verify_members', { user_id: `eq.${userId}`, select: TOKEN_COLUMNS }),
                    c.db.one('verify_blocks', { user_id: `eq.${userId}`, select: 'user_id' })
                ]);
                let outcome;
                try {
                    outcome = block ? { status: 'failed', error: 'blocked' } : await restoreMember(c, row, job.target_guild_id, job.role_id);
                } catch (err) {
                    if (err.status === 401 || err.code === CODES.NO_PERMISSION || err.code === CODES.UNKNOWN_GUILD) {
                        return await finish('failed', err.message.slice(0, 200));
                    }
                    outcome = { status: 'failed', error: err.message.slice(0, 200) };
                }
                await c.db.update('verify_restore_items', { job_id: `eq.${job.id}`, user_id: `eq.${userId}` },
                    { ...outcome, updated_at: new Date().toISOString() }, 'user_id');
                await sleep(gapMs);
            }
        }
    } finally {
        // Join events trail the API calls by a moment.
        setTimeout(() => { restoringGuild = null; }, gapMs * 15).unref();
    }
}

// Runs a job repeatedly without ever overlapping itself.
function every(ms, name, job) {
    let busy = false;
    let lastError = '';
    const run = async () => {
        if (busy) return;
        busy = true;
        try {
            await job();
            lastError = '';
        } catch (err) {
            // The same problem is reported once, not on every tick.
            if (err.message !== lastError) console.error(`[!] Verify ${name}:`, err.message);
            lastError = err.message;
        } finally {
            busy = false;
        }
    };
    run();
    setInterval(run, ms);
}

export function startVerifyWorker() {
    if (!verifyReady) {
        console.log('[!] Verification off: set VERIFY_SECRET and DISCORD_CLIENT_SECRET (and VERIFY_SITE_URL outside Render)');
        return;
    }
    let beatAt = 0;
    every(TICK_MS, 'roles', async () => {
        await loadSettings();
        if (Date.now() - beatAt > 60_000) {
            await ctx.db.update('verify_settings', { id: 'eq.1' }, { bot_seen_at: new Date().toISOString() }, 'id');
            beatAt = Date.now();
        }
        await retryRoles();
    });
    every(TICK_MS, 'restore', () => runRestore());
    every(FAILED_MS, 'failed roles', () => retryRoles(ctx, 'failed'));
    every(REFRESH_MS, 'tokens', () => refreshDueTokens());
    every(SYNC_MS, 'sync', () => syncPresence());
    console.log('[+] Verification worker started');
}
