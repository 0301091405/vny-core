const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { gzipSync, gunzipSync } = require('zlib');

const app = express();
app.disable('x-powered-by'); // don't reveal Express
app.set('trust proxy', 1);
app.use(express.json({ limit: '64kb' }));
// ============================================================
//  SECURITY LAYER 1: Global middleware — every request passes here
// ============================================================
const VERSION = '2.0';
const ADMIN_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' https://cdn.discordapp.com https://thumbnails.roblox.com https://tr.rbxcdn.com https://*.rbxcdn.com data:; connect-src 'self' https://thumbnails.roblox.com; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const LOGIN_CSP = "default-src 'none'; style-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const API_CSP = "default-src 'none'; frame-ancestors 'none'";

app.use((req, res, next) => {
    // --- path normalization & dashboard file blocking ---
    let decoded;
    try { decoded = decodeURIComponent(req.path).toLowerCase(); } catch { return res.status(400).end(); }
    // block ANY request with "dashboard" in path that isn't the exact /dashboard route
    if (decoded !== '/dashboard' && decoded.includes('dashboard')) return res.status(404).end();
    // block path traversal attempts
    if (decoded.includes('..') || decoded.includes('%2e') || decoded.includes('\\') || decoded.includes('\0')) return res.status(400).end();
    // block access to dotfiles / server modules through static middleware
    if (decoded.startsWith('/.')) return res.status(404).end();

    // --- security headers on ALL responses ---
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-XSS-Protection', '0');
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');

    // never cache admin pages / auth / api responses
    if (req.path.startsWith('/dashboard') || req.path.startsWith('/auth/') || req.path.startsWith('/api/admin')) {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
    }
    if (req.path.startsWith('/api/admin')) res.setHeader('Content-Security-Policy', API_CSP);
    next();
});
// static assets: public/.keep + app.js + app.css only (never server files)
app.use(express.static(path.join(__dirname, 'public'), {
    dotfiles: 'ignore',
    etag: true,
    index: false,
    maxAge: '5m',
    setHeaders(res) { res.setHeader('X-Content-Type-Options', 'nosniff'); }
}));

// --- config ---
const PORT = process.env.PORT || 3000;
const SERVER_URL = process.env.SERVER_URL || `http://localhost:${PORT}`;
const HEARTBEAT_TIMEOUT = 120;
const SESSION_CLEANUP = 600;

// --- discord oauth ---
const DISCORD_CLIENT_ID = process.env.DISCORD_CLIENT_ID || '';
const DISCORD_CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET || '';
const DISCORD_ADMIN_IDS = (process.env.DISCORD_ADMIN_ID || '').split(',').map(s => s.trim()).filter(Boolean);
const DISCORD_REDIRECT = `${SERVER_URL}/auth/discord/callback`;
const OAUTH_RELAY_URL = (process.env.OAUTH_RELAY_URL || '').trim();
const OAUTH_RELAY_SECRET = (process.env.OAUTH_RELAY_SECRET || '').trim();
const OAUTH_ME_RELAY_URL = (process.env.OAUTH_ME_RELAY_URL || OAUTH_RELAY_URL.replace(/\/oauth\/token\/?$/, '/oauth/me')).trim();
const adminSessions = new Map(); // token -> { discord_id, discord_name, avatar, created, last_seen, ip, ua, id }
const OAUTH_STATE_TTL = 10 * 60 * 1000; // 10 min — state is HMAC-signed, never kept in memory
const ADMIN_SESSION_TTL = 8 * 3600 * 1000; // 8 hours absolute
const MAX_ADMIN_SESSIONS = 3; // max concurrent sessions per admin

function tokenId(token) { return crypto.createHash('sha256').update(String(token)).digest('hex').slice(0, 12); }
function safeEqual(a, b) {
    const ba = Buffer.from(String(a || '')); const bb = Buffer.from(String(b || ''));
    return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

// encrypt/decrypt session tokens for db persistence
// key derived from discord client secret (in env vars, never in repo)
// new records use AES-256-GCM; legacy CBC records still decrypt for migration
let _sessKeyBuf = null;
function _sessKey() { if (!_sessKeyBuf) _sessKeyBuf = crypto.createHash('sha256').update(DISCORD_CLIENT_SECRET || 'fallback').digest(); return _sessKeyBuf; }
function encryptToken(token) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', _sessKey(), iv);
    const enc = Buffer.concat([cipher.update(String(token), 'utf8'), cipher.final()]);
    return 'gcm:' + iv.toString('hex') + ':' + cipher.getAuthTag().toString('hex') + ':' + enc.toString('hex');
}
function decryptToken(enc) {
    if (typeof enc !== 'string') throw new Error('bad token_enc');
    if (enc.startsWith('gcm:')) {
        const parts = enc.split(':');
        if (parts.length !== 4) throw new Error('bad token_enc');
        const decipher = crypto.createDecipheriv('aes-256-gcm', _sessKey(), Buffer.from(parts[1], 'hex'));
        decipher.setAuthTag(Buffer.from(parts[2], 'hex'));
        return decipher.update(parts[3], 'hex', 'utf8') + decipher.final('utf8');
    }
    const [ivHex, data] = enc.split(':');
    const decipher = crypto.createDecipheriv('aes-256-cbc', _sessKey(), Buffer.from(ivHex, 'hex'));
    return decipher.update(data, 'hex', 'utf8') + decipher.final('utf8');
}

// persist admin sessions to db so they survive restarts/deploys
function loadAdminSessions() {
    try {
        const db = loadDB();
        const now = Date.now();
        let restored = 0;
        for (const s of (db.admin_sessions || [])) {
            if (!s || now - (s.created || 0) > ADMIN_SESSION_TTL) continue; // expired
            if (s.token_enc) {
                try {
                    const token = decryptToken(s.token_enc);
                    adminSessions.set(token, {
                        discord_id: s.discord_id, discord_name: s.discord_name, avatar: s.avatar,
                        created: s.created, last_seen: s.last_seen || s.created, ip: s.ip || '', ua: s.ua || '',
                        id: tokenId(token)
                    });
                    restored++;
                } catch { /* decryption failed — key changed, skip */ }
            }
        }
        if (restored) console.log(`[auth] restored ${restored} admin session(s)`);
    } catch {}
}
function hashToken(t) { return crypto.createHash('sha256').update(t).digest('hex'); }
function saveAdminSessions() {
    try {
        const db = loadDB();
        db.admin_sessions = [];
        for (const [token, sess] of adminSessions) {
            db.admin_sessions.push({
                token_enc: encryptToken(token), token_prefix: token.slice(0, 8),
                id: sess.id || tokenId(token),
                discord_id: sess.discord_id, discord_name: sess.discord_name, avatar: sess.avatar,
                created: sess.created, last_seen: sess.last_seen || sess.created, ip: sess.ip, ua: sess.ua || ''
            });
        }
        saveDB(db);
    } catch {}
}
// rate limit: max 10 auth attempts per IP per 5 min
const authAttempts = new Map();  // ip -> { count, resetAt }
function checkAuthRate(req) {
    const ip = getClientIP(req);
    const now = Date.now();
    if (authAttempts.size > 50000) authAttempts.delete(authAttempts.keys().next().value);
    let entry = authAttempts.get(ip);
    if (!entry || now > entry.resetAt) {
        entry = { count: 0, resetAt: now + 300000 };
        authAttempts.set(ip, entry);
    }
    entry.count++;
    if (entry.count > 10) return false;
    return true;
}

// --- stateless OAuth state (survives restarts/deploys/multi-instance) ---
function oauthStateSecret() { return process.env.OAUTH_STATE_SECRET || DISCORD_CLIENT_SECRET || 'vny-oauth-state'; }
function hmacHex(secret, data) { return crypto.createHmac('sha256', secret).update(data).digest('hex'); }
function createOAuthState() {
    const ts = Date.now().toString(36);
    const nonce = crypto.randomBytes(16).toString('hex');
    return `${ts}.${nonce}.${hmacHex(oauthStateSecret(), `${ts}.${nonce}`)}`;
}
function verifyOAuthState(state) {
    if (typeof state !== 'string') return false;
    const parts = state.split('.');
    if (parts.length !== 3) return false;
    const [tsRaw, nonce, sig] = parts;
    const ts = parseInt(tsRaw, 36);
    if (!Number.isFinite(ts)) return false;
    const age = Date.now() - ts;
    if (age < -60000 || age > OAUTH_STATE_TTL) return false;
    const expected = hmacHex(oauthStateSecret(), `${tsRaw}.${nonce}`);
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// browser OAuth flow gets its own bucket and a much higher cap than script auth:
// one login is 3 requests (page, redirect, callback); 10/5min locked the admin out mid-flow
const oauthAttempts = new Map(); // ip -> { count, resetAt }
function checkOAuthRate(req) {
    const ip = getClientIP(req);
    const now = Date.now();
    if (oauthAttempts.size > 50000) oauthAttempts.delete(oauthAttempts.keys().next().value);
    let entry = oauthAttempts.get(ip);
    if (!entry || now > entry.resetAt) {
        entry = { count: 0, resetAt: now + 300000 };
        oauthAttempts.set(ip, entry);
    }
    entry.count++;
    return entry.count <= 40;
}

// Cloudflare relay for the authorization-code exchange: Render's shared egress IPs are frequently
// rate-limited by Discord's /oauth2/token (HTTP 429 with a ~20 min retry_after).
async function relayTokenExchange(code) {
    if (!OAUTH_RELAY_URL || !OAUTH_RELAY_SECRET) return null;
    try {
        const relayRes = await fetch(OAUTH_RELAY_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-relay-secret': OAUTH_RELAY_SECRET, 'User-Agent': 'vny-remnant-relay' },
            body: JSON.stringify({ code, redirect_uri: DISCORD_REDIRECT }),
        });
        let relayJson = null;
        try { relayJson = await relayRes.json(); } catch {}
        return { httpStatus: relayRes.status, json: relayJson };
    } catch (e) {
        return { httpStatus: 0, json: null, error: String(e && e.message || e).slice(0, 100) };
    }
}

async function relayProfileFetch(accessToken) {
    if (!OAUTH_ME_RELAY_URL || !OAUTH_RELAY_SECRET) return null;
    try {
        const res = await fetch(OAUTH_ME_RELAY_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-relay-secret': OAUTH_RELAY_SECRET, 'User-Agent': 'vny-remnant-relay' },
            body: JSON.stringify({ access_token: accessToken }),
        });
        let relayJson = null;
        try { relayJson = await res.json(); } catch {}
        return { httpStatus: res.status, json: relayJson };
    } catch (e) {
        return { httpStatus: 0, json: null, error: String(e && e.message || e).slice(0, 100) };
    }
}

async function fetchDiscordProfile(accessToken) {
    // direct first; fall back to the Cloudflare relay when Render's IP is rate-limited
    let directStatus = 'network';
    try {
        const userRes = await fetch('https://discord.com/api/users/@me', {
            headers: { 'Authorization': `Bearer ${accessToken}` },
        });
        directStatus = userRes.status;
        let user = null;
        try { user = await userRes.json(); } catch {}
        if (userRes.ok && user && user.id) {
            return { ok: true, via: 'direct', status: userRes.status, directStatus, user };
        }
    } catch (e) {
        directStatus = 'network';
    }
    const relay = await relayProfileFetch(accessToken);
    const relayData = relay && relay.json ? relay.json.data : null;
    if (relay && relay.httpStatus === 200 && relay.json && relay.json.ok && relayData && relayData.id) {
        return { ok: true, via: 'relay', status: relay.json.status, directStatus, user: relayData };
    }
    const relayStatus = relay && relay.json ? relay.json.status : (relay ? relay.httpStatus : null);
    return {
        ok: false,
        via: relay ? 'relay' : 'direct',
        status: relay ? (relayStatus || relay.httpStatus || 'network') : directStatus,
        directStatus,
        error: (relay && relay.json && relay.json.error) || 'profile_fetch_failed'
    };
}

async function exchangeDiscordCode(code) {
    // try direct first (fast when Discord is not rate-limiting this IP); fall back to the relay on any failure
    let directStatus = 'network';
    let directData = null;
    try {
        const direct = await fetch('https://discord.com/api/oauth2/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                client_id: DISCORD_CLIENT_ID,
                client_secret: DISCORD_CLIENT_SECRET,
                grant_type: 'authorization_code',
                code,
                redirect_uri: DISCORD_REDIRECT,
            }),
        });
        directStatus = direct.status;
        try { directData = await direct.json(); } catch {}
        if (direct.ok && directData && directData.access_token) {
            return { ok: true, via: 'direct', status: direct.status, directStatus, data: directData };
        }
    } catch (e) {
        directStatus = 'network';
    }
    const relay = await relayTokenExchange(code);
    if (relay && relay.httpStatus === 200 && relay.json && relay.json.ok && relay.json.data && relay.json.data.access_token) {
        return { ok: true, via: 'relay', status: relay.json.status, directStatus, data: relay.json.data };
    }
    const relayData = relay && relay.json ? relay.json.data : null;
    const relayStatus = relay && relay.json ? relay.json.status : (relay ? relay.httpStatus : null);
    const relayErr = relayData && relayData.error ? relayData.error : (relay && relay.json ? relay.json.error : null);
    return {
        ok: false,
        via: relay ? 'relay' : 'direct',
        status: relay ? (relayStatus || (relay.httpStatus || 'network')) : directStatus,
        directStatus,
        error: relayErr || (directData && directData.error) || 'unknown',
        data: relayData || directData
    };
}

// diagnostic: checks client_id/client_secret against Discord token endpoint without logging in.
// valid credentials + bogus code => invalid_grant; wrong secret => invalid_client; IP block => 429.
let _oauthProbeCache = { at: 0, result: null };
async function oauthCredentialProbe() {
    if (_oauthProbeCache.result && Date.now() - _oauthProbeCache.at < 60000) return _oauthProbeCache.result;
    let direct = { ok: false, error: 'oauth_env_missing' };
    let relay = null;
    if (DISCORD_CLIENT_ID && DISCORD_CLIENT_SECRET) {
        try {
            const res = await fetch('https://discord.com/api/oauth2/token', {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({
                    client_id: DISCORD_CLIENT_ID,
                    client_secret: DISCORD_CLIENT_SECRET,
                    grant_type: 'authorization_code',
                    code: 'vny_credential_probe',
                    redirect_uri: DISCORD_REDIRECT,
                }),
            });
            let data = null;
            try { data = await res.json(); } catch {}
            const errCode = (data && data.error) || ('http_' + res.status);
            direct = {
                ok: errCode === 'invalid_grant',
                error: errCode,
                status: res.status,
                desc: String((data && data.error_description) || '').slice(0, 120),
                retry_after: res.headers.get('retry-after') || res.headers.get('x-ratelimit-reset-after') || null
            };
        } catch (e) {
            direct = { ok: false, error: 'network_' + String(e && e.message || e).slice(0, 80) };
        }
        const r = await relayTokenExchange('vny_credential_probe');
        if (r) {
            const d = r.json && r.json.data;
            const errCode = (d && d.error) || (r.json && r.json.error) || ('relay_http_' + r.httpStatus);
            relay = { ok: errCode === 'invalid_grant', error: errCode, status: (r.json && r.json.status) || r.httpStatus };
        }
    }
    const result = { ok: direct.ok || Boolean(relay && relay.ok), direct, relay };
    _oauthProbeCache = { at: Date.now(), result };
    return result;
}

// --- db (json file + Supabase Storage primary, GitHub fallback) ---
const DB_PATH = path.join(__dirname, 'data', 'db.json');
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || '';
const GITHUB_REPO = '0301091405/remnant-server';
const GITHUB_DB_PATH = 'data/db.json';
const GITHUB_DB_BRANCH = 'data'; // separate branch to avoid triggering render auto-deploy
const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || '';
const SUPABASE_BUCKET = process.env.SUPABASE_BUCKET || 'remnant';
const SUPABASE_DB_OBJECT = 'db.json.gz';
const SYNC_MS = parseInt(process.env.DB_SYNC_MS || '300000', 10) || 300000;
const USE_SUPABASE_STORAGE = Boolean(SUPABASE_URL && SUPABASE_SERVICE_KEY);
let _gh_sha = null;       // tracks github file sha for updates
let _db_dirty = false;     // true when local changes need syncing
let _db_rev = 0;           // bumped on every saveDB so an in-flight sync cannot clear newer changes
let _last_sync_at = 0;     // timestamp of last successful Supabase/GitHub sync or restore
let _last_sync_error_at = 0;

let _dbCache = null;
function normalizeDb(db) {
    if (!db || typeof db !== 'object' || Array.isArray(db)) db = {};
    for (const k of ['keys', 'sessions', 'bans', 'log', 'users', 'admins', 'dumps', 'admin_sessions']) {
        if (!Array.isArray(db[k])) db[k] = [];
    }
    return db;
}
function loadDB() {
    if (_dbCache) return _dbCache;
    try {
        _dbCache = normalizeDb(JSON.parse(fs.readFileSync(DB_PATH, 'utf8')));
        return _dbCache;
    } catch {
        _dbCache = normalizeDb({});
        return _dbCache;
    }
}

function saveDB(db) {
    _dbCache = normalizeDb(db);
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    // atomic-ish write: temp file then rename so a crash mid-write cannot corrupt db.json
    const tmp = DB_PATH + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(_dbCache));
    fs.renameSync(tmp, DB_PATH);
    _db_dirty = true;
    _db_rev++;
}

// load db.json from github data branch (restores data after deploy)
async function ghLoad() {
    if (!GITHUB_TOKEN) return false;
    try {
        const res = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/contents/${GITHUB_DB_PATH}?ref=${GITHUB_DB_BRANCH}`, {
            headers: { 'Authorization': `Bearer ${GITHUB_TOKEN}`, 'Accept': 'application/vnd.github.v3+json' }
        });
        if (res.status !== 200) {
            // try main branch as fallback (migration from old setup)
            const resFallback = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/contents/${GITHUB_DB_PATH}`, {
                headers: { 'Authorization': `Bearer ${GITHUB_TOKEN}`, 'Accept': 'application/vnd.github.v3+json' }
            });
            if (resFallback.status !== 200) { console.log('[db] github: no existing db'); return false; }
            // found on main — will migrate to data branch on next save
            const fallbackData = await resFallback.json();
            const fallbackContent = Buffer.from(fallbackData.content, 'base64').toString('utf8');
            const db = normalizeDb(JSON.parse(fallbackContent));
            _gh_sha = null; // force create on data branch
            _db_dirty = true; // trigger save to data branch
            console.log('[db] migrating db from main to data branch');
            // continue with normal restore flow using this db
            const _now = Date.now();
            db.sessions = (db.sessions || []).filter(s => s.last_hb && (_now - new Date(s.last_hb).getTime()) < SESSION_CLEANUP * 1000);
            if (!db.users) db.users = [];
            _dbCache = null; // invalidate cache before disk write
            fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
            fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2));
            _dbCache = db; // populate cache with restored data
            console.log(`[db] restored from github/main (${db.keys.length} keys, ${(db.users||[]).length} users)`);
            return true;
        }
        const data = await res.json();
        const content = Buffer.from(data.content, 'base64').toString('utf8');
        const db = normalizeDb(JSON.parse(content));
        _gh_sha = data.sha;
        // restore sessions: keep recently active ones (instead of clearing all)
        const _now = Date.now();
        db.sessions = (db.sessions || []).filter(s => {
            if (!s.last_hb) return false;
            return (_now - new Date(s.last_hb).getTime()) < SESSION_CLEANUP * 1000;
        });
        console.log(`[db] restored ${db.sessions.length} active sessions`);
        // ensure users array exists (migration for older dbs)
        if (!db.users) db.users = [];
        // backfill users from auth logs — extracts ALL unique players
        if (db.users.length === 0 && db.log && db.log.length > 0) {
            const seen = new Map(); // user_id -> aggregated info
            // logs are chronological (oldest first), iterate forward
            const authLogs = db.log.filter(l => l.action === 'auth' && l.meta && l.meta.user_id);
            for (const l of authLogs) {
                const uid = l.meta.user_id;
                const player = (l.detail || '').split(' loaded ')[0] || null;
                const executor = ((l.detail || '').match(/loaded \((.+)\)/) || [])[1] || null;
                if (!seen.has(uid)) {
                    seen.set(uid, {
                        user_id: uid,
                        player,
                        hwid: l.meta.hwid || null,
                        key: l.meta.key || null,
                        executor,
                        first_seen: l.at,
                        last_seen: l.at,
                        total_loads: 1,
                        place_id: l.meta.place_id || null,
                        job_id: null
                    });
                } else {
                    const u = seen.get(uid);
                    u.player = player || u.player;
                    u.hwid = l.meta.hwid || u.hwid;
                    u.executor = executor || u.executor;
                    u.last_seen = l.at;
                    u.total_loads++;
                    u.place_id = l.meta.place_id || u.place_id;
                }
            }
            db.users = Array.from(seen.values());
            if (db.users.length > 0) console.log(`[db] backfilled ${db.users.length} users from ${authLogs.length} auth logs`);
        }
        _dbCache = null; // invalidate cache before disk write
        fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
        fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2));
        _dbCache = db; // populate cache with restored data
        // mark dirty if we backfilled users so startup sync pushes them
        if (db.users.length > 0 && !content.includes('"users"')) _db_dirty = true;
        console.log(`[db] restored from github (${db.keys.length} keys, ${db.users.length} users, ${db.log.length} logs)`);
        return true;
    } catch (e) {
        console.log('[db] github load failed:', e.message);
        return false;
    }
}

// ensure data branch exists (create from main if not)
async function ensureDataBranch() {
    try {
        const refRes = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/git/ref/heads/${GITHUB_DB_BRANCH}`, {
            headers: { 'Authorization': `Bearer ${GITHUB_TOKEN}`, 'Accept': 'application/vnd.github.v3+json' }
        });
        if (refRes.status === 200) return true;
        // get main branch sha
        const mainRes = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/git/ref/heads/main`, {
            headers: { 'Authorization': `Bearer ${GITHUB_TOKEN}`, 'Accept': 'application/vnd.github.v3+json' }
        });
        if (mainRes.status !== 200) return false;
        const mainData = await mainRes.json();
        // create data branch
        const createRes = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/git/refs`, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${GITHUB_TOKEN}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ ref: `refs/heads/${GITHUB_DB_BRANCH}`, sha: mainData.object.sha })
        });
        console.log(`[db] created '${GITHUB_DB_BRANCH}' branch: ${createRes.status}`);
        return createRes.status === 201;
    } catch (e) { console.log('[db] branch create error:', e.message); return false; }
}

// save db.json to github data branch (persist across deploys, won't trigger redeploy)
async function ghSave() {
    if (!GITHUB_TOKEN || !_db_dirty) return;
    try {
        await ensureDataBranch();
        if (!_gh_sha) {
            const head = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/contents/${GITHUB_DB_PATH}?ref=${GITHUB_DB_BRANCH}`, {
                headers: { 'Authorization': `Bearer ${GITHUB_TOKEN}`, 'Accept': 'application/vnd.github.v3+json' }
            });
            if (head.status === 200) {
                const hd = await head.json();
                _gh_sha = hd.sha;
            }
        }
        const db = loadDB();
        if (db.log.length > 600) db.log.splice(0, db.log.length - 600);
        const content = Buffer.from(JSON.stringify(db)).toString('base64');
        const body = { message: `db sync ${new Date().toISOString().slice(0,16)}`, content, branch: GITHUB_DB_BRANCH };
        if (_gh_sha) body.sha = _gh_sha;
        const res = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/contents/${GITHUB_DB_PATH}`, {
            method: 'PUT',
            headers: { 'Authorization': `Bearer ${GITHUB_TOKEN}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        if (res.status === 200 || res.status === 201) {
            const result = await res.json();
            _gh_sha = result.content.sha;
            _db_dirty = false;
            _last_sync_at = Date.now();
            _last_sync_error_at = 0;
            console.log('[db] synced to github/data');
        } else if (res.status === 409) {
            console.log('[db] sha conflict, refetching...');
            const getRes = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/contents/${GITHUB_DB_PATH}?ref=${GITHUB_DB_BRANCH}`, {
                headers: { 'Authorization': `Bearer ${GITHUB_TOKEN}`, 'Accept': 'application/vnd.github.v3+json' }
            });
            if (getRes.status === 200) {
                const d = await getRes.json();
                _gh_sha = d.sha;
                _db_dirty = true;
            }
        } else {
            _last_sync_error_at = Date.now();
            console.log('[db] github save failed:', res.status);
        }
    } catch (e) {
        _last_sync_error_at = Date.now();
        console.log('[db] github save error:', e.message);
    }
}

// Restore a loaded DB object (shared by Supabase Storage path).
function applyLoadedDb(db, sourceLabel) {
    db = normalizeDb(db);
    const _now = Date.now();
    db.sessions = (db.sessions || []).filter(s => {
        if (!s.last_hb) return false;
        return (_now - new Date(s.last_hb).getTime()) < SESSION_CLEANUP * 1000;
    });
    if (!db.users) db.users = [];
    let backfilled = false;
    if (db.users.length === 0 && db.log && db.log.length > 0) {
        const seen = new Map();
        const authLogs = db.log.filter(l => l.action === 'auth' && l.meta && l.meta.user_id);
        for (const l of authLogs) {
            const uid = l.meta.user_id;
            const player = (l.detail || '').split(' loaded ')[0] || null;
            const executor = ((l.detail || '').match(/loaded \((.+)\)/) || [])[1] || null;
            if (!seen.has(uid)) {
                seen.set(uid, {
                    user_id: uid, player, hwid: l.meta.hwid || null, key: l.meta.key || null,
                    executor, first_seen: l.at, last_seen: l.at, total_loads: 1,
                    place_id: l.meta.place_id || null, job_id: null
                });
            } else {
                const u = seen.get(uid);
                u.player = player || u.player;
                u.hwid = l.meta.hwid || u.hwid;
                u.executor = executor || u.executor;
                u.last_seen = l.at;
                u.total_loads++;
                u.place_id = l.meta.place_id || u.place_id;
            }
        }
        db.users = Array.from(seen.values());
        backfilled = db.users.length > 0;
    }
    if (Array.isArray(db.log) && db.log.length > 600) db.log = db.log.slice(-600);
    _dbCache = null;
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2));
    _dbCache = db;
    if (backfilled) _db_dirty = true;
    console.log(`[db] restored from ${sourceLabel} (${db.keys.length} keys, ${db.users.length} users, ${db.log.length} logs)`);
}

async function supabaseLoad() {
    if (!USE_SUPABASE_STORAGE) return false;
    try {
        const res = await fetch(`${SUPABASE_URL}/storage/v1/object/${SUPABASE_BUCKET}/${SUPABASE_DB_OBJECT}`, {
            headers: {
                apikey: SUPABASE_SERVICE_KEY,
                Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
                'Cache-Control': 'no-store'
            }
        });
        if (!res.ok) {
            console.log('[db] supabase restore: no object', res.status);
            return false;
        }
        const gz = Buffer.from(await res.arrayBuffer());
        const db = JSON.parse(gunzipSync(gz).toString('utf8'));
        applyLoadedDb(db, 'supabase');
        _last_sync_at = Date.now();
        _last_sync_error_at = 0;
        console.log(`[db] supabase object ${gz.length} bytes gz`);
        return true;
    } catch (e) {
        console.log('[db] supabase restore failed:', e.message);
        return false;
    }
}

// Primary sync: gzipped JSON into Supabase Storage. Falls back to GitHub if Supabase fails.
async function supabaseSave() {
    if (!USE_SUPABASE_STORAGE || !_db_dirty) return;
    const rev = _db_rev;
    try {
        const db = loadDB();
        if (Array.isArray(db.log) && db.log.length > 600) db.log = db.log.slice(-600);
        const gz = gzipSync(Buffer.from(JSON.stringify(db)), { level: 9 });
        const res = await fetch(`${SUPABASE_URL}/storage/v1/object/${SUPABASE_BUCKET}/${SUPABASE_DB_OBJECT}`, {
            method: 'POST',
            headers: {
                apikey: SUPABASE_SERVICE_KEY,
                Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
                'Content-Type': 'application/octet-stream',
                'x-upsert': 'true',
                'Cache-Control': 'no-store'
            },
            body: gz
        });
        if (!res.ok) {
            const text = await res.text().catch(() => '');
            throw new Error(`supabase ${res.status} ${text.slice(0, 160)}`);
        }
        _last_sync_at = Date.now();
        _last_sync_error_at = 0;
        if (_db_rev === rev) _db_dirty = false;
        console.log(`[db] synced to supabase (${gz.length} bytes gz)`);
    } catch (e) {
        _last_sync_error_at = Date.now();
        console.log('[db] supabase save failed:', e.message, '- falling back to github');
        await ghSave();
    }
}

const syncDb = USE_SUPABASE_STORAGE ? supabaseSave : ghSave;

function genKey() {
    const seg = () => crypto.randomBytes(2).toString('hex').toUpperCase();
    return `VNY-${seg()}-${seg()}-${seg()}-${seg()}`;
}

function genToken() {
    return crypto.randomBytes(32).toString('hex');
}

// --- validation / shared helpers for API + script endpoints ---
function cleanStr(v, max = 200) {
    if (typeof v !== 'string') return '';
    return v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max);
}
function asInt(v, def = 0, min = -Infinity, max = Infinity) {
    const n = Number(v);
    if (!Number.isFinite(n)) return def;
    return Math.min(max, Math.max(min, Math.trunc(n)));
}
function jsonBody(req) {
    const b = req.body;
    return b && typeof b === 'object' && !Array.isArray(b) ? b : {};
}
// explicit `shared` flag wins; legacy note keywords keep working
function isSharedKey(entry) {
    if (!entry) return false;
    if (entry.shared === true) return true;
    if (entry.shared === false) return false;
    return /shared|public|owner/i.test(String(entry.note || ''));
}
function isKeyExpired(entry, now = Date.now()) {
    return Boolean(entry && entry.expires_at && new Date(entry.expires_at).getTime() < now);
}
function isDevKey(entry) {
    return Boolean(entry && /\bdev\b/i.test(String(entry.note || '')));
}
function adminName(req) {
    return (req.adminUser && req.adminUser.discord_name) || 'admin';
}
function audit(req, db, action, detail, meta) {
    addLog(db, action, detail, Object.assign({}, meta || {}, {
        admin: adminName(req),
        admin_id: (req.adminUser && req.adminUser.discord_id) || '',
        admin_ip: getClientIP(req)
    }));
}

// strip control chars and cap length — escaping happens in the UI layer, never store HTML entities
function sanitize(s, max = 400) {
    if (typeof s !== 'string') return s;
    return s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max);
}
// reject prototype-polluting keys when copying user-supplied objects
const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
function safeKeys(obj) {
    return obj && typeof obj === 'object' ? Object.keys(obj).filter(k => !BLOCKED_KEYS.has(k)) : [];
}
function addLog(db, action, detail, meta) {
    const entry = { action: sanitize(action, 80), detail: sanitize(detail, 500), at: new Date().toISOString() };
    if (meta && typeof meta === 'object') {
        const cleanMeta = {};
        for (const k of safeKeys(meta)) {
            const v = meta[k];
            cleanMeta[k] = typeof v === 'string' ? sanitize(v, 300) : (typeof v === 'number' || typeof v === 'boolean' ? v : null);
        }
        entry.meta = cleanMeta;
    }
    db.log.push(entry);
    if (db.log.length > 600) db.log.splice(0, db.log.length - 600);
}

// --- cookie helpers ---
function parseCookies(req) {
    const str = req.headers.cookie || '';
    const obj = {};
    str.split(';').forEach(c => {
        const [k, ...v] = c.trim().split('=');
        if (!k) return;
        const name = k.trim();
        if (BLOCKED_KEYS.has(name)) return;
        try { obj[name] = decodeURIComponent(v.join('=')); } catch { obj[name] = v.join('='); }
    });
    return obj;
}

// --- admin auth middleware (discord session only) ---
function normalizeIp(ip) { return String(ip || '').replace(/^::ffff:/, '').trim(); }
function getClientIP(req) {
    // trust the right-most hop (set by the edge proxy); client-supplied left entries are spoofable
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
        const parts = xff.split(',').map(s => s.trim()).filter(Boolean);
        if (parts.length) return normalizeIp(parts[parts.length - 1]);
    }
    return normalizeIp((req.socket && req.socket.remoteAddress) || req.ip || '');
}
function serverHost() {
    try { return new URL(SERVER_URL).host; } catch { return ''; }
}
function checkSameOrigin(req) {
    const origin = req.headers['origin'];
    if (!origin) return true; // non-browser or same-origin GET; CSRF header still required for writes
    try {
        const o = new URL(origin);
        const expected = serverHost();
        const forwardedHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
        return (expected && o.host === expected) || (forwardedHost && o.host === forwardedHost);
    } catch { return false; }
}
// subnet comparison — allows cloudflare/render proxy IP rotation within same network
function sameNetwork(ip1, ip2) {
    if (!ip1 || !ip2) return ip1 === ip2;
    // ipv4: compare /16 (first 2 octets)
    const a = ip1.split('.'), b = ip2.split('.');
    if (a.length === 4 && b.length === 4) return a[0] === b[0] && a[1] === b[1];
    // ipv6: compare /48 (first 3 groups)
    return ip1.split(':').slice(0, 3).join(':') === ip2.split(':').slice(0, 3).join(':');
}
function adminAuth(req, res, next) {
    const cookies = parseCookies(req);
    const sessToken = cookies.vny_session;
    if (sessToken && typeof sessToken === 'string' && adminSessions.has(sessToken)) {
        const sess = adminSessions.get(sessToken);
        const ip = getClientIP(req);
        // check absolute TTL (8 hours)
        if (!sess.created || Date.now() - sess.created > ADMIN_SESSION_TTL) {
            adminSessions.delete(sessToken);
            saveAdminSessions();
            // fall through to "no valid session" below
        } else {
            // IP audit — log network changes but don't kill session (proxies rotate egress IPs)
            if (sess.ip && ip && sess.ip !== ip && !sameNetwork(sess.ip, ip)) {
                console.log(`[auth] IP network change: ${sess.ip} -> ${ip} (${sess.discord_name})`);
            }
            if (ip) sess.ip = ip;
            sess.last_seen = Date.now();
            // CSRF: custom header + same-origin check on every state-changing request
            const isWrite = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);
            if (isWrite) {
                if (!checkSameOrigin(req)) {
                    console.log(`[auth] cross-origin write blocked on ${req.path} from ${ip}`);
                    return res.status(403).json({ error: 'origin' });
                }
                const csrfHeader = req.headers['x-csrf-token'];
                if (!csrfHeader || !safeEqual(hashToken(sessToken), String(csrfHeader))) {
                    console.log(`[auth] CSRF check failed on ${req.path} from ${ip}`);
                    return res.status(403).json({ error: 'csrf' });
                }
            }
            req.adminUser = sess;
            req.adminToken = sessToken;
            return next();
        }
    }
    // no valid session
    // API paths: uniform 404 — attacker cannot distinguish real endpoints from fake ones
    if (req.path.startsWith('/api/')) return res.status(404).end();
    // page paths (/dashboard): redirect to login
    return res.redirect('/auth/login');
}

// --- discord oauth routes ---
function loginErrorText(req) {
    const code = String(req.query.err || '');
    const detail = String(req.query.detail || '').replace(/[^a-zA-Z0-9_ .-]/g, '').slice(0, 60);
    if (code === 'state') return 'login expired or state was invalid — try again.';
    if (code === 'token') return `Discord rejected the token exchange${detail ? ' (' + detail + ')' : ''}.`;
    if (code === 'user') return 'could not read your Discord profile — try again.';
    if (code === 'discord') return `Discord returned an error${detail ? ': ' + detail : ''}.`;
    if (code === 'cfg') return 'Discord OAuth is not configured on this server.';
    if (code === 'rate') return 'too many attempts — wait a minute and try again.';
    return '';
}

app.get('/auth/login', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', LOGIN_CSP);
    if (DISCORD_CLIENT_ID) {
        const errText = loginErrorText(req);
        const errHtml = errText ? `<div class="err">${errText.replace(/[<>&"]/g, c => ({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;'}[c]))}</div>` : '';
        res.send(`<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>login</title>
<link rel="stylesheet" href="/app.css"></head><body class="login-body">
<div class="login-card">
<div class="login-sub">authentication required</div>
${errHtml}
<a class="login-btn" href="/auth/discord"><svg viewBox="0 0 24 24" fill="currentColor" width="20" height="20"><path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03z"/></svg>continue</a>
</div></body></html>`);
    } else {
        res.status(404).end();
    }
});

app.get('/auth/discord', (req, res) => {
    if (!DISCORD_CLIENT_ID) return res.redirect('/auth/login?err=cfg');
    if (!checkOAuthRate(req)) return res.status(429).send('too many attempts — try later');
    // signed stateless CSRF state: valid across restarts and multiple instances
    const state = createOAuthState();
    const params = new URLSearchParams({
        client_id: DISCORD_CLIENT_ID,
        redirect_uri: DISCORD_REDIRECT,
        response_type: 'code',
        scope: 'identify',
        state,
    });
    res.setHeader('Cache-Control', 'no-store');
    res.redirect(`https://discord.com/api/oauth2/authorize?${params}`);
});

app.get('/auth/discord/callback', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!checkOAuthRate(req)) return res.status(429).send('too many attempts — wait a minute and try again');
    const { code, state, error, error_description: errorDescription } = req.query;
    if (error) {
        console.log(`[auth] discord authorize error: ${error} ${errorDescription || ''}`);
        return res.redirect('/auth/login?err=discord&detail=' + encodeURIComponent(String(error).slice(0, 40)));
    }
    if (!code || !state) {
        console.log('[auth] callback missing code or state');
        return res.redirect('/auth/login?err=state');
    }
    // validate signed CSRF state (stateless — survives restarts/deploys)
    if (!verifyOAuthState(String(state))) {
        console.log('[auth] invalid or expired oauth state');
        return res.redirect('/auth/login?err=state');
    }
    if (!DISCORD_CLIENT_ID || !DISCORD_CLIENT_SECRET) {
        console.log(`[auth] oauth env missing: client_id=${Boolean(DISCORD_CLIENT_ID)} client_secret=${Boolean(DISCORD_CLIENT_SECRET)}`);
        return res.redirect('/auth/login?err=cfg');
    }
    try {
        // exchange code for token (direct first, Cloudflare relay fallback when Render's IP is rate-limited)
        const exchange = await exchangeDiscordCode(String(code));
        if (!exchange.ok) {
            const errCode = (exchange.data && (exchange.data.error || exchange.data.message)) || exchange.error || ('http_' + exchange.status);
            const desc = (exchange.data && exchange.data.error_description) || '';
            console.log(`[auth] token exchange failed: via=${exchange.via} status=${exchange.status} direct_status=${exchange.directStatus} error=${errCode} desc=${desc}`);
            return res.redirect('/auth/login?err=token&detail=' + encodeURIComponent(String(errCode).slice(0, 40)));
        }
        const tokenData = exchange.data;
        console.log(`[auth] token exchange ok: via=${exchange.via} direct_status=${exchange.directStatus}`);

        // get user info (direct first, Cloudflare relay fallback when Render's IP is rate-limited)
        const profile = await fetchDiscordProfile(tokenData.access_token);
        if (!profile.ok) {
            console.log(`[auth] profile fetch failed: via=${profile.via} status=${profile.status} direct_status=${profile.directStatus}`);
            return res.redirect('/auth/login?err=user&detail=http_' + encodeURIComponent(String(profile.status)));
        }
        const user = profile.user;
        console.log(`[auth] profile fetch ok: via=${profile.via} direct_status=${profile.directStatus} user=${user.username}`);

        // check if authorized (env allowlist + runtime admin list stored in db)
        const db = loadDB();
        const dbAdmins = Array.isArray(db.admins) ? db.admins : [];
        if (!DISCORD_ADMIN_IDS.includes(user.id) && !dbAdmins.includes(String(user.id))) {
            console.log(`[auth] REJECTED: ${user.username} (${user.id}) — not in admin list`);
            addLog(db, 'security_alert', `unauthorized discord login attempt`, { discord_id: user.id, discord_name: user.username, ip: getClientIP(req) });
            saveDB(db);
            // clear any existing session cookie on denial
            res.setHeader('Set-Cookie', `vny_session=; HttpOnly; Path=/; Max-Age=0${SERVER_URL.startsWith('https') ? '; Secure' : ''}; SameSite=Lax`);
            return res.status(403).send(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>denied</title>
<style>body{background:#0a0a0a;color:#ef4444;font-family:monospace;display:flex;align-items:center;justify-content:center;min-height:100vh;font-size:14px;text-align:center;line-height:1.8}</style></head>
<body>access denied<br><span style="color:#777">account ${String(user.username || '').replace(/[<>&"]/g, '')} (${String(user.id).replace(/[^0-9]/g, '')}) is not on the admin list</span></body></html>`);
        }

        // enforce max concurrent sessions per admin (revoke oldest)
        const existingSessions = [];
        for (const [tok, s] of adminSessions) {
            if (s.discord_id === user.id) existingSessions.push({ tok, created: s.created });
        }
        existingSessions.sort((a, b) => a.created - b.created);
        while (existingSessions.length >= MAX_ADMIN_SESSIONS) {
            const oldest = existingSessions.shift();
            adminSessions.delete(oldest.tok);
        }

        // create session
        const sessToken = crypto.randomBytes(48).toString('hex');
        const clientIP = getClientIP(req);
        const nowMs = Date.now();
        adminSessions.set(sessToken, {
            discord_id: user.id,
            discord_name: user.username,
            avatar: user.avatar ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png` : null,
            created: nowMs,
            last_seen: nowMs,
            ip: clientIP,
            ua: (req.headers['user-agent'] || '').slice(0, 160),
            id: tokenId(sessToken),
        });

        addLog(db, 'admin_login', `discord: ${user.username} (${user.id})`, { ip: clientIP });
        saveDB(db);
        saveAdminSessions(); // persist session across restarts

        console.log(`[auth] discord login: ${user.username}`);
        // SameSite=Lax (not Strict) — Strict breaks OAuth redirect flow because
        // the redirect from discord.com is cross-site, and Strict won't send the cookie.
        // Lax is safe: only sends on top-level GET (no POST), and all mutations require CSRF token.
        res.setHeader('Set-Cookie', `vny_session=${sessToken}; HttpOnly; Path=/; Max-Age=${8*3600}; SameSite=Lax${SERVER_URL.startsWith('https') ? '; Secure' : ''}`);
        res.redirect('/dashboard');
    } catch (e) {
        console.log('[auth] discord callback error:', e.message);
        return res.redirect('/auth/login?err=token&detail=network');
    }
});

app.get('/auth/logout', (req, res) => {
    // block cross-site forced logout (link on another site), same-origin/navigation only
    const site = String(req.headers['sec-fetch-site'] || '');
    if (site && site !== 'same-origin' && site !== 'none') return res.redirect('/dashboard');
    const cookies = parseCookies(req);
    const tok = cookies.vny_session;
    if (tok && adminSessions.has(tok)) {
        const sess = adminSessions.get(tok);
        adminSessions.delete(tok);
        saveAdminSessions();
        const db = loadDB();
        addLog(db, 'admin_logout', `discord: ${sess.discord_name} (${sess.discord_id})`, { ip: getClientIP(req) });
        saveDB(db);
    }
    res.setHeader('Set-Cookie', `vny_session=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax${SERVER_URL.startsWith('https') ? '; Secure' : ''}`);
    res.redirect('/auth/login');
});

// ============================================================
//  PROTECTION ENGINE v2
//  - VM key derivation (custom bytecode interpreter)
//  - RC4 stream cipher (session-unique keys)
//  - encrypted string table (4-byte rotating XOR)
//  - rotating-hash integrity verification
//  - anti-hook / anti-debug / anti-spy / anti-dump
//  - watermarking (key hash embedded for leak tracing)
//  - all variable names randomized per delivery
// ============================================================

function rc4(key, data) {
    const S = new Uint8Array(256);
    for (let i = 0; i < 256; i++) S[i] = i;
    let j = 0;
    for (let i = 0; i < 256; i++) {
        j = (j + S[i] + key.charCodeAt(i % key.length)) & 255;
        [S[i], S[j]] = [S[j], S[i]];
    }
    const out = Buffer.alloc(data.length);
    let x = 0, y = 0;
    for (let i = 0; i < data.length; i++) {
        x = (x + 1) & 255;
        y = (y + S[x]) & 255;
        [S[x], S[y]] = [S[y], S[x]];
        out[i] = data[i] ^ S[(S[x] + S[y]) & 255];
    }
    return out;
}

function integrityTag(data, keyBytes) {
    let h = 0x12345678;
    const len = Math.min(data.length, 8192);
    const kl = keyBytes.length;
    for (let i = 0; i < len; i++) {
        h = (((h << 7) | (h >>> 25)) ^ data[i] ^ keyBytes[i % kl]) >>> 0;
    }
    return h;
}

function encStr(str, keyBytes) {
    const buf = Buffer.from(str, 'utf8');
    let out = '';
    for (let i = 0; i < buf.length; i++) {
        out += '\\x' + (buf[i] ^ keyBytes[i % keyBytes.length]).toString(16).padStart(2, '0');
    }
    return out;
}

function genVMProgram(targetBytes) {
    const prog = [];
    for (let i = 0; i < targetBytes.length; i++) {
        const t = targetBytes[i];
        const s = Math.floor(Math.random() * 4);
        if (s === 0) {
            const a = Math.floor(Math.random() * 256);
            prog.push(1,0,a,0, 1,1,t^a,0, 3,2,0,1, 8,i,2,0);
        } else if (s === 1) {
            const a = Math.floor(Math.random() * 256);
            prog.push(1,0,a,0, 1,1,(t-a+256)&255,0, 2,2,0,1, 8,i,2,0);
        } else if (s === 2) {
            const a = Math.floor(Math.random() * 256);
            const b = Math.floor(Math.random() * 256);
            prog.push(1,0,a,0, 1,1,b,0, 3,2,0,1, 1,3,t^a^b,0, 3,4,2,3, 8,i,4,0);
        } else {
            const a = Math.floor(Math.random() * 256);
            const d = Math.floor(Math.random() * 256);
            prog.push(1,0,a,0, 1,1,t^a,0, 1,5,d,0, 5,6,0,5, 0,0,0,0, 3,2,0,1, 8,i,2,0);
        }
        if (Math.random() > 0.4) {
            const dop = [0,1,3][Math.floor(Math.random()*3)];
            prog.push(dop, Math.floor(Math.random()*8), Math.floor(Math.random()*256), Math.floor(Math.random()*8));
        }
    }
    prog.push(9,0,0,0);
    return prog;
}

function wrapProtection(script, token, userKey) {
    const rc4KeyStr = crypto.createHash('sha256').update(token+':rc4').digest('hex').slice(0,32);
    const hmacKeyStr = crypto.createHash('sha256').update(token+':hmac').digest('hex').slice(0,16);
    const rc4KeyBytes = Array.from(Buffer.from(rc4KeyStr, 'ascii'));
    const hmacKeyBytes = Array.from(Buffer.from(hmacKeyStr, 'ascii'));

    const plainBuf = Buffer.from(script, 'utf8');
    const encBuf = rc4(rc4KeyStr, plainBuf);
    const encB64 = encBuf.toString('base64');

    const tagVal = integrityTag(plainBuf, hmacKeyBytes);
    const tagBytes = [(tagVal>>>24)&0xFF,(tagVal>>>16)&0xFF,(tagVal>>>8)&0xFF,tagVal&0xFF];

    const allTarget = [...rc4KeyBytes, ...hmacKeyBytes, ...tagBytes];
    const vmProg = genVMProgram(allTarget);
    const vmXK = Array.from(crypto.randomBytes(4));
    const vmProgEnc = vmProg.map((n, i) => n ^ vmXK[i % 4]);

    const chunks = [];
    let pos = 0;
    while (pos < encB64.length) {
        const sz = 200 + Math.floor(Math.random() * 300);
        chunks.push(encB64.slice(pos, pos + sz));
        pos += sz;
    }

    const rng = () => '_' + crypto.randomBytes(4).toString('hex');
    const v = {};
    ['die','env','ls','pc','tp','ts','tb','st','mt','bi',
     'vm','vpk','vpe','vpd','drv','rc4k','hmk','etag',
     'rc4fn','b64fn','stk','ste','sdf',
     'ch','asm','pay','res','fn','wd','chk'].forEach(n => v[n] = rng());

    const strKey = Array.from(crypto.randomBytes(4));
    const strings = [
        'builtin','function:','0x','BaseScript','Source',
        'spy','remotespy','simplespy','dex','explorer',
        'hydroxide','infinite yield','CoreGui','Players',
        'function','userdata',
        'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/',
        '==','=','[A-Za-z0-9+/]'
    ];
    const encStrings = strings.map(s => '"' + encStr(s, strKey) + '"');

    const wm = crypto.createHash('md5').update(userKey).digest('hex').slice(0,16);
    const wmVars = wm.match(/.{4}/g).map((h,i) => `local _w${i}=0x${h}`).join(';');

    const chunkTable = chunks.map(c => `"${c}"`).join(',');

    return `do
${wmVars}
local ${v.die}=function()end
local ${v.wd}=nil
local ${v.chk},_werr=pcall(function()

local ${v.ls}=loadstring
local ${v.pc}=pcall
local ${v.tp}=type
local ${v.ts}=tostring
local ${v.tb}=table
local ${v.st}=string
local ${v.mt}=math
local ${v.bi}=bit32

local ${v.stk}={${strKey.join(',')}}
local ${v.ste}={${encStrings.join(',')}}
local function ${v.sdf}(_i)
local _s=${v.ste}[_i]
local _r={}
for _j=1,#_s do _r[_j]=${v.st}.char(${v.bi}.bxor(${v.st}.byte(_s,_j),${v.stk}[((_j-1)%4)+1]))end
return ${v.tb}.concat(_r)
end

${v.pc}(function()if debug then if debug.getinfo then ${v.pc}(debug.getinfo,${v.die})end;if debug.getupvalue then ${v.pc}(function()debug.getupvalue(${v.die},1)end)end end end)
${v.pc}(function()if script and script:IsA(${v.sdf}(4))then ${v.pc}(function()script[${v.sdf}(5)]=""end)${v.pc}(function()script:Destroy()end)end end)
${v.pc}(function()if getscriptbytecode then getscriptbytecode=nil end;if decompile then decompile=nil end end)

local function ${v.vm}(_p)
local _r={[0]=0,0,0,0,0,0,0,0}
local _o={}
local _ip=1
while _ip<=#_p do
local _op,_a,_b,_c=_p[_ip],_p[_ip+1],_p[_ip+2],_p[_ip+3]
if _op==0 then
elseif _op==1 then _r[_a]=_b
elseif _op==2 then _r[_a]=((_r[_b]or 0)+(_r[_c]or 0))%256
elseif _op==3 then _r[_a]=${v.bi}.bxor(_r[_b]or 0,_r[_c]or 0)
elseif _op==4 then _r[_a]=${v.bi}.band(_r[_b]or 0,_r[_c]or 0)
elseif _op==5 then _r[_a]=${v.bi}.bor(_r[_b]or 0,_r[_c]or 0)
elseif _op==6 then _r[_a]=${v.bi}.lshift(_r[_b]or 0,(_r[_c]or 0)%32)%256
elseif _op==7 then _r[_a]=${v.bi}.rshift(_r[_b]or 0,(_r[_c]or 0)%32)
elseif _op==8 then _o[_a+1]=_r[_b]or 0
elseif _op==9 then break
end
_ip=_ip+4
end
return _o
end

local ${v.vpk}={${vmXK.join(',')}}
local ${v.vpe}={${vmProgEnc.join(',')}}
local ${v.vpd}={}
for _i=1,#${v.vpe} do ${v.vpd}[_i]=${v.bi}.bxor(${v.vpe}[_i],${v.vpk}[((_i-1)%4)+1])end
${v.vpe}=nil;${v.vpk}=nil

local ${v.drv}=${v.vm}(${v.vpd})
${v.vpd}=nil

local ${v.rc4k}={}
for _i=1,32 do ${v.rc4k}[_i]=${v.drv}[_i]end
local ${v.hmk}={}
for _i=1,16 do ${v.hmk}[_i]=${v.drv}[32+_i]end
local ${v.etag}=(${v.drv}[49]or 0)*16777216+(${v.drv}[50]or 0)*65536+(${v.drv}[51]or 0)*256+(${v.drv}[52]or 0)
${v.drv}=nil

local function ${v.rc4fn}(_kb,_d)
local _S={}
for i=0,255 do _S[i]=i end
local _j,_kl=0,#_kb
for i=0,255 do
_j=(_j+_S[i]+_kb[(i%_kl)+1])%256
_S[i],_S[_j]=_S[_j],_S[i]
end
local _o,_x,_y={},0,0
for i=1,#_d do
_x=(_x+1)%256
_y=(_y+_S[_x])%256
_S[_x],_S[_y]=_S[_y],_S[_x]
_o[i]=${v.st}.char(${v.bi}.bxor(${v.st}.byte(_d,i),_S[(_S[_x]+_S[_y])%256]))
end
return ${v.tb}.concat(_o)
end

local function ${v.b64fn}(_d)
local _l={}
local _a=${v.sdf}(17)
for i=0,63 do _l[${v.st}.sub(_a,i+1,i+1)]=i end
local _r,_n={},0
for c in ${v.st}.gmatch(_d,${v.sdf}(20))do _n=_n+1;_r[_n]=_l[c]end
local _o,_m={},0
local _fg=${v.mt}.floor(_n/4)
for i=1,_fg*4,4 do
local a,b,c,e=_r[i],_r[i+1],_r[i+2],_r[i+3]
local w=a*262144+b*4096+c*64+e
_m=_m+1;_o[_m]=${v.st}.char(${v.mt}.floor(w/65536)%256)
_m=_m+1;_o[_m]=${v.st}.char(${v.mt}.floor(w/256)%256)
_m=_m+1;_o[_m]=${v.st}.char(w%256)
end
local _rm=_n%4
if _rm==2 then
local w=_r[_n-1]*262144+_r[_n]*4096
_m=_m+1;_o[_m]=${v.st}.char(${v.mt}.floor(w/65536)%256)
elseif _rm==3 then
local w=_r[_n-2]*262144+_r[_n-1]*4096+_r[_n]*64
_m=_m+1;_o[_m]=${v.st}.char(${v.mt}.floor(w/65536)%256)
_m=_m+1;_o[_m]=${v.st}.char(${v.mt}.floor(w/256)%256)
end
return ${v.tb}.concat(_o)
end

local ${v.ch}={${chunkTable}}
local ${v.asm}=${v.tb}.concat(${v.ch})
${v.ch}=nil
local ${v.pay}=${v.b64fn}(${v.asm})
${v.asm}=nil
local ${v.res}=${v.rc4fn}(${v.rc4k},${v.pay})
${v.pay}=nil;${v.rc4k}=nil

do
local _h=0x12345678
local _kl=#${v.hmk}
for i=1,${v.mt}.min(#${v.res},8192)do
local _rot=${v.bi}.bor(${v.bi}.lshift(_h,7),${v.bi}.rshift(_h,25))
_h=${v.bi}.bxor(${v.bi}.bxor(_rot,${v.st}.byte(${v.res},i)),${v.hmk}[((i-1)%_kl)+1])
end
if _h~=${v.etag} then
${v.die}()
return "integrity h="..tostring(_h).." e="..tostring(${v.etag}).." n="..#${v.res}.." head="..${v.st}.gsub(${v.st}.sub(${v.res},1,12),"[^%w%p ]","?")
end
end
${v.hmk}=nil

local ${v.fn},_lerr=${v.ls}(${v.res})
if not ${v.fn} then
local _hd=${v.st}.gsub(${v.st}.sub(${v.res},1,12),"[^%w%p ]","?")
${v.res}=nil
${v.die}()
return "compile:"..tostring(_lerr).." head=".._hd
end
${v.res}=nil
${v.wd}=${v.fn}

end)
if not ${v.chk} then return "env:"..tostring(_werr) end
if type(_werr)=="string" then return _werr end
if not ${v.wd} then return "load_failed" end
local _rok,_rerr=pcall(${v.wd})
if not _rok then return "run:"..tostring(_rerr) end
return nil

end`;
}

// ============================================================
//  SCRIPT DELIVERY
// ============================================================

// GET /l — bootstrap with key UI (xor-encoded URL, auth-only)
// NOTE: /l is fetched on every script execution, so it must NOT burn the
// 10-attempts/5min auth budget — a dedicated, wider loader limit guards spam.
const loaderHits = new Map(); // ip -> { count, resetAt }
const loaderLogged = new Map(); // ip -> last log ms — keeps log spam + disk writes bounded
app.get('/l', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const ip = getClientIP(req);
    const _now = Date.now();
    let _lh = loaderHits.get(ip);
    if (!_lh || _now > _lh.resetAt) { _lh = { count: 0, resetAt: _now + 300000 }; loaderHits.set(ip, _lh); }
    _lh.count++;
    if (_lh.count > 120) return res.status(429).send('-- rate limited');
    const ua = String(req.headers['user-agent'] || '').slice(0, 120);
    // log loader hits at most once per 10 min per IP (skip self-ping and uptime monitors)
    if (!ua.includes('UptimeRobot') && !ua.includes('node') && _now - (loaderLogged.get(ip) || 0) > 600000) {
        loaderLogged.set(ip, _now);
        if (loaderLogged.size > 5000) { // bound map
            const cut = _now - 3600000;
            for (const [k, v] of loaderLogged) if (v < cut) loaderLogged.delete(k);
        }
        const db = loadDB();
        addLog(db, 'loader_hit', `${ip}`, { ua: ua.slice(0, 80) });
        saveDB(db);
    }
    const xKey = 'vny';
    const urlBytes = Array.from(Buffer.from(SERVER_URL)).map((b, i) =>
        b ^ xKey.charCodeAt(i % xKey.length)
    );
    const xorHex = urlBytes.map(b => '\\x' + b.toString(16).padStart(2, '0')).join('');

    const devMode = req.query.dev === '1';
    const loader = `
local _DEV=${devMode ? 'true' : 'false'}
local function _x(s,k) local r={} for i=1,#s do r[i]=string.char(bit32.bxor(string.byte(s,i),string.byte(k,(i-1)%#k+1))) end return table.concat(r) end
local _U=_x("${xorHex}","${xKey}")
local _R=request or http_request or (syn and syn.request) or fluxus_request or (http and http.request)
if not _R then return end
local _S=game:GetService("HttpService")
local _P=game:GetService("Players").LocalPlayer
local TS=game:GetService("TweenService")
local UIS=game:GetService("UserInputService")
local _H="none"
pcall(function() _H=gethwid() end)
if _H=="none" then pcall(function() _H=get_hwid() end) end
if _H=="none" then pcall(function() _H=tostring(_P.UserId).."-"..tostring(game.PlaceId) end) end
local _E="?"
pcall(function() _E=select(1,identifyexecutor()) end)
if _E=="?" then pcall(function() _E=getexecutorname() end) end

local _gp
pcall(function() _gp=gethui() end)
if not _gp then pcall(function() _gp=game:GetService("CoreGui") end) end
if not _gp then _gp=_P:WaitForChild("PlayerGui") end

local _isMobile=UIS.TouchEnabled and not UIS.KeyboardEnabled
local _dev=_isMobile and "mobile" or "pc"
local _loadT=tick()

-- saved key: auto-load if valid, skip UI entirely
local _KP="vny/key.txt"
local _SK=""
pcall(function()
    if isfile and isfile(_KP) then _SK=readfile(_KP):match("^%s*(.-)%s*$") or "" end
end)
if _SK~="" then
    local _loaded=false
    pcall(function()
        local r=_R({Url=_U.."/a",Method="POST",Headers={["Content-Type"]="application/json"},Body=_S:JSONEncode({k=_SK,h=_H,p=_P.Name,u=_P.UserId,e=_E,pi=game.PlaceId,j=game.JobId,d=_dev,dev=_DEV and "1" or nil})})
        if r.StatusCode==200 then
            local d=_S:JSONDecode(r.Body)
            local _e=loadstring(d.sc)()
            if type(_e)=="string" and _e~="" then error(_e,0) end
            local _T=d.t
            task.spawn(function() while task.wait(30) do pcall(function() local q=_R({Url=_U.."/h",Method="POST",Headers={["Content-Type"]="application/json"},Body=_S:JSONEncode({t=_T,k=_SK,h=_H,p=_P.Name,u=_P.UserId,pi=game.PlaceId,j=game.JobId,d=_dev,up=math.floor(tick()-_loadT)})}) if q and q.StatusCode==403 then _P:Kick("") end end) end end)
            _loaded=true
        else
            pcall(function() delfile(_KP) end)
        end
    end)
    if _loaded then return end
end

-- theme
local T={window=Color3.fromRGB(15,15,15),top=Color3.fromRGB(30,30,30),rim=Color3.fromRGB(55,55,55),edge=Color3.fromRGB(44,44,44),well=Color3.fromRGB(23,23,23),text=Color3.fromRGB(255,255,255),sec=Color3.fromRGB(140,140,140),neg=Color3.fromRGB(229,72,77),ok=Color3.fromRGB(76,195,138)}
local ti=TweenInfo.new
local function tw(obj,dur,props,d)
    local t=TS:Create(obj,ti(dur,Enum.EasingStyle.Quad,Enum.EasingDirection.Out,0,false,d or 0),props)
    t:Play() return t
end

local sg=Instance.new("ScreenGui")
sg.Name="V"..math.random(1000,9999)
sg.ResetOnSpawn=false
sg.DisplayOrder=99999
sg.ZIndexBehavior=Enum.ZIndexBehavior.Sibling
sg.Parent=_gp

local function _startHB(tok,hbKey)
    task.spawn(function() while task.wait(30) do pcall(function() local q=_R({Url=_U.."/h",Method="POST",Headers={["Content-Type"]="application/json"},Body=_S:JSONEncode({t=tok,k=hbKey,h=_H,p=_P.Name,u=_P.UserId,pi=game.PlaceId,j=game.JobId,d=_dev,up=math.floor(tick()-_loadT)})}) if q and q.StatusCode==403 then _P:Kick("") end end) end end)
end

if _isMobile then
-- ================================================================
--  MOBILE UI
-- ================================================================

local overlay=Instance.new("Frame")
overlay.Size=UDim2.new(1,0,1,0)
overlay.BackgroundColor3=Color3.new(0,0,0)
overlay.BackgroundTransparency=0.4
overlay.BorderSizePixel=0
overlay.Parent=sg

local card=Instance.new("Frame")
card.Size=UDim2.new(0.82,0,0,260)
card.AnchorPoint=Vector2.new(0.5,0.5)
card.Position=UDim2.new(0.5,0,0.45,0)
card.BackgroundColor3=T.window
card.BackgroundTransparency=1
card.BorderSizePixel=0
card.Parent=sg
Instance.new("UICorner",card).CornerRadius=UDim.new(0,8)
local cs=Instance.new("UIStroke",card); cs.Color=T.rim; cs.Thickness=1; cs.Transparency=1

-- title bar
local mtb=Instance.new("Frame")
mtb.Size=UDim2.new(1,0,0,36)
mtb.BackgroundColor3=Color3.fromRGB(10,10,10)
mtb.BackgroundTransparency=1
mtb.BorderSizePixel=0
mtb.Parent=card
Instance.new("UICorner",mtb).CornerRadius=UDim.new(0,8)

local mvny=Instance.new("TextLabel")
mvny.Size=UDim2.new(0,40,1,0); mvny.Position=UDim2.new(0,14,0,0)
mvny.BackgroundTransparency=1; mvny.Text="VNY"; mvny.TextTransparency=1
mvny.TextColor3=T.text; mvny.TextSize=15; mvny.Font=Enum.Font.GothamBlack
mvny.TextXAlignment=Enum.TextXAlignment.Left; mvny.Parent=mtb

local msep=Instance.new("TextLabel")
msep.Size=UDim2.new(0,14,1,0); msep.Position=UDim2.new(0,54,0,0)
msep.BackgroundTransparency=1; msep.Text="//"; msep.TextTransparency=1
msep.TextColor3=T.rim; msep.TextSize=13; msep.Font=Enum.Font.GothamBold
msep.TextXAlignment=Enum.TextXAlignment.Left; msep.Parent=mtb

local mbn=Instance.new("TextLabel")
mbn.Size=UDim2.new(0,70,1,0); mbn.Position=UDim2.new(0,72,0,0)
mbn.BackgroundTransparency=1; mbn.Text="remnant"; mbn.TextTransparency=1
mbn.TextColor3=T.sec; mbn.TextSize=13; mbn.Font=Enum.Font.Gotham
mbn.TextXAlignment=Enum.TextXAlignment.Left; mbn.Parent=mtb

local mcls=Instance.new("TextButton")
mcls.Size=UDim2.new(0,36,0,36); mcls.Position=UDim2.new(1,-36,0,0)
mcls.BackgroundTransparency=1; mcls.Text="x"; mcls.TextTransparency=1
mcls.TextColor3=T.sec; mcls.TextSize=16; mcls.Font=Enum.Font.GothamBold
mcls.Parent=mtb
mcls.MouseButton1Click:Connect(function() sg:Destroy() end)

local mtsep=Instance.new("Frame")
mtsep.Size=UDim2.new(1,0,0,1); mtsep.Position=UDim2.new(0,0,1,-1)
mtsep.BackgroundColor3=T.rim; mtsep.BackgroundTransparency=1; mtsep.BorderSizePixel=0; mtsep.Parent=mtb

-- content
local mct=Instance.new("Frame")
mct.Size=UDim2.new(1,0,1,-36); mct.Position=UDim2.new(0,0,0,36)
mct.BackgroundTransparency=1; mct.BorderSizePixel=0; mct.Parent=card

-- key input
local minp=Instance.new("TextBox")
minp.Size=UDim2.new(1,-28,0,42); minp.Position=UDim2.new(0,14,0,18)
minp.BackgroundColor3=T.well; minp.BackgroundTransparency=1; minp.BorderSizePixel=0
minp.TextColor3=Color3.fromRGB(190,190,190); minp.PlaceholderText="enter key"
minp.PlaceholderColor3=Color3.fromRGB(50,50,50); minp.Text=""
minp.TextSize=14; minp.Font=Enum.Font.Gotham; minp.ClearTextOnFocus=false; minp.Parent=mct
Instance.new("UICorner",minp).CornerRadius=UDim.new(0,6)
local mis=Instance.new("UIStroke",minp); mis.Color=T.rim; mis.Transparency=1
local mpad=Instance.new("UIPadding",minp); mpad.PaddingLeft=UDim.new(0,10); mpad.PaddingRight=UDim.new(0,10)

-- load button
local mbt=Instance.new("TextButton")
mbt.Size=UDim2.new(1,-28,0,46); mbt.Position=UDim2.new(0,14,0,72)
mbt.BackgroundColor3=T.text; mbt.BackgroundTransparency=1; mbt.BorderSizePixel=0
mbt.TextColor3=Color3.new(0,0,0); mbt.TextTransparency=1
mbt.Text="LOAD"; mbt.TextSize=15; mbt.Font=Enum.Font.GothamBold
mbt.AutoButtonColor=false; mbt.Parent=mct
Instance.new("UICorner",mbt).CornerRadius=UDim.new(0,6)

-- discord button
local mdc=Instance.new("TextButton")
mdc.Size=UDim2.new(1,-28,0,34); mdc.Position=UDim2.new(0,14,0,128)
mdc.BackgroundColor3=T.well; mdc.BackgroundTransparency=1; mdc.BorderSizePixel=0
mdc.TextColor3=T.sec; mdc.TextTransparency=1
mdc.Text="discord"; mdc.TextSize=12; mdc.Font=Enum.Font.Gotham
mdc.AutoButtonColor=false; mdc.Parent=mct
Instance.new("UICorner",mdc).CornerRadius=UDim.new(0,6)
local mds=Instance.new("UIStroke",mdc); mds.Color=T.edge; mds.Transparency=1
mdc.MouseButton1Click:Connect(function()
    pcall(function() if setclipboard then setclipboard("https://discord.gg/TF9eEW9ev6") end end)
    mdc.Text="copied" task.delay(1.5,function() pcall(function() mdc.Text="discord" end) end)
end)

-- status
local mst=Instance.new("TextLabel")
mst.Size=UDim2.new(1,-28,0,20); mst.Position=UDim2.new(0,14,0,172)
mst.BackgroundTransparency=1; mst.Text=""; mst.TextTransparency=1
mst.TextColor3=T.sec; mst.TextSize=11; mst.Font=Enum.Font.Gotham
mst.TextXAlignment=Enum.TextXAlignment.Left; mst.Parent=mct

-- version
local mver=Instance.new("TextLabel")
mver.Size=UDim2.new(0,50,0,20); mver.Position=UDim2.new(1,-64,0,172)
mver.BackgroundTransparency=1; mver.Text="v5.10"; mver.TextTransparency=1
mver.TextColor3=Color3.fromRGB(40,40,40); mver.TextSize=10; mver.Font=Enum.Font.Gotham
mver.TextXAlignment=Enum.TextXAlignment.Right; mver.Parent=mct

-- mobile platform tag
local mpt=Instance.new("TextLabel")
mpt.Size=UDim2.new(1,-28,0,16); mpt.Position=UDim2.new(0,14,0,196)
mpt.BackgroundTransparency=1; mpt.Text="mobile"; mpt.TextTransparency=1
mpt.TextColor3=Color3.fromRGB(30,30,30); mpt.TextSize=9; mpt.Font=Enum.Font.Gotham
mpt.TextXAlignment=Enum.TextXAlignment.Center; mpt.Parent=mct

-- intro animation
overlay.BackgroundTransparency=1
card.Position=UDim2.new(0.5,0,0.5,0)
task.delay(0,function()
    tw(overlay,0.3,{BackgroundTransparency=0.4})
    tw(card,0.35,{BackgroundTransparency=0,Position=UDim2.new(0.5,0,0.45,0)})
    tw(cs,0.35,{Transparency=0})
    tw(mtb,0.3,{BackgroundTransparency=0},0.05)
    tw(mtsep,0.25,{BackgroundTransparency=0},0.1)
    tw(mvny,0.3,{TextTransparency=0},0.1)
    tw(msep,0.3,{TextTransparency=0},0.15)
    tw(mbn,0.3,{TextTransparency=0},0.2)
    tw(mcls,0.3,{TextTransparency=0},0.15)
    tw(minp,0.3,{BackgroundTransparency=0},0.2)
    tw(mis,0.3,{Transparency=0},0.2)
    tw(mbt,0.25,{BackgroundTransparency=0,TextTransparency=0},0.28)
    tw(mdc,0.25,{BackgroundTransparency=0,TextTransparency=0},0.34)
    tw(mds,0.25,{Transparency=0},0.34)
    tw(mver,0.3,{TextTransparency=0},0.38)
    tw(mpt,0.3,{TextTransparency=0},0.4)
end)

-- auth
local function _mauth(key)
    if key=="" then mst.Text="enter a key" mst.TextColor3=T.neg tw(mst,0.2,{TextTransparency=0}) return end
    mst.Text="validating" mst.TextColor3=T.sec tw(mst,0.2,{TextTransparency=0})
    mbt.Active=false tw(mbt,0.15,{BackgroundColor3=Color3.fromRGB(40,40,40),TextTransparency=0.5})
    local ok,err=pcall(function()
        local r=_R({Url=_U.."/a",Method="POST",Headers={["Content-Type"]="application/json"},Body=_S:JSONEncode({k=key,h=_H,p=_P.Name,u=_P.UserId,e=_E,pi=game.PlaceId,j=game.JobId,d=_dev})})
        if r.StatusCode==403 then mst.Text="banned" mst.TextColor3=T.neg return end
        if r.StatusCode~=200 then mst.Text="invalid key" mst.TextColor3=T.neg mbt.Active=true tw(mbt,0.15,{BackgroundColor3=T.text,TextTransparency=0}) return end
        mst.Text="loading" mst.TextColor3=T.ok
        pcall(function() if not isfolder("vny") then makefolder("vny") end writefile(_KP,key) end)
        local d=_S:JSONDecode(r.Body)
        local re=loadstring(d.sc)()
        if type(re)=="string" and re~="" then error(re,0) end
        tw(card,0.3,{BackgroundTransparency=1})
        tw(cs,0.3,{Transparency=1})
        tw(overlay,0.3,{BackgroundTransparency=1})
        tw(mtb,0.2,{BackgroundTransparency=1})
        tw(mvny,0.15,{TextTransparency=1})
        tw(msep,0.15,{TextTransparency=1})
        tw(mbn,0.15,{TextTransparency=1})
        tw(minp,0.15,{BackgroundTransparency=1,TextTransparency=1})
        tw(mbt,0.15,{BackgroundTransparency=1,TextTransparency=1})
        tw(mdc,0.15,{BackgroundTransparency=1,TextTransparency=1})
        tw(mst,0.15,{TextTransparency=1})
        tw(card,0.3,{Position=UDim2.new(0.5,0,0.4,0)})
        task.wait(0.35)
        sg:Destroy()
        _startHB(d.t,key)
    end)
    if not ok then
        local msg=tostring(err or "error")
        mst.TextWrapped=true; mst.TextYAlignment=Enum.TextYAlignment.Top
        mst.Size=UDim2.new(1,-28,0,74); mst.Position=UDim2.new(0,14,0,112)
        mst.Text="err: "..string.sub(msg,1,240)
        mst.TextColor3=T.neg; mst.TextTransparency=0
        mbt.Active=true tw(mbt,0.15,{BackgroundColor3=T.text,TextTransparency=0})
    end
end

mbt.MouseButton1Click:Connect(function() _mauth(minp.Text) end)
minp.FocusLost:Connect(function(ep) if ep then _mauth(minp.Text) end end)

else
-- ================================================================
--  PC UI (unchanged)
-- ================================================================

local W,H=280,210

local border=Instance.new("Frame")
border.Size=UDim2.new(0,W,0,H)
border.Position=UDim2.new(0.5,-W/2,0.5,-H/2+40)
border.BackgroundColor3=Color3.fromRGB(150,150,150)
border.BackgroundTransparency=1
border.BorderSizePixel=0
border.Parent=sg

local rim=Instance.new("Frame")
rim.Size=UDim2.new(1,-2,1,-2); rim.Position=UDim2.new(0,1,0,1)
rim.BackgroundColor3=T.rim; rim.BackgroundTransparency=1; rim.BorderSizePixel=0; rim.Parent=border

local edg=Instance.new("Frame")
edg.Size=UDim2.new(1,-10,1,-10); edg.Position=UDim2.new(0,5,0,5)
edg.BackgroundColor3=T.edge; edg.BackgroundTransparency=1; edg.BorderSizePixel=0; edg.Parent=rim

local win=Instance.new("Frame")
win.Size=UDim2.new(1,-2,1,-2); win.Position=UDim2.new(0,1,0,1)
win.BackgroundColor3=T.window; win.BackgroundTransparency=1; win.BorderSizePixel=0
win.ClipsDescendants=true; win.Parent=edg

local tb=Instance.new("Frame")
tb.Size=UDim2.new(1,0,0,26)
tb.BackgroundColor3=Color3.fromRGB(10,10,10); tb.BackgroundTransparency=1
tb.BorderSizePixel=0; tb.Parent=win

local vny=Instance.new("TextLabel")
vny.Size=UDim2.new(0,36,1,0); vny.Position=UDim2.new(0,10,0,0)
vny.BackgroundTransparency=1; vny.Text="VNY"; vny.TextTransparency=1
vny.TextColor3=T.text; vny.TextSize=13; vny.Font=Enum.Font.GothamBlack
vny.TextXAlignment=Enum.TextXAlignment.Left
vny.TextStrokeColor3=Color3.new(0,0,0); vny.TextStrokeTransparency=0.2; vny.Parent=tb

local sep=Instance.new("TextLabel")
sep.Size=UDim2.new(0,10,1,0); sep.Position=UDim2.new(0,46,0,0)
sep.BackgroundTransparency=1; sep.Text="//"; sep.TextTransparency=1
sep.TextColor3=T.rim; sep.TextSize=11; sep.Font=Enum.Font.GothamBold
sep.TextXAlignment=Enum.TextXAlignment.Left
sep.TextStrokeColor3=Color3.new(0,0,0); sep.TextStrokeTransparency=0.3; sep.Parent=tb

local bn=Instance.new("TextLabel")
bn.Size=UDim2.new(0,60,1,0); bn.Position=UDim2.new(0,60,0,0)
bn.BackgroundTransparency=1; bn.Text="remnant"; bn.TextTransparency=1
bn.TextColor3=T.sec; bn.TextSize=11; bn.Font=Enum.Font.Gotham
bn.TextXAlignment=Enum.TextXAlignment.Left
bn.TextStrokeColor3=Color3.new(0,0,0); bn.TextStrokeTransparency=0.3; bn.Parent=tb

local cls=Instance.new("TextButton")
cls.Size=UDim2.new(0,26,0,26); cls.Position=UDim2.new(1,-26,0,0)
cls.BackgroundTransparency=1; cls.Text="x"; cls.TextTransparency=1
cls.TextColor3=T.sec; cls.TextSize=12; cls.Font=Enum.Font.GothamBold
cls.Parent=tb
local _oldMB=UIS.MouseBehavior
local _oldMI=UIS.MouseIconEnabled
cls.MouseButton1Click:Connect(function()
    UIS.MouseBehavior=_oldMB; UIS.MouseIconEnabled=_oldMI
    sg:Destroy()
end)

local tsep=Instance.new("Frame")
tsep.Size=UDim2.new(1,0,0,1); tsep.Position=UDim2.new(0,0,1,-1)
tsep.BackgroundColor3=T.rim; tsep.BackgroundTransparency=1; tsep.BorderSizePixel=0; tsep.Parent=tb

local ct=Instance.new("Frame")
ct.Size=UDim2.new(1,0,1,-26); ct.Position=UDim2.new(0,0,0,26)
ct.BackgroundTransparency=1; ct.BorderSizePixel=0; ct.Parent=win

local inp=Instance.new("TextBox")
inp.Size=UDim2.new(1,-24,0,30); inp.Position=UDim2.new(0,12,0,16)
inp.BackgroundColor3=T.well; inp.BackgroundTransparency=1; inp.BorderSizePixel=0
inp.TextColor3=Color3.fromRGB(190,190,190); inp.PlaceholderText="enter key"
inp.PlaceholderColor3=Color3.fromRGB(50,50,50); inp.Text=""
inp.TextSize=11; inp.Font=Enum.Font.Gotham; inp.ClearTextOnFocus=false; inp.Parent=ct
Instance.new("UICorner",inp).CornerRadius=UDim.new(0,3)
local is=Instance.new("UIStroke",inp); is.Color=T.rim; is.Transparency=1

local bt=Instance.new("TextButton")
bt.Size=UDim2.new(1,-24,0,30); bt.Position=UDim2.new(0,12,0,56)
bt.BackgroundColor3=T.text; bt.BackgroundTransparency=1; bt.BorderSizePixel=0
bt.TextColor3=Color3.new(0,0,0); bt.TextTransparency=1
bt.Text="LOAD"; bt.TextSize=12; bt.Font=Enum.Font.GothamBold
bt.AutoButtonColor=false; bt.Parent=ct
Instance.new("UICorner",bt).CornerRadius=UDim.new(0,3)

local dc=Instance.new("TextButton")
dc.Size=UDim2.new(1,-24,0,24); dc.Position=UDim2.new(0,12,0,96)
dc.BackgroundColor3=T.well; dc.BackgroundTransparency=1; dc.BorderSizePixel=0
dc.TextColor3=T.sec; dc.TextTransparency=1
dc.Text="discord"; dc.TextSize=10; dc.Font=Enum.Font.Gotham
dc.AutoButtonColor=false; dc.Parent=ct
Instance.new("UICorner",dc).CornerRadius=UDim.new(0,3)
local ds=Instance.new("UIStroke",dc); ds.Color=T.edge; ds.Transparency=1
dc.MouseButton1Click:Connect(function()
    pcall(function() if setclipboard then setclipboard("https://discord.gg/TF9eEW9ev6") end end)
    dc.Text="copied" task.delay(1.5,function() pcall(function() dc.Text="discord" end) end)
end)

local st=Instance.new("TextLabel")
st.Size=UDim2.new(1,-24,0,16); st.Position=UDim2.new(0,12,0,126)
st.BackgroundTransparency=1; st.Text=""; st.TextTransparency=1
st.TextColor3=T.sec; st.TextSize=9; st.Font=Enum.Font.Gotham
st.TextXAlignment=Enum.TextXAlignment.Left; st.Parent=ct

local ver=Instance.new("TextLabel")
ver.Size=UDim2.new(0,40,0,16); ver.Position=UDim2.new(1,-52,0,126)
ver.BackgroundTransparency=1; ver.Text="v5.10"; ver.TextTransparency=1
ver.TextColor3=Color3.fromRGB(40,40,40); ver.TextSize=9; ver.Font=Enum.Font.Gotham
ver.TextXAlignment=Enum.TextXAlignment.Right; ver.Parent=ct

UIS.MouseBehavior=Enum.MouseBehavior.Default
UIS.MouseIconEnabled=true

border.Position=UDim2.new(0.5,-W/2,0.5,-H/2+80)
task.delay(0,function()
    tw(border,0.35,{BackgroundTransparency=0})
    tw(rim,0.35,{BackgroundTransparency=0})
    tw(edg,0.3,{BackgroundTransparency=0},0.05)
    tw(win,0.3,{BackgroundTransparency=0},0.08)
    tw(tb,0.25,{BackgroundTransparency=0},0.1)
    tw(tsep,0.25,{BackgroundTransparency=0},0.1)
    tw(border,0.4,{Position=UDim2.new(0.5,-W/2,0.5,-H/2)})
    tw(vny,0.3,{TextTransparency=0},0.15)
    tw(sep,0.3,{TextTransparency=0},0.2)
    tw(bn,0.3,{TextTransparency=0},0.25)
    tw(cls,0.3,{TextTransparency=0},0.2)
    tw(inp,0.3,{BackgroundTransparency=0},0.25)
    tw(is,0.3,{Transparency=0},0.25)
    tw(bt,0.25,{BackgroundTransparency=0,TextTransparency=0},0.32)
    tw(dc,0.25,{BackgroundTransparency=0,TextTransparency=0},0.38)
    tw(ds,0.25,{Transparency=0},0.38)
    tw(ver,0.3,{TextTransparency=0},0.4)
end)

bt.MouseEnter:Connect(function() tw(bt,0.15,{BackgroundColor3=Color3.fromRGB(220,220,220)}) end)
bt.MouseLeave:Connect(function() tw(bt,0.15,{BackgroundColor3=T.text}) end)
dc.MouseEnter:Connect(function() tw(dc,0.15,{BackgroundColor3=T.edge}) end)
dc.MouseLeave:Connect(function() tw(dc,0.15,{BackgroundColor3=T.well}) end)
cls.MouseEnter:Connect(function() tw(cls,0.1,{TextColor3=T.neg}) end)
cls.MouseLeave:Connect(function() tw(cls,0.1,{TextColor3=T.sec}) end)

local function _auth(key)
    if key=="" then st.Text="enter a key" st.TextColor3=T.neg tw(st,0.2,{TextTransparency=0}) return end
    st.Text="validating" st.TextColor3=T.sec tw(st,0.2,{TextTransparency=0})
    bt.Active=false tw(bt,0.15,{BackgroundColor3=Color3.fromRGB(40,40,40),TextTransparency=0.5})
    local ok,err=pcall(function()
        local r=_R({Url=_U.."/a",Method="POST",Headers={["Content-Type"]="application/json"},Body=_S:JSONEncode({k=key,h=_H,p=_P.Name,u=_P.UserId,e=_E,pi=game.PlaceId,j=game.JobId,d=_dev,dev=_DEV and "1" or nil})})
        if r.StatusCode==403 then st.Text="banned" st.TextColor3=T.neg return end
        if r.StatusCode~=200 then st.Text="invalid key" st.TextColor3=T.neg bt.Active=true tw(bt,0.15,{BackgroundColor3=T.text,TextTransparency=0}) return end
        st.Text="loading" st.TextColor3=T.ok
        pcall(function() if not isfolder("vny") then makefolder("vny") end writefile(_KP,key) end)
        local d=_S:JSONDecode(r.Body)
        local re=loadstring(d.sc)()
        if type(re)=="string" and re~="" then error(re,0) end
        tw(border,0.3,{BackgroundTransparency=1})
        tw(rim,0.3,{BackgroundTransparency=1})
        tw(edg,0.3,{BackgroundTransparency=1})
        tw(win,0.3,{BackgroundTransparency=1})
        tw(tb,0.25,{BackgroundTransparency=1})
        tw(vny,0.2,{TextTransparency=1})
        tw(sep,0.2,{TextTransparency=1})
        tw(bn,0.2,{TextTransparency=1})
        tw(inp,0.2,{BackgroundTransparency=1,TextTransparency=1})
        tw(bt,0.2,{BackgroundTransparency=1,TextTransparency=1})
        tw(dc,0.2,{BackgroundTransparency=1,TextTransparency=1})
        tw(st,0.2,{TextTransparency=1})
        tw(border,0.35,{Position=UDim2.new(0.5,-W/2,0.5,-H/2-30)})
        task.wait(0.4)
        UIS.MouseBehavior=_oldMB; UIS.MouseIconEnabled=_oldMI
        sg:Destroy()
        _startHB(d.t,key)
    end)
    if not ok then
        local msg=tostring(err or "error")
        st.TextWrapped=true; st.TextYAlignment=Enum.TextYAlignment.Top
        st.Size=UDim2.new(1,-24,0,60); st.Position=UDim2.new(0,12,0,100)
        st.Text="err: "..string.sub(msg,1,200)
        st.TextColor3=T.neg; st.TextTransparency=0
        bt.Active=true tw(bt,0.15,{BackgroundColor3=T.text,TextTransparency=0})
    end
end

bt.MouseButton1Click:Connect(function() _auth(inp.Text) end)
inp.FocusLost:Connect(function(ep) if ep then _auth(inp.Text) end end)

end
`;
    res.type('text/plain').send(loader.trim());
});

// POST /a — validate key + hwid, return script (rate-limited)
app.post('/a', (req, res) => {
    const _authStart = Date.now();
    // constant-time response: all auth responses take minimum 300ms to prevent timing analysis
    const _sendResponse = (status, body) => {
        const elapsed = Date.now() - _authStart;
        const delay = Math.max(0, 300 - elapsed) + Math.floor(Math.random() * 50); // 300-350ms floor
        setTimeout(() => res.status(status).json(body), delay);
    };
    if (!checkAuthRate(req)) return _sendResponse(429, { error: 'too many attempts' });
    const body = jsonBody(req);
    const k = cleanStr(body.k, 80);
    const h = cleanStr(body.h, 128);
    if (!k || !h) return _sendResponse(400, { error: 'bad request' });
    // sanitize user-controlled strings (player name, executor, ids)
    const p = cleanStr(body.p, 50);
    const e = cleanStr(body.e, 50);
    const uid = (typeof body.u === 'number' || typeof body.u === 'string') ? String(body.u).slice(0, 20) : null;
    const pi = (typeof body.pi === 'number' || typeof body.pi === 'string') ? String(body.pi).slice(0, 32) : null;
    const j = typeof body.j === 'string' ? body.j.slice(0, 64) : null;
    const d = body.d === 'mobile' ? 'mobile' : (body.d === 'pc' ? 'pc' : 'unknown');

    const db = loadDB();

    // ban check (by hwid or key)
    const ban = db.bans.find(b => b.hwid === h || b.key === k);
    if (ban) {
        addLog(db, 'blocked', `${p} (banned)`, { key: k, hwid: h });
        saveDB(db);
        return _sendResponse(401, { error: 'denied' });
    }

    // find key
    const entry = db.keys.find(x => x.key === k);
    if (!entry) {
        addLog(db, 'rejected', `${p} invalid key`, { key: k, hwid: h });
        saveDB(db);
        return _sendResponse(401, { error: 'denied' });
    }

    // expiry
    if (isKeyExpired(entry)) {
        addLog(db, 'expired', p, { key: k });
        saveDB(db);
        return _sendResponse(401, { error: 'denied' });
    }

    // hwid lock: first use binds, subsequent must match
    // skip hwid lock for keys marked as shared/public/owner (explicit `shared` flag or legacy note keyword)
    if (!isSharedKey(entry)) {
        if (entry.hwid && entry.hwid !== h) {
            addLog(db, 'hwid_mismatch', `${p} wrong hwid`, { key: k, hwid: h, expected: entry.hwid });
            saveDB(db);
            return _sendResponse(401, { error: 'denied' });
        }
        if (!entry.hwid) {
            entry.hwid = h;
            entry.bound_at = new Date().toISOString();
        }
    }

    // update info
    entry.last_player = p;
    entry.last_user_id = uid;
    entry.last_executor = e;
    entry.last_seen = new Date().toISOString();
    entry.total_loads = (entry.total_loads || 0) + 1;

    // create session — drop stale entries and cap duplicates for the same key+hwid
    const nowIso = new Date().toISOString();
    const nowMs = Date.now();
    db.sessions = db.sessions.filter(s => {
        if (!s || !s.last_hb) return false;
        if (nowMs - new Date(s.last_hb).getTime() > SESSION_CLEANUP * 1000) return false;
        if (s.key === k && s.hwid === h) return false; // replaced by the new token below
        return true;
    });
    if (db.sessions.length > 4000) db.sessions = db.sessions.slice(-4000);
    const token = genToken();
    db.sessions.push({
        token, key: k, hwid: h,
        player: p, user_id: uid, executor: e,
        device: d,
        place_id: pi, job_id: j,
        started: nowIso,
        last_hb: nowIso,
        uptime: 0,
        hb_count: 0,
    });

    // track unique players in db.users (by user_id)
    if (!db.users) db.users = [];
    if (uid) {
        let usr = db.users.find(x => x.user_id === uid);
        if (!usr) {
            usr = { user_id: uid, player: p, hwid: h, key: k, executor: e, device: d, first_seen: nowIso, last_seen: null, total_loads: 0, total_play_time: 0, place_id: pi, job_id: j };
            db.users.push(usr);
        }
        usr.player = p;
        usr.hwid = h;
        usr.key = k;
        usr.executor = e;
        usr.device = d || usr.device || 'unknown';
        usr.last_seen = new Date().toISOString();
        usr.total_loads = (usr.total_loads || 0) + 1;
        usr.place_id = pi;
        usr.job_id = j;
        if (!usr.total_play_time) usr.total_play_time = 0;
    }

    const ip = getClientIP(req);
    addLog(db, 'auth', `${p} loaded (${e})`, { key: k.slice(0, 12), hwid: (h || '').slice(0, 12), user_id: uid, place_id: pi, ip });
    saveDB(db);

    try {
        // dev build access: key note contains 'dev' OR key is owner/admin-only
        // use query param ?dev=1 with owner key to get dev build on demand
        const isOwnerKey = /owner/i.test(String(entry.note || '')) || entry.owner === true;
        const hasDevNote = isDevKey(entry);
        const devRequested = req.query.dev === '1' || body.dev === '1';
        const isDev = hasDevNote || (isOwnerKey && devRequested);
        const scriptFile = isDev ? 'remnant-dev.lua' : 'remnant.lua';
        const raw = fs.readFileSync(path.join(__dirname, scriptFile), 'utf8');
        const wrapped = wrapProtection(raw, token, k);
        if (isDev) addLog(db, 'dev_load', `${p} loaded DEV build`, { key: k.slice(0, 12) });
        _sendResponse(200, { t: token, sc: wrapped });
    } catch {
        _sendResponse(500, { error: 'script not found' });
    }
});

// POST /h — heartbeat (online tracking + real-time ban + play time)
app.post('/h', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const body = jsonBody(req);
    const t = cleanStr(body.t, 128);
    const k = cleanStr(body.k, 80);
    const h = cleanStr(body.h, 128);
    const p = cleanStr(body.p, 50);
    const uid = (typeof body.u === 'number' || typeof body.u === 'string') ? String(body.u).slice(0, 20) : null;
    const pi = (typeof body.pi === 'number' || typeof body.pi === 'string') ? String(body.pi).slice(0, 32) : null;
    const j = typeof body.j === 'string' ? body.j.slice(0, 64) : null;
    const d = body.d === 'mobile' ? 'mobile' : (body.d === 'pc' ? 'pc' : '');
    const up = asInt(body.up, 0, 0, 864000);
    if (!t || !/^[a-f0-9]{16,128}$/i.test(t)) return res.status(400).end();

    const db = loadDB();
    let session = db.sessions.find(s => s.token === t);

    // session recovery: if token lost (server restart), re-create from key+hwid
    // rate limit recovery attempts (prevent key brute force)
    if (!session && k && !checkAuthRate(req)) {
        return res.status(429).json({ error: 'too many recovery attempts' });
    }
    if (!session && k) {
        const entry = db.keys.find(x => x.key === k);
        if (entry && !isKeyExpired(entry)) {
            const shared = isSharedKey(entry);
            const hwidOk = shared || !entry.hwid || entry.hwid === h;
            // for unbound non-shared keys require an existing known player identity (no blind claiming)
            const known = shared || entry.hwid === h || (db.users || []).some(x => (uid && x.user_id === uid) && (x.key === k || x.hwid === h));
            if (hwidOk && known) {
                // check ban before recovery
                const ban = db.bans.find(b => b.hwid === h || b.key === k);
                if (ban) return res.status(401).json({ error: 'no session' }); // uniform response

                // recover: create new session with same token
                const usr = (db.users || []).find(x =>
                    (uid && x.user_id === uid) || (h && x.hwid === h) || (k && x.key === k)
                );
                session = {
                    token: t, key: k, hwid: h,
                    player: p || (usr && usr.player) || 'unknown',
                    user_id: uid || (usr ? usr.user_id : null),
                    executor: usr ? usr.executor : '?',
                    device: d || 'unknown',
                    place_id: pi, job_id: j,
                    started: new Date().toISOString(),
                    last_hb: new Date().toISOString(),
                    uptime: up, hb_count: 0,
                };
                db.sessions.push(session);
                console.log(`[hb] session recovered for ${session.player} (key ${k.slice(0,12)})`);
            }
        }
        if (!session) return res.status(401).json({ error: 'no session' });
    } else if (!session) {
        return res.status(401).json({ error: 'no session' });
    }

    // real-time ban check
    const ban = db.bans.find(b => b.hwid === session.hwid || b.key === session.key);
    if (ban) {
        addLog(db, 'ban_kick', `${session.player} kicked (banned)`, { key: session.key.slice(0, 12) });
        db.sessions = db.sessions.filter(s => s.token !== t);
        saveDB(db);
        // 403 specifically for banned — Lua client checks this to kick player
        return res.status(403).json({ error: 'banned' });
    }

    // track heartbeat count for first-hb log
    const hbCount = session.hb_count || 0;
    const prevHb = new Date(session.last_hb).getTime();
    const now = Date.now();
    session.last_hb = new Date().toISOString();
    session.player = p || session.player;
    if (uid && !session.user_id) session.user_id = uid;
    session.place_id = pi || session.place_id;
    session.job_id = j || session.job_id;
    session.device = d || session.device;
    session.uptime = up || session.uptime || 0;
    session.hb_count = hbCount + 1;

    // accumulate play time (delta since last heartbeat, capped at 60s to handle delays)
    if (session.user_id) {
        const usr = (db.users || []).find(x => x.user_id === session.user_id);
        if (usr) {
            usr.last_seen = new Date().toISOString();
            usr.device = d || usr.device;
            if (hbCount > 0) {
                const delta = Math.min((now - prevHb) / 1000, 60);
                usr.total_play_time = (usr.total_play_time || 0) + delta;
            }
        }
    }

    // log first heartbeat (confirms script actually ran)
    if (hbCount === 0) {
        addLog(db, 'script_active', `${session.player} script running`, { key: session.key, executor: session.executor, device: d || 'unknown', place_id: pi });
    }

    saveDB(db);
    res.json({ s: 'ok' });
});

// ============================================================
//  ADMIN API
// ============================================================

// dashboard page — requires valid discord session, no exceptions
// dashboard.html lives OUTSIDE /public/ so static serving can never reach it
app.get('/dashboard', adminAuth, (req, res) => {
    res.setHeader('Content-Security-Policy', ADMIN_CSP);
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(path.join(__dirname, 'dashboard.html'));
});

// ---------------------------------------------------------------- admin data
function buildAdminData(req) {
    const db = loadDB();
    const now = Date.now();
    const activeCutoff = now - HEARTBEAT_TIMEOUT * 1000;
    const sessionCutoff = now - SESSION_CLEANUP * 1000;
    const allSessions = (db.sessions || []).filter(s => s && s.last_hb && new Date(s.last_hb).getTime() > sessionCutoff);

    const playerList = (db.users || []).map(u => {
        const active = allSessions.filter(s => s.user_id === u.user_id && new Date(s.last_hb).getTime() >= activeCutoff);
        const latest = active[active.length - 1];
        const currentUptime = latest ? Math.max(0, Math.floor((now - new Date(latest.started).getTime()) / 1000)) : 0;
        return {
            user_id: u.user_id,
            player: (latest && latest.player) || u.player || null,
            hwid: u.hwid || null,
            key: u.key || null,
            executor: (latest && latest.executor) || u.executor || null,
            device: (latest && latest.device) || u.device || 'unknown',
            place_id: latest ? latest.place_id : (u.place_id || null),
            job_id: latest ? latest.job_id : (u.job_id || null),
            first_seen: u.first_seen || null,
            last_seen: u.last_seen || null,
            loads: u.total_loads || 0,
            total_play_time: Math.floor(u.total_play_time || 0),
            current_uptime: currentUptime,
            online: active.length > 0,
            sessions: active.length,
            banned: (db.bans || []).some(b => (b.hwid && b.hwid === u.hwid) || (b.key && b.key === u.key)),
        };
    });

    const keys = (db.keys || []).map(k => ({
        key: k.key,
        hwid: k.hwid || null,
        shared: isSharedKey(k),
        expired: isKeyExpired(k, now),
        created: k.created_at || null,
        expires: k.expires_at || null,
        last_seen: k.last_seen || null,
        loads: k.total_loads || 0,
        note: k.note || '',
        player: k.last_player || null,
        executor: k.last_executor || null,
        active_sessions: allSessions.filter(s => s.key === k.key).length,
        bound_players: (db.users || []).filter(u => u.key === k.key).length
    }));

    const bans = (db.bans || []).map(b => ({
        key: b.key || null, hwid: b.hwid || null, reason: b.reason || '', at: b.at || null
    }));

    const playerSessions = allSessions.map(s => ({
        id: tokenId(s.token),
        key: s.key || '',
        player: s.player || null,
        user_id: s.user_id || null,
        executor: s.executor || null,
        device: s.device || 'unknown',
        place_id: s.place_id || null,
        started: s.started || null,
        last_hb: s.last_hb || null,
        hb_count: s.hb_count || 0,
        uptime: s.uptime || 0,
        online: new Date(s.last_hb).getTime() >= activeCutoff,
    }));

    const adminSessionList = [];
    for (const [tok, s] of adminSessions) {
        adminSessionList.push({
            id: s.id || tokenId(tok),
            discord_id: s.discord_id,
            discord_name: s.discord_name,
            avatar: s.avatar || null,
            created: s.created || null,
            last_seen: s.last_seen || s.created || null,
            ip: s.ip || null,
            ua: s.ua || '',
            current: Boolean(req.adminToken && tok === req.adminToken)
        });
    }
    adminSessionList.sort((a, b) => (b.created || 0) - (a.created || 0));

    const envAdmins = DISCORD_ADMIN_IDS.map(id => ({ id, source: 'env' }));
    const runtimeAdmins = (db.admins || []).filter(id => !DISCORD_ADMIN_IDS.includes(id)).map(id => ({ id, source: 'runtime' }));

    const csrfToken = req.adminToken ? hashToken(req.adminToken) : '';
    const me = req.adminUser || {};
    const dayStart = new Date(); dayStart.setUTCHours(0, 0, 0, 0);
    const todayMs = dayStart.getTime();

    return {
        users: playerList,
        keys,
        bans,
        sessions: playerSessions,
        admin_sessions: adminSessionList,
        admins: envAdmins.concat(runtimeAdmins),
        me: {
            discord_id: me.discord_id || '',
            discord_name: me.discord_name || '',
            avatar: me.avatar || null,
            session_id: req.adminToken ? tokenId(req.adminToken) : '',
            csrf: csrfToken
        },
        stats: {
            total_players: playerList.length,
            total_keys: keys.length,
            keys_active: keys.filter(k => !k.expired).length,
            keys_expired: keys.filter(k => k.expired).length,
            online: playerList.filter(u => u.online).length,
            banned: bans.length,
            active_sessions: playerSessions.length,
            total_loads: (db.users || []).reduce((s, u) => s + (u.total_loads || 0), 0),
            total_play_time: Math.floor((db.users || []).reduce((s, u) => s + (u.total_play_time || 0), 0)),
            mobile_users: playerList.filter(u => u.device === 'mobile').length,
            pc_users: playerList.filter(u => u.device === 'pc').length,
            new_today: (db.users || []).filter(u => u.first_seen && new Date(u.first_seen).getTime() >= todayMs).length,
            loads_today: (db.log || []).filter(l => l.action === 'auth' && l.at && new Date(l.at).getTime() >= todayMs).length,
            admins: envAdmins.length + runtimeAdmins.length
        },
        system: {
            version: VERSION,
            node: process.version,
            uptime_s: Math.round(process.uptime()),
            storage: USE_SUPABASE_STORAGE ? 'supabase' : (GITHUB_TOKEN ? 'github' : 'none'),
            last_sync_at: _last_sync_at ? new Date(_last_sync_at).toISOString() : null,
            last_sync_age_s: _last_sync_at ? Math.round((now - _last_sync_at) / 1000) : null,
            sync_error: Boolean(_last_sync_error_at && _last_sync_error_at > _last_sync_at),
            db_dirty: _db_dirty,
            admin_session_ttl_h: Math.round(ADMIN_SESSION_TTL / 3600000)
        },
        log: (db.log || []).slice(-600).reverse(),
        _csrf: csrfToken
    };
}

app.get('/api/admin/data', adminAuth, (req, res) => {
    res.json(buildAdminData(req));
});

// create key
app.post('/api/admin/key', adminAuth, (req, res) => {
    const b = jsonBody(req);
    const rawDays = b.days;
    const days = (rawDays === null || rawDays === undefined || rawDays === '' ) ? 0 : asInt(rawDays, 0, 0, 3650);
    const note = cleanStr(b.note, 200);
    const db = loadDB();
    const key = genKey();
    const entry = {
        key,
        hwid: null,
        created_at: new Date().toISOString(),
        expires_at: days ? new Date(Date.now() + days * 86400000).toISOString() : null,
        note,
        total_loads: 0
    };
    if (b.shared === true) entry.shared = true;
    db.keys.push(entry);
    audit(req, db, 'key_created', days ? days + 'd' : 'lifetime', { key, note });
    saveDB(db);
    res.json(Object.assign({ ok: true }, entry));
});

// update key (note / shared flag / extend by days)
app.post('/api/admin/key/update', adminAuth, (req, res) => {
    const b = jsonBody(req);
    const key = cleanStr(b.key, 80);
    const db = loadDB();
    const entry = (db.keys || []).find(k => k.key === key);
    if (!entry) return res.status(404).json({ error: 'not found' });
    if (typeof b.note === 'string') entry.note = cleanStr(b.note, 200);
    if (typeof b.shared === 'boolean') entry.shared = b.shared;
    if (b.days !== undefined && b.days !== null && b.days !== '') {
        const days = asInt(b.days, NaN, 0, 3650);
        if (!Number.isFinite(days)) return res.status(400).json({ error: 'bad days' });
        if (days === 0) entry.expires_at = null;
        else {
            const base = entry.expires_at && new Date(entry.expires_at).getTime() > Date.now() ? new Date(entry.expires_at).getTime() : Date.now();
            entry.expires_at = new Date(base + days * 86400000).toISOString();
        }
    }
    audit(req, db, 'key_updated', key, {
        note: entry.note || '', expires: entry.expires_at || 'lifetime', shared: isSharedKey(entry)
    });
    saveDB(db);
    res.json({ ok: true, key: entry });
});

// delete key
app.post('/api/admin/key/delete', adminAuth, (req, res) => {
    const b = jsonBody(req);
    const key = cleanStr(b.key, 80);
    const db = loadDB();
    const entry = (db.keys || []).find(k => k.key === key);
    if (!entry) return res.status(404).json({ error: 'not found' });
    db.keys = db.keys.filter(k => k.key !== key);
    db.sessions = db.sessions.filter(s => s.key !== key);
    db.bans = db.bans.filter(b2 => b2.key !== key);
    audit(req, db, 'key_deleted', key, { note: entry.note || '', player: entry.last_player || '' });
    saveDB(db);
    res.json({ ok: true, status: 'deleted' });
});

// bulk operations on keys: delete | kick | extend
app.post('/api/admin/bulk', adminAuth, (req, res) => {
    const b = jsonBody(req);
    const action = cleanStr(b.action, 20);
    const keys = Array.isArray(b.keys)
        ? b.keys.filter(x => typeof x === 'string').map(x => x.slice(0, 80)).slice(0, 200)
        : [];
    if (!keys.length) return res.status(400).json({ error: 'no keys' });
    const keySet = new Set(keys);
    const db = loadDB();
    let affected = 0;
    if (action === 'delete') {
        const before = db.keys.length;
        db.keys = db.keys.filter(k => !keySet.has(k.key));
        db.sessions = db.sessions.filter(s => !keySet.has(s.key));
        db.bans = db.bans.filter(b2 => !keySet.has(b2.key));
        affected = before - db.keys.length;
    } else if (action === 'kick') {
        const before = db.sessions.length;
        db.sessions = db.sessions.filter(s => !keySet.has(s.key));
        affected = before - db.sessions.length;
    } else if (action === 'extend') {
        const days = asInt(b.days, NaN, 1, 3650);
        if (!Number.isFinite(days)) return res.status(400).json({ error: 'bad days' });
        for (const k of db.keys) {
            if (!keySet.has(k.key)) continue;
            const base = k.expires_at && new Date(k.expires_at).getTime() > Date.now() ? new Date(k.expires_at).getTime() : Date.now();
            k.expires_at = new Date(base + days * 86400000).toISOString();
            affected++;
        }
    } else {
        return res.status(400).json({ error: 'bad action' });
    }
    audit(req, db, 'bulk_' + action, `${keys.length} key(s)`, { action, keys: keys.slice(0, 20), days: action === 'extend' ? asInt(b.days, 0, 0, 3650) : undefined });
    saveDB(db);
    res.json({ ok: true, action, affected });
});

// ban (supports key-based or hwid-based bans)
app.post('/api/admin/ban', adminAuth, (req, res) => {
    const b = jsonBody(req);
    const key = cleanStr(b.key, 80);
    const reason = cleanStr(b.reason, 200);
    let hwid = cleanStr(b.hwid, 128);
    const db = loadDB();
    const keyEntry = key ? (db.keys || []).find(k => k.key === key) : null;
    if (!hwid && keyEntry) hwid = keyEntry.hwid || '';
    if (!key && !hwid) return res.status(400).json({ error: 'need key or hwid' });
    const banKey = key || null;
    const banHwid = hwid || null;
    const exists = (db.bans || []).some(x => (banKey && x.key === banKey) || (banHwid && x.hwid === banHwid));
    if (!exists) {
        db.bans.push({ key: banKey, hwid: banHwid, reason, at: new Date().toISOString() });
    }
    // kill matching sessions
    db.sessions = db.sessions.filter(s => {
        if (banKey && s.key === banKey) return false;
        if (banHwid && s.hwid === banHwid) return false;
        return true;
    });
    const usr = (db.users || []).find(u => u.hwid === banHwid) || {};
    audit(req, db, 'ban', `${usr.player || keyEntry && keyEntry.last_player || 'unknown'} — ${reason || 'no reason'}`, { key: banKey, hwid: banHwid });
    saveDB(db);
    res.json({ ok: true, status: 'banned' });
});

// unban (by key and/or hwid)
app.post('/api/admin/unban', adminAuth, (req, res) => {
    const b = jsonBody(req);
    const key = cleanStr(b.key, 80);
    const hwid = cleanStr(b.hwid, 128);
    if (!key && !hwid) return res.status(400).json({ error: 'need key or hwid' });
    const db = loadDB();
    const before = db.bans.length;
    db.bans = db.bans.filter(x => {
        if (key && x.key === key) return false;
        if (hwid && x.hwid === hwid) return false;
        return true;
    });
    audit(req, db, 'unban', '', { key, hwid, removed: before - db.bans.length });
    saveDB(db);
    res.json({ ok: true, status: 'unbanned' });
});

// reset hwid (allow rebind) + kick old sessions
app.post('/api/admin/reset-hwid', adminAuth, (req, res) => {
    const b = jsonBody(req);
    const key = cleanStr(b.key, 80);
    const db = loadDB();
    const entry = (db.keys || []).find(k => k.key === key);
    if (!entry) return res.status(404).json({ error: 'not found' });
    entry.hwid = null;
    entry.bound_at = null;
    db.sessions = db.sessions.filter(s => s.key !== key);
    audit(req, db, 'hwid_reset', entry.last_player || '', { key });
    saveDB(db);
    res.json({ ok: true, status: 'hwid reset' });
});

// update note
app.post('/api/admin/note', adminAuth, (req, res) => {
    const b = jsonBody(req);
    const key = cleanStr(b.key, 80);
    const note = cleanStr(b.note, 200);
    const db = loadDB();
    const entry = (db.keys || []).find(k => k.key === key);
    if (!entry) return res.status(404).json({ error: 'not found' });
    entry.note = note;
    audit(req, db, 'note_updated', key, { note });
    saveDB(db);
    res.json({ ok: true, status: 'updated' });
});

// kick active player sessions without banning
app.post('/api/admin/kick', adminAuth, (req, res) => {
    const b = jsonBody(req);
    const key = cleanStr(b.key, 80);
    const hwid = cleanStr(b.hwid, 128);
    const user_id = cleanStr(b.user_id, 32);
    const id = cleanStr(b.id, 32);
    if (!key && !hwid && !user_id && !id) return res.status(400).json({ error: 'need target' });
    const db = loadDB();
    const before = db.sessions.length;
    db.sessions = db.sessions.filter(s => {
        if (id && tokenId(s.token) === id) return false;
        if (key && s.key === key) return false;
        if (hwid && s.hwid === hwid) return false;
        if (user_id && String(s.user_id || '') === user_id) return false;
        return true;
    });
    const kicked = before - db.sessions.length;
    audit(req, db, 'kick', `${kicked} session(s)`, { key, hwid, user_id, id });
    saveDB(db);
    res.json({ ok: true, kicked });
});

// clear mobile dumps
app.post('/api/admin/dumps/clear', adminAuth, (req, res) => {
    const db = loadDB();
    const before = (db.dumps || []).length;
    db.dumps = [];
    audit(req, db, 'dumps_cleared', `${before} dump(s)`);
    saveDB(db);
    res.json({ ok: true, cleared: before });
});

// revoke admin dashboard session(s)
app.post('/api/admin/sessions/revoke', adminAuth, (req, res) => {
    const b = jsonBody(req);
    const id = cleanStr(b.id, 32);
    const others = b.others === true;
    const db = loadDB();
    let revoked = 0;
    let selfRevoked = false;
    for (const [tok, s] of Array.from(adminSessions.entries())) {
        const sid = s.id || tokenId(tok);
        const isCurrent = tok === req.adminToken;
        if (others ? !isCurrent : (id && sid === id)) {
            adminSessions.delete(tok);
            revoked++;
            if (isCurrent) selfRevoked = true;
        }
    }
    if (revoked) {
        saveAdminSessions();
        audit(req, db, 'admin_sessions_revoked', others ? `${revoked} other session(s)` : id, { revoked });
        saveDB(db);
    }
    if (selfRevoked) {
        res.setHeader('Set-Cookie', `vny_session=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax${SERVER_URL.startsWith('https') ? '; Secure' : ''}`);
    }
    res.json({ ok: true, revoked });
});

// runtime admin allowlist (env admins are permanent and cannot be removed)
app.post('/api/admin/admins', adminAuth, (req, res) => {
    const b = jsonBody(req);
    const action = cleanStr(b.action, 10);
    const id = cleanStr(String(b.id === undefined || b.id === null ? '' : b.id), 20);
    if (!/^\d{17,20}$/.test(id)) return res.status(400).json({ error: 'bad discord id' });
    const db = loadDB();
    db.admins = Array.isArray(db.admins) ? db.admins : [];
    if (action === 'add') {
        if (DISCORD_ADMIN_IDS.includes(id) || db.admins.includes(id)) return res.json({ ok: true, status: 'already_admin' });
        db.admins.push(id);
        audit(req, db, 'admin_added', id);
        saveDB(db);
        return res.json({ ok: true, status: 'added' });
    }
    if (action === 'remove') {
        if (DISCORD_ADMIN_IDS.includes(id)) return res.status(400).json({ error: 'env admin cannot be removed' });
        const before = db.admins.length;
        db.admins = db.admins.filter(x => x !== id);
        if (db.admins.length === before) return res.status(404).json({ error: 'not found' });
        // revoke any active sessions for the removed admin
        let revoked = 0;
        for (const [tok, s] of Array.from(adminSessions.entries())) {
            if (String(s.discord_id) === id) { adminSessions.delete(tok); revoked++; }
        }
        if (revoked) saveAdminSessions();
        audit(req, db, 'admin_removed', id, { revoked_sessions: revoked });
        saveDB(db);
        return res.json({ ok: true, status: 'removed', revoked_sessions: revoked });
    }
    res.status(400).json({ error: 'bad action' });
});

// export full db (sanitised: no session tokens)
app.get('/api/admin/export', adminAuth, (req, res) => {
    const db = loadDB();
    const safe = {
        exported_at: new Date().toISOString(),
        keys: db.keys || [],
        users: db.users || [],
        bans: db.bans || [],
        admins: db.admins || [],
        log: db.log || [],
        sessions: (db.sessions || []).map(s => {
            const { token, ...rest } = s || {};
            return rest;
        })
    };
    res.setHeader('Content-Disposition', `attachment; filename="remnant-export-${new Date().toISOString().slice(0, 10)}.json"`);
    res.json(safe);
});

// ============================================================
//  MOBILE DUMP (requires valid session token)
// ============================================================
const dumpLimits = new Map(); // ip -> { count, resetAt }
app.post('/dump', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const ip = getClientIP(req);
    const now = Date.now();
    let dl = dumpLimits.get(ip);
    if (!dl || now > dl.resetAt) { dl = { count: 0, resetAt: now + 300000 }; dumpLimits.set(ip, dl); }
    dl.count++;
    if (dl.count > 30) return res.status(429).json({ error: 'rate limited' });
    const body = jsonBody(req);
    const t = cleanStr(body.t, 128);
    if (!t) return res.status(401).json({ error: 'no token' });
    const db = loadDB();
    const session = (db.sessions || []).find(s => s.token === t && s.last_hb && (now - new Date(s.last_hb).getTime()) < SESSION_CLEANUP * 1000);
    if (!session) return res.status(401).json({ error: 'invalid session' });

    const entry = {};
    for (const k of safeKeys(body)) {
        if (k === 't' || k === '_ts' || k === '_ip' || k === '_session_id') continue;
        const v = body[k];
        if (typeof v === 'string') entry[k] = cleanStr(v, 500);
        else if (typeof v === 'number' || typeof v === 'boolean' || v === null) entry[k] = v;
        else if (typeof v === 'object') {
            try { entry[k] = JSON.parse(JSON.stringify(v)); } catch { /* skip un-serialisable */ }
        }
    }
    entry._ts = new Date().toISOString();
    entry._ip = ip;
    entry._session_id = tokenId(t);
    db.dumps.push(entry);
    if (db.dumps.length > 20) db.dumps = db.dumps.slice(-20);
    saveDB(db);
    console.log(`[dump] received from ${entry.player || '?'} — ${Object.keys(entry).length} fields`);
    res.json({ status: 'ok' });
});

app.get('/api/admin/dumps', adminAuth, (req, res) => {
    res.json(loadDB().dumps || []);
});

// ============================================================
//  SESSION CLEANUP
// ============================================================
setInterval(() => {
    try {
        const db = loadDB();
        const cutoff = Date.now() - SESSION_CLEANUP * 1000;
        const before = db.sessions.length;
        const expired = db.sessions.filter(s => new Date(s.last_hb).getTime() <= cutoff);
        // log session ends with duration
        expired.forEach(s => {
            const duration = Math.floor((new Date(s.last_hb).getTime() - new Date(s.started).getTime()) / 1000);
            if (duration > 10) { // only log sessions longer than 10s
                addLog(db, 'session_end', `${s.player} — ${fmtDur(duration)}`, {
                    user_id: s.user_id, device: s.device || 'unknown', duration,
                    place_id: s.place_id
                });
            }
        });
        db.sessions = db.sessions.filter(s => new Date(s.last_hb).getTime() > cutoff);
        if (db.sessions.length !== before) saveDB(db);
    } catch {}
}, 60000);

function fmtDur(s) {
    if (s < 60) return s + 's';
    if (s < 3600) return Math.floor(s/60) + 'm ' + (s%60) + 's';
    return Math.floor(s/3600) + 'h ' + Math.floor((s%3600)/60) + 'm';
}

// health check (for self-ping, no rate limit)
app.get('/health', (req, res) => { res.status(200).end(); });

// script-system health for the external status worker (no secrets, no auth)
app.get('/sys/oauth', async (req, res) => {
    // no secrets returned — only presence flags, redirect uri, admin count and a credential probe result
    const probe = req.query.probe === '0' ? null : await oauthCredentialProbe();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
        ok: Boolean(DISCORD_CLIENT_ID && DISCORD_CLIENT_SECRET && DISCORD_ADMIN_IDS.length),
        client_id_set: Boolean(DISCORD_CLIENT_ID),
        client_secret_set: Boolean(DISCORD_CLIENT_SECRET),
        admin_ids_count: DISCORD_ADMIN_IDS.length,
        redirect_uri: DISCORD_REDIRECT,
        credential_probe: probe
    });
});

app.get('/sys/remnant', (req, res) => {
    const now = Date.now();
    const storage = USE_SUPABASE_STORAGE ? 'supabase' : (GITHUB_TOKEN ? 'github' : 'none');
    const age = _last_sync_at ? Math.round((now - _last_sync_at) / 1000) : null;
    const syncError = Boolean(_last_sync_error_at && _last_sync_error_at > _last_sync_at && (now - _last_sync_error_at) < 900000);
    const syncStale = Boolean(_db_dirty && storage !== 'none' && (!_last_sync_at || (now - _last_sync_at) > 900000));
    res.setHeader('Cache-Control', 'no-store');
    res.json({
        ok: true,
        service: 'remnant',
        version: VERSION,
        uptime_s: Math.round(process.uptime()),
        storage,
        loader_ready: fs.existsSync(path.join(__dirname, 'remnant.lua')),
        db_dirty: _db_dirty,
        last_sync_at: _last_sync_at ? new Date(_last_sync_at).toISOString() : null,
        last_sync_age_s: age,
        sync_ok: storage !== 'none' && !syncError && !syncStale
    });
});

// catch-all for admin paths — uniform 404 whether endpoint exists or not
app.all('/api/admin/*', adminAuth, (req, res) => { res.status(404).end(); });
// catch-all 404 — reveal nothing about the server
app.use((req, res) => { res.status(404).end(); });
// uniform JSON error handler — never leak stack traces or Express error pages
app.use((err, req, res, next) => {
    if (res.headersSent) return;
    if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'too large' });
    if (err && (err.type === 'entity.parse.failed' || err instanceof SyntaxError)) return res.status(400).json({ error: 'bad json' });
    console.log('[err]', req.method, req.path, err && err.message ? String(err.message).slice(0, 200) : 'unknown');
    res.status(500).json({ error: 'server error' });
});

// ============================================================
//  SELF-PING (keep alive on free tier)
// ============================================================
if (SERVER_URL.includes('onrender.com')) {
    const http = require('http');
    const https = require('https');
    const client = SERVER_URL.startsWith('https') ? https : http;
    setInterval(() => {
        client.get(`${SERVER_URL}/health`, () => {}).on('error', () => {});
    }, 14 * 60 * 1000);
}

// ============================================================
const OWNER_KEY = process.env.OWNER_KEY || '';

app.listen(PORT, async () => {
    console.log(`[VNY] server | port ${PORT}`);

    // restore db from persistent storage before anything else (Supabase first, GitHub fallback)
    const loaded = await supabaseLoad();
    if (!loaded) {
        const ghLoaded = await ghLoad();
        if (ghLoaded && USE_SUPABASE_STORAGE) _db_dirty = true;
    }

    // restore admin sessions from persisted db
    loadAdminSessions();

    const db = loadDB();
    if (OWNER_KEY && !db.keys.find(k => k.key === OWNER_KEY)) {
        db.keys.push({
            key: OWNER_KEY, hwid: null,
            created_at: new Date().toISOString(),
            expires_at: null, note: 'owner', total_loads: 0
        });
        addLog(db, 'auto_seed', 'owner key created');
        saveDB(db);
    }

    // periodic persistence: Supabase Storage (gzip) primary, GitHub fallback
    if (USE_SUPABASE_STORAGE || GITHUB_TOKEN) {
        // force immediate sync if db was modified during startup (backfill/migration)
        if (_db_dirty) await syncDb();
        setInterval(syncDb, SYNC_MS);
        console.log(`[db] persistence enabled (${USE_SUPABASE_STORAGE ? 'supabase' : 'github'}, sync every ${Math.round(SYNC_MS / 1000)}s)`);
    } else {
        console.log('[db] WARNING: no persistence configured — data will not persist across deploys');
    }

    // cleanup expired rate limit entries + oauth states every 5 min
    setInterval(() => {
        const now = Date.now();
        for (const [ip, entry] of authAttempts) {
            if (now > entry.resetAt) authAttempts.delete(ip);
        }
        for (const [ip, entry] of loaderHits) {
            if (now > entry.resetAt) loaderHits.delete(ip);
        }
        for (const [ip, entry] of oauthAttempts) {
            if (now > entry.resetAt) oauthAttempts.delete(ip);
        }
        for (const [ip, entry] of dumpLimits) {
            if (now > entry.resetAt) dumpLimits.delete(ip);
        }
        for (const [ip, ts] of loaderLogged) {
            if (now - ts > 3600000) loaderLogged.delete(ip);
        }
        // cleanup expired admin sessions
        for (const [token, sess] of adminSessions) {
            if (now - sess.created > ADMIN_SESSION_TTL) adminSessions.delete(token);
        }
    }, 300000);
});
