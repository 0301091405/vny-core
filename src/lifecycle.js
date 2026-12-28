// Deployment diagnostics, reachable over HTTP. A free Render service has no
// readable log stream and no shell, so the only place a gateway/login failure
// can surface is an endpoint the outside world can poll. Everything here is
// derived state — no secrets, and token-shaped strings are scrubbed before
// they are ever stored.
const TOKEN_PATTERN = /[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{20,}/g;

// Probe budget. Three attempts with Retry-After honoured covers the common
// case of a shared IP bucket being briefly full without letting a genuinely
// throttled host stall startup for minutes.
const PROBE_MAX_ATTEMPTS = 3;
const PROBE_MAX_WAIT_MS = 5000;
const PROBE_BACKOFF_MS = 1500;

export function scrub(value) {
    if (value === null || value === undefined) return null;
    const text = typeof value === 'string' ? value : value.stack || String(value);
    return text.replace(TOKEN_PATTERN, '[redacted]').slice(0, 400);
}

export const lifecycle = {
    startedAt: new Date().toISOString(),
    startedMs: Date.now(),
    ready: false,
    readyAt: null,
    readyCount: 0,
    loginAttempts: 0,
    lastLoginAttemptAt: null,
    lastReadyAt: null,
    lastError: null,
    lastErrorAt: null,
    lastErrorScope: null,
    lastDisconnectAt: null,
    lastDisconnectCode: null,
    lastResumed: null,
    killedByWatchdog: 0,
    wsPing: null
};

export function recordError(scope, err) {
    lifecycle.lastError = scrub(err);
    lifecycle.lastErrorAt = new Date().toISOString();
    lifecycle.lastErrorScope = scope;
}

// No argument: `client.on('ready', cb)` invokes cb with the Client itself, so a
// `now` parameter would receive a Client and `new Date(client)` throws
// RangeError: Invalid time value.
export function recordReady() {
    const stamp = new Date().toISOString();
    lifecycle.ready = true;
    lifecycle.readyCount += 1;
    lifecycle.lastReadyAt = stamp;
    if (!lifecycle.readyAt) lifecycle.readyAt = stamp;
    lifecycle.lastError = null;
    lifecycle.lastErrorScope = null;
}

export function recordNotReady() {
    lifecycle.ready = false;
    lifecycle.readyAt = null;
}

export function uptimeSeconds() {
    return (Date.now() - lifecycle.startedMs) / 1000;
}

// A gateway that never opens looks identical to an expired token: both leave
// client.user null forever. One REST call separates them before login, so a
// dashboard-less host can report the actual cause instead of "connecting".
//
// A 429 here is NOT a bad token. Discord only rate-limits a bucket *after* it
// has parsed the credential, so a 429 positively proves the token is live —
// telling an operator to rotate a working token is the wrong instruction and
// sends them chasing the wrong thing. Retry-After is honoured, then the probe
// reports `throttled` and the caller still attempts login: the gateway bucket
// is separate from this REST bucket and is frequently empty.
export async function probeTokenRest(token, timeoutMs = 10000) {
    if (!token) return { ok: false, status: 0, fatal: true, detail: 'no token in env' };

    for (let attempt = 1; attempt <= PROBE_MAX_ATTEMPTS; attempt += 1) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const res = await fetch('https://discord.com/api/v10/users/@me', {
                headers: { Authorization: `Bot ${token}` },
                signal: controller.signal
            });
            const body = await res.json().catch(() => ({}));

            if (res.ok) {
                return {
                    ok: true,
                    status: res.status,
                    attempts: attempt,
                    detail: `token valid for ${body.username || 'unknown'}`
                };
            }

            if (res.status === 429) {
                const waitMs = retryAfterMs(res, body);
                if (attempt === PROBE_MAX_ATTEMPTS) {
                    return {
                        ok: false,
                        status: 429,
                        fatal: false,
                        throttled: true,
                        attempts: attempt,
                        detail: `throttled, gave up after ${attempt} attempts (retry-after ${waitMs}ms)`
                    };
                }
                console.warn(`[!] Token probe 429 — retrying in ${waitMs}ms (attempt ${attempt}/${PROBE_MAX_ATTEMPTS})`);
                await new Promise((r) => setTimeout(r, waitMs));
                continue;
            }

            // 401/403/404: the dashboard value is stale, rotated, or not this
            // bot. Only these are worth a redeploy with new credentials.
            return {
                ok: false,
                status: res.status,
                fatal: true,
                attempts: attempt,
                detail: body.message || `HTTP ${res.status}`
            };
        } catch (err) {
            return {
                ok: false,
                status: 0,
                // A network error is not the token's fault; do not kill the
                // process over it.
                fatal: false,
                attempts: attempt,
                detail: err?.name === 'AbortError' ? 'timeout' : scrub(err)
            };
        } finally {
            clearTimeout(timer);
        }
    }
    return { ok: false, status: 0, fatal: false, detail: 'probe exhausted' };
}

// Discord sends Retry-After in seconds on 429. Some proxies restate it as an
// HTTP-date, so both are accepted; neither is trusted blindly.
function retryAfterMs(res, body) {
    const header = res.headers.get('retry-after');
    const fromHeader = Number.parseFloat(header);
    if (Number.isFinite(fromHeader) && fromHeader >= 0) {
        return Math.min(Math.ceil(fromHeader * 1000) + 250, PROBE_MAX_WAIT_MS);
    }
    const fromBody = Number.parseFloat(body?.retry_after);
    if (Number.isFinite(fromBody) && fromBody >= 0) {
        return Math.min(Math.ceil(fromBody * 1000) + 250, PROBE_MAX_WAIT_MS);
    }
    return PROBE_BACKOFF_MS;
}
