import { randomUUID } from 'node:crypto';
import { CODES } from './discord.js';
import { decryptToken, encryptToken } from './crypto.js';

export const TOKEN_COLUMNS = 'user_id,username,access_token_enc,refresh_token_enc,token_expires_at,token_rev,status';

// Permissions that would turn "verify" into "hand out staff access".
const DANGEROUS = 0x8n | 0x20n | 0x10n | 0x10000000n | 0x4n | 0x2n | 0x2000n | 0x20000000n | 0x10000000000n;
export const isDangerousRole = (role) => (BigInt(role.permissions ?? 0) & DANGEROUS) !== 0n;

export function tokenFields(secret, userId, tokens) {
    return {
        access_token_enc: encryptToken(secret, userId, tokens.access_token),
        refresh_token_enc: encryptToken(secret, userId, tokens.refresh_token),
        token_expires_at: new Date(Date.now() + tokens.expires_in * 1000).toISOString(),
        token_rev: randomUUID(),
        status: 'active'
    };
}

export async function logEvent(db, event) {
    await db.insert('verify_events', event).catch((err) => console.error('[!] Verify event:', err.message));
}

// Refreshes one member's tokens. Discord refresh tokens are single use, so when
// Discord rejects one, another writer may simply have been faster: the row is
// read again before the member is marked as revoked.
export async function refreshMember({ db, discord, secret }, row) {
    let tokens;
    try {
        tokens = await discord.refresh(decryptToken(secret, row.user_id, row.refresh_token_enc));
    } catch (err) {
        if (err.code !== 'invalid_grant') throw err;
        await new Promise((resolve) => setTimeout(resolve, 1500));
        const current = await db.one('verify_members', { user_id: `eq.${row.user_id}`, select: TOKEN_COLUMNS });
        if (!current) return null;
        if (current.token_rev !== row.token_rev) return current.status === 'active' ? current : null;
        const changed = await db.update(
            'verify_members',
            { user_id: `eq.${row.user_id}`, token_rev: `eq.${row.token_rev}` },
            { status: 'revoked', access_token_enc: null, refresh_token_enc: null, token_expires_at: null },
            'user_id'
        );
        if (changed.length) await logEvent(db, { type: 'revoked', user_id: row.user_id, username: row.username });
        return null;
    }
    const fields = tokenFields(secret, row.user_id, tokens);
    const saved = await db.update(
        'verify_members',
        { user_id: `eq.${row.user_id}`, token_rev: `eq.${row.token_rev}` },
        fields,
        TOKEN_COLUMNS
    );
    return saved[0] || db.one('verify_members', { user_id: `eq.${row.user_id}`, status: 'eq.active', select: TOKEN_COLUMNS });
}

// Gives the member role and records the outcome. A temporary Discord failure
// leaves the row 'pending', which the bot's worker picks up later.
export async function grantRole({ db, discord, guildId }, userId, roleId, reason) {
    let patch;
    if (!roleId) {
        patch = { role_state: 'failed', role_error: 'No member role configured' };
    } else {
        try {
            await discord.addRole(guildId, userId, roleId, reason);
            patch = { role_state: 'granted', role_error: null };
        } catch (err) {
            const temporary = !err.status || err.status === 429 || err.status >= 500;
            patch = { role_state: temporary ? 'pending' : 'failed', role_error: err.message.slice(0, 200) };
            if (err.code === CODES.UNKNOWN_MEMBER) Object.assign(patch, { role_state: 'pending', in_guild: false });
        }
    }
    await db.update('verify_members', { user_id: `eq.${userId}` }, patch, 'user_id');
    return patch;
}

export async function forgetMember({ db, discord, secret }, userId) {
    const row = await db.one('verify_members', { user_id: `eq.${userId}`, select: TOKEN_COLUMNS });
    if (row?.refresh_token_enc) {
        try {
            await discord.revoke(decryptToken(secret, userId, row.refresh_token_enc));
        } catch (err) {
            console.error('[!] Token revoke:', err.message);
        }
    }
    await db.rpc('verify_forget', { p_user: userId });
    return row;
}

// Adds one member to a guild, refreshing the token when needed. Returns an item
// outcome; throws only when the whole job cannot continue.
export async function restoreMember(ctx, row, guildId, roleId) {
    if (!row || row.status !== 'active' || !row.access_token_enc) return { status: 'failed', error: 'revoked' };
    let current = row;
    let refreshed = false;
    if (new Date(current.token_expires_at).getTime() < Date.now() + 60_000) {
        current = await refreshMember(ctx, current);
        refreshed = true;
        if (!current) return { status: 'failed', error: 'revoked' };
    }
    for (;;) {
        try {
            const outcome = await ctx.discord.addMember(
                guildId, current.user_id, decryptToken(ctx.secret, current.user_id, current.access_token_enc), roleId
            );
            // Discord ignores the role list for someone who is already a member.
            if (outcome === 'already' && roleId) {
                await ctx.discord.addRole(guildId, current.user_id, roleId, 'Restore').catch(() => {});
            }
            return { status: outcome, error: null };
        } catch (err) {
            if (err.code === CODES.BAD_OAUTH_TOKEN && !refreshed) {
                current = await refreshMember(ctx, current);
                refreshed = true;
                if (!current) return { status: 'failed', error: 'revoked' };
                continue;
            }
            if (err.code === CODES.BAD_OAUTH_TOKEN) return { status: 'failed', error: 'revoked' };
            if (err.code === CODES.BANNED) return { status: 'failed', error: 'banned' };
            if (err.code === CODES.GUILD_LIMIT) return { status: 'failed', error: 'guild_limit' };
            if (err.code === CODES.NO_PERMISSION || err.code === CODES.UNKNOWN_GUILD || err.status === 401) throw err;
            return { status: 'failed', error: err.message.slice(0, 200) };
        }
    }
}
