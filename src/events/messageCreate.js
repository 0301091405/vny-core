import { Events } from 'discord.js';
import { LISTEN_CHANNEL_IDS, getTargetChannelId } from '../config.js';
import { handleAutomod } from '../moderation/automod.js';
import { getTicket } from '../store.js';
import { handleTicketMessage, touchTicketActivity } from '../tickets/index.js';
import { isStaffMember } from '../utils/auth.js';
import { buildUpdateEmbed, parseUpdateMessage } from '../utils/embeds.js';
import { cacheMessage } from './messageLogs.js';

export function bindMessages(client) {
    client.on(Events.MessageCreate, async (message) => {
        try {
            cacheMessage(message);
            if (message.author.bot) return;

            if (getTicket(message.channelId)) {
                const handled = await handleTicketMessage(message);
                if (handled) return;
                await touchTicketActivity(message);
            } else if (message.guild) {
                const stopped = await handleAutomod(message);
                if (stopped) return;
            }

            if (!LISTEN_CHANNEL_IDS.includes(message.channelId)) return;
            if (!isStaffMember(message.member)) return;
            if (!message.content.includes('@product') || !message.content.includes('@version')) return;

            const parsed = parseUpdateMessage(message.content);
            if (!parsed) {
                console.log('[!] Failed to parse update message, skipping');
                return;
            }

            console.log(`[+] Parsed update: ${parsed.product} v${parsed.version} (${parsed.notes.length} notes)`);
            const embed = buildUpdateEmbed(parsed);
            const targetId = getTargetChannelId();
            const channel = await client.channels.fetch(targetId);
            if (!channel) {
                console.error('[!] Target channel not found');
                return;
            }
            await channel.send({ embeds: [embed] });
            console.log(`[+] Embed posted to <#${targetId}>`);
        } catch (err) {
            console.error('[!] Message handler error:', err.message);
        }
    });
}
