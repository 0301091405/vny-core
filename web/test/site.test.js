import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { after, before, test } from 'node:test';
import { createApp } from '../lib/app.js';
import { decryptToken, encryptToken, sign, unsign } from '../lib/crypto.js';
import { verifyUrl } from '../lib/discord.js';
import { createSite } from '../lib/server.js';
import { ADMIN, fakeDiscord, fakeSupabase, IDS, SITE, testEnv } from './fakes.js';

const WEBSITE = 'https://vnytools.xyz';
let supabase; let discord; let app; let env;
const OLD = (n) => String(400000000000000000n + BigInt(n));
const NEW_ACCOUNT = String((BigInt(Date.now() - 3600_000) - 1420070400000n) << 22n);

before(async () => {
    [supabase, discord] = await Promise.all([fakeSupabase(), fakeDiscord()]);
    env = testEnv(supabase, discord);
    app = createApp(env);
    await supabase.pg.exec(`update verify_settings set role_id = '${IDS.MEMBER_ROLE}', log_channel_id = '${IDS.LOG}'`);
});
after(async () => { discord.close(); await supabase.close(); });

const landsOn = (res, address) => assert.equal(res.headers.get('location'), address);
async function until(check) {
    for (let i = 0; i < 40; i += 1) {
        const found = check();
        if (found) return found;
        await new Promise((r) => setTimeout(r, 25));
    }
    return assert.fail(`never happened: ${check}`);
}
const lastEvent = async () => (await rows('select type from verify_events order by id desc limit 1'))[0].type;
const rows = async (sql) => (await supabase.pg.query(sql)).rows;

// A browser: keeps cookies and follows redirects between site and Discord.
function browser() {
    const cookies = new Map();
    const go = async (path, options = {}) => {
        let url = new URL(path, SITE);
        let init = options;
        for (let hop = 0; hop < 8; hop += 1) {
            if (url.origin !== SITE) {
                const res = await fetch(url, { redirect: 'manual' });
                url = new URL(res.headers.get('location'));
                continue;
            }
            const res = await app(new Request(url, { ...init, headers: { cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; '), ...init.headers } }));
            for (const cookie of res.headers.getSetCookie()) {
                const [, name, value] = cookie.match(/^([^=]+)=([^;]*)/);
                if (value) cookies.set(name, value); else cookies.delete(name);
            }
            if (!res.headers.get('location')) return res;
            url = new URL(res.headers.get('location'), SITE);
            if (url.pathname === '/admin/' || ![SITE, discord.url].includes(url.origin)) return res;
            init = {};
        }
        throw new Error('redirect loop');
    };
    const login = async (id, path = null, extra = {}) => {
        discord.state.users[id] = { id, username: `user${id.slice(-3)}`, global_name: null, avatar: null, ...extra };
        discord.state.next = id;
        return go(path || verifyUrl({ clientId: IDS.BOT, redirectUrl: `${SITE}/callback`, authorizeUrl: env.DISCORD_AUTHORIZE_URL }));
    };
    const api = async (path, method = 'GET', body = undefined, headers = {}) => {
        const res = await go(`/api/admin${path}`, { method, headers: { origin: SITE, ...headers }, body: body && JSON.stringify(body) });
        return { status: res.status, data: await res.json() };
    };
    return { cookies, go, login, api };
}
async function adminBrowser() {
    const b = browser();
    await b.login(ADMIN, '/login/admin');
    return b;
}

test('member in the server verifies and gets the role', async () => {
    discord.state.guilds[IDS.MAIN].members[OLD(10)] = [];
    const res = await browser().login(OLD(10), null, { global_name: '<b>Ada</b>' });
    assert.equal(res.headers.get('location'), WEBSITE, 'on to the main website, no page of our own');
    assert.deepEqual(discord.state.guilds[IDS.MAIN].members[OLD(10)], [IDS.MEMBER_ROLE]);
    const [row] = await rows(`select * from verify_members where user_id = '${OLD(10)}'`);
    assert.equal(row.role_state, 'granted');
    assert.equal(row.in_guild, true);
    assert.ok(!row.refresh_token_enc.includes('refresh-'), 'token is not stored in the clear');
    assert.match(decryptToken(env.VERIFY_SECRET, OLD(10), row.refresh_token_enc), /^refresh-/);
    assert.equal(discord.state.messages.at(-1).embeds[0].title, 'Member verified');
});

test('person outside the server is added with the role', async () => {
    await browser().login(OLD(11));
    assert.deepEqual(discord.state.guilds[IDS.MAIN].members[OLD(11)], [IDS.MEMBER_ROLE]);
});

test('verifying again keeps the first date and rotates tokens', async () => {
    const read = () => rows(`select verified_at, token_rev from verify_members where user_id = '${OLD(11)}'`).then((r) => r[0]);
    const first = await read();
    await browser().login(OLD(11));
    const second = await read();
    assert.deepEqual(second.verified_at, first.verified_at);
    assert.notEqual(second.token_rev, first.token_rev);
});

test('new, blocked and banned accounts are refused and leave no tokens', async () => {
    await supabase.pg.exec('update verify_settings set min_account_age_days = 7');
    landsOn(await browser().login(NEW_ACCOUNT), WEBSITE);
    assert.equal(await lastEvent(), 'refused_new_account');
    await supabase.pg.exec(`update verify_settings set min_account_age_days = 0; insert into verify_blocks (user_id, blocked_by) values ('${OLD(12)}', 'x')`);
    landsOn(await browser().login(OLD(12)), WEBSITE);
    assert.equal(await lastEvent(), 'refused_blocked');
    discord.state.guilds[IDS.MAIN].bans.add(OLD(13));
    landsOn(await browser().login(OLD(13)), WEBSITE);
    assert.equal(await lastEvent(), 'refused_banned');
    assert.equal((await rows(`select 1 from verify_members where user_id in ('${NEW_ACCOUNT}', '${OLD(12)}', '${OLD(13)}')`)).length, 0);
});

test('role outage leaves the member pending instead of failing', async () => {
    discord.state.guilds[IDS.MAIN].members[OLD(14)] = [];
    discord.state.roleOutage = 1;
    assert.equal((await browser().login(OLD(14))).headers.get('location'), WEBSITE);
    assert.equal((await rows(`select role_state from verify_members where user_id = '${OLD(14)}'`))[0].role_state, 'pending');
});

test('dashboard sign-in started in another browser is rejected, before Discord is asked', async () => {
    const victim = browser();
    discord.state.codes['admin-code'] = ADMIN;
    const calls = discord.state.calls.length;
    for (const state of [sign(env.VERIFY_SECRET, 'state', { flow: 'admin', id: 'attacker' }, 600), 'x', '']) {
        landsOn(await victim.go(`/callback?code=admin-code&state=${state}`), '/admin/?problem=unfinished');
    }
    assert.equal(discord.state.calls.length, calls);
    // Without a state it is a verification, never a way into the dashboard.
    await victim.go('/callback?code=admin-code');
    assert.ok(!victim.cookies.has('admin'));
});

test('approval can return through another website that forwards to us', async () => {
    const other = createApp({ ...env, VERIFY_REDIRECT_URL: 'https://shop.test/verify/callback' });
    discord.state.users[OLD(30)] = { id: OLD(30), username: 'u', global_name: null, avatar: null };
    discord.state.next = OLD(30);
    const url = verifyUrl({ clientId: IDS.BOT, redirectUrl: 'https://shop.test/verify/callback', authorizeUrl: env.DISCORD_AUTHORIZE_URL });
    const back = new URL((await fetch(url, { redirect: 'manual' })).headers.get('location'));
    assert.equal(back.origin + back.pathname, 'https://shop.test/verify/callback');
    const res = await other(new Request(`${SITE}/callback${back.search}`));
    assert.equal(res.headers.get('location'), WEBSITE);
    assert.deepEqual(discord.state.guilds[IDS.MAIN].members[OLD(30)], [IDS.MEMBER_ROLE]);
});

test('dashboard sign-in returns through the same address', async () => {
    const other = createApp({ ...env, VERIFY_REDIRECT_URL: 'https://shop.test/verify/callback' });
    discord.state.users[ADMIN] ||= { id: ADMIN, username: 'admin', global_name: null, avatar: null };
    discord.state.next = ADMIN;
    const start = await other(new Request(`${SITE}/login/admin`));
    const cookie = start.headers.getSetCookie()[0].split(';')[0];
    const back = new URL((await fetch(start.headers.get('location'), { redirect: 'manual' })).headers.get('location'));
    assert.equal(back.origin + back.pathname, 'https://shop.test/verify/callback');
    const signedIn = await other(new Request(`${SITE}/callback${back.search}`, { headers: { cookie } }));
    assert.match(signedIn.headers.get('location'), /\/admin/);
    assert.ok(signedIn.headers.getSetCookie().some((c) => /admin=[^;]+/.test(c)));
});

test('a used or made-up code verifies nobody', async () => {
    const count = async () => (await rows('select 1 from verify_members')).length;
    const before = await count();
    landsOn(await browser().go('/callback?code=nope'), WEBSITE);
    landsOn(await browser().go('/callback?error=access_denied'), WEBSITE);
    assert.equal(await count(), before);
});

test('signed values: tampering, wrong purpose and expiry all fail', () => {
    const s = env.VERIFY_SECRET;
    const value = sign(s, 'admin', { id: '1' }, 60);
    assert.equal(unsign(s, 'admin', value).id, '1');
    assert.equal(unsign(s, 'state', value), null);
    assert.equal(unsign(s, 'admin', `x${value}`), null);
    assert.equal(unsign(s, 'admin', sign(s, 'admin', { id: '1' }, -1)), null);
    assert.throws(() => decryptToken(s, 'other-user', encryptToken(s, 'user', 'secret')));
});

test('dashboard is closed to outsiders and cross-site writes', async () => {
    const outsider = browser();
    assert.equal((await outsider.api('/members')).status, 401);
    landsOn(await outsider.login(OLD(10), '/login/admin'), '/admin/?problem=no_access');
    assert.ok(!outsider.cookies.has('admin'));
    assert.equal((await outsider.api('/members')).status, 401);
    const admin = await adminBrowser();
    assert.equal((await admin.api('/me')).data.id, ADMIN);
    assert.equal((await admin.api('/blocks', 'POST', { user_id: OLD(10) }, { origin: 'https://evil.test' })).status, 403);
});

test('dashboard search, detail and overview never expose tokens', async () => {
    const admin = await adminBrowser();
    const found = await admin.api(`/members?q=${OLD(10)}`);
    assert.equal(found.data.total, 1);
    assert.equal((await admin.api('/members?q=%25')).data.total, 0, 'wildcards are literal');
    const detail = await admin.api(`/members/${OLD(10)}`);
    assert.deepEqual(detail.data.live.roles, ['Member']);
    const overview = await admin.api('/overview');
    assert.equal(overview.data.stats.series.length, 30);
    assert.equal(overview.data.stats.series.at(-1).n, overview.data.stats.total);
    assert.ok(overview.data.health.includes('bot_offline'));
    assert.ok(!/token|_enc|v1\./.test(JSON.stringify([found, detail, overview])));
});

test('settings refuse roles that would hand out power', async () => {
    const admin = await adminBrowser();
    const save = (role_id) => admin.api('/settings', 'PUT', { enabled: true, role_id, log_channel_id: IDS.LOG, min_account_age_days: 0 });
    assert.equal((await save(IDS.STAFF_ROLE)).status, 400);
    assert.equal((await save(IDS.HIGH_ROLE)).status, 400);
    assert.equal((await save(IDS.MEMBER_ROLE)).status, 200);
});

test('blocking removes the role and bulk reports failures', async () => {
    const admin = await adminBrowser();
    assert.equal((await admin.api(`/members/${OLD(11)}`, 'POST', { action: 'block', reason: 'alt' })).status, 200);
    assert.deepEqual(discord.state.guilds[IDS.MAIN].members[OLD(11)], []);
    const bulk = await admin.api('/bulk', 'POST', { action: 'grant_role', ids: [OLD(10), OLD(99)] });
    assert.equal(bulk.data.done, 1);
    assert.equal(bulk.data.failed[0].id, OLD(99));
    assert.equal((await admin.api(`/members/${ADMIN}`, 'POST', { action: 'block' })).status, 400);
    await admin.api(`/blocks/${OLD(11)}`, 'DELETE');
});

test('restore needs the exact server name and a safe role, and can be cancelled', async () => {
    const admin = await adminBrowser();
    const start = (body) => admin.api('/restores', 'POST', { guild_id: IDS.BACKUP, confirm: 'VNY Backup', ...body });
    assert.equal((await start({ confirm: 'vny' })).status, 400);
    assert.equal((await start({ guild_id: '999999999999999999' })).status, 400);
    assert.equal((await start({ role_id: IDS.STAFF_ROLE })).status, 400);
    const job = await start({ role_id: IDS.MEMBER_ROLE });
    assert.equal(job.status, 200);
    assert.equal((await start({})).status, 409);
    const list = await admin.api('/restores');
    assert.equal(list.data.jobs[0].pending, job.data.total);
    await supabase.pg.exec(`update verify_restore_items set status = 'failed', error = 'banned' where user_id = '${OLD(10)}'`);
    assert.deepEqual((await admin.api(`/restores/${job.data.id}/failures`)).data, [{ user_id: OLD(10), error: 'banned', verify_members: { username: 'user010' } }]);
    assert.equal((await admin.api(`/restores/${job.data.id}/cancel`, 'POST', {})).status, 200);
    assert.equal((await admin.api(`/restores/${job.data.id}/cancel`, 'POST', {})).status, 409);
    const events = (await admin.api('/events')).data;
    assert.equal(events[0].type, 'restore_cancelled');
    assert.ok((await admin.api(`/events?before=${events[0].id}`)).data.every((e) => e.id < events[0].id));
    assert.equal((await admin.api(`/members/${OLD(10)}`, 'POST', { action: 'check' })).data.active, true);
});

test('owners add and remove admins, added admins cannot hand out access', async () => {
    const owner = await adminBrowser();
    const helper = OLD(40);
    const guest = browser();
    landsOn(await guest.login(helper, '/login/admin'), '/admin/?problem=no_access');
    assert.equal((await owner.api('/admins', 'POST', { user_id: '1' })).status, 400);
    assert.equal((await owner.api('/admins', 'POST', { user_id: OLD(41) })).status, 404);
    assert.equal((await owner.api('/admins', 'POST', { user_id: ADMIN })).status, 400);
    assert.deepEqual(await owner.api('/admins', 'POST', { user_id: helper }), { status: 200, data: { name: `user${helper.slice(-3)}` } });

    await guest.login(helper, '/login/admin');
    assert.deepEqual(await guest.api('/me').then((r) => [r.status, r.data.owner]), [200, false]);
    assert.equal((await guest.api('/members')).status, 200);
    const list = await guest.api('/admins');
    assert.deepEqual([list.data.owners.map((o) => o.user_id), list.data.admins.map((a) => a.user_id), list.data.canEdit], [[ADMIN], [helper], false]);
    assert.equal((await guest.api('/admins', 'POST', { user_id: OLD(10) })).status, 403);
    assert.equal((await guest.api(`/admins/${helper}`, 'DELETE')).status, 403);
    assert.equal((await owner.api('/blocks', 'POST', { user_id: helper })).status, 400, 'an admin cannot be blocked');

    assert.equal((await owner.api(`/admins/${helper}`, 'DELETE')).status, 200);
    assert.equal((await guest.api('/members')).status, 401, 'access ends at once');
    assert.equal((await owner.api(`/admins/${helper}`, 'DELETE')).status, 404);
});

test('the pulse moves when someone verifies', async () => {
    const admin = await adminBrowser();
    const first = (await admin.api('/pulse')).data.event;
    assert.equal((await admin.api('/pulse')).data.event, first);
    await browser().login(OLD(42));
    assert.ok((await admin.api('/pulse')).data.event > first);
});

test('custom settings reach the message, the rules and the direct message', async () => {
    const admin = await adminBrowser();
    const base = { enabled: true, role_id: IDS.MEMBER_ROLE, log_channel_id: IDS.LOG, min_account_age_days: 0 };
    const save = (custom) => admin.api('/settings', 'PUT', { ...base, custom });
    const loaded = (await admin.api('/settings')).data;
    assert.equal(loaded.custom.panel_text, loaded.defaults.panel_text);

    for (const bad of [{ redirect_url: 'javascript:alert(1)' }, { redirect_url: 'http://x.test' }, { panel_image: 'nope' }, { panel_color: 'red' }, { panel_text: 'x'.repeat(3501) }]) {
        assert.equal((await save(bad)).status, 400, JSON.stringify(bad).slice(0, 60));
    }
    assert.equal((await admin.api('/panel', 'POST', { channel_id: '1' })).status, 400);
    const { data: posted } = await admin.api('/panel', 'POST', { channel_id: IDS.LOG });
    assert.equal(discord.state.posted[posted.panel_message_id].embeds[0].description, loaded.defaults.panel_text);

    const changed = await save({
        ...loaded.custom, panel_text: 'Hello', panel_button: 'Go', panel_color: '#ff0000', panel_logo: false, redirect_url: 'https://shop.test/welcome',
        dm_text: 'Hi {user}', require_avatar: true, log_refused: true, unknown: 'x'
    });
    assert.deepEqual(changed.data, { ok: true });
    const live = discord.state.posted[posted.panel_message_id];
    assert.deepEqual([live.embeds[0].description, live.embeds[0].color, live.embeds[0].thumbnail, live.components[0].components[0].label], ['Hello', 0xff0000, undefined, 'Go']);
    const [{ custom }] = await rows('select custom from verify_settings');
    assert.ok(!('panel_footer' in custom) && !('unknown' in custom), 'only real changes are stored');

    landsOn(await browser().login(OLD(43)), WEBSITE);
    assert.equal(await lastEvent(), 'refused_no_avatar');
    assert.ok(discord.state.messages.some((m) => m.embeds?.[0].title === 'Verification refused'));
    discord.state.guilds[IDS.MAIN].members[OLD(43)] = [];
    assert.equal((await browser().login(OLD(43), null, { avatar: 'a' })).headers.get('location'), 'https://shop.test/welcome');
    await until(() => discord.state.messages.some((m) => m.content === `Hi <@${OLD(43)}>`));

    const second = (await admin.api('/panel', 'POST', { channel_id: IDS.LOG })).data;
    assert.ok(!discord.state.posted[posted.panel_message_id] && discord.state.posted[second.panel_message_id], 'the old message is replaced');
    delete discord.state.posted[second.panel_message_id];
    assert.match((await save({ panel_text: 'Again' })).data.warning, /not updated/);
    assert.equal((await save({ join_missing: false })).status, 200);
    landsOn(await browser().login(OLD(44)), WEBSITE);
    assert.equal(await lastEvent(), 'verified');
    assert.ok(!discord.state.guilds[IDS.MAIN].members[OLD(44)]);
    assert.equal((await save({})).status, 200);
    assert.deepEqual((await rows('select custom from verify_settings'))[0].custom, {});
});

test('a refused member reads the reason in Discord, and only there', async () => {
    const quick = createApp(env, { noteMs: 150 });
    const attempt = async (id) => {
        discord.state.users[id] = { id, username: 'u', global_name: null, avatar: null };
        discord.state.next = id;
        const url = verifyUrl({ clientId: IDS.BOT, redirectUrl: `${SITE}/callback`, authorizeUrl: env.DISCORD_AUTHORIZE_URL });
        const back = (await fetch(url, { redirect: 'manual' })).headers.get('location');
        landsOn(await quick(new Request(back)), WEBSITE);
    };
    const said = (id, channel) => Object.values(discord.state.posted).filter((m) => m.channel === channel && (channel !== IDS.LOG || m.content?.includes(id)));
    await supabase.pg.exec(`update verify_settings set enabled = false, panel_channel_id = '${IDS.LOG}'`);

    await attempt(OLD(50));
    await until(() => said(OLD(50), `9${OLD(50)}`).length === 1);
    await attempt(OLD(50));
    assert.match(said(OLD(50), `9${OLD(50)}`)[0].content, /VNY TOOLS verification[^]*paused/);

    discord.state.closed.add(OLD(51)).add(OLD(52));
    discord.state.guilds[IDS.MAIN].members[OLD(51)] = [];
    await attempt(OLD(51));
    const [note] = await until(() => { const notes = said(OLD(51), IDS.LOG); return notes.length && notes; });
    assert.deepEqual(note.allowed_mentions, { users: [OLD(51)] });
    await until(() => !said(OLD(51), IDS.LOG).length);

    await attempt(OLD(52)); // not in the server: nobody to mention
    await supabase.pg.exec(`update verify_settings set custom = '{"tell_member": false}'`);
    await attempt(OLD(53));
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(said(OLD(52), IDS.LOG).length + said(OLD(53), `9${OLD(53)}`).length, 0);
    assert.equal(said(OLD(50), `9${OLD(50)}`).length, 1, 'the same reason is not repeated within a minute');
    await supabase.pg.exec("update verify_settings set enabled = true, custom = '{}'");
});

test('csv export neutralises formulas', async () => {
    discord.state.guilds[IDS.MAIN].members[OLD(15)] = [];
    await browser().login(OLD(15), null, { global_name: '=cmd()"x' });
    const csv = await (await (await adminBrowser()).go('/api/admin/export')).text();
    assert.ok(csv.includes(`"'=cmd()""x"`));
});

test('deleting a record revokes Discord access', async () => {
    const admin = await adminBrowser();
    assert.equal((await admin.api(`/members/${OLD(15)}`, 'POST', { action: 'delete' })).status, 200);
    assert.equal((await rows(`select 1 from verify_members where user_id = '${OLD(15)}' union all select 1 from verify_events where user_id = '${OLD(15)}'`)).length, 0);
    assert.ok(discord.state.revoked.includes(OLD(15)));
});

test('blocking someone without a record still takes the role away', async () => {
    discord.state.guilds[IDS.MAIN].members[OLD(20)] = [IDS.MEMBER_ROLE];
    const admin = await adminBrowser();
    assert.equal((await admin.api('/blocks', 'POST', { user_id: OLD(20) })).status, 200);
    assert.deepEqual(discord.state.guilds[IDS.MAIN].members[OLD(20)], []);
    assert.equal((await admin.api('/blocks', 'POST', { user_id: OLD(21) })).status, 200, 'not in the server is fine');
});

test('database is closed to the public Supabase roles', async () => {
    for (const role of ['anon', 'authenticated']) {
        for (const sql of ['select * from verify_members', 'select * from order_claims', 'select verify_stats()', "select verify_search('')"]) {
            await assert.rejects(supabase.pg.transaction(async (tx) => { await tx.exec(`set local role ${role}`); await tx.query(sql); }), /permission denied/);
        }
    }
});

test('http server: files, traversal, headers and oversized bodies', async () => {
    const server = createServer(createSite(env));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const send = (path, method = 'GET', body = undefined, headers = {}) => new Promise((resolve, reject) => {
        const req = httpRequest({ port: server.address().port, host: '127.0.0.1', path, method, headers, agent: false }, (res) => {
            let text = '';
            res.on('data', (chunk) => { text += chunk; }).on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
        });
        req.on('error', reject);
        req.end(body);
    });
    try {
        const admin = await send('/admin');
        assert.equal(admin.status, 200);
        assert.match(admin.headers['content-security-policy'], /script-src 'self'/);
        for (const path of ['/../lib/app.js', '/..%2flib%2fapp.js', '/%2e%2e/package.json', '/admin/..\\..\\lib\\app.js']) {
            assert.ok(!(await send(path)).text.includes('createDb'), path);
        }
        for (const path of ['/.//admin/index.html', '/admin/index.html', '/base.css', '/', '/login/admin', '/nope', '/api/admin/me']) {
            const { headers } = await send(path);
            assert.ok(headers['strict-transport-security'] && headers['x-frame-options'] === 'DENY', path);
            if (/html/.test(headers['content-type'])) assert.match(headers['content-security-policy'], /default-src 'none'.*frame-ancestors 'none'/, path);
        }
        assert.match((await send('/login/admin')).headers['set-cookie'][0], /^state=.*HttpOnly; SameSite=Lax/);
        assert.equal((await send('/api/admin/blocks', 'POST', 'x'.repeat(70_000))).status, 413);
        assert.equal((await send('//')).status < 500, true);
        const from = (ip, path = '/callback') => send(path, 'GET', undefined, { 'cf-connecting-ip': ip }).then((r) => r.status);
        const flood = await Promise.all(Array.from({ length: 40 }, (_, i) => from(`2a00:1:2:3::${i}`)));
        assert.equal(flood.filter((status) => status === 429).length, 10, 'one IPv6 network counts as one visitor');
        assert.equal(await from('203.0.113.5'), 303, 'others are not affected');
        assert.equal(await from('2a00:1:2:3::1', '/admin'), 200, 'only sign-in is closed');
    } finally {
        server.close();
    }
});

test('members never get a page of ours', async () => {
    for (const path of ['/', '/done', '/login', '/unlink', '/logout', '/privacy', '/nope', '/callback', '/callback?error=access_denied']) {
        const res = await app(new Request(SITE + path));
        landsOn(res, WEBSITE);
        assert.equal(await res.text(), '', path);
    }
    assert.equal((await app(new Request(`${SITE}/`, { method: 'POST' }))).status, 405);
    assert.equal((await createApp({})(new Request(SITE))).status, 503);
});
