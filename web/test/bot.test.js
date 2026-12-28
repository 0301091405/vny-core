// Security rules of the bot itself, run with stand-ins for Discord and the store API.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fakeSupabase } from './fakes.js';

const CUSTOMER = '700000000000000001';
const STAFF = '700000000000000002';
const OWNER_ROLE = '700000000000000003';
const MEMBER = '700000000000000004';
const REPORTS = '800000000000000001';
let supabase; let dir; let mod;
const realFetch = globalThis.fetch;
const orders = {};

before(async () => {
    [supabase, dir] = await Promise.all([fakeSupabase(), mkdtemp(join(tmpdir(), 'vny-'))]);
    Object.assign(process.env, {
        DATA_DIR: dir, STORE_MIRROR: '0', DISCORD_GUILD_ID: '1', DISCORD_BOT_TOKEN: `${Buffer.from('111111111111111111').toString('base64')}.x.y`,
        VERIFY_SUPABASE_URL: supabase.url, VERIFY_SUPABASE_KEY: 'service', VERIFY_SECRET: 'k'.repeat(64), DISCORD_CLIENT_SECRET: 's', VERIFY_SITE_URL: 'https://x.test',
        SELLHUB_API_KEY: 'k', AUTHORIZED_USERS: '99', DISCORD_CUSTOMER_ROLE_ID: CUSTOMER, TICKET_STAFF_ROLE_ID: STAFF, OWNER_ROLE_ID: OWNER_ROLE,
        VERIFY_ROLE_ID: MEMBER, REPORT_CHANNEL_ID: REPORTS
    });
    globalThis.fetch = async (url, init) => {
        const id = String(url).match(/sellhub\/invoices\/(.+)$/)?.[1];
        return id ? Response.json({ data: orders[id] || {} }) : realFetch(url, init);
    };
    const load = (path) => import(`../../src/${path}.js`);
    mod = {
        claims: await load('claims/index'), moderation: await load('moderation/index'), roles: await load('roles/index'),
        welcome: await load('welcome/index'), giveaways: await load('giveaways/index'), store: await load('store'), tickets: await load('tickets/index'),
        logs: await load('events/messageLogs'), quiet: await load('utils/quietDelete'), utility: await load('utility/index'),
        automod: await load('moderation/automod'), verify: await load('verify/index'), text: await load('utils/text'), intervals: await load('utils/intervals'),
        servers: await load('utils/servers'), interactions: await load('events/interactionCreate')
    };
});
after(async () => { mod?.intervals.clearAllIntervals(); globalThis.fetch = realFetch; await supabase.close(); await rm(dir, { recursive: true, force: true }); });

const has = (...flags) => ({ has: (flag) => flags.includes(flag) });
const MANAGE_ROLES = 1n << 28n; const KICK = 1n << 1n; const MANAGE_GUILD = 1n << 5n; const MANAGE_MESSAGES = 1n << 13n;
const role = (id, position, bitfield = 0n) => ({ id, position, managed: false, name: `role${id}`, permissions: { bitfield } });

function server() {
    const roles = [role(CUSTOMER, 3), role(STAFF, 4, KICK), role(OWNER_ROLE, 8, 8n), role(MEMBER, 2), role('fan', 1), role('high', 7)];
    const guild = {
        id: '1', ownerId: '50', name: 'VNY', members: {}, done: [],
        roles: { cache: new Map(roles.map((r) => [r.id, r])) }, channels: { cache: new Map(), fetch: async () => null }
    };
    const people = {
        low: person(guild, 'low', 5, has(MANAGE_ROLES, KICK)), boss: person(guild, 'boss', 9), user: person(guild, 'user', 1), 50: person(guild, '50', 0)
    };
    guild.members = {
        me: { roles: { highest: { position: 12 } } },
        fetch: async (id) => { if (people[id]) return people[id]; throw Object.assign(new Error('Unknown Member'), { code: 10007 }); },
        ban: async (id) => { guild.done.push(`ban ${id}`); }
    };
    return { guild, people };
}
function person(guild, id, position, permissions = has()) {
    const held = new Set();
    return {
        id, guild, permissions, held, user: { id, tag: id },
        roles: {
            highest: { position }, cache: held,
            add: async (r) => { held.add(r); }, remove: async (r) => { held.delete(r); }
        },
        kick: async () => { guild.done.push(`kick ${id}`); }, timeout: async () => { guild.done.push(`timeout ${id}`); }
    };
}
function command(guild, member, commandName, options = {}, sub = '') {
    const out = [];
    return {
        out, guild, member, commandName, user: { id: member.id, tag: member.id }, client: { users: { fetch: async () => null } },
        options: {
            getUser: (k) => (options[k] ? { id: options[k], tag: options[k] } : null), getString: (k) => options[k] ?? null, getInteger: () => null,
            getRole: () => guild.roles.cache.get(options.role), getSubcommand: () => sub, getChannel: () => null
        },
        reply: async (p) => { out.push(p.content ?? p); }, editReply: async (p) => { out.push(p.content ?? p); }, deferReply: async () => {}
    };
}

test('moderators cannot touch people or roles above them', async () => {
    const { guild, people } = server();
    const run = async (...args) => { const i = command(guild, ...args); await mod.moderation.handleModerationCommand(i); return i.out.join(' '); };
    assert.match(await run(people.low, 'kick', { user: 'boss' }), /below your highest role/);
    assert.match(await run(people.low, 'kick', { user: '50' }), /below your highest role/, 'server owner');
    assert.match(await run(people.low, 'role', { user: 'low', role: 'high' }, 'add'), /below your highest role/);
    assert.match(await run(people.low, 'role', { user: 'low', role: OWNER_ROLE }, 'add'), /below your highest role/);
    assert.deepEqual([guild.done, people.low.held.size], [[], 0]);
    assert.match(await run(people.low, 'kick', { user: 'user' }), /Kicked/);
    assert.match(await run(people.low, 'role', { user: 'user', role: 'fan' }, 'add'), /Added/);
    people.low.permissions = has(1n << 2n);
    assert.match(await run(people.low, 'ban', { user: 'gone' }), /Banned/, 'someone who already left can still be banned');
});

test('self roles and autorole refuse roles that give power or replace buying and verifying', async () => {
    const { guild, people } = server();
    const admin = people.boss; admin.permissions = has(MANAGE_GUILD, MANAGE_ROLES);
    for (const id of [CUSTOMER, STAFF, OWNER_ROLE, MEMBER]) {
        for (const [name, handle, sub] of [['selfrole', mod.roles.handleSelfroleSlash, 'add'], ['autorole', mod.welcome.handleWelcomeSlash, 'set']]) {
            const i = command(guild, admin, name, { role: id }, sub);
            await handle(i);
            assert.doesNotMatch(i.out.join(), /^(Added|New members will)/, `${name} ${id}`);
        }
    }
    const i = command(guild, admin, 'selfrole', { role: 'fan' }, 'add');
    await mod.roles.handleSelfroleSlash(i);
    assert.match(i.out[0], /^Added/);
    const click = { ...command(guild, people.user, ''), customId: 'selfrole:toggle:fan' };
    await mod.roles.handleSelfroleButton(click);
    assert.ok(people.user.held.has('fan'));
    people.user.held.clear();
    guild.roles.cache.get('fan').permissions.bitfield = 8n;
    await mod.roles.handleSelfroleButton(click);
    assert.equal(people.user.held.size, 0, 'the role became an admin role after it was offered');
});

test('one order, one Customer role', async () => {
    const { guild } = server();
    const id = (n) => `aaaaaaaa-0000-0000-0000-00000000000${n}`;
    Object.assign(orders, { [id(1)]: { status: 'completed' }, [id(2)]: { paid: true, status: 'refunded' }, [id(3)]: { status: 'completed' } });
    const claim = async (who, order) => {
        const i = { ...command(guild, who, ''), fields: { getTextInputValue: () => order } };
        await mod.claims.handleClaimModal(i);
        return i.out[0];
    };
    const people = [1, 2, 3, 4].map((n) => person(guild, `90000000000000000${n}`, 1));
    await Promise.all(people.map((p, n) => claim(p, n % 2 ? id(1).toUpperCase() : id(1))));
    assert.equal(people.filter((p) => p.held.has(CUSTOMER)).length, 1);
    const buyer = person(guild, '900000000000000009', 1);
    assert.match(await claim(buyer, id(2)), /refunded/);
    buyer.roles.add = async () => { throw new Error('Missing Permissions'); };
    await claim(buyer, id(3));
    assert.equal((await supabase.pg.query(`select 1 from order_claims where order_id = '${id(3)}'`)).rows.length, 0, 'a failed role does not use up the order');
    for (let n = 0; n < 3; n += 1) await claim(buyer, id(9));
    assert.match(await claim(buyer, id(3)), /Too many tries/);
});

test('staff notes stay with staff, and the report proof leaves no trace', async () => {
    const { guild } = server();
    const listeners = {};
    mod.logs.bindMessageLogs({ on: (name, fn) => { listeners[name] = fn; }, guilds: { cache: new Map() } });
    const message = (extra) => ({ id: '1', guild, channelId: 'c', author: { id: 'user', tag: 'user' }, attachments: new Map(), content: 'secret', ...extra });
    const snipe = async () => {
        const i = { ...command(guild, { ...person(guild, 'mod', 5, has(MANAGE_MESSAGES)) }, 'snipe'), channelId: 'c' };
        await mod.utility.handleUtilitySlash(i);
        return i.out[0];
    };
    let removed = 0;
    const proof = message({ delete: async () => { removed += 1; } });
    await mod.quiet.deleteQuietly(proof);
    await listeners.messageDelete(proof);
    assert.equal(removed, 1);
    assert.equal(await snipe(), 'Nothing to snipe in this channel.');

    const sent = { log: [], dm: [] };
    const read = (p) => p.files.map((f) => f.attachment.toString()).join('');
    const log = { id: 'log', send: async (p) => { sent.log.push(read(p)); }, isTextBased: () => true };
    const history = new Map(['hello', '$note he looks suspicious', 'bye'].map((content, n) => [String(n), {
        id: String(n), content, createdTimestamp: n, attachments: new Map(), embeds: [], author: { tag: 'x' }
    }]));
    history.last = () => ({ id: '0' });
    const channel = { id: 't', messages: { fetch: async () => history }, send: async () => {}, delete: async () => {} };
    guild.channels.fetch = async (id) => ({ t: channel, log })[id] || null;
    await mod.store.patchGuildConfig({ transcriptChannelId: 'log', ticketLogChannelId: '' });
    await mod.store.mutate((d) => {
        d.tickets.t = { id: 1, channelId: 't', userId: 'user', category: 'support', priority: 'normal', form: {}, notes: [{ tag: 'mod', text: 'known scammer' }], closed: false, createdAt: 1, lastActivity: 1 };
    });
    const opener = person(guild, 'user', 1);
    await mod.tickets.handleTicketMessage({
        content: '$close', channelId: 't', guild, author: { id: 'user', tag: 'user' }, member: opener, reply: async () => {},
        client: { user: { id: 'bot' }, users: { fetch: async () => ({ send: async (p) => { sent.dm.push(read(p)); } }) } }
    });
    assert.match(sent.log[0], /known scammer/);
    assert.match(sent.dm[0], /hello[^]*bye/);
    assert.doesNotMatch(sent.dm[0], /known scammer|suspicious|Staff notes/);
});

test('an invite edited into an old message is removed, normal edits are not', async () => {
    const { guild, people } = server();
    let removed = 0;
    const edit = (content) => mod.automod.handleAutomod({
        guild, member: people.user, author: { id: 'user' }, content, delete: async () => { removed += 1; },
        channel: { id: 'c', permissionsFor: () => ({ has: () => true }) }, mentions: { users: { size: 0 }, roles: { size: 0 } }
    }, { edited: true });
    for (let n = 0; n < 10; n += 1) assert.equal(await edit('fixed a typo'), false);
    assert.equal(await edit('join discord.gg/abc'), true);
    assert.equal(removed, 1);
});

test('the panel button opens the permission window of Discord, not a website', () => {
    const { embeds: [embed], components: [row] } = mod.verify.buildPanel();
    const buttons = row.components;
    assert.equal(buttons.length, 1);
    const url = new URL(buttons[0].url);
    assert.equal(url.origin + url.pathname, 'https://discord.com/oauth2/authorize');
    assert.deepEqual(Object.fromEntries(url.searchParams), {
        client_id: '111111111111111111', response_type: 'code', redirect_uri: 'https://x.test/callback', scope: 'identify guilds.join'
    });
    assert.ok(!JSON.stringify(embed).includes('x.test'));
});

test('links in anonymous posts show where they go', () => {
    assert.ok(!mod.text.plainLinks('[Free key](https://evil.test)').includes(']('));
});

test('the bot leaves servers of strangers and keeps those of the owners', async () => {
    const left = [];
    const guild = (id, ownerId, available = true) => [id, { id, ownerId, available, leave: async () => { left.push(id); } }];
    const client = (...guilds) => ({ guilds: { cache: new Map(guilds) } });
    await mod.servers.leaveForeignServers(client(guild('1', '50'), guild('2', '666'), guild('3', '99'), guild('4', '50'), guild('5', undefined, false)));
    assert.deepEqual(left, ['2'], 'main, owned by an admin, owned by the main owner and unreachable ones stay');
    await mod.servers.leaveForeignServers(client(guild('6', '666')));
    assert.deepEqual(left, ['2'], 'nothing is left while the main server is out of reach');
});

test('buttons from another server do nothing, and errors stay vague', async () => {
    let handle;
    mod.interactions.bindInteractions({ on: (_, fn) => { handle = fn; } });
    const press = async (guildId) => {
        const out = [];
        await handle({
            guildId, isChatInputCommand: () => { throw new Error('connect https://secret-host.test'); },
            reply: async (p) => { out.push(p.content); }
        });
        return out.join();
    };
    assert.equal(await press('2'), '');
    assert.equal(await press('1'), 'Error: Something went wrong. Try again in a moment.');
    assert.notEqual(await press(null), '', 'direct messages still work');
});

test('settings and records survive a restart with an empty disk', async () => {
    process.env.STORE_REMOTE = '1';
    const start = async (name) => {
        process.env.DATA_DIR = join(dir, name);
        const store = await import(`../../src/store.js?${name}`);
        await store.initStore();
        return store;
    };
    const row = async () => (await supabase.pg.query('select data from bot_store')).rows[0].data;
    try {
        const first = await start('first');
        await first.patchGuildConfig({ autoroleId: 'fan', welcomeMessage: 'hi \0 \ud800' });
        await first.mutate((d) => { d.ticketCounter = 74; d.cases.push({ id: 1 }); d.blacklist.push('5'); });
        await first.flushStore();
        assert.equal(typeof await row(), 'object', 'kept as an object, not as text');

        const second = await start('second');
        assert.deepEqual([second.getGuildConfig().autoroleId, second.getStore().ticketCounter, second.getStore().cases.length, second.isBlacklisted('5')], ['fan', 74, 1, true]);
        assert.ok(second.getGuildConfig().categories.support, 'defaults are still filled in');

        // The old container is still running for a moment during a deploy.
        await second.mutate((d) => { d.ticketCounter = 75; });
        await second.flushStore();
        await first.mutate((d) => { d.ticketCounter = 1; });
        await first.flushStore();
        assert.equal((await row()).ticketCounter, 75);
    } finally {
        delete process.env.STORE_REMOTE;
        process.env.DATA_DIR = dir;
    }
});

test('a database that is away never costs the saved copy', async () => {
    const { createRemote } = await import('../../src/remoteStore.js');
    const wait = async (check) => { for (let i = 0; i < 100 && !check(); i += 1) await new Promise((r) => setTimeout(r, 10)); assert.ok(check()); };
    let up = false; let writes = 0;
    const row = { data: { n: 74 }, owner: null };
    const db = {
        update: async (_, query, body) => {
            if (!up) throw new Error('down');
            if (query.owner && query.owner !== `eq.${row.owner}`) return [];
            if (body.data) writes += 1;
            Object.assign(row, body);
            return [{ ...row }];
        }
    };
    let mine = { n: 0 };
    const remote = createRemote(db, { read: () => JSON.stringify(mine), adopt: (d) => { mine = { ...d, late: true }; }, saveMs: 5, retryMs: 20, reclaimMs: 40 });
    assert.equal(await remote.load(2), null);
    remote.schedule();
    await remote.flush();
    assert.deepEqual([row.data.n, writes], [74, 0], 'an empty store is not written');
    up = true;
    await wait(() => row.data.late);
    assert.equal(row.data.n, 74);

    up = false; mine = { n: 75 };
    await remote.flush();
    up = true;
    await wait(() => row.data.n === 75);

    const before = writes;
    await remote.flush();
    assert.equal(writes, before, 'nothing changed, nothing sent');

    row.owner = 'newer'; mine = { n: 76 };
    await remote.flush();
    assert.equal(row.data.n, 75, 'the newer copy keeps the row');
    await wait(() => row.data.n === 76); // it never came up, so the old one goes on
});

test('ticket and giveaway buttons answer Discord before the slow part', async () => {
    const log = [];
    const slow = (name) => async () => { log.push(name); await new Promise((r) => setTimeout(r, 30)); };
    const staff = { id: '99', permissions: has(), roles: { cache: new Map() } };
    await mod.store.mutate((d) => { d.tickets.t1 = { id: 9, channelId: 't1', userId: '7', closed: false }; d.giveaways.g1 = { id: 'g1', prize: 'x', winners: 1, entries: [], endsAt: Date.now() + 60_000 }; });
    const answer = (name) => async () => { log.push(name); };
    const base = (extra) => ({
        member: staff, user: { id: '7' }, client: { users: { fetch: async () => null } },
        reply: answer('reply'), update: answer('update'), deferUpdate: answer('defer'), editReply: answer('edit'), followUp: answer('followUp'), ...extra
    });
    const channel = { send: slow('send'), permissionOverwrites: { edit: slow('overwrite') } };
    await mod.tickets.handleTicketUserSelect(base({ customId: 'ticket:addselect:t1', users: { first: () => ({ id: '8' }) }, guild: { channels: { fetch: async () => { log.push('fetch'); return channel; } } } }));
    assert.deepEqual(log.splice(0), ['defer', 'fetch', 'overwrite', 'send', 'edit']);
    await mod.tickets.handleTicketButton(base({ customId: 'ticket:close:t1', member: { id: '7', permissions: has(), roles: { cache: new Map() } }, channel }));
    assert.equal(log.splice(0)[0], 'reply', 'close request');
    await mod.tickets.handleTicketButton(base({ customId: 'ticket:rate:9:5', guild: { channels: { cache: new Map(), fetch: slow('log') } } }));
    assert.equal(log.splice(0)[0], 'update', 'rating');
    await mod.giveaways.handleGiveawayButton(base({ customId: 'giveaway:join:g1', message: { edit: slow('edit message') } }));
    assert.deepEqual(log.splice(0), ['reply', 'edit message']);
});
