import { getGuildConfig, patchGuildConfig } from '../store.js';
import { canRunAdminSetup } from '../utils/auth.js';
import { trackInterval } from '../utils/intervals.js';

let timer = null;

export async function refreshServerStats(guild) {
    const cfg = getGuildConfig();
    if (!cfg.statsMembersChannelId && !cfg.statsHumansChannelId && !cfg.statsBotsChannelId) return;

    // Use guild.memberCount (always available) + cache for bots.
    // Only fetch all members on the periodic loop, not on every join/leave event.
    const total = guild.memberCount;
    const bots = guild.members.cache.filter((m) => m.user?.bot).size;
    const humans = Math.max(0, total - bots);

    const jobs = [
        [cfg.statsMembersChannelId, `Members: ${total}`],
        [cfg.statsHumansChannelId, `Humans: ${humans}`],
        [cfg.statsBotsChannelId, `Bots: ${bots}`]
    ];

    for (const [id, name] of jobs) {
        if (!id) continue;
        const channel = await guild.channels.fetch(id).catch(() => null);
        if (channel && channel.name !== name) {
            await channel.setName(name).catch(() => {});
        }
    }
}

export async function bindStatsChannels(patch) {
    await patchGuildConfig(patch);
}

export function startStatsLoop(client) {
    if (timer) clearInterval(timer);
    timer = trackInterval(setInterval(async () => {
        for (const guild of client.guilds.cache.values()) {
            await refreshServerStats(guild).catch(() => {});
        }
    }, 10 * 60 * 1000));
}

export async function handleStatsSlash(interaction) {
    if (!canRunAdminSetup(interaction.member)) {
        return interaction.reply({ content: 'Not authorized.', ephemeral: true });
    }
    const members = interaction.options.getChannel('members');
    const humans = interaction.options.getChannel('humans');
    const bots = interaction.options.getChannel('bots');
    if (!members && !humans && !bots) {
        return interaction.reply({ content: 'Pick at least one existing text or voice channel.', ephemeral: true });
    }
    await bindStatsChannels({
        ...(members ? { statsMembersChannelId: members.id } : {}),
        ...(humans ? { statsHumansChannelId: humans.id } : {}),
        ...(bots ? { statsBotsChannelId: bots.id } : {})
    });
    await refreshServerStats(interaction.guild);
    return interaction.reply({
        content: 'Server stats bound. Channel names will update on join/leave.',
        ephemeral: true
    });
}
