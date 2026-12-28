import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { createLedger } from '../../src/claims/ledger.js';
import * as worker from '../../src/verify/worker.js';
import { createDb } from '../lib/db.js';
import { createDiscord } from '../lib/discord.js';
import { tokenFields } from '../lib/members.js';
import { fakeDiscord, fakeSupabase, IDS } from './fakes.js';

const SECRET = 'test-only-secret-that-is-long-enough-000';
const id = (n) => String(500000000000000000n + BigInt(n));
let supabase; let discord; let ctx;

before(async () => {
    [supabase, discord] = await Promise.all([fakeSupabase(), fakeDiscord()]);
    ctx = {
        guildId: IDS.MAIN, secret: SECRET,
        db: createDb({ url: supabase.url, serviceKey: 'service' }),
        discord: createDiscord({ botToken: 'bot-token', clientId: IDS.BOT, clientSecret: 'client-secret', api: discord.url })
    };
});
after(async () => { discord.close(); await supabase.close(); });
beforeEach(async () => {
    await supabase.pg.exec(`delete from verify_restore_jobs; delete from verify_members; delete from verify_blocks; update verify_settings set role_id = '${IDS.MEMBER_ROLE}'`);
    for (const guild of Object.values(discord.state.guilds)) { guild.members = { [IDS.BOT]: [IDS.BOT_ROLE] }; guild.bans.clear(); }
    await worker.loadSettings(ctx);
});

async function member(n, { expiresIn = 604800, inGuild = true, tokens } = {}) {
    const issued = tokens || discord.state.issue(id(n), expiresIn);
    await ctx.db.insert('verify_members', {
        user_id: id(n), username: `user${n}`, account_created_at: '2020-01-01T00:00:00Z', in_guild: inGuild, role_state: 'granted',
        ...tokenFields(SECRET, id(n), issued)
    });
    return issued;
}
const row = (n) => ctx.db.one('verify_members', { user_id: `eq.${id(n)}` });
const createJob = (includeLeft = false) => ctx.db.rpc('verify_restore_create', { p_guild: IDS.BACKUP, p_guild_name: 'VNY Backup', p_role: IDS.MEMBER_ROLE, p_include_left: includeLeft, p_by: 'x' });
const items = async () => Object.fromEntries((await ctx.db.select('verify_restore_items', {})).map((i) => [i.user_id, i.error || i.status]));

test('restore adds, skips, refreshes and explains failures', async () => {
    await member(1);
    await member(2, { expiresIn: 1 }); // expired token
    await member(3); discord.state.guilds[IDS.BACKUP].members[id(3)] = [];
    await member(4); discord.state.guilds[IDS.BACKUP].bans.add(id(4));
    await member(5, { expiresIn: 1, tokens: { access_token: 'gone', refresh_token: 'gone', expires_in: 1 } });
    await member(6, { inGuild: false });
    await member(7); await ctx.db.insert('verify_blocks', { user_id: id(7), blocked_by: 'x' });
    const early = await member(8); delete discord.state.access[early.access_token]; // rejected before its expiry

    assert.equal((await createJob()).total, 6, 'people who left and blocked accounts are not included');
    await assert.rejects(createJob(), (err) => err.code === '23505');
    assert.equal(await worker.runRestore(ctx, 0), 'done');
    assert.deepEqual(await items(), { [id(1)]: 'added', [id(2)]: 'added', [id(3)]: 'already', [id(4)]: 'banned', [id(5)]: 'revoked', [id(8)]: 'added' });
    for (const n of [1, 2, 3, 8]) assert.deepEqual(discord.state.guilds[IDS.BACKUP].members[id(n)], [IDS.MEMBER_ROLE]);
    assert.equal((await row(5)).status, 'revoked');
    assert.equal((await row(5)).refresh_token_enc, null);

    const [job] = await ctx.db.rpc('verify_restore_list');
    assert.deepEqual([job.status, job.total, job.added, job.already, job.failed, job.pending], ['done', 6, 3, 1, 2, 0]);
    assert.equal(await worker.runRestore(ctx, 0), null, 'nothing left to do');
});

test('include_left covers people who left', async () => {
    await member(1, { inGuild: false });
    await assert.rejects(createJob(), /no_members/);
    assert.equal((await createJob(true)).total, 1);
});

test('restore resumes after a restart and stops when cancelled', async () => {
    for (let n = 1; n <= 25; n += 1) await member(n);
    const { id: jobId } = await createJob();
    const run = worker.runRestore(ctx, 20);
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(worker.isRestoring(IDS.BACKUP), true, 'raid filter is told to stand down');
    await ctx.db.update('verify_restore_jobs', { id: `eq.${jobId}` }, { status: 'cancelled' });
    assert.equal(await run, 'cancelled');
    const added = Object.values(await items()).filter((s) => s === 'added').length;
    assert.ok(added > 0 && added < 25, `${added} added`);
    await ctx.db.update('verify_restore_jobs', { id: `eq.${jobId}` }, { status: 'running' });
    assert.equal(await worker.runRestore(ctx, 0), 'done');
    assert.equal(Object.values(await items()).filter((s) => s === 'added').length, 25);
});

test('restore stops when the bot was removed from the target', async () => {
    await member(1); await member(2);
    await createJob();
    const backup = discord.state.guilds[IDS.BACKUP];
    delete discord.state.guilds[IDS.BACKUP];
    assert.equal(await worker.runRestore(ctx, 0), 'failed');
    discord.state.guilds[IDS.BACKUP] = backup;
    assert.deepEqual(Object.values(await items()), ['pending', 'pending']);
});

test('due tokens are renewed, fresh ones are left alone', async () => {
    await member(1, { expiresIn: 3600 });
    await member(2);
    const [due, fresh] = [await row(1), await row(2)];
    await worker.refreshDueTokens(ctx, 0);
    assert.notEqual((await row(1)).token_rev, due.token_rev);
    assert.ok(new Date((await row(1)).token_expires_at) > new Date(Date.now() + 6 * 86400_000));
    assert.equal((await row(2)).token_rev, fresh.token_rev);
});

test('a lost refresh race does not mark the member as revoked', async () => {
    await member(1, { expiresIn: 3600 });
    await Promise.all([worker.refreshDueTokens(ctx, 0), worker.refreshDueTokens(ctx, 0)]);
    assert.equal((await row(1)).status, 'active');
});

test('returning members get the role back unless it was removed or blocked', async () => {
    for (const n of [1, 2, 3]) { await member(n, { inGuild: false }); discord.state.guilds[IDS.MAIN].members[id(n)] = []; }
    await ctx.db.update('verify_members', { user_id: `eq.${id(2)}` }, { role_state: 'removed' });
    await ctx.db.insert('verify_blocks', { user_id: id(3), blocked_by: 'x' });
    assert.deepEqual([await worker.welcomeBack(id(1), ctx), await worker.welcomeBack(id(2), ctx), await worker.welcomeBack(id(3), ctx), await worker.welcomeBack(id(9), ctx)], [true, false, false, false]);
    assert.deepEqual(discord.state.guilds[IDS.MAIN].members[id(1)], [IDS.MEMBER_ROLE]);
    assert.equal(worker.isVerificationRole(IDS.MEMBER_ROLE), true);
    await worker.saveSettings({ enabled: false }, ctx);
    assert.equal(worker.isVerificationRole(IDS.MEMBER_ROLE), true, 'autorole must not hand it out while paused');
    await worker.saveSettings({ enabled: true }, ctx);
});

test('an order gives the Customer role once, even when sent twice at the same moment', async () => {
    const ledger = createLedger(ctx.db);
    const order = '11111111-2222-3333-4444-555555555555';
    assert.deepEqual((await Promise.all([1, 2, 3].map((n) => ledger.reserve(order, id(n))))).filter(Boolean).length, 1);
    const [owner] = await ctx.db.select('order_claims', {});
    await ledger.release(order, id(9));
    assert.equal(await ledger.reserve(order, id(9)), false, 'only the owner can give it back');
    await ledger.release(order, owner.user_id);
    assert.equal(await ledger.reserve(order, id(9)), true);
    await assert.rejects(createLedger(createDb({ url: 'http://127.0.0.1:9', serviceKey: 'x' })).reserve(order, id(1)), 'no database, no role');
});

test('pending roles are retried and presence is corrected', async () => {
    await member(1); await member(2, { inGuild: false });
    await ctx.db.update('verify_members', { user_id: `eq.${id(1)}` }, { role_state: 'pending' });
    discord.state.guilds[IDS.MAIN].members[id(1)] = [];
    await worker.retryRoles(ctx);
    assert.equal((await row(1)).role_state, 'granted');
    delete discord.state.guilds[IDS.MAIN].members[id(1)];
    discord.state.guilds[IDS.MAIN].members[id(2)] = [];
    await worker.syncPresence(ctx);
    assert.deepEqual([(await row(1)).in_guild, (await row(2)).in_guild], [false, true]);
    assert.ok((await row(1)).left_at);
});
