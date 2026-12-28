import { changedLabels, cleanCustom, DEFAULTS, panelMessage, readCustom } from './custom.js';
import { isSnowflake } from './discord.js';
import { download, HttpError, json } from './http.js';
import { forgetMember, grantRole, isDangerousRole, logEvent, refreshMember, TOKEN_COLUMNS } from './members.js';

const PAGE_SIZE = 50;
const BULK_LIMIT = 50;
const BULK_ACTIONS = new Set(['grant_role', 'block', 'delete']);

const need = (condition, message, status = 400) => {
    if (!condition) throw new HttpError(status, message);
};
const text = (value, max) => String(value ?? '').trim().slice(0, max);

// Spreadsheets run cells that start with these characters as formulas.
const csvCell = (value) => {
    const cell = String(value ?? '');
    return `"${(/^[=+\-@\t\r]/.test(cell) ? `'${cell}` : cell).replaceAll('"', '""')}"`;
};

export function createAdmin(ctx) {
    const { config, db, discord, guildId } = ctx;
    const cache = new Map();

    async function cached(key, load) {
        const hit = cache.get(key);
        if (hit && hit.until > Date.now()) return hit.value;
        const value = await load();
        cache.set(key, { value, until: Date.now() + 30_000 });
        return value;
    }

    const guilds = () => cached('guilds', async () =>
        (await discord.bot('/users/@me/guilds')).data.map(({ id, name, icon }) => ({ id, name, icon, main: id === guildId })));

    const guildOptions = (id) => cached(`guild:${id}`, async () => {
        const botUser = await cached('me', async () => (await discord.bot('/users/@me')).data);
        const [roles, channels, me] = await Promise.all([
            discord.bot(`/guilds/${id}/roles`).then((r) => r.data),
            discord.bot(`/guilds/${id}/channels`).then((r) => r.data),
            discord.getMember(id, botUser.id)
        ]);
        const mine = roles.filter((role) => role.id === id || me?.roles.includes(role.id));
        const permissions = mine.reduce((all, role) => all | BigInt(role.permissions), 0n);
        const isAdmin = (permissions & 0x8n) !== 0n;
        const top = Math.max(0, ...mine.map((role) => role.position));
        return {
            canManageRoles: isAdmin || (permissions & 0x10000000n) !== 0n,
            canInvite: isAdmin || (permissions & 0x1n) !== 0n,
            roles: roles
                .filter((role) => role.id !== id && !role.managed)
                .sort((a, b) => b.position - a.position)
                .map((role) => ({
                    id: role.id,
                    name: role.name,
                    color: role.color,
                    problem: role.position >= top ? 'above_bot' : isDangerousRole(role) ? 'staff_permissions' : null
                })),
            channels: channels
                .filter((channel) => channel.type === 0 || channel.type === 5)
                .sort((a, b) => a.position - b.position)
                .map(({ id: channelId, name }) => ({ id: channelId, name }))
        };
    });

    async function checkRole(id, roleId) {
        const role = (await guildOptions(id)).roles.find((r) => r.id === roleId);
        need(role, 'That role is not in the server');
        need(role.problem !== 'above_bot', 'That role sits above the bot. Move the bot role higher in Discord first');
        need(role.problem !== 'staff_permissions', 'That role has staff permissions, so it cannot go to everyone who verifies');
        return role;
    }

    const settings = () => db.one('verify_settings', { id: 'eq.1' });
    const panel = (custom) => panelMessage(config, custom);
    const isOwner = (id) => config.admins.includes(id);
    const ownerOnly = (session) => need(isOwner(session.id), 'Only an owner can change who has access', 403);
    const profile = (id) => cached(`user:${id}`, async () => (await discord.bot(`/users/${id}`)).data);

    async function checkChannel(id, message) {
        need((await guildOptions(guildId)).channels.some((channel) => channel.id === id), message);
    }

    async function removeMemberRole(userId, session) {
        const { role_id: roleId } = await settings();
        if (!roleId) return;
        await discord.removeRole(guildId, userId, roleId, `Dashboard: ${session.name}`).catch((err) => {
            if (err.status !== 404) throw new HttpError(502, `Could not remove the role: ${err.message}`);
        });
    }

    async function act(action, userId, session, reason) {
        const row = await db.one('verify_members', { user_id: `eq.${userId}`, select: TOKEN_COLUMNS });
        const event = { actor_id: session.id, user_id: userId, username: row?.username };
        if (action !== 'block') need(row, 'This member has no record', 404);

        if (action === 'grant_role') {
            const result = await grantRole(ctx, userId, (await settings()).role_id, `Dashboard: ${session.name}`);
            need(result.role_state === 'granted', `Could not give the role: ${result.role_error}`, 502);
            await logEvent(db, { ...event, type: 'role_granted' });
        } else if (action === 'remove_role') {
            await removeMemberRole(userId, session);
            await db.update('verify_members', { user_id: `eq.${userId}` }, { role_state: 'removed', role_error: null }, 'user_id');
            await logEvent(db, { ...event, type: 'role_removed' });
        } else if (action === 'check') {
            need(row.refresh_token_enc, 'This member withdrew permission and has to verify again', 409);
            const fresh = await refreshMember(ctx, row);
            return { active: Boolean(fresh) };
        } else if (action === 'delete') {
            await forgetMember(ctx, userId);
            await logEvent(db, { type: 'deleted', actor_id: session.id });
        } else if (action === 'block') {
            need(!isOwner(userId) && !(await db.one('verify_admins', { user_id: `eq.${userId}`, select: 'user_id' })), 'A dashboard admin cannot be blocked');
            await db.upsert('verify_blocks', {
                user_id: userId, username: row?.username || null, reason: text(reason, 300) || null, blocked_by: session.id
            }, 'user_id');
            // Someone without a record can still hold the role, given by hand.
            if (row) await act('remove_role', userId, session);
            else await removeMemberRole(userId, session);
            await logEvent(db, { ...event, type: 'blocked', detail: text(reason, 300) || null });
        } else {
            throw new HttpError(400, 'Unknown action');
        }
        return { ok: true };
    }

    const routes = [
        ['GET', /^\/me$/, async ({ session }) => ({ id: session.id, name: session.name, avatar: session.avatar, brand: config.brand, owner: isOwner(session.id) })],

        // Asked every few seconds by open dashboards, so it stays one small query.
        ['GET', /^\/pulse$/, async () => ({ event: (await db.one('verify_events', { select: 'id', order: 'id.desc' }))?.id ?? 0 })],

        ['GET', /^\/admins$/, async ({ session }) => {
            const [owners, admins] = await Promise.all([
                Promise.all(config.admins.map(async (id) => {
                    const user = await profile(id).catch(() => null);
                    return { user_id: id, username: user?.username || null, global_name: user?.global_name || null, avatar: user?.avatar || null };
                })),
                db.select('verify_admins', { order: 'created_at' })
            ]);
            return { owners, admins, canEdit: isOwner(session.id) };
        }],
        ['POST', /^\/admins$/, async ({ body, session }) => {
            ownerOnly(session);
            need(isSnowflake(body.user_id), 'Enter a Discord ID, 17 to 20 digits');
            need(!isOwner(body.user_id), 'That person is already an owner');
            const user = await profile(body.user_id).catch((err) => {
                throw err.status === 404 ? new HttpError(404, 'No Discord account has that ID') : new HttpError(502, `Discord did not answer: ${err.message}`);
            });
            need(!user.bot, 'That ID belongs to a bot');
            await db.upsert('verify_admins', {
                user_id: user.id, username: user.username, global_name: user.global_name || null, avatar: user.avatar || null, added_by: session.id
            }, 'user_id');
            await logEvent(db, { type: 'admin_added', user_id: user.id, username: user.username, actor_id: session.id });
            return { name: user.global_name || user.username };
        }],
        ['DELETE', /^\/admins\/(\d+)$/, async ({ params: [id], session }) => {
            ownerOnly(session);
            const row = await db.one('verify_admins', { user_id: `eq.${id}` });
            need(row, 'That person has no access', 404);
            await db.remove('verify_admins', { user_id: `eq.${id}` });
            await logEvent(db, { type: 'admin_removed', user_id: id, username: row.username, actor_id: session.id });
            return { ok: true };
        }],

        ['GET', /^\/overview$/, async () => {
            const [stats, newest, events, current] = await Promise.all([
                db.rpc('verify_stats'),
                db.rpc('verify_search', { p_limit: 6 }),
                db.select('verify_events', { order: 'id.desc', limit: '8' }),
                settings()
            ]);
            return { stats, newest: newest.rows, events, health: await health(current) };
        }],

        ['GET', /^\/members$/, async ({ query }) => {
            const page = Math.max(0, Number.parseInt(query.get('page'), 10) || 0);
            const result = await db.rpc('verify_search', {
                p_q: text(query.get('q'), 100),
                p_filter: query.get('filter') || 'all',
                p_sort: query.get('sort') || 'newest',
                p_limit: PAGE_SIZE,
                p_offset: page * PAGE_SIZE
            });
            return { ...result, page, pageSize: PAGE_SIZE };
        }],

        ['GET', /^\/members\/(\d+)$/, async ({ params: [id] }) => {
            const [found, events, block, live, options] = await Promise.all([
                db.rpc('verify_search', { p_q: id, p_limit: 1 }),
                db.select('verify_events', { user_id: `eq.${id}`, order: 'id.desc', limit: '30' }),
                db.one('verify_blocks', { user_id: `eq.${id}` }),
                discord.getMember(guildId, id).catch(() => null),
                guildOptions(guildId).catch(() => ({ roles: [] }))
            ]);
            const member = found.rows.find((row) => row.user_id === id);
            need(member, 'This member has no record', 404);
            return {
                member,
                events,
                block,
                live: live && {
                    joined_at: live.joined_at,
                    nick: live.nick,
                    roles: options.roles.filter((role) => live.roles.includes(role.id)).map((role) => role.name)
                }
            };
        }],

        ['POST', /^\/members\/(\d+)$/, async ({ params: [id], body, session }) => act(body.action, id, session, body.reason)],

        ['POST', /^\/bulk$/, async ({ body, session }) => {
            need(BULK_ACTIONS.has(body.action), 'Unknown action');
            need(Array.isArray(body.ids) && body.ids.length > 0 && body.ids.length <= BULK_LIMIT && body.ids.every(isSnowflake),
                `Select up to ${BULK_LIMIT} members at a time`);
            const deadline = Date.now() + 45_000;
            const failed = [];
            for (const id of new Set(body.ids)) {
                if (Date.now() > deadline) { failed.push({ id, error: 'Ran out of time, try again' }); continue; }
                try { await act(body.action, id, session, body.reason); } catch (err) { failed.push({ id, error: err.message }); }
            }
            return { done: new Set(body.ids).size - failed.length, failed };
        }],

        ['GET', /^\/export$/, async ({ query, session }) => {
            const columns = ['user_id', 'username', 'global_name', 'account_created_at', 'verified_at', 'last_verified_at', 'status', 'role_state', 'in_guild', 'blocked'];
            const lines = [columns.join(',')];
            for (let offset = 0; ; offset += 1000) {
                const { rows } = await db.rpc('verify_search', {
                    p_q: text(query.get('q'), 100), p_filter: query.get('filter') || 'all', p_sort: 'oldest', p_limit: 1000, p_offset: offset
                });
                for (const row of rows) lines.push(columns.map((column) => csvCell(row[column])).join(','));
                if (rows.length < 1000) break;
            }
            await logEvent(db, { type: 'exported', actor_id: session.id, detail: `${lines.length - 1}` });
            // The BOM makes Excel read Turkish characters correctly.
            return download(`\uFEFF${lines.join('\r\n')}`, `members-${new Date().toISOString().slice(0, 10)}.csv`);
        }],

        ['GET', /^\/blocks$/, async () => db.select('verify_blocks', { order: 'created_at.desc', limit: '500' })],
        ['POST', /^\/blocks$/, async ({ body, session }) => {
            need(isSnowflake(body.user_id), 'Enter a Discord ID, 17 to 20 digits');
            return act('block', body.user_id, session, body.reason);
        }],
        ['DELETE', /^\/blocks\/(\d+)$/, async ({ params: [id], session }) => {
            await db.remove('verify_blocks', { user_id: `eq.${id}` });
            await logEvent(db, { type: 'unblocked', user_id: id, actor_id: session.id });
            return { ok: true };
        }],

        ['GET', /^\/events$/, async ({ query }) => {
            const before = Number.parseInt(query.get('before'), 10);
            return db.select('verify_events', { order: 'id.desc', limit: '100', ...(before ? { id: `lt.${before}` } : {}) });
        }],

        ['GET', /^\/guilds$/, guilds],
        ['GET', /^\/guilds\/(\d+)$/, async ({ params: [id] }) => {
            need((await guilds()).some((guild) => guild.id === id), 'The bot is not in that server', 404);
            return guildOptions(id);
        }],

        ['GET', /^\/settings$/, async () => {
            const row = await settings();
            return {
                ...row, custom: readCustom(row.custom), defaults: DEFAULTS,
                guildId, website: config.website, options: await guildOptions(guildId), inviteUrl: inviteUrl()
            };
        }],
        ['PUT', /^\/settings$/, async ({ body, session }) => {
            const age = Number(body.min_account_age_days);
            need(Number.isInteger(age) && age >= 0 && age <= 365, 'Account age must be between 0 and 365 days');
            if (body.role_id) await checkRole(guildId, body.role_id);
            if (body.log_channel_id) await checkChannel(body.log_channel_id, 'That log channel does not exist');
            const before = await settings();
            const custom = body.custom ? cleanCustom(body.custom) : before.custom;
            const next = {
                enabled: Boolean(body.enabled), role_id: body.role_id || null, log_channel_id: body.log_channel_id || null, min_account_age_days: age
            };
            const changed = [
                ...[['enabled', next.enabled ? 'Turned on' : 'Turned off'], ['role_id', 'Member role'], ['log_channel_id', 'Log channel'], ['min_account_age_days', 'Account age']]
                    .filter(([key]) => next[key] !== before[key]).map(([, label]) => label),
                ...changedLabels(before.custom, custom)
            ];
            if (!changed.length) return { ok: true };
            await db.update('verify_settings', { id: 'eq.1' }, {
                ...next,
                custom,
                updated_at: new Date().toISOString()
            }, 'id');
            await logEvent(db, { type: 'settings', actor_id: session.id, detail: changed.join(', ') });
            if (before.panel_message_id && JSON.stringify(panel(before.custom)) !== JSON.stringify(panel(custom))) {
                try {
                    await discord.edit(before.panel_channel_id, before.panel_message_id, panel(custom));
                } catch (err) {
                    return { ok: true, warning: `Saved, but the message in Discord was not updated: ${err.message}` };
                }
            }
            return { ok: true };
        }],

        ['POST', /^\/panel$/, async ({ body, session }) => {
            await checkChannel(body.channel_id, 'Choose a channel in the server');
            const before = await settings();
            const message = await discord.send(body.channel_id, panel(before.custom)).catch((err) => {
                throw new HttpError(502, `Discord refused the message: ${err.message}`);
            });
            await db.update('verify_settings', { id: 'eq.1' }, { panel_channel_id: body.channel_id, panel_message_id: message.id }, 'id');
            const { name } = (await guildOptions(guildId)).channels.find((channel) => channel.id === body.channel_id);
            await logEvent(db, { type: 'panel_published', actor_id: session.id, detail: `#${name}` });
            // Only one live message: the old one goes once the new one is up.
            if (before.panel_message_id) await discord.remove(before.panel_channel_id, before.panel_message_id).catch(() => {});
            return { panel_channel_id: body.channel_id, panel_message_id: message.id };
        }],

        ['GET', /^\/restores$/, async () => ({
            jobs: await db.rpc('verify_restore_list'), stats: await db.rpc('verify_stats', { p_days: 1 }), health: await health(await settings()), inviteUrl: inviteUrl()
        })],
        ['POST', /^\/restores$/, async ({ body, session }) => {
            const guild = (await guilds()).find((g) => g.id === body.guild_id);
            need(guild, 'The bot is not in that server');
            need(text(body.confirm, 200) === guild.name.trim(), 'Type the server name exactly to confirm');
            const options = await guildOptions(guild.id);
            need(options.canInvite, 'The bot needs the Create Invite permission in that server');
            if (body.role_id) {
                need(options.canManageRoles, 'The bot needs the Manage Roles permission in that server');
                await checkRole(guild.id, body.role_id);
            }
            let job;
            try {
                job = await db.rpc('verify_restore_create', {
                    p_guild: guild.id, p_guild_name: guild.name, p_role: body.role_id || '',
                    p_include_left: Boolean(body.include_left), p_by: session.id
                });
            } catch (err) {
                need(err.code !== '23505', 'A restore is already running', 409);
                need(err.dbMessage !== 'no_members', 'There is nobody to add');
                throw err;
            }
            await logEvent(db, { type: 'restore_started', actor_id: session.id, detail: `${guild.name} (${job.total})` });
            return job;
        }],
        ['GET', /^\/restores\/([0-9a-f-]{36})\/failures$/, async ({ params: [id] }) =>
            db.select('verify_restore_items', {
                job_id: `eq.${id}`, status: 'eq.failed', select: 'user_id,error,verify_members(username)', order: 'user_id', limit: '500'
            })],
        ['POST', /^\/restores\/([0-9a-f-]{36})\/cancel$/, async ({ params: [id], session }) => {
            const changed = await db.update('verify_restore_jobs', { id: `eq.${id}`, status: 'in.(pending,running)' },
                { status: 'cancelled', finished_at: new Date().toISOString() }, 'id,target_guild_name');
            need(changed.length, 'This restore has already ended', 409);
            await logEvent(db, { type: 'restore_cancelled', actor_id: session.id, detail: changed[0].target_guild_name });
            return { ok: true };
        }]
    ];

    function inviteUrl() {
        // Create Invite, Manage Roles, View Channels, Send Messages, Embed Links
        const permissions = 0x1n | 0x10000000n | 0x400n | 0x800n | 0x4000n;
        return `https://discord.com/oauth2/authorize?client_id=${config.clientId}&scope=bot+applications.commands&permissions=${permissions}`;
    }

    // Things that silently break verification, checked live.
    async function health(current) {
        const problems = [];
        if (!current.enabled) problems.push('paused');
        if (!current.bot_seen_at || Date.now() - new Date(current.bot_seen_at).getTime() > 3 * 60_000) problems.push('bot_offline');
        if (!current.panel_message_id) problems.push('no_panel');
        if (!current.role_id) problems.push('no_role');
        try {
            const options = await guildOptions(guildId);
            if (!options.canManageRoles) problems.push('no_manage_roles');
            if (!options.canInvite) problems.push('no_invite');
            const role = options.roles.find((r) => r.id === current.role_id);
            if (current.role_id && !role) problems.push('role_missing');
            if (role?.problem) problems.push(`role_${role.problem}`);
        } catch (err) {
            console.error('[!] Health check:', err.message);
            problems.push('discord_unreachable');
        }
        return problems;
    }

    return async function admin(request, path, query, session) {
        for (const [method, pattern, handler] of routes) {
            const match = request.method === method && path.match(pattern);
            if (!match) continue;
            let body = {};
            if (method === 'POST' || method === 'PUT') {
                body = await request.json().catch(() => null);
                need(body && typeof body === 'object', 'Invalid request');
            }
            const result = await handler({ params: match.slice(1), query, body, session });
            return result instanceof Response ? result : json(result);
        }
        throw new HttpError(404, 'Not found');
    };
}
