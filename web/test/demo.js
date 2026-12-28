// The whole site with made-up members and a fake Discord: npm run demo
// Signing in as "verify" uses a new member, the dashboard signs in as the admin.
import { createServer } from 'node:http';
import { createSite } from '../lib/server.js';
import { ADMIN, fakeDiscord, fakeSupabase, IDS, SITE, testEnv } from './fakes.js';

const [supabase, discord] = await Promise.all([fakeSupabase(), fakeDiscord()]);
const NAMES = ['kaan', 'lunaa', 'mertcan', 'deniz.exe', 'poyraz', 'ece', 'tuna', 'yigit07', 'sarp', 'nilsu', 'emirhan', 'zeyn', 'baris', 'aksel', 'ilgin'];
const HOUR = 3600_000;

const values = Array.from({ length: 164 }, (_, i) => {
    const id = String(500000000000000000n + BigInt(i) * 7919n * 1000003n);
    const verified = new Date(Date.now() - (i ** 1.35) * 0.72 * HOUR);
    const created = new Date(i % 17 === 0 ? verified - 9 * 24 * HOUR : Date.now() - (300 + i * 11) * 24 * HOUR);
    const name = `${NAMES[i % NAMES.length]}${i > 14 ? i : ''}`;
    const inGuild = i % 9 !== 4;
    if (inGuild) discord.state.guilds[IDS.MAIN].members[id] = [IDS.MEMBER_ROLE];
    const role = i % 41 === 5 ? 'failed' : i === 1 ? 'pending' : 'granted';
    return `('${id}', '${name}', '${name[0].toUpperCase()}${name.slice(1)}', '${created.toISOString()}', 'x', '${i % 23 === 8 ? 'revoked' : 'active'}', '${role}', ${role === 'failed' ? "'Missing Permissions'" : 'null'}, ${inGuild}, ${inGuild ? 'null' : `'${new Date(+verified + HOUR).toISOString()}'`}, '${verified.toISOString()}', '${verified.toISOString()}')`;
});
await supabase.pg.exec(`
insert into verify_members (user_id, username, global_name, account_created_at, access_token_enc, status, role_state, role_error, in_guild, left_at, verified_at, last_verified_at) values ${values.join(',')};
insert into verify_events (type, user_id, username, created_at) select 'verified', user_id, username, verified_at from verify_members order by verified_at;
insert into verify_blocks (user_id, username, reason, blocked_by) select user_id, username, 'Second account', '${ADMIN}' from verify_members order by verified_at desc offset 12 limit 1;
update verify_settings set role_id = '${IDS.MEMBER_ROLE}', bot_seen_at = now() + interval '1 day', panel_channel_id = '1', panel_message_id = '1';
insert into verify_restore_jobs (id, target_guild_id, target_guild_name, status, created_by, created_at, finished_at) values ('00000000-0000-4000-8000-000000000001', '${IDS.BACKUP}', 'VNY Backup', 'done', '${ADMIN}', now() - interval '2 days', now() - interval '2 days');
insert into verify_restore_items (job_id, user_id, status, error)
select '00000000-0000-4000-8000-000000000001', user_id, case when n % 12 = 0 then 'failed' when n % 7 = 0 then 'already' else 'added' end, case when n % 12 = 0 then 'revoked' end
from (select user_id, row_number() over (order by user_id) n from verify_members limit 90) s;`);

discord.state.users[ADMIN] = { id: ADMIN, username: 'vny', global_name: 'VNY', avatar: null };
discord.state.guilds[IDS.MAIN].members[ADMIN] = [];
discord.state.next = ADMIN;

createServer(createSite(testEnv(supabase, discord))).listen(new URL(SITE).port, '127.0.0.1');
console.log(`Demo: ${SITE} and ${SITE}/admin`);
