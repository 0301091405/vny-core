import { SUPABASE_SERVICE_KEY, SUPABASE_URL } from '../config.js';
import { setBotPresence } from '../presence.js';
import { patchGuildConfig } from '../store.js';
import { trackInterval } from '../utils/intervals.js';

const POLL_MS = 30_000;

export async function fetchActiveKeyCount() {
    if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
        throw new Error('Supabase is not configured');
    }
    const endpoint = new URL('/rest/v1/sessions', SUPABASE_URL);
    endpoint.searchParams.set('select', 'license_key');
    endpoint.searchParams.set('active', 'eq.true');

    const res = await fetch(endpoint, {
        method: 'GET',
        headers: {
            apikey: SUPABASE_SERVICE_KEY,
            Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`
        }
    });
    if (!res.ok) {
        throw new Error(`Auth API ${res.status}`);
    }
    const rows = await res.json();
    if (!Array.isArray(rows)) throw new Error('Auth API bad payload');
    return new Set(rows.map((row) => row.license_key).filter(Boolean)).size;
}

export async function syncActiveKeys(client) {
    const count = await fetchActiveKeyCount();
    await patchGuildConfig({ activeKeys: count });
    if (client) setBotPresence(client, count);
    console.log(`[+] Active keys from auth: ${count}`);
    return count;
}

export function startActiveKeysLoop(client) {
    if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
        console.log('[!] No SUPABASE_URL / SUPABASE_SERVICE_KEY — cannot sync active keys');
        return;
    }
    syncActiveKeys(client).catch((err) => console.error('[!] Active keys:', err.message));
    trackInterval(setInterval(() => {
        syncActiveKeys(client).catch((err) => console.error('[!] Active keys:', err.message));
    }, POLL_MS));
    console.log('[+] Active keys poller started (every 30s from live auth sessions)');
}
