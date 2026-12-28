import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { TICKET_PANEL_CHANNEL_ID } from '../config.js';
import { getGuildConfig, getStore, mutate, patchGuildConfig } from '../store.js';
import { TICKET_CATEGORIES } from './categories.js';

// Discord resolves channel visibility as:
//   p = @everyone-role perms
//   p = (p & ~everyoneOverwrite.deny) | everyoneOverwrite.allow
//   p = (p & ~(union of role denies)) | (union of role allows)
// so a role ALLOW beats an @everyone DENY. `permissionsFor` mirrors that
// exactly; the naive "any deny wins" reading is what made the panel look
// broken when it was not.
const VIEW = PermissionFlagsBits.ViewChannel;

// discord.js exposes PermissionFlagsBits as BigInt, so the accumulator must
// start at 0n — `0 | 1024n` throws "Cannot mix BigInt and other types".
const bits = (...flags) => flags.reduce((acc, f) => acc | f, 0n);

export function permissionsFor(channel, { guildId, memberId, roleIds, everyoneRolePermissions }) {
    const overwrites = channel.permissionOverwrites?.cache
        ? channel.permissionOverwrites.cache.map((o) => ({ id: o.id, allow: o.allow.bitfield, deny: o.deny.bitfield }))
        : [];

    let p = BigInt(everyoneRolePermissions);
    const everyoneOverwrite = overwrites.find((o) => o.id === guildId);
    if (everyoneOverwrite) {
        p = (p & ~everyoneOverwrite.deny) | everyoneOverwrite.allow;
    }

    let deny = 0n;
    let allow = 0n;
    for (const roleId of roleIds) {
        const ow = overwrites.find((o) => o.id === roleId);
        if (!ow) continue;
        deny |= ow.deny;
        allow |= ow.allow;
    }
    p = (p & ~deny) | allow;

    // A member-specific overwrite outranks every role overwrite, which is how
    // the ticket opener gets into their own ticket channel.
    if (memberId) {
        const own = overwrites.find((o) => o.id === memberId);
        if (own) p = (p & ~own.deny) | own.allow;
    }

    return p;
}

export function canView(channel, member, everyoneRole) {
    if (!channel || !member) return false;
    const roleIds = member.roles?.cache ? [...member.roles.cache.keys()] : Array.isArray(member.roles) ? member.roles : [];
    return (permissionsFor(channel, {
        guildId: channel.guild.id,
        memberId: member.id,
        roleIds,
        everyoneRolePermissions: everyoneRole.permissions
    }) & BigInt(VIEW)) !== 0n;
}

async function representativeMembers(guild) {
    const everyone = await guild.roles.fetch(guild.id);

    // guild.members.fetch() needs the privileged GuildMembers intent on REST.
    // Without it the probe set comes back empty and every channel looks blind,
    // so fall back to the gateway cache and, failing that, fetch a raw page
    // straight from the API.
    let humans = [];
    const fromCache = () => [...guild.members.cache.values()].filter((m) => !m.user.bot);

    try {
        const fetched = await guild.members.fetch({ limit: 1000 });
        humans = [...fetched.values()].filter((m) => !m.user.bot);
    } catch (err) {
        console.warn(`[!] Member probe via guild.members.fetch failed (${err.message}) — using gateway cache`);
    }

    if (!humans.length) {
        humans = fromCache();
        if (!humans.length) {
            try {
                const raw = await guild.client.rest.get(`/guilds/${guild.id}/members?limit=200`);
                const list = Array.isArray(raw) ? raw : raw?.members || [];
                humans = list
                    .filter((m) => !m?.user?.bot)
                    .map((m) => ({ id: m.user.id, roles: { cache: new Map(m.roles.map((id) => [id, {}])) } }));
                if (humans.length) console.log(`[+] Member probe: ${humans.length} from REST fallback`);
            } catch (err2) {
                console.warn(`[!] Member probe REST fallback failed (${err2.message})`);
            }
        }
    }

    // Probe a representative SPREAD of the membership, not the members with the
    // fewest roles: those are usually accounts that never got the default role
    // and are denied by design, so testing only those condemns every channel.
    const ranked = [...humans].sort((a, b) => a.roles.cache.size - b.roles.cache.size);
    const spread = Math.min(200, ranked.length);
    const step = Math.max(1, Math.floor(ranked.length / spread));
    const probes = [];
    const seen = new Set();
    for (let i = 0; i < ranked.length && probes.length < spread; i += step) {
        const m = ranked[i];
        if (seen.has(m.id)) continue;
        seen.add(m.id);
        probes.push(m);
    }

    return { everyone, probes };
}

/** Fraction of the probe set that can read a channel. */
function visibleShare(channel, probes, everyone) {
    if (!probes.length) return null;
    let ok = 0;
    for (const m of probes) if (canView(channel, m, everyone)) ok++;
    return ok / probes.length;
}

/**
 * Adds the staff role to a category's overwrites when it is missing, which is
 * what leaves tickets invisible to the very staff that gets pinged.
 *
 * Discord's PUT /channels/{id}/permissions/{target} returns 404 10009 for an
 * overwrite that does not exist yet, so the role has to be added by PATCHing
 * the channel with a full permission_overwrites payload. Every other existing
 * overwrite is read back first and re-sent, or Discord drops them.
 *
 * @returns {Promise<{changed: boolean, reason?: string, added?: string[]}>}
 */
export async function ensureStaffCategoryAccess(guild, staffRoleId) {
    if (!guild || !staffRoleId) return { changed: false, reason: 'no staff role' };

    const staffRole = await guild.roles.fetch(staffRoleId).catch(() => null);
    if (!staffRole) return { changed: false, reason: 'staff role not in guild' };

    const staffAllow = bits(
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.ManageMessages
    );

    const touched = [];
    const skipped = [];

    for (const [key, categoryId] of Object.entries(getGuildConfig().categories || {})) {
        if (!categoryId) continue;
        const category = await guild.channels.fetch(categoryId).catch(() => null);
        if (!category || category.type !== ChannelType.GuildCategory) {
            skipped.push(`${key}: category missing`);
            continue;
        }

        const existing = [...category.permissionOverwrites.cache.values()].map((o) => ({
            id: o.id,
            type: o.type,
            allow: o.allow.bitfield.toString(),
            deny: o.deny.bitfield.toString()
        }));

        const current = existing.find((o) => o.id === staffRoleId);
        const hasView = current && (BigInt(current.allow) & BigInt(VIEW)) !== 0n;
        if (hasView) continue;

        if (current) {
            current.allow = (BigInt(current.allow) | BigInt(staffAllow)).toString();
        } else {
            existing.push({ id: staffRoleId, type: 0, allow: String(staffAllow), deny: '0' });
        }

        // Discord silently ignores over-complete overwrite payloads, so only
        // the roles the bot can actually edit are sent. Re-read afterwards and
        // report honestly instead of assuming success.
        const editable = existing.filter((o) => {
            if (o.id === staffRoleId) return true;
            if (o.id === guild.id) return true;
            if (o.id === guild.members.me?.id) return true;
            return meTopAbove(guild, o.id);
        });
        if (editable.length !== existing.length) {
            console.warn(
                `[!] ${key}: dropping ${existing.length - editable.length} overwrite(s) for roles above the bot. `
                + 'Discord rejects the whole payload if they are included.'
            );
        }

        try {
            await category.edit({ permissionOverwrites: editable });
            touched.push(key);
        } catch (err) {
            skipped.push(`${key}: ${err.message}`);
        }
    }

    if (touched.length) {
        console.log(`[+] Ticket staff access repaired on: ${touched.join(', ')}`);
    }
    for (const s of skipped) console.warn(`[!] Ticket staff access: ${s}`);

    // Verify rather than trust: re-fetch and confirm ViewChannel actually landed.
    const unverified = [];
    for (const key of touched) {
        const categoryId = getGuildConfig().categories[key];
        const after = await guild.channels.fetch(categoryId).catch(() => null);
        const ow = after?.permissionOverwrites?.cache?.get(staffRoleId);
        if (!ow || !(ow.allow.has(PermissionFlagsBits.ViewChannel))) {
            unverified.push(key);
        }
    }
    if (unverified.length) {
        console.warn(
            `[!] Staff overwrite did not stick on: ${unverified.join(', ')}. `
            + 'Discord rejects overwrites for roles above the bot\'s highest role — '
            + 'drag the Bot role above Support in Server Settings → Roles, then restart.'
        );
    }
    return { changed: touched.length > 0, added: touched, skipped, unverified };
}

function meTopAbove(guild, roleId) {
    const role = guild.roles.cache.get(roleId);
    if (!role) return true; // unknown role: let Discord decide
    const myTop = Math.max(0, ...[...guild.members.me.roles.cache.keys()].map((id) => guild.roles.cache.get(id)?.position ?? 0));
    return myTop > role.position;
}

/**
 * A panel in a channel members cannot read is the single most common "tickets
 * are broken" report: the menu works, it is just invisible to the people meant
 * to use it. Members without the default role are denied by design, so the bar
 * is a MAJORITY of the sampled membership, not a single probe.
 */
const PANEL_VISIBLE_MIN = 0.5;

export async function ensurePanelVisible(guild, buildPanelPayload) {
    const cfg = getGuildConfig();
    const { everyone, probes } = await representativeMembers(guild);
    const debug = (msg) => { if (process.env.TICKET_DEBUG) console.log(`[ticket-debug] ${msg}`); };

    if (!probes.length) {
        console.warn('[!] No member available to probe panel visibility — leaving panelChannelId untouched.');
        return { changed: false, reason: 'no probe members' };
    }
    debug(`probes=${probes.length}`);

    const ok = (ch) => (visibleShare(ch, probes, everyone) ?? 0) >= PANEL_VISIBLE_MIN;

    // Keeps a channel's panel visually current and deduped. Runs on EVERY
    // path through ensurePanelVisible — an early return must never skip it,
    // or a redesign never reaches the live panel message.
    async function refreshPanelDesign(channel) {
        const recent = await channel.messages.fetch({ limit: 50 }).catch(() => null);
        if (!recent) return null;

        const panels = [...recent.values()]
            .filter((m) => m.author.id === guild.client.user.id
                && m.components?.some((row) => row.components?.some(
                    (c) => c.customId === 'ticket:open' || c.data?.custom_id === 'ticket:open'
                )))
            .sort((a, b) => b.createdTimestamp - a.createdTimestamp);
        if (!panels.length) return null;

        const canonical = panels[0];
        for (const dup of panels.slice(1)) {
            await dup.delete().catch(() => {});
        }

        const desired = buildPanelPayload();
        const staleEmbed = JSON.stringify(canonical.embeds[0]?.data || {}) !== JSON.stringify(desired.embeds[0]?.data);
        if (staleEmbed) {
            await canonical.edit({ embeds: desired.embeds, components: desired.components, files: desired.files })
                .then(() => console.log(`[+] Ticket panel in #${channel.name} updated to the current design`))
                .catch((e) => console.warn(`[!] Panel design update failed: ${e.message}`));
        }
        return canonical;
    }

    const current = cfg.panelChannelId ? await guild.channels.fetch(cfg.panelChannelId).catch(() => null) : null;
    if (current) debug(`  current "${current.name}" share=${visibleShare(current, probes, everyone)}`);
    if (current && ok(current)) {
        const canonical = await refreshPanelDesign(current);
        if (canonical && cfg.panelMessageId !== canonical.id) {
            await patchGuildConfig({ panelMessageId: canonical.id });
        }
        return { changed: false, channel: current };
    }

    const preferredId = TICKET_PANEL_CHANNEL_ID;
    let target = preferredId ? await guild.channels.fetch(preferredId).catch(() => null) : null;
    if (target) {
        const share = visibleShare(target, probes, everyone);
        debug(`  preferred "${target.name}" share=${share}`);
        if (share !== null && share < PANEL_VISIBLE_MIN) target = null;
    }

    if (!target) {
        // Walk the guild for a text channel the ordinary membership can read.
        // Sort by position so the panel lands in the normal support area rather
        // than a random utility channel.
        const candidates = [...guild.channels.cache.values()]
            .filter((c) => c.type === ChannelType.GuildText
                && c.parentId
                && !/log|ticket-\d{4}/i.test(c.name)
                && !/verify|test|staff|admin|secret/i.test(c.name))
            .sort((a, b) => (a.position || 0) - (b.position || 0));
        for (const c of candidates) {
            const share = visibleShare(c, probes, everyone);
            if (share !== null && share >= PANEL_VISIBLE_MIN) {
                debug(`  picked "${c.name}" share=${share}`);
                target = c;
                break;
            }
        }
    }

    if (!target) {
        console.warn('[!] No member-readable channel found for the ticket panel.');
        return { changed: false, reason: 'no readable channel' };
    }

    if (current?.id === target.id) {
        const canonical = await refreshPanelDesign(target);
        return { changed: false, channel: target, message: canonical };
    }

    // The store lost its panel binding (fresh container), but the panel
    // message may still live in this channel — adopt it instead of stacking
    // a duplicate.
    const adopted = await refreshPanelDesign(target);
    if (adopted) {
        if (cfg.panelChannelId !== target.id || cfg.panelMessageId !== adopted.id) {
            await patchGuildConfig({ panelChannelId: target.id, panelMessageId: adopted.id });
            console.log(`[+] Adopted ticket panel in #${target.name} (${adopted.id})`);
        }
        return { changed: true, channel: target, message: adopted, adopted: true };
    }

    const posted = await target.send(buildPanelPayload()).catch((err) => {
        console.error('[!] Panel publish failed:', err.message);
        return null;
    });
    if (!posted) return { changed: false, reason: 'publish failed' };

    await patchGuildConfig({ panelChannelId: target.id, panelMessageId: posted.id });
    console.log(`[+] Ticket panel republished to #${target.name} (${target.id}) — members can read it`);
    return { changed: true, channel: target, message: posted };
}

// Discord snowflakes encode their creation time: the top 42 bits after a
// 22-bit shift, offset by the 2015-01-01 epoch. A channel's lastMessageId is
// therefore its last-activity timestamp, readable with zero API calls —
// unlike channel.createdTimestamp, which makes every recovered ticket look
// instantly stale and triggers phantom auto-close warnings on fresh boots.
const DISCORD_EPOCH = 1420070400000n;
export function snowflakeTime(id) {
    try {
        return Number(BigInt(id) >> 22n) + Number(DISCORD_EPOCH);
    } catch {
        return 0;
    }
}

/**
 * Rebuilds ticket bookkeeping from Discord itself. `data/` is gitignored and a
 * fresh container has an empty disk, so without this the counter restarts at 1
 * and reuses ticket-0001 names while every prior channel is still live.
 */
export async function recoverTicketState(guild) {
    const store = getStore();
    let highest = Number(store.ticketCounter) || 0;
    const recovered = [];

    for (const channel of guild.channels.cache.values()) {
        if (channel.type !== ChannelType.GuildText) continue;
        const topic = channel.topic || '';
        const byTopic = /ticket:(\d+)\s+user:(\d+)\s+category:([a-z]+)/i.exec(topic);
        const byName = /^ticket-(\d+)-/.exec(channel.name || '');

        const id = byTopic ? Number(byTopic[1]) : byName ? Number(byName[1]) : null;
        if (!id) continue;
        highest = Math.max(highest, id);
        if (!byTopic) continue;

        const createdMs = channel.createdTimestamp || Date.now();
        const lastMsgMs = channel.lastMessageId ? snowflakeTime(channel.lastMessageId) : 0;

        // Records that already exist get RECONCILED, not skipped: messages
        // sent while the bot was down are invisible to lastActivity, and a
        // stale warnedAt would close a ticket the user replied to in the dark.
        if (store.tickets[channel.id]) {
            const existing = store.tickets[channel.id];
            if (!existing.closed && lastMsgMs > (existing.lastActivity || 0)) {
                await mutate((data) => {
                    const t = data.tickets[channel.id];
                    if (!t) return;
                    t.lastActivity = lastMsgMs;
                    if (t.warnedAt && lastMsgMs > t.warnedAt) t.warnedAt = null;
                });
            }
            continue;
        }

        recovered.push({
            id,
            channelId: channel.id,
            userId: byTopic[2],
            userTag: null,
            category: byTopic[3],
            claimedBy: null,
            claimedTag: null,
            priority: 'normal',
            createdAt: createdMs,
            lastActivity: Math.max(lastMsgMs, createdMs) || Date.now(),
            warnedAt: null,
            controlMessageId: null,
            form: {},
            notes: [],
            closed: false,
            closeReason: null,
            rating: null,
            recovered: true
        });
    }

    if (!highest && !recovered.length) return { changed: false, counter: highest };

    await mutate((data) => {
        if (highest > (data.ticketCounter || 0)) data.ticketCounter = highest;
        for (const t of recovered) data.tickets[t.channelId] = t;
    });

    if (recovered.length) {
        console.log(`[+] Recovered ${recovered.length} open ticket(s) from Discord: ${recovered.map((t) => `#${t.id}`).join(', ')}`);
    }
    if (highest > 0) console.log(`[+] Ticket counter floor set to ${highest}`);
    return { changed: true, counter: highest, recovered: recovered.length };
}

export async function repairTicketSystem(guild, buildPanelPayload) {
    const summary = { panel: null, staff: null, state: null };
    summary.state = await recoverTicketState(guild).catch((err) => {
        console.error('[!] Ticket state recovery:', err.message);
        return null;
    });
    summary.panel = await ensurePanelVisible(guild, buildPanelPayload).catch((err) => {
        console.error('[!] Panel visibility:', err.message);
        return null;
    });
    summary.staff = await ensureStaffCategoryAccess(guild, getGuildConfig().staffRoleId).catch((err) => {
        console.error('[!] Staff category access:', err.message);
        return null;
    });
    return summary;
}
