import { copyFile, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    DEFAULT_TICKET_CATEGORIES,
    JOIN_LOG_CHANNEL_ID,
    LEAVE_LOG_CHANNEL_ID,
    MESSAGE_LOG_CHANNEL_ID,
    MOD_LOG_CHANNEL_ID,
    TICKET_LOG_CHANNEL_ID,
    TRANSCRIPT_LOG_CHANNEL_ID,
    TICKET_STAFF_ROLE_ID,
    VERIFY_SUPABASE_KEY,
    VERIFY_SUPABASE_URL,
    WELCOME_CHANNEL_ID
} from './config.js';
import { createDb } from '../web/lib/db.js';
import { createRemote, toText } from './remoteStore.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = process.env.DATA_DIR || join(ROOT, 'data');
const DATA_FILE = join(DATA_DIR, 'store.json');

// Render mounts no persistent disk by default, so the container comes up with an
// empty /app/data and every restart re-issues ticket-0001. Mirroring the store
// into the repo checkout gives a running host a baseline to recover from and
// keeps local runs and container runs reading the same state.
const MIRROR_ENABLED = String(process.env.STORE_MIRROR ?? '1') !== '0';
const MIRROR_FILE = join(ROOT, 'data', 'store.json');
const MIRROR_TMP = `${MIRROR_FILE}.mirror`;

// Only the live bot. A bot started on a computer with the same keys would take
// the saved settings over from it. Render sets RENDER by itself.
const REMOTE_ENABLED = Boolean((process.env.RENDER || process.env.STORE_REMOTE === '1') && VERIFY_SUPABASE_URL && VERIFY_SUPABASE_KEY);

const EMPTY = {
    tickets: {},
    ticketCounter: 0,
    blacklist: [],
    cases: [],
    caseCounter: 0,
    seenInvoices: [],
    ratings: {},
    inviteStats: {},
    inviteJoins: {},
    giveaways: {},
    suggestions: {},
    suggestionCounter: 0,
    reports: {},
    reportCounter: 0,
    lastReportAt: {},
    orderClaims: {},
    polls: {},
    products: {},
    config: {
        categories: {
            support: DEFAULT_TICKET_CATEGORIES.support,
            purchase: DEFAULT_TICKET_CATEGORIES.purchase,
            hwid: DEFAULT_TICKET_CATEGORIES.hwid,
            media: DEFAULT_TICKET_CATEGORIES.media
        },
        transcriptChannelId: '',
        ticketLogChannelId: '',
        joinLogChannelId: '',
        leaveLogChannelId: '',
        messageLogChannelId: '',
        modLogChannelId: '',
        logCategoryId: '',
        staffRoleId: '',
        panelChannelId: '',
        panelMessageId: '',
        designerChannelId: '',
        designerMessageId: '',
        panelEmbed: null,
        ticketGreeting: null,
        greetingDesignerChannelId: '',
        greetingDesignerMessageId: '',
        statsMembersChannelId: '',
        statsHumansChannelId: '',
        statsBotsChannelId: '',
        welcomeChannelId: '',
        welcomeMessage: '',
        autoroleId: '',
        suggestionChannelId: '',
        statusBoardChannelId: '',
        statusBoardMessageId: '',
        selfRoles: [],
        activeKeys: 0,
        reportChannelId: '',
    }
};

let data = structuredClone(EMPTY);
let writeChain = Promise.resolve();

function clone(value) {
    return structuredClone(value);
}

// Fills in what a saved copy from an older version does not have yet.
function normalize(parsed) {
    return {
        ...clone(EMPTY),
        ...parsed,
        config: {
            ...clone(EMPTY.config),
            ...(parsed.config || {}),
            categories: {
                ...clone(EMPTY.config.categories),
                ...((parsed.config && parsed.config.categories) || {})
            }
        },
        tickets: parsed.tickets || {},
        blacklist: parsed.blacklist || [],
        cases: parsed.cases || [],
        seenInvoices: parsed.seenInvoices || [],
        ratings: parsed.ratings || {},
        inviteStats: parsed.inviteStats || {},
        inviteJoins: parsed.inviteJoins || {},
        giveaways: parsed.giveaways || {},
        suggestions: parsed.suggestions || {},
        suggestionCounter: parsed.suggestionCounter || 0,
        reports: parsed.reports || {},
        reportCounter: parsed.reportCounter || 0,
        lastReportAt: parsed.lastReportAt || {},
        orderClaims: parsed.orderClaims || {},
        polls: parsed.polls || {},
        products: parsed.products || {}
    };
}

const remote = REMOTE_ENABLED
    ? createRemote(createDb({ url: VERIFY_SUPABASE_URL, serviceKey: VERIFY_SUPABASE_KEY }), {
        // The key count changes all the time and is read again anyway.
        read: () => toText({ ...data, config: { ...data.config, activeKeys: 0 } }),
        adopt: (saved) => {
            const now = data;
            data = normalize(saved || {});
            // Tickets opened while the database was away.
            data.tickets = { ...data.tickets, ...now.tickets };
            data.ticketCounter = Math.max(data.ticketCounter, now.ticketCounter);
        }
    })
    : null;

export async function initStore() {
    await mkdir(DATA_DIR, { recursive: true });

    // A fresh container has an empty DATA_DIR. Only then fall back to the repo
    // mirror, which carries the last real counter, category bindings and panel
    // channel. An existing DATA_FILE is always newer, so it always wins.
    let seededFromMirror = false;
    const existingBytes = await readFile(DATA_FILE, 'utf8').catch(() => null);
    if (MIRROR_ENABLED && (!existingBytes || !existingBytes.trim())) {
        try {
            await mkdir(dirname(MIRROR_FILE), { recursive: true });
            await copyFile(MIRROR_FILE, DATA_FILE);
            seededFromMirror = true;
        } catch {
            // no mirror yet — first run, or a read-only checkout
        }
    }

    try {
        const raw = await readFile(DATA_FILE, 'utf8');
        const parsed = JSON.parse(raw);
        if (seededFromMirror && parsed.ticketCounter) {
            console.log(`[+] Store seeded from repo mirror (counter=${parsed.ticketCounter})`);
        }
        data = normalize(parsed);
    } catch (err) {
        // Absent file = first boot (normal). Unparseable file = corruption:
        // quarantine the bytes so the damage stays recoverable instead of
        // being silently overwritten by the next persist().
        if (err.name === 'SyntaxError') {
            const bak = `${DATA_FILE}.corrupt-${Date.now()}`;
            await copyFile(DATA_FILE, bak).catch(() => {});
            console.error(`[!] store.json is corrupt — quarantined to ${bak}, booting EMPTY`);
        } else if (err.code !== 'ENOENT') {
            console.warn(`[!] store.json read failed: ${err.message}`);
        }
        data = clone(EMPTY);
    }

    const saved = await remote?.load();
    if (saved) {
        data = normalize(saved);
        console.log(`[+] Store loaded from the database (tickets so far: ${data.ticketCounter})`);
    }

    if (!data.config.categories) data.config.categories = {};
    for (const [key, defaultId] of Object.entries(DEFAULT_TICKET_CATEGORIES)) {
        if (!data.config.categories[key] && defaultId) {
            data.config.categories[key] = defaultId;
        }
    }

    if (!data.config.joinLogChannelId && JOIN_LOG_CHANNEL_ID) data.config.joinLogChannelId = JOIN_LOG_CHANNEL_ID;
    if (!data.config.leaveLogChannelId && LEAVE_LOG_CHANNEL_ID) data.config.leaveLogChannelId = LEAVE_LOG_CHANNEL_ID;
    if (!data.config.messageLogChannelId && MESSAGE_LOG_CHANNEL_ID) data.config.messageLogChannelId = MESSAGE_LOG_CHANNEL_ID;
    if (!data.config.modLogChannelId && MOD_LOG_CHANNEL_ID) data.config.modLogChannelId = MOD_LOG_CHANNEL_ID;
    if (!data.config.ticketLogChannelId && TICKET_LOG_CHANNEL_ID) data.config.ticketLogChannelId = TICKET_LOG_CHANNEL_ID;
    if (!data.config.transcriptChannelId && TRANSCRIPT_LOG_CHANNEL_ID) data.config.transcriptChannelId = TRANSCRIPT_LOG_CHANNEL_ID;
    if (!data.config.staffRoleId && TICKET_STAFF_ROLE_ID) data.config.staffRoleId = TICKET_STAFF_ROLE_ID;
    if (!data.config.welcomeChannelId && WELCOME_CHANNEL_ID) data.config.welcomeChannelId = WELCOME_CHANNEL_ID;

    await persist();
}

async function persist() {
    remote?.schedule();
    await mkdir(DATA_DIR, { recursive: true });
    const tmp = `${DATA_FILE}.tmp`;
    const payload = JSON.stringify(data, null, 2);
    await writeFile(tmp, payload, 'utf8');
    try {
        await rename(tmp, DATA_FILE);
    } catch {
        await writeFile(DATA_FILE, payload, 'utf8');
        await unlink(tmp).catch(() => {});
    }

    if (MIRROR_ENABLED && DATA_FILE !== MIRROR_FILE) {
        // Best-effort: a failed mirror must never break a live save.
        await writeFile(MIRROR_TMP, payload, 'utf8').catch(() => {});
        await rename(MIRROR_TMP, MIRROR_FILE).catch(async () => {
            await writeFile(MIRROR_FILE, payload, 'utf8').catch(() => {});
            await unlink(MIRROR_TMP).catch(() => {});
        });
    }
}

function enqueueSave() {
    writeChain = writeChain.then(persist).catch((err) => {
        console.error('[!] Store save failed:', err.message);
    });
    return writeChain;
}

/** Sends what is not in the database yet. For shutdown. */
export async function flushStore() {
    await remote?.flush();
}

export function getStore() {
    return data;
}

export function getGuildConfig() {
    return data.config;
}

export async function patchGuildConfig(patch) {
    data.config = {
        ...data.config,
        ...patch,
        categories: {
            ...data.config.categories,
            ...(patch.categories || {})
        },
        panelEmbed: 'panelEmbed' in patch
            ? (patch.panelEmbed ? { ...(data.config.panelEmbed || {}), ...patch.panelEmbed } : patch.panelEmbed)
            : data.config.panelEmbed,
        ticketGreeting: 'ticketGreeting' in patch
            ? (patch.ticketGreeting ? { ...(data.config.ticketGreeting || {}), ...patch.ticketGreeting } : patch.ticketGreeting)
            : data.config.ticketGreeting
    };
    await enqueueSave();
    return data.config;
}

export async function mutate(mutator) {
    // Roll back a throwing mutator so memory never diverges from disk.
    const snapshot = clone(data);
    try {
        mutator(data);
    } catch (err) {
        data = snapshot;
        throw err;
    }
    await enqueueSave();
}

export function nextTicketNumber() {
    data.ticketCounter += 1;
    return data.ticketCounter;
}

/** @deprecated Use the counter inside mutate() instead. Kept for compat. */
export function nextCaseNumber() {
    data.caseCounter += 1;
    return data.caseCounter;
}

/** Export writeChain for graceful shutdown to await pending writes. */
export function getWriteChain() {
    return writeChain;
}

export function getTicket(channelId) {
    return data.tickets[channelId] || null;
}

export function getOpenTickets() {
    return Object.values(data.tickets).filter((ticket) => !ticket.closed);
}

export function getOpenTicketsByUser(userId) {
    return getOpenTickets().filter((ticket) => ticket.userId === userId);
}

export function isBlacklisted(userId) {
    return data.blacklist.includes(String(userId));
}

export function hasSeenInvoice(id) {
    return data.seenInvoices.includes(String(id));
}
