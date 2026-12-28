// Thin PostgREST client. Filters are { column: 'op.value' } and always go
// through URLSearchParams, so values cannot add conditions of their own.
export function createDb({ url, serviceKey }) {
    async function call(method, path, { query = {}, body, prefer } = {}) {
        const endpoint = new URL(`/rest/v1/${path}`, url);
        for (const [key, value] of Object.entries(query)) {
            if (value !== undefined) endpoint.searchParams.set(key, value);
        }
        const res = await fetch(endpoint, {
            method,
            headers: {
                apikey: serviceKey,
                Authorization: `Bearer ${serviceKey}`,
                ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
                ...(prefer ? { Prefer: prefer } : {})
            },
            body: body !== undefined ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(15_000)
        });
        const text = await res.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { /* gateway error page */ }
        if (!res.ok) {
            const err = new Error(`Database: ${data?.message || `HTTP ${res.status}`}`);
            err.code = data?.code;
            err.dbMessage = data?.message;
            throw err;
        }
        return data;
    }

    return {
        select: (table, query) => call('GET', table, { query }),
        one: async (table, query) => (await call('GET', table, { query: { ...query, limit: '1' } }))[0] || null,
        insert: (table, body) => call('POST', table, { body, prefer: 'return=minimal' }),
        upsert: (table, body, onConflict) =>
            call('POST', table, { body, query: { on_conflict: onConflict }, prefer: 'resolution=merge-duplicates,return=minimal' }),
        // Returns the changed rows so callers can tell whether a guarded update won.
        update: (table, query, body, columns = '*') =>
            call('PATCH', table, { query: { ...query, select: columns }, body, prefer: 'return=representation' }),
        remove: (table, query) => call('DELETE', table, { query, prefer: 'return=minimal' }),
        rpc: (name, args = {}) => call('POST', `rpc/${name}`, { body: args })
    };
}
