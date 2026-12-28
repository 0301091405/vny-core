// Stand-ins for Supabase and Discord. The database is real Postgres (PGlite)
// running schema.sql as service_role, behind the slice of PostgREST we use.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
const ident = (name) => {
    if (!/^[a-z_0-9]+$/.test(name)) throw new Error(`Bad identifier ${name}`);
    return `"${name}"`;
};
const RESERVED = new Set(['select', 'order', 'limit', 'offset', 'on_conflict']);
const OPS = { eq: '=', gt: '>', lt: '<' };

function where(params) {
    const parts = [...params].filter(([key]) => !RESERVED.has(key)).map(([key, raw]) => {
        const dot = raw.indexOf('.');
        const op = raw.slice(0, dot);
        const value = raw.slice(dot + 1);
        if (op === 'in') return `${ident(key)} in (${value.slice(1, -1).split(',').map(quote).join(',')})`;
        if (op === 'is') return `${ident(key)} is ${{ true: 'true', false: 'false', null: 'null' }[value]}`;
        return `${ident(key)} ${OPS[op]} ${quote(value)}`;
    });
    return parts.length ? ` where ${parts.join(' and ')}` : '';
}

function columns(select, table) {
    if (!select || select === '*') return '*';
    return select.split(/,(?![^(]*\))/).map((column) => {
        const embed = column.match(/^(\w+)\((\w+)\)$/);
        if (!embed) return ident(column);
        const [, other, field] = embed;
        return `(select json_build_object(${quote(field)}, o.${ident(field)}) from ${ident(other)} o where o.user_id = ${ident(table)}.user_id) as ${ident(other)}`;
    }).join(',');
}

const listen = (handler) => new Promise((resolve) => {
    const server = createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const url = new URL(req.url, 'http://fake');
        try {
            const { status = 200, body, headers } = await handler(req, url, Buffer.concat(chunks).toString());
            res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
            res.end(body === undefined ? '' : JSON.stringify(body));
        } catch (err) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ code: err.code, message: err.message }));
        }
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
});

export async function fakeSupabase() {
    const pg = new PGlite();
    await pg.exec('create role anon; create role authenticated; create role service_role bypassrls;');
    const schema = await readFile(new URL('../schema.sql', import.meta.url), 'utf8');
    await pg.exec(schema);
    await pg.exec(schema); // must be safe to run twice

    const { server, url } = await listen(async (req, { pathname, searchParams }, raw) => {
        const name = pathname.replace('/rest/v1/', '');
        const body = raw ? JSON.parse(raw) : null;
        const run = async (sql) => (await pg.transaction(async (tx) => {
            await tx.exec('set local role service_role');
            return tx.query(sql);
        })).rows;
        if (name.startsWith('rpc/')) {
            const args = Object.entries(body).map(([key, value]) => `${ident(key)} => ${value === null ? 'null' : quote(value)}`).join(', ');
            return { body: (await run(`select public.${ident(name.slice(4))}(${args}) as r`))[0].r };
        }
        const table = ident(name);
        const filter = where(searchParams);
        if (req.method === 'GET') {
            const order = searchParams.get('order')?.replace('.', ' ');
            const limit = searchParams.get('limit');
            return { body: (await run(`select row_to_json(t) as r from (select ${columns(searchParams.get('select'), name)} from ${table}${filter}${order ? ` order by ${order}` : ''}${limit ? ` limit ${Number(limit)}` : ''}) t`)).map((row) => row.r) };
        }
        if (req.method === 'DELETE') { await run(`delete from ${table}${filter}`); return { status: 204 }; }
        const keys = Object.keys(body);
        const values = `select ${keys.map(ident).join(',')} from jsonb_populate_record(null::${table}, ${quote(JSON.stringify(body))}::jsonb)`;
        if (req.method === 'POST') {
            const conflict = searchParams.get('on_conflict');
            const merge = conflict ? ` on conflict (${ident(conflict)}) do update set ${keys.map((key) => `${ident(key)} = excluded.${ident(key)}`).join(',')}` : '';
            await run(`insert into ${table} (${keys.map(ident).join(',')}) ${values}${merge}`);
            return { status: 201 };
        }
        const changed = await run(`with v as (${values}) update ${table} set ${keys.map((key) => `${ident(key)} = v.${ident(key)}`).join(',')} from v ${filter.replaceAll(/(where|and) "/g, `$1 ${table}."`)} returning row_to_json(${table}) as r`);
        return { body: changed.map((row) => row.r) };
    });
    return { pg, url, close: async () => { server.closeAllConnections(); server.close(); await pg.close(); } };
}

const MAIN = '100000000000000001';
const BACKUP = '100000000000000002';
const BOT = '100000000000000009';
export const IDS = { MAIN, BACKUP, BOT, MEMBER_ROLE: '200000000000000001', STAFF_ROLE: '200000000000000002', HIGH_ROLE: '200000000000000003', BOT_ROLE: '200000000000000004', LOG: '300000000000000001' };

export async function fakeDiscord() {
    const roles = (guild) => [
        { id: guild, name: '@everyone', position: 0, permissions: '1024', managed: false },
        { id: IDS.MEMBER_ROLE, name: 'Member', position: 1, permissions: '1024', managed: false },
        { id: IDS.STAFF_ROLE, name: 'Moderator', position: 2, permissions: '8192', managed: false },
        { id: IDS.BOT_ROLE, name: 'VNY', position: 5, permissions: String(0x10000000 + 0x1), managed: true },
        { id: IDS.HIGH_ROLE, name: 'Owner', position: 9, permissions: '8', managed: false }
    ];
    const state = {
        users: {}, codes: {}, returnTo: {}, access: {}, refresh: {}, next: null, revoked: [], messages: [], posted: {}, closed: new Set(), roleOutage: 0, calls: [],
        scope: 'identify guilds.join',
        guilds: {
            [MAIN]: { name: 'VNY TOOLS', members: { [BOT]: [IDS.BOT_ROLE] }, bans: new Set() },
            [BACKUP]: { name: 'VNY Backup', members: { [BOT]: [IDS.BOT_ROLE] }, bans: new Set() }
        }
    };
    let serial = 0;
    state.issue = (userId, expiresIn = 604800) => {
        const n = ++serial;
        const tokens = { access_token: `access-${n}`, refresh_token: `refresh-${n}`, expires_in: expiresIn, scope: state.scope, token_type: 'Bearer' };
        state.access[tokens.access_token] = userId;
        state.refresh[tokens.refresh_token] = userId;
        return tokens;
    };
    const fail = (status, code, message, extra) => ({ status, body: { code, message, ...extra } });

    const { server, url } = await listen((req, { pathname, searchParams }, raw) => {
        state.calls.push(`${req.method} ${pathname}`);
        if (pathname === '/authorize') {
            const code = `code-${++serial}`;
            state.codes[code] = state.next;
            state.returnTo[code] = searchParams.get('redirect_uri');
            const target = new URL(searchParams.get('redirect_uri'));
            target.search = new URLSearchParams({ code, ...(searchParams.has('state') ? { state: searchParams.get('state') } : {}) });
            return { status: 302, headers: { Location: target.href } };
        }
        if (pathname === '/oauth2/token/revoke') {
            const user = state.refresh[new URLSearchParams(raw).get('token')];
            state.revoked.push(user);
            return { body: {} };
        }
        if (pathname === '/oauth2/token') {
            const form = new URLSearchParams(raw);
            if (form.get('client_secret') !== 'client-secret') return { status: 401, body: { error: 'invalid_client' } };
            const store = form.get('grant_type') === 'refresh_token' ? state.refresh : state.codes;
            const key = form.get('refresh_token') || form.get('code');
            const user = store[key];
            if (state.returnTo[key] && state.returnTo[key] !== form.get('redirect_uri')) return { status: 400, body: { error: 'invalid_grant' } };
            delete store[key]; // single use, like the real thing
            return user ? { body: state.issue(user) } : { status: 400, body: { error: 'invalid_grant' } };
        }
        const auth = req.headers.authorization || '';
        if (pathname === '/users/@me' && auth.startsWith('Bearer ')) {
            const user = state.access[auth.slice(7)];
            return user ? { body: state.users[user] } : fail(401, 0, '401: Unauthorized');
        }
        if (auth !== 'Bot bot-token') return fail(401, 0, '401: Unauthorized');
        if (pathname === '/users/@me') return { body: { id: BOT, username: 'VNY' } };
        if (pathname === '/users/@me/channels') return { body: { id: `9${JSON.parse(raw).recipient_id}` } };
        const someone = pathname.match(/^\/users\/(\d+)$/);
        if (someone) return state.users[someone[1]] ? { body: state.users[someone[1]] } : fail(404, 10013, 'Unknown User');
        if (pathname === '/users/@me/guilds') return { body: Object.entries(state.guilds).map(([id, g]) => ({ id, name: g.name, icon: null })) };
        const [, channel, messageId] = pathname.match(/^\/channels\/(\d+)\/messages(?:\/(\d+))?$/) || [];
        if (messageId) {
            if (!state.posted[messageId]) return fail(404, 10008, 'Unknown Message');
            if (req.method === 'DELETE') { delete state.posted[messageId]; return { status: 204 }; }
            state.posted[messageId] = { channel, ...JSON.parse(raw) };
            return { body: { id: messageId } };
        }
        if (channel) {
            if (state.closed.has(channel.slice(1))) return fail(403, 50007, 'Cannot send messages to this user');
            const id = String(++serial);
            state.messages.push(JSON.parse(raw));
            state.posted[id] = { channel, ...JSON.parse(raw) };
            return { body: { id } };
        }

        const [, guildId, rest = ''] = pathname.match(/^\/guilds\/(\d+)(\/.*)?$/) || [];
        const guild = state.guilds[guildId];
        if (!guild) return fail(404, 10004, 'Unknown Guild');
        if (rest === '/roles') return { body: roles(guildId) };
        if (rest === '/channels') return { body: [{ id: IDS.LOG, name: 'verify-logs', type: 0, position: 1 }] };
        if (rest === '/members') return { body: Object.keys(guild.members).filter((id) => id > searchParams.get('after')).sort().slice(0, 1000).map((id) => ({ user: { id } })) };

        const [, userId, roleId] = rest.match(/^\/members\/(\d+)(?:\/roles\/(\d+))?$/) || [];
        const member = guild.members[userId];
        if (roleId) {
            if (state.roleOutage > 0) { state.roleOutage -= 1; return fail(503, 0, 'Service Unavailable'); }
            if (!member) return fail(404, 10007, 'Unknown Member');
            guild.members[userId] = req.method === 'PUT' ? [...new Set([...member, roleId])] : member.filter((id) => id !== roleId);
            return { status: 204 };
        }
        if (req.method === 'PUT') {
            const body = JSON.parse(raw);
            if (state.access[body.access_token] !== userId) return fail(403, 50025, 'Invalid OAuth2 access token');
            if (guild.bans.has(userId)) return fail(403, 40007, 'The user is banned from this guild.');
            if (member) return { status: 204 };
            guild.members[userId] = body.roles || [];
            return { status: 201, body: { user: { id: userId } } };
        }
        return member ? { body: { user: { id: userId }, roles: member, joined_at: '2026-01-01T00:00:00Z', nick: null } } : fail(404, 10007, 'Unknown Member');
    });
    return { state, url, close: () => { server.closeAllConnections(); server.close(); } };
}

export const ADMIN = '400000000000000001';
export const SITE = 'http://localhost:4310';

export const testEnv = (supabase, discord) => ({
    DISCORD_BOT_TOKEN: 'bot-token', DISCORD_GUILD_ID: MAIN, DISCORD_CLIENT_ID: BOT, DISCORD_CLIENT_SECRET: 'client-secret',
    SUPABASE_URL: supabase.url, SUPABASE_SERVICE_KEY: 'service', VERIFY_SECRET: 'test-only-secret-that-is-long-enough-000',
    VERIFY_SITE_URL: SITE, AUTHORIZED_USERS: ADMIN, DISCORD_API_BASE: discord.url, DISCORD_AUTHORIZE_URL: `${discord.url}/authorize`
});
