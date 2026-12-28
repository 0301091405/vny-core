const DEFAULT_API = 'https://discord.com/api/v10';

export class DiscordError extends Error {
    constructor(status, body) {
        super(body?.message || body?.error_description || body?.error || `Discord HTTP ${status}`);
        this.status = status;
        this.code = body?.code ?? body?.error ?? null;
    }
}

export const CODES = { UNKNOWN_GUILD: 10004, UNKNOWN_MEMBER: 10007, GUILD_LIMIT: 30001, BANNED: 40007, NO_PERMISSION: 50013, BAD_OAUTH_TOKEN: 50025 };

// Opened from a button in Discord, this shows Discord's permission window inside
// the app. It carries no state: it signs nobody in, it only verifies the account
// that approved, so there is nothing to gain from sending it to someone else.
export const verifyUrl = ({ clientId, redirectUrl, authorizeUrl = 'https://discord.com/oauth2/authorize' }) =>
    `${authorizeUrl}?${new URLSearchParams({
        client_id: clientId, response_type: 'code', redirect_uri: redirectUrl, scope: 'identify guilds.join'
    })}`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Minimal Discord client shared by the site and the bot's background worker.
// maxWaitMs caps how long one call may sit out a rate limit: short on the site,
// where a person is waiting, long in the worker.
export function createDiscord({ botToken, clientId, clientSecret, api = DEFAULT_API, maxWaitMs = 4000 }) {
    async function request(path, { method = 'GET', auth, json, form, reason } = {}) {
        const headers = { 'User-Agent': 'DiscordBot (https://discord.com, 1.0)' };
        if (auth) headers.Authorization = auth;
        if (reason) headers['X-Audit-Log-Reason'] = encodeURIComponent(reason);
        let body;
        if (json !== undefined) {
            headers['Content-Type'] = 'application/json';
            body = JSON.stringify(json);
        } else if (form) {
            body = new URLSearchParams(form);
        }

        let waited = 0;
        for (let attempt = 0; ; attempt += 1) {
            const res = await fetch(`${api}${path}`, { method, headers, body, signal: AbortSignal.timeout(15_000) });
            const text = await res.text();
            let data = null;
            try { data = text ? JSON.parse(text) : null; } catch { /* Cloudflare answers in HTML */ }
            if (res.ok) return { status: res.status, data };

            if (res.status === 429 || (res.status >= 500 && method === 'GET')) {
                const seconds = Number(data?.retry_after ?? res.headers.get('retry-after') ?? 1);
                const wait = Math.ceil((Number.isFinite(seconds) ? seconds : 1) * 1000) + 50;
                if (attempt < 5 && waited + wait <= maxWaitMs) {
                    waited += wait;
                    await sleep(wait);
                    continue;
                }
            }
            throw new DiscordError(res.status, data);
        }
    }

    const bot = (path, options = {}) => request(path, { ...options, auth: `Bot ${botToken}` });
    const token = (form) => request('/oauth2/token', {
        method: 'POST',
        form: { client_id: clientId, client_secret: clientSecret, ...form }
    }).then((r) => r.data);

    return {
        bot,
        exchangeCode: (code, redirectUri) => token({ grant_type: 'authorization_code', code, redirect_uri: redirectUri }),
        refresh: (refreshToken) => token({ grant_type: 'refresh_token', refresh_token: refreshToken }),
        // Discord drops the whole user-app authorization on revoke, not only this
        // token, so call it only when the person's data is being removed.
        revoke: (refreshToken) => request('/oauth2/token/revoke', {
            method: 'POST',
            form: { client_id: clientId, client_secret: clientSecret, token: refreshToken, token_type_hint: 'refresh_token' }
        }),
        me: (accessToken) => request('/users/@me', { auth: `Bearer ${accessToken}` }).then((r) => r.data),

        async getMember(guildId, userId) {
            try {
                return (await bot(`/guilds/${guildId}/members/${userId}`)).data;
            } catch (err) {
                if (err.status === 404 && err.code !== CODES.UNKNOWN_GUILD) return null;
                throw err;
            }
        },
        // 201 means Discord added them, 204 means they were already a member.
        async addMember(guildId, userId, accessToken, roleId) {
            const { status } = await bot(`/guilds/${guildId}/members/${userId}`, {
                method: 'PUT',
                json: { access_token: accessToken, ...(roleId ? { roles: [roleId] } : {}) }
            });
            return status === 201 ? 'added' : 'already';
        },
        addRole: (guildId, userId, roleId, reason) =>
            bot(`/guilds/${guildId}/members/${userId}/roles/${roleId}`, { method: 'PUT', reason }),
        removeRole: (guildId, userId, roleId, reason) =>
            bot(`/guilds/${guildId}/members/${userId}/roles/${roleId}`, { method: 'DELETE', reason }),
        send: (channelId, message) => bot(`/channels/${channelId}/messages`, { method: 'POST', json: message }).then((r) => r.data),
        edit: (channelId, messageId, message) => bot(`/channels/${channelId}/messages/${messageId}`, { method: 'PATCH', json: message }),
        remove: (channelId, messageId) => bot(`/channels/${channelId}/messages/${messageId}`, { method: 'DELETE' }),
        async directMessage(userId, message) {
            const { data } = await bot('/users/@me/channels', { method: 'POST', json: { recipient_id: userId } });
            return this.send(data.id, message);
        }
    };
}

export function snowflakeDate(id) {
    return new Date(Number(BigInt(id) >> 22n) + 1420070400000);
}

export const isSnowflake = (value) => /^\d{17,20}$/.test(String(value ?? ''));
