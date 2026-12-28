/**
 * Sayro Auth Server API client.
 * Handles license generation, HWID resets, and license lookups
 * against the auth server at AUTH_SERVER_URL.
 */

import { AUTH_ADMIN_KEY, AUTH_SERVER_URL } from '../config.js';

const TIMEOUT_MS = 10_000;

/**
 * Make an authenticated request to the auth server admin API.
 * @param {string} method  HTTP method
 * @param {string} path    API path (e.g. '/api/licenses')
 * @param {object} [body]  JSON body for POST/PATCH
 * @returns {Promise<{ok: boolean, status: number, data: any}>}
 */
async function authFetch(method, path, body = null) {
    if (!AUTH_SERVER_URL) throw new Error('AUTH_SERVER_URL is not configured');
    if (!AUTH_ADMIN_KEY) throw new Error('AUTH_ADMIN_KEY is not configured');

    const url = `${AUTH_SERVER_URL}${path}`;
    const headers = {
        'Content-Type': 'application/json',
        'x-admin-key': AUTH_ADMIN_KEY
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

    try {
        const res = await fetch(url, {
            method,
            headers,
            body: body ? JSON.stringify(body) : undefined,
            signal: controller.signal
        });

        let data;
        try {
            data = await res.json();
        } catch {
            data = null;
        }

        return { ok: res.ok, status: res.status, data };
    } finally {
        clearTimeout(timer);
    }
}

// ── Duration mapping ──
const DURATION_MAP = {
    day: 1,
    week: 7,
    month: 30,
    lifetime: 36500 // ~100 years
};

/**
 * Generate a license key via the auth server.
 * @param {string} product   Product slug (e.g. 'fortnite')
 * @param {string} duration  'day' | 'week' | 'month' | 'lifetime'
 * @param {number} [count=1] How many keys to generate
 * @returns {Promise<{ok: boolean, keys?: string[], error?: string}>}
 */
export async function generateLicense(product, duration, count = 1) {
    const days = DURATION_MAP[duration];
    if (!days) {
        return { ok: false, error: `Invalid duration: ${duration}. Use: day, week, month, lifetime` };
    }

    // Map product names to slugs the auth server understands
    const slugMap = {
        fortnite: 'vny-fortnite',
        spoofer: 'spoofer'
    };
    const productSlug = slugMap[product.toLowerCase()] || product.toLowerCase();

    try {
        const result = await authFetch('POST', '/api/licenses', {
            duration_days: days,
            product_slug: productSlug,
            count: Math.min(count, 100)
        });

        if (!result.ok || result.data?.success === false) {
            return { ok: false, error: result.data?.message || result.data?.error || `Auth server returned ${result.status}` };
        }

        // Server wraps the result: { success, keys: [...], ... }
        const payload = result.data;
        const keys = Array.isArray(payload?.keys)
            ? payload.keys
            : Array.isArray(payload)
                ? payload.map((k) => k.key || k)
                : [payload?.key].filter(Boolean);

        return { ok: true, keys };
    } catch (err) {
        return { ok: false, error: err.message };
    }
}

/**
 * Reset HWID for a license key (admin-level reset, no cooldown).
 * @param {string} key  The license key
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
export async function adminResetHwid(key, { force = false } = {}) {
    try {
        const result = await authFetch(
            'POST',
            `/api/manage/reset-hwid/${encodeURIComponent(key)}`,
            force ? { force: true } : null
        );
        if (!result.ok) {
            return { ok: false, error: result.data?.message || result.data?.error || `Auth server returned ${result.status}` };
        }
        // Server answers HTTP 200 with { success: false, message } on failure
        if (result.data?.success === false) {
            return { ok: false, error: result.data?.message || 'Auth server rejected the reset' };
        }
        return { ok: true };
    } catch (err) {
        return { ok: false, error: err.message };
    }
}

/**
 * Look up a license key from the auth server.
 * @param {string} key  The license key
 * @returns {Promise<{ok: boolean, license?: object, error?: string}>}
 */
export async function lookupLicense(key) {
    try {
        const result = await authFetch('GET', '/api/licenses');
        if (!result.ok) {
            return { ok: false, error: result.data?.message || result.data?.error || `Auth server returned ${result.status}` };
        }
        // The server answers HTTP 200 with { success: false, message } on soft
        // failures — treat those as server errors, never as "key not found".
        if (result.data?.success === false) {
            return { ok: false, error: result.data?.message || 'Auth server rejected the lookup' };
        }

        // Server wraps the list: { success, count, licenses: [...] }
        const payload = result.data;
        const licenses = Array.isArray(payload)
            ? payload
            : Array.isArray(payload?.licenses) ? payload.licenses : [];
        const found = licenses.find(
            (lic) => lic.key === key || lic.key?.toUpperCase() === key.toUpperCase()
        );

        if (!found) return { ok: false, error: 'License key not found' };
        return { ok: true, license: found };
    } catch (err) {
        return { ok: false, error: err.message };
    }
}

/**
 * Check if the auth server integration is configured.
 */
export function isAuthConfigured() {
    return Boolean(AUTH_SERVER_URL && AUTH_ADMIN_KEY);
}
