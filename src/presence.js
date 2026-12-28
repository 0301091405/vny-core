import { ActivityType } from 'discord.js';

export function setBotPresence(client, activeKeys = 0) {
    if (!client?.user) return;
    const activityName = activeKeys > 0 ? `${activeKeys} users • vnytools.xyz` : 'vnytools.xyz';
    client.user.setPresence({
        status: 'online',
        activities: [{
            name: activityName,
            type: ActivityType.Watching
        }]
    });
}
