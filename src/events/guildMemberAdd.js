import { Events } from 'discord.js';
import { EMBED_COLOR, GUILD_ID } from '../config.js';
import { handleJoinRaid } from '../moderation/raid.js';
import { sendLog } from '../moderation/logs.js';
import { trackMemberJoin, trackMemberLeave } from '../invites/index.js';
import { refreshServerStats } from '../stats/index.js';
import { greetNewMember } from '../welcome/index.js';
import { isRestoring, markLeft, verifyReady, welcomeBack } from '../verify/worker.js';

export function bindMembers(client) {
    client.on(Events.GuildMemberAdd, async (member) => {
        try {
            if (!member) return;
            const guild = member.guild || (member.guildId ? client.guilds.cache.get(member.guildId) : null) || (member.guildId ? await client.guilds.fetch(member.guildId).catch(() => null) : null);
            if (!guild) return;

            if (verifyReady && guild.id === GUILD_ID) {
                welcomeBack(member.id).catch((err) => console.error('[!] Verified rejoin:', err.message));
            }
            // A restore adds members faster than the raid filter allows. Without
            // this they would all be timed out and pinged on arrival.
            if (isRestoring(guild.id)) return;

            let user = member.user;
            if (!user && member.id) {
                user = await client.users.fetch(member.id).catch(() => null);
            }
            const userTag = user ? (user.tag || user.username) : member.id;
            const createdTimestamp = user?.createdTimestamp || (member.id ? Number(BigInt(member.id) >> 22n) + 1420070400000 : null);

            const raided = await handleJoinRaid(member).catch((err) => {
                console.error('[!] Raid handler error:', err.message);
                return false;
            });
            const invite = await trackMemberJoin(member).catch((err) => {
                console.error('[!] Track invite error:', err.message);
                return { code: 'unknown', inviterId: null, fake: false };
            });
            const inviterText = invite.inviterId
                ? `<@${invite.inviterId}>`
                : (invite.code === 'VANITY' ? 'Vanity URL' : 'Unknown');

            const fields = [
                ...(createdTimestamp ? [{ name: 'Account created', value: `<t:${Math.floor(createdTimestamp / 1000)}:R>`, inline: true }] : []),
                { name: 'Members', value: String(guild.memberCount), inline: true },
                { name: 'Invite', value: invite.code === 'VANITY' ? 'Vanity' : (invite.code === 'unknown' ? 'Unknown' : `\`${invite.code}\``), inline: true },
                { name: 'Invited by', value: inviterText, inline: true },
                { name: 'Account', value: invite.fake ? 'New (<7d)' : 'OK', inline: true }
            ];

            await sendLog(guild, 'join', {
                title: raided ? 'Member joined (raid timeout)' : 'Member joined',
                description: `<@${member.id}> (${userTag})`,
                fields,
                color: raided || invite.fake ? 0xE67E22 : 0x2ECC71,
                user: user || undefined
            });

            await greetNewMember(member).catch((err) => {
                console.error('[!] Greet new member error:', err.message);
            });
            await refreshServerStats(guild).catch(() => {});
        } catch (err) {
            console.error('[!] Member add error:', err.message);
        }
    });

    client.on(Events.GuildMemberRemove, async (member) => {
        try {
            if (verifyReady && member.guild.id === GUILD_ID) {
                markLeft(member.id).catch((err) => console.error('[!] Verified leave:', err.message));
            }
            let user = member.user;
            if (!user && member.id) {
                user = await client.users.fetch(member.id).catch(() => null);
            }
            const userTag = user ? (user.tag || user.username) : member.id;
            await trackMemberLeave(member).catch(() => {});
            await sendLog(member.guild, 'leave', {
                title: 'Member left',
                description: `<@${member.id}> (${userTag})`,
                fields: [
                    { name: 'Members', value: String(member.guild.memberCount), inline: true }
                ],
                color: 0xE74C3C,
                user: user || undefined
            });
            await refreshServerStats(member.guild).catch(() => {});
        } catch (err) {
            console.error('[!] Member remove error:', err.message);
        }
    });

    client.on(Events.GuildMemberUpdate, async (oldMember, newMember) => {
        try {
            // BUG-12 fix: fetch partial members to avoid false nickname change logs
            if (oldMember.partial) {
                oldMember = await oldMember.fetch().catch(() => oldMember);
            }
            if (oldMember.nickname !== newMember.nickname) {
                await sendLog(newMember.guild, 'mod', {
                    title: 'Nickname changed',
                    description: `<@${newMember.id}>`,
                    fields: [
                        { name: 'Before', value: oldMember.nickname || oldMember.user?.username || 'None', inline: true },
                        { name: 'After', value: newMember.nickname || newMember.user?.username || 'None', inline: true }
                    ],
                    color: EMBED_COLOR,
                    user: newMember.user
                });
            }
            const oldTimeout = oldMember.communicationDisabledUntilTimestamp;
            const newTimeout = newMember.communicationDisabledUntilTimestamp;
            if (oldTimeout !== newTimeout && newTimeout) {
                await sendLog(newMember.guild, 'mod', {
                    title: 'Timeout applied',
                    description: `<@${newMember.id}> until <t:${Math.floor(newTimeout / 1000)}:F>`,
                    color: 0xE67E22,
                    user: newMember.user
                });
            }
        } catch (err) {
            console.error('[!] Member update log:', err.message);
        }
    });
}

