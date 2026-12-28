import { Events, REST, Routes } from 'discord.js';
import {
    BRAND_NAME,
    GUILD_ID,
    LISTEN_CHANNEL_IDS,
    TOKEN,
    USE_TEST_CHANNEL,
    TEST_CHANNEL_ID,
    UPDATES_CHANNEL_ID
} from '../config.js';
import { slashCommands } from '../commands/index.js';
import { startPurchasePoller } from '../sellauth/poller.js';
import { startAutoClose, refreshOpenTicketControls, autoBindTicketInfrastructure } from '../tickets/index.js';
import { cacheGuildInvites } from '../invites/index.js';
import { startStatsLoop, refreshServerStats } from '../stats/index.js';
import { startGiveawayLoop } from '../giveaways/index.js';
import { refreshStatusBoard } from '../products/index.js';
import { setBotPresence } from '../presence.js';
import { autoBindLogChannels } from '../moderation/logs.js';
import { startActiveKeysLoop } from '../auth/keys.js';
import { autoSetup } from '../verify/index.js';
import { startVerifyWorker } from '../verify/worker.js';
import { startStickyMessages } from '../sticky/index.js';
import { trackInterval } from '../utils/intervals.js';
import { publishClaimPanel } from '../claims/index.js';
import { leaveForeignServers } from '../utils/servers.js';

export async function registerCommands(client) {
    const rest = new REST({ version: '10' }).setToken(TOKEN);
    try {
        await rest.put(
            Routes.applicationGuildCommands(client.user.id, GUILD_ID),
            { body: slashCommands.map((c) => c.toJSON()) }
        );
        console.log('[+] Slash commands registered.');
    } catch (err) {
        console.error('[!] Command registration failed:', err.message);
    }
}

export function bindReady(client) {
    // clientReady re-emits after a full reconnect (invalid session), so this
    // must not be `once`. One-shot interval starters run only on the first
    // READY; everything idempotent (command registration, ticket recovery,
    // panel visibility) re-runs on every session.
    let booted = false;

    client.on(Events.GuildCreate, () => leaveForeignServers(client));

    client.on(Events.ClientReady, async () => {
        const first = !booted;
        booted = true;

        if (first) {
            console.log(`[${BRAND_NAME}] Bot online as ${client.user.tag}`);
            console.log(`[+] Listening for @product/@version patterns in <#${LISTEN_CHANNEL_IDS.join('>, <#')}>`);
            console.log(`[+] Posting embeds to <#${USE_TEST_CHANNEL ? TEST_CHANNEL_ID : UPDATES_CHANNEL_ID}>`);
        } else {
            console.log('[+] Gateway re-session established — re-running idempotent boot steps');
        }

        // Only the main server: these bind log and ticket channels by name, and a
        // backup server used for restores must not take over those bindings.
        const main = client.guilds.cache.get(GUILD_ID);
        for (const guild of main ? [main] : client.guilds.cache.values()) {
            await autoBindLogChannels(guild).catch((err) => console.error('[!] Log auto-bind error:', err.message));
            await autoBindTicketInfrastructure(guild).catch((err) => console.error('[!] Ticket auto-bind error:', err.message));
            await cacheGuildInvites(guild).catch((err) => console.error('[!] Invite cache:', err.message));
            await refreshServerStats(guild).catch((err) => console.error('[!] Stats refresh:', err.message));
        }

        await leaveForeignServers(client);
        await registerCommands(client);
        setBotPresence(client);

        if (first) {
            startActiveKeysLoop(client);
            startPurchasePoller(client);
            startAutoClose(client);
            startGiveawayLoop(client);
            startStatsLoop(client);
            startStickyMessages(client);

            startVerifyWorker();
            // Repeats until the panel is up, so fixing the role order is enough.
            const setUp = () => autoSetup(client).catch((err) => console.error('[!] Verify setup:', err.message));
            setUp();
            trackInterval(setInterval(setUp, 5 * 60 * 1000));
        }

        await publishClaimPanel(client).catch((err) => console.error('[!] Claim panel:', err.message));
        await refreshOpenTicketControls(client).catch((err) => console.error('[!] Ticket refresh:', err.message));
        await refreshStatusBoard(client).catch((err) => console.error('[!] Status board refresh:', err.message));
    });
}
