import { EmbedBuilder, PermissionFlagsBits } from 'discord.js';
import { BRAND_ICON, BRAND_NAME, EMBED_COLOR } from '../config.js';
import { getStore, mutate, nextCaseNumber, patchGuildConfig } from '../store.js';
import { canRunAdminSetup, isAbove, isStaffMember } from '../utils/auth.js';
import { formatDuration, parseDuration } from '../utils/time.js';
import { sendModLog } from './logs.js';

const MEMBER_ACTIONS = new Set(['warn', 'timeout', 'kick', 'ban', 'nickname']);
const UNKNOWN_MEMBER = 10007;

export async function createCase({ guild, type, target, moderator, reason, duration }) {
    const id = nextCaseNumber();
    const record = {
        id,
        type,
        targetId: target.id,
        targetTag: target.tag || target.user?.tag || target.id,
        moderatorId: moderator.id,
        reason: reason || 'No reason provided',
        duration: duration || null,
        createdAt: Date.now()
    };
    await mutate((data) => {
        data.cases.push(record);
        if (data.cases.length > 2000) data.cases = data.cases.slice(-1500);
    });

    await sendModLog(guild, {
        title: `Case #${id} • ${type.toUpperCase()}`,
        description: `<@${target.id}>`,
        fields: [
            { name: 'Moderator', value: `<@${moderator.id}>`, inline: true },
            { name: 'Reason', value: record.reason.slice(0, 1000), inline: false },
            ...(duration ? [{ name: 'Duration', value: duration, inline: true }] : [])
        ],
        color: type === 'ban' || type === 'kick' ? 0xE74C3C : EMBED_COLOR,
        user: target.user || target
    });

    return record;
}

async function reply(interaction, content, ephemeral = true) {
    const payload = { content, ephemeral };
    if (interaction.replied || interaction.deferred) return interaction.followUp(payload).catch(() => {});
    return interaction.reply(payload).catch(() => {});
}

export async function handleModerationCommand(interaction) {
    const { commandName, options, guild, member } = interaction;
    if (!guild) return reply(interaction, 'Guild only.');

    const isBanCmd = commandName === 'ban' || commandName === 'unban';
    const isKickCmd = commandName === 'kick';
    const isRoleCmd = commandName === 'role';
    const isChannelCmd = ['lock', 'unlock', 'slowmode'].includes(commandName);
    const isMessageCmd = commandName === 'purge';
    const isNickCmd = commandName === 'nickname';

    let allowed = false;
    if (canRunAdminSetup(member)) {
        allowed = true;
    } else if (isBanCmd && member.permissions?.has(PermissionFlagsBits.BanMembers)) {
        allowed = true;
    } else if (isKickCmd && member.permissions?.has(PermissionFlagsBits.KickMembers)) {
        allowed = true;
    } else if (isRoleCmd && member.permissions?.has(PermissionFlagsBits.ManageRoles)) {
        allowed = true;
    } else if (isChannelCmd && member.permissions?.has(PermissionFlagsBits.ManageChannels)) {
        allowed = true;
    } else if (isMessageCmd && member.permissions?.has(PermissionFlagsBits.ManageMessages)) {
        allowed = true;
    } else if (isNickCmd && member.permissions?.has(PermissionFlagsBits.ManageNicknames)) {
        allowed = true;
    } else if (['warn', 'timeout', 'warnings'].includes(commandName) && isStaffMember(member)) {
        allowed = true;
    }

    if (!allowed) {
        return reply(interaction, 'Not authorized.');
    }

    if (commandName === 'mod') {
        const sub = options.getSubcommand();
        if (sub === 'setup') {
            const join = options.getChannel('join');
            const leave = options.getChannel('leave');
            const message = options.getChannel('message');
            const mod = options.getChannel('mod');
            const ticket = options.getChannel('ticket');
            const patch = {};
            if (join) patch.joinLogChannelId = join.id;
            if (leave) patch.leaveLogChannelId = leave.id;
            if (message) patch.messageLogChannelId = message.id;
            if (mod) patch.modLogChannelId = mod.id;
            if (ticket) patch.ticketLogChannelId = ticket.id;
            if (!Object.keys(patch).length) {
                return reply(interaction, 'Select at least one existing log channel.');
            }
            await patchGuildConfig(patch);
            const lines = Object.entries(patch).map(([k, id]) => `${k.replace('LogChannelId', '')}: <#${id}>`);
            return reply(interaction, `Log channels bound:\n${lines.join('\n')}`);
        }
        return;
    }

    const target = options.getUser('user') || options.getUser('target');
    const reason = options.getString('reason') || 'No reason provided';

    try {
        if (MEMBER_ACTIONS.has(commandName) && target.id !== interaction.user.id) {
            const gm = await guild.members.fetch(target.id).catch((err) => {
                if (err.code === UNKNOWN_MEMBER) return null;
                throw err;
            });
            if (gm && (gm.id === guild.ownerId || !isAbove(member, gm.roles.highest.position))) {
                return reply(interaction, 'You can only do this to members below your highest role.');
            }
        }

        if (commandName === 'warn') {
            const rec = await createCase({ guild, type: 'warn', target, moderator: interaction.user, reason });
            const user = await interaction.client.users.fetch(target.id).catch(() => null);
            await user?.send({
                embeds: [new EmbedBuilder()
                    .setTitle(`Warned in ${guild.name}`)
                    .setDescription(reason)
                    .setColor(0xF1C40F)
                    .setFooter({ text: `${BRAND_NAME} • Case #${rec.id}`, iconURL: BRAND_ICON })]
            }).catch(() => {});
            return reply(interaction, `Warned <@${target.id}> • case #${rec.id}`);
        }

        if (commandName === 'timeout') {
            const durationRaw = options.getString('duration') || '10m';
            const ms = parseDuration(durationRaw);
            if (!ms || ms < 5000 || ms > 28 * 24 * 60 * 60 * 1000) {
                return reply(interaction, 'Duration must be like `10m`, `1h`, `1d` (max 28d).');
            }
            const gm = await guild.members.fetch(target.id);
            await gm.timeout(ms, reason);
            const rec = await createCase({
                guild, type: 'timeout', target, moderator: interaction.user, reason, duration: formatDuration(ms)
            });
            return reply(interaction, `Timed out <@${target.id}> for ${formatDuration(ms)} • case #${rec.id}`);
        }

        if (commandName === 'kick') {
            const gm = await guild.members.fetch(target.id);
            await gm.kick(reason);
            const rec = await createCase({ guild, type: 'kick', target, moderator: interaction.user, reason });
            return reply(interaction, `Kicked <@${target.id}> • case #${rec.id}`);
        }

        if (commandName === 'ban') {
            const days = options.getInteger('days') || 0;
            await guild.members.ban(target.id, { reason, deleteMessageSeconds: days * 86400 });
            const rec = await createCase({ guild, type: 'ban', target, moderator: interaction.user, reason });
            return reply(interaction, `Banned <@${target.id}> • case #${rec.id}`);
        }

        if (commandName === 'warnings') {
            const user = options.getUser('user') || interaction.user;
            const hits = getStore().cases.filter((c) => c.targetId === user.id).slice(-15).reverse();
            if (!hits.length) return reply(interaction, `No cases for <@${user.id}>.`);
            const lines = hits.map((c) => `#${c.id} **${c.type}** — ${c.reason.slice(0, 80)} <t:${Math.floor(c.createdAt / 1000)}:R>`);
            return interaction.reply({
                ephemeral: true,
                embeds: [new EmbedBuilder()
                    .setTitle(`Cases — ${user.tag}`)
                    .setDescription(lines.join('\n').slice(0, 4000))
                    .setColor(EMBED_COLOR)
                    .setThumbnail(user.displayAvatarURL())]
            });
        }

        if (commandName === 'nickname') {
            const user = options.getUser('user');
            const nick = options.getString('nick') || null;
            const gm = await guild.members.fetch(user.id);
            await gm.setNickname(nick, reason);
            await sendModLog(guild, {
                title: 'Nickname updated',
                description: `<@${user.id}> → **${nick || 'reset'}** by <@${interaction.user.id}>`,
                color: EMBED_COLOR
            });
            return reply(interaction, nick ? `Nickname set to **${nick}**.` : 'Nickname reset.');
        }

        if (commandName === 'role') {
            const sub = options.getSubcommand();
            const user = options.getUser('user');
            const role = options.getRole('role');
            const gm = await guild.members.fetch(user.id);
            const me = guild.members.me;
            if (role.managed || role.id === guild.id) return reply(interaction, 'That role cannot be managed.');
            if (me && role.position >= me.roles.highest.position) return reply(interaction, 'My role is too low.');
            if (!isAbove(member, role.position)) return reply(interaction, 'You can only manage roles below your highest role.');
            if (sub === 'add') {
                await gm.roles.add(role.id, reason);
                await sendModLog(guild, {
                    title: 'Role added',
                    description: `<@&${role.id}> → <@${user.id}> by <@${interaction.user.id}>`,
                    color: 0x2ECC71
                });
                return reply(interaction, `Added <@&${role.id}> to <@${user.id}>.`);
            }
            await gm.roles.remove(role.id, reason);
            await sendModLog(guild, {
                title: 'Role removed',
                description: `<@&${role.id}> from <@${user.id}> by <@${interaction.user.id}>`,
                color: 0xE74C3C
            });
            return reply(interaction, `Removed <@&${role.id}> from <@${user.id}>.`);
        }

        if (commandName === 'unban') {
            await guild.bans.remove(target.id, reason);
            const rec = await createCase({ guild, type: 'unban', target, moderator: interaction.user, reason });
            return reply(interaction, `Unbanned <@${target.id}> • case #${rec.id}`);
        }

        if (commandName === 'purge') {
            const amount = options.getInteger('amount');
            if (amount < 1 || amount > 100) return reply(interaction, 'Amount must be 1–100.');
            const deleted = await interaction.channel.bulkDelete(amount, true);
            await sendModLog(guild, {
                title: 'Purge',
                description: `<@${interaction.user.id}> deleted **${deleted.size}** messages in <#${interaction.channel.id}>`,
                color: 0xF1C40F
            });
            return reply(interaction, `Deleted ${deleted.size} messages.`);
        }

        if (commandName === 'lock') {
            await interaction.channel.permissionOverwrites.edit(guild.id, { SendMessages: false });
            await sendModLog(guild, {
                title: 'Channel locked',
                description: `<#${interaction.channel.id}> locked by <@${interaction.user.id}>\n${reason}`,
                color: 0xE74C3C
            });
            return reply(interaction, 'Channel locked.', false);
        }

        if (commandName === 'unlock') {
            await interaction.channel.permissionOverwrites.edit(guild.id, { SendMessages: null });
            await sendModLog(guild, {
                title: 'Channel unlocked',
                description: `<#${interaction.channel.id}> unlocked by <@${interaction.user.id}>`,
                color: 0x2ECC71
            });
            return reply(interaction, 'Channel unlocked.', false);
        }

        if (commandName === 'slowmode') {
            const seconds = options.getInteger('seconds');
            if (seconds < 0 || seconds > 21600) return reply(interaction, 'Seconds must be 0–21600.');
            await interaction.channel.setRateLimitPerUser(seconds, reason);
            return reply(interaction, seconds === 0 ? 'Slowmode disabled.' : `Slowmode set to ${seconds}s.`);
        }
    } catch (err) {
        return reply(interaction, `Failed: ${err.message}`);
    }
}

export function getCaseStats() {
    const cases = getStore().cases;
    const byType = {};
    for (const rec of cases) byType[rec.type] = (byType[rec.type] || 0) + 1;
    return { total: cases.length, byType };
}
