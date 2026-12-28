import { createAdmin } from './admin.js';
import { readConfig } from './config.js';
import { nonce, sign, unsign } from './crypto.js';
import { readCustom, REASONS } from './custom.js';
import { createDb } from './db.js';
import { CODES, createDiscord, snowflakeDate } from './discord.js';
import { cookieJar, HttpError, json, redirect } from './http.js';
import { createLimiter } from './limit.js';
import { grantRole, logEvent, tokenFields } from './members.js';

const STATE_TTL = 10 * 60;
const SESSION_TTL = 12 * 60 * 60;
const DAY = 24 * 60 * 60 * 1000;

// noteMs: how long a mention stays in the verification channel.
export function createApp(env, { noteMs = 60_000 } = {}) {
    let ready;
    try {
        ready = build(readConfig(env), noteMs);
    } catch (err) {
        console.error('[!] Verify site:', err.message);
        return async () => json({ error: 'Not set up yet' }, 503);
    }
    return ready;
}

function build(config, noteMs) {
    const { secret, origin, guildId } = config;
    const db = createDb(config.db);
    const discord = createDiscord(config.discord);
    const jar = cookieJar(origin);
    const ctx = { config, db, discord, secret, guildId };
    const admin = createAdmin(ctx);
    // Discord blocks an address that sends too much, and the bot shares ours.
    const mayAskDiscord = createLimiter(300, 60_000);
    const mayTell = createLimiter(1, 60_000);

    function startAdminLogin() {
        const id = nonce();
        const url = new URL(config.authorizeUrl);
        url.search = new URLSearchParams({
            client_id: config.clientId,
            response_type: 'code',
            redirect_uri: config.redirectUrl,
            scope: 'identify',
            state: sign(secret, 'state', { flow: 'admin', id }, STATE_TTL),
            prompt: 'none'
        });
        return redirect(url.href, [jar.set('state', id, STATE_TTL)]);
    }

    // Owners come from the hosting settings, the others are added in the dashboard.
    const isDashboardAdmin = async (id) => config.admins.includes(id)
        || Boolean(await db.one('verify_admins', { user_id: `eq.${id}`, select: 'user_id' }));

    // Members never see a page of ours: whatever happened, they land on the main
    // website. Only a failed dashboard sign-in is explained, on its own screen.
    const toWebsite = (next) => redirect(next || config.website);
    const toSignIn = (problem) => redirect(`/admin/?problem=${problem}`, [jar.clear('state')]);

    async function callback(request, url) {
        // Only the dashboard sign-in has a state. It must come from this browser,
        // or someone could sign a victim in with their own login.
        const isAdmin = url.searchParams.has('state');
        if (isAdmin) {
            const state = unsign(secret, 'state', url.searchParams.get('state'));
            if (state?.flow !== 'admin' || state.id !== jar.get(request, 'state')) return toSignIn('unfinished');
        }
        const failed = () => (isAdmin ? toSignIn('unfinished') : toWebsite());
        const code = url.searchParams.get('code');
        if (!code) return failed();
        if (!mayAskDiscord('all')) return failed();

        let tokens;
        let user;
        try {
            // Discord wants the exact address the approval was asked for.
            tokens = await discord.exchangeCode(code, config.redirectUrl);
            user = await discord.me(tokens.access_token);
        } catch (err) {
            console.error('[!] OAuth exchange:', err.message);
            return failed();
        }

        if (isAdmin) {
            if (!(await isDashboardAdmin(user.id))) return toSignIn('no_access');
            const session = sign(secret, 'admin', { id: user.id, name: user.global_name || user.username, avatar: user.avatar }, SESSION_TTL);
            await logEvent(db, { type: 'admin_login', actor_id: user.id, username: user.username });
            return redirect('/admin/', [jar.set('admin', session, SESSION_TTL), jar.clear('state')]);
        }
        let settings;
        try {
            settings = await db.one('verify_settings', { id: 'eq.1' });
            return toWebsite(await verify(user, tokens, settings) && settings.custom?.redirect_url);
        } catch (err) {
            console.error('[!] Verification failed:', err.message);
            tell(user, settings, 'error');
            return toWebsite();
        }
    }

    // Explains a problem where the member is: in Discord. Callers do not wait for
    // it. Someone with closed direct messages is mentioned under the button.
    async function tell(user, settings, reason) {
        if (!user?.id || !readCustom(settings?.custom).tell_member || !mayTell(`${reason}:${user.id}`)) return;
        try {
            await discord.directMessage(user.id, { content: `**${config.brand} verification**\n${REASONS[reason]}` });
            return;
        } catch { /* Direct messages are closed. */ }
        try {
            const channel = settings?.panel_channel_id;
            if (!channel || !(await discord.getMember(guildId, user.id))) return;
            const note = await discord.send(channel, { content: `<@${user.id}> ${REASONS[reason]}`, allowed_mentions: { users: [user.id] } });
            setTimeout(() => discord.remove(channel, note.id).catch(() => {}), noteMs).unref();
        } catch (err) {
            console.error('[!] Verify note:', err.message);
        }
    }

    // True when the member was recorded.
    async function verify(user, tokens, settings) {
        const who = { user_id: user.id, username: user.username };
        const custom = readCustom(settings?.custom);
        const [block, existing] = await Promise.all([
            db.one('verify_blocks', { user_id: `eq.${user.id}`, select: 'user_id' }),
            db.one('verify_members', { user_id: `eq.${user.id}`, select: 'user_id' })
        ]);
        if (!settings?.enabled) {
            tell(user, settings, 'paused');
            return false;
        }
        if (!String(tokens.scope).split(' ').includes('guilds.join')) return false;
        const createdAt = snowflakeDate(user.id);
        const refuse = async (type, reason) => {
            tell(user, settings, type);
            await logEvent(db, { ...who, type });
            if (custom.log_refused && settings.log_channel_id) await announceRefusal(settings.log_channel_id, user, createdAt, reason);
            return false;
        };
        if (block) return refuse('refused_blocked', 'Blocked in the dashboard');
        if (!existing && Date.now() - createdAt.getTime() < settings.min_account_age_days * DAY) {
            return refuse('refused_new_account', 'Account is too new');
        }
        if (!existing && custom.require_avatar && !user.avatar) return refuse('refused_no_avatar', 'No profile picture');

        // Someone who opened the link without being in the server is let in here.
        let inGuild = false;
        try {
            inGuild = Boolean(await discord.getMember(guildId, user.id));
            if (!inGuild && custom.join_missing) {
                await discord.addMember(guildId, user.id, tokens.access_token, settings.role_id);
                inGuild = true;
            }
        } catch (err) {
            if (err.code === CODES.BANNED) {
                return refuse('refused_banned', 'Banned from the server');
            }
            console.error('[!] Guild join:', err.message);
        }

        await db.upsert('verify_members', {
            ...who,
            global_name: user.global_name || null,
            avatar: user.avatar || null,
            account_created_at: createdAt.toISOString(),
            ...tokenFields(secret, user.id, tokens),
            in_guild: inGuild,
            left_at: null,
            role_state: 'pending',
            role_error: null,
            last_verified_at: new Date().toISOString()
        }, 'user_id');

        const role = inGuild ? await grantRole(ctx, user.id, settings.role_id, 'Verified') : { role_state: 'pending' };
        await Promise.all([
            logEvent(db, { ...who, type: existing ? 'reverified' : 'verified' }),
            settings.log_channel_id ? announce(settings.log_channel_id, user, createdAt, Boolean(existing), role) : null
        ]);
        // Not awaited: closed direct messages must not hold up the visitor.
        if (custom.dm_text && !existing && inGuild) {
            discord.directMessage(user.id, { content: custom.dm_text.replaceAll('{user}', `<@${user.id}>`) })
                .catch((err) => console.error('[!] Verify direct message:', err.message));
        }
        // If Discord was slow, the bot gives the role within a few minutes.
        return true;
    }

    const unix = (date) => Math.floor(date.getTime() / 1000);

    const announceRefusal = (channelId, user, createdAt, reason) => discord.send(channelId, {
        allowed_mentions: { parse: [] },
        embeds: [{
            title: 'Verification refused',
            description: `<@${user.id}> (${user.username})`,
            color: 0xE74C3C,
            fields: [
                { name: 'User ID', value: user.id, inline: true },
                { name: 'Account created', value: `<t:${unix(createdAt)}:R>`, inline: true },
                { name: 'Reason', value: reason, inline: true }
            ],
            timestamp: new Date().toISOString()
        }]
    }).catch((err) => console.error('[!] Verify log:', err.message));

    async function announce(channelId, user, createdAt, again, role) {
        await discord.send(channelId, {
            allowed_mentions: { parse: [] },
            embeds: [{
                title: again ? 'Member verified again' : 'Member verified',
                description: `<@${user.id}> (${user.username})`,
                color: role.role_state === 'granted' ? 0x2ECC71 : 0xE67E22,
                fields: [
                    { name: 'User ID', value: user.id, inline: true },
                    { name: 'Account created', value: `<t:${unix(createdAt)}:R>`, inline: true },
                    { name: 'Role', value: role.role_state === 'granted' ? 'Granted' : role.role_error || 'Waiting', inline: true }
                ],
                timestamp: new Date().toISOString()
            }]
        }).catch((err) => console.error('[!] Verify log:', err.message));
    }

    async function route(request) {
        const url = new URL(request.url);
        const path = url.pathname.replace(/(.)\/+$/, '$1');

        if (path === '/api/admin' || path.startsWith('/api/admin/')) {
            const session = unsign(secret, 'admin', jar.get(request, 'admin'));
            // Checked on every call, so removing someone from the list ends their access.
            if (!session || !(await isDashboardAdmin(session.id))) throw new HttpError(401, 'Sign in again');
            if (request.method !== 'GET' && request.headers.get('origin') !== origin) throw new HttpError(403, 'Bad origin');
            return admin(request, path.slice('/api/admin'.length) || '/', url.searchParams, session);
        }
        if (request.method !== 'GET' && request.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');

        switch (path) {
            case '/login/admin': return startAdminLogin();
            case '/callback': return callback(request, url);
            // There is nothing else here to look at.
            default: return toWebsite();
        }
    }

    return async function handle(request) {
        try {
            return await route(request);
        } catch (err) {
            const status = err instanceof HttpError ? err.status : 500;
            if (status === 500) console.error('[!] Request failed:', err.stack || err.message);
            if (status === 500 && !request.url.includes('/api/admin')) return toWebsite();
            return json({ error: status === 500 ? 'Something broke on the server. Check the Render logs' : err.message }, status);
        }
    };
}
