import http from 'node:http';
import { Client, GatewayIntentBits, Partials } from 'discord.js';
import { PORT, TOKEN } from './config.js';
import { flushStore, getWriteChain, initStore } from './store.js';
import { clearAllIntervals, trackInterval } from './utils/intervals.js';
import {
    lifecycle,
    probeTokenRest,
    recordError,
    recordNotReady,
    recordReady
} from './lifecycle.js';
import { bindReady } from './events/ready.js';
import { bindInteractions } from './events/interactionCreate.js';
import { bindMessages } from './events/messageCreate.js';
import { bindMembers } from './events/guildMemberAdd.js';
import { bindMessageLogs } from './events/messageLogs.js';
import { bindInvites } from './invites/index.js';
import { site } from './verify/site.js';
import { SECURITY_HEADERS } from '../web/lib/http.js';

const LOGIN_RETRY_MAX = parseInt(process.env.LOGIN_RETRY_MAX || '6', 10);
const BASE_BACKOFF_MS = parseInt(process.env.LOGIN_RETRY_BASE_MS || '5000', 10);

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildInvites
    ],
    partials: [Partials.Channel, Partials.Message, Partials.GuildMember, Partials.User],
    // Text typed by members ends up in bot messages. It must never ping
    // @everyone or a role; the few messages that should do so ask for it.
    allowedMentions: { parse: ['users'], repliedUser: true }
});

bindReady(client);
bindInteractions(client);
bindMessages(client);
bindMembers(client);
bindMessageLogs(client);
bindInvites(client);

// `on`, not `once`: a `once` listener that has already fired leaves later
// 'error' events with no handler, and EventEmitter re-throws those.
// 'ready' emits today but is renamed to 'clientReady' in discord.js v15.
// Both are wired to a guard so the two listeners cannot double-count a single
// dispatch, and so a v15 bump keeps working instead of silently going deaf.
let countedReady = false;
const onReady = () => {
    if (countedReady) return;
    countedReady = true;
    recordReady();
    // The boot path no longer blocks on READY, so this line is the only place
    // startup success is stated. Without it a successful deploy and a wedged
    // one produce identical logs.
    console.log(`[+] Gateway READY in ${Math.round(process.uptime())}s`);
};
client.on('ready', onReady);
client.on('clientReady', onReady);
client.on('error', (err) => {
    recordError('client:error', err);
    console.error('[!] Client error:', lifecycle.lastError);
});
client.on('shardError', (err) => {
    recordError('shard:error', err);
    console.error('[!] Shard error:', lifecycle.lastError);
});
// discord.js 'debug' fires continuously — every heartbeat, every shard tick.
// Left always-on it streams that into whatever is on stdout, which on a hosted
// container means an unbounded log buffer: a local run survived, an identical
// one died at 4 GB heap. Off unless explicitly asked for.
if (process.env.WS_DEBUG === '1') {
    client.on('debug', (msg) => {
        if (/heartbeat|identify|resume|invalid|close code/i.test(msg)) {
            console.log(`[ws] ${msg}`);
        }
    });
}
// discord.js 14.x never re-emits 'disconnect'/'resume' on the Client — the
// real client-level events are shardDisconnect/shardResume, and the first
// argument of shardDisconnect is a CloseEvent, not a numeric code.
client.on('shardDisconnect', (closeEvent, shardId) => {
    recordNotReady();
    // Re-arm so a genuine reconnect counts as a fresh READY.
    countedReady = false;
    lifecycle.lastDisconnectAt = new Date().toISOString();
    lifecycle.lastDisconnectCode = closeEvent?.code;
    console.warn(`[!] Gateway disconnect on shard ${shardId} (code ${closeEvent?.code})`);
});
client.on('shardResume', (shardId) => {
    lifecycle.lastResumed = new Date().toISOString();
    console.log(`[+] Gateway session resumed on shard ${shardId}`);
});

// Anyone can open this address, so errors and memory figures go to the Render
// log instead.
const healthBody = () => ({
    status: 'online',
    ready: client.isReady(),
    commit: process.env.RENDER_GIT_COMMIT || null,
    uptime: Math.round(process.uptime())
});

const server = http.createServer((req, res) => {
    const url = (req.url || '').split('?')[0];

    if (url === '/health' || (url === '/' && !site)) {
        // Always 200. Render polls this to decide the deploy is alive; a
        // non-200 here turns a Discord-side problem into a platform restart
        // loop, which hides the real error instead of surfacing it.
        res.writeHead(200, { 'Content-Type': 'application/json', ...SECURITY_HEADERS });
        res.end(JSON.stringify(healthBody()));
        return;
    }

    if (url === '/ready') {
        // Strict probe for humans and external monitors: 503 until the gateway
        // session is actually open. This is the endpoint that distinguishes
        // "the process runs" from "the bot answers members".
        const ready = client.isReady();
        res.writeHead(ready ? 200 : 503, { 'Content-Type': 'application/json', ...SECURITY_HEADERS });
        res.end(JSON.stringify(healthBody()));
        return;
    }

    if (site) {
        site(req, res);
        return;
    }

    res.writeHead(404);
    res.end('Not found');
});

// Drops connections that send their request drop by drop to keep them occupied.
server.headersTimeout = 15_000;
server.requestTimeout = 30_000;

server.listen(PORT, '0.0.0.0', () => {
    console.log(`[+] Keep-alive server on 0.0.0.0:${PORT}`);
});

const PUBLIC_URL = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/$/, '');
if (PUBLIC_URL) {
    trackInterval(setInterval(() => {
        fetch(`${PUBLIC_URL}/health`).catch((err) => console.error('[!] Keep-alive ping:', err.message));
    }, 4 * 60 * 1000));
    console.log(`[+] Self-ping enabled → ${PUBLIC_URL}/health (every 4 min)`);
}

await initStore();

async function loginWithRetry() {
    if (!TOKEN) {
        recordError('config', new Error('DISCORD_BOT_TOKEN is empty — set it in the Render dashboard env vars'));
        console.error('[!] DISCORD_BOT_TOKEN not set — health-only mode, no Discord connection possible');
        return false;
    }

    // The token probe runs alongside the gateway connection, never in front of
    // it. It answers "why is the gateway down" for /health; it does not get to
    // decide whether the gateway is tried at all. Discord rate-limits REST and
    // the gateway independently, so a 429 here says nothing about whether
    // client.login() will succeed — gating on it is what broke the service.
    const probe = probeTokenRest(TOKEN).then(
        (result) => {
            lifecycle.restProbe = result;
            if (result.ok) {
                console.log(`[+] Token probe OK: ${result.detail}`);
            } else if (result.fatal) {
                recordError('token-probe', new Error(`Discord rejected the token: ${result.detail}`));
                console.error(`[!] Token rejected (HTTP ${result.status}): ${result.detail}`);
                console.error('[!] Set DISCORD_BOT_TOKEN in the Render dashboard to the current bot token, then redeploy.');
            } else {
                console.warn(
                    `[!] Token probe inconclusive (HTTP ${result.status}): ${result.detail} — gateway login unaffected`
                );
            }
            return result;
        },
        (err) => {
            recordError('token-probe', err);
            return null;
        }
    );

    for (let attempt = 1; attempt <= LOGIN_RETRY_MAX; attempt += 1) {
        lifecycle.loginAttempts = attempt;
        lifecycle.lastLoginAttemptAt = new Date().toISOString();
        try {
            // `client.login()` settles when the gateway socket opens, which is
            // before READY, so this returning true is not a ready signal.
            await client.login(TOKEN);
            return true;
        } catch (err) {
            recordError(`login:attempt-${attempt}`, err);
            console.error(`[!] Login attempt ${attempt}/${LOGIN_RETRY_MAX} failed:`, err?.message || err);
            if (attempt === LOGIN_RETRY_MAX) break;
            await new Promise((r) => setTimeout(r, Math.min(BASE_BACKOFF_MS * attempt, 30000)));
        }
    }
    await probe;
    return false;
}

async function shutdown(signal) {
    console.log(`\n[+] ${signal} — shutting down...`);

    // Clear all tracked intervals first to stop new work
    clearAllIntervals();

    // Wait for pending store writes to finish
    try {
        await getWriteChain();
    } catch (err) {
        console.error('[!] Pending writes failed during shutdown:', err.message);
    }

    client.destroy();
    // Render waits 30 seconds before it stops the container by force.
    await Promise.race([flushStore(), new Promise((resolve) => setTimeout(resolve, 10_000))]);
    await new Promise((resolve) => server.close(resolve));
    process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (err) => {
    recordError('unhandledRejection', err);
    // Print the stack, not just the message: on a host with no readable log
    // stream this line is the entire diagnosis.
    console.error('[!] Unhandled rejection:', err?.stack || err?.message || err);
});
process.on('uncaughtException', (err) => {
    recordError('uncaughtException', err);
    console.error('[!] Uncaught exception:', err?.stack || err?.message || err);
});

// A token probe is diagnostics, not a gate. The working build (0632409) called
// client.login() fire-and-forget with no REST call in front of it, and it
// connected; adding a probe-first gate is what turned a 429 into an outage.
//
// So login is issued immediately and unconditionally, and the probe runs
// alongside it purely to explain what /health reports. If the probe 429s, the
// gateway — a WebSocket and a separately limited resource — still opens, which
// is exactly what the live instance did: 429 on /users/@me, READY in 38s.
loginWithRetry();
