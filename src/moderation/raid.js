import { PermissionFlagsBits } from 'discord.js';
import { RAID_JOIN_THRESHOLD, RAID_MODE_MS, RAID_TIMEOUT_MS, RAID_WINDOW_MS } from '../config.js';
import { sendLog } from './logs.js';

const joins = [];
let raidUntil = 0;
let raidAnnounced = false;

export async function handleJoinRaid(member) {
    const now = Date.now();
    while (joins.length && now - joins[0] > RAID_WINDOW_MS) joins.shift();
    joins.push(now);

    if (joins.length >= RAID_JOIN_THRESHOLD) {
        raidUntil = now + RAID_MODE_MS;
        if (!raidAnnounced) {
            raidAnnounced = true;
            await sendLog(member.guild, 'mod', {
                title: 'Raid mode enabled',
                description: `${joins.length} joins in ${Math.round(RAID_WINDOW_MS / 1000)}s. New members will be timed out for ${Math.round(RAID_TIMEOUT_MS / 60000)} minutes.`,
                color: 0xE74C3C
            });
            setTimeout(() => {
                raidAnnounced = false;
            }, RAID_MODE_MS);
        }
    }

    if (now < raidUntil) {
        const me = member.guild.members.me;
        if (me?.permissions.has(PermissionFlagsBits.ModerateMembers)) {
            await member.timeout(RAID_TIMEOUT_MS, 'Anti-raid: join flood').catch(() => {});
        }
        await sendLog(member.guild, 'mod', {
            title: 'Raid join timed out',
            description: `<@${member.id}> was timed out during raid mode.`,
            color: 0xE74C3C,
            user: member.user
        });
        return true;
    }
    return false;
}
