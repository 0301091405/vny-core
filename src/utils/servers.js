import { AUTHORIZED_USERS, GUILD_ID } from '../config.js';

// Anyone with the invite link can add a public bot to a server of their own.
// It stays only in the main server and in ones owned by our own people, which
// is what a backup server for restores is.
export async function leaveForeignServers(client) {
    const main = client.guilds.cache.get(GUILD_ID);
    if (!main?.ownerId) return;
    const ours = new Set([...AUTHORIZED_USERS, main.ownerId]);
    for (const guild of [...client.guilds.cache.values()]) {
        if (guild.id === GUILD_ID || !guild.available || !guild.ownerId || ours.has(guild.ownerId)) continue;
        await guild.leave().then(
            () => console.log(`[+] Left a server that is not ours: ${guild.id}`),
            (err) => console.error('[!] Leaving a server:', err.message)
        );
    }
}
