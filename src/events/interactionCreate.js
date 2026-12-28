import { Events } from 'discord.js';
import { GUILD_ID } from '../config.js';
import { handleGiveawayButton } from '../giveaways/index.js';
import { handleChatCommand, handleHelpSelect } from '../commands/index.js';
import { isSelfroleCustomId, handleSelfroleButton } from '../roles/index.js';
import { isSuggestCustomId, handleSuggestButton, handleSuggestModal } from '../suggestions/index.js';
import { isReportCustomId, handleReportButton, handleReportModal } from '../reports/index.js';
import { handleClaimButton, handleClaimModal } from '../claims/index.js';
import {
    handleTicketButton,
    handleTicketModal,
    handleTicketSelect,
    handleTicketUserSelect,
    isTicketCustomId
} from '../tickets/index.js';
import { handlePollButton, isPollCustomId } from '../utility/index.js';

export function bindInteractions(client) {
    client.on(Events.InteractionCreate, async (interaction) => {
        // Admin rights in another server must not count here. Buttons in direct messages have no server.
        if (GUILD_ID && interaction.guildId && interaction.guildId !== GUILD_ID) return;
        const started = Date.now();
        const what = interaction.commandName ? `/${interaction.commandName}` : interaction.customId || 'interaction';
        try {
            if (interaction.isChatInputCommand()) {
                await handleChatCommand(interaction);
                return;
            }

            const id = interaction.customId || '';

            // ── Modal submissions ──
            if (interaction.isModalSubmit()) {
                if (id.startsWith('report:')) {
                    await handleReportModal(interaction);
                    return;
                }
                if (id.startsWith('suggest:')) {
                    await handleSuggestModal(interaction);
                    return;
                }
                if (id.startsWith('claim:')) {
                    await handleClaimModal(interaction);
                    return;
                }
                if (isTicketCustomId(id)) {
                    await handleTicketModal(interaction);
                    return;
                }
                return;
            }

            // ── Select menus ──
            if (interaction.isStringSelectMenu()) {
                if (id.startsWith('help:')) {
                    await handleHelpSelect(interaction);
                    return;
                }
                if (isTicketCustomId(id)) {
                    await handleTicketSelect(interaction);
                    return;
                }
                return;
            }

            // ── Buttons ──
            if (interaction.isButton()) {
                if (id.startsWith('giveaway:')) {
                    await handleGiveawayButton(interaction);
                    return;
                }
                if (isPollCustomId(id)) {
                    await handlePollButton(interaction);
                    return;
                }
                if (isSuggestCustomId(id)) {
                    await handleSuggestButton(interaction);
                    return;
                }
                if (isReportCustomId(id)) {
                    await handleReportButton(interaction);
                    return;
                }
                if (isSelfroleCustomId(id)) {
                    await handleSelfroleButton(interaction);
                    return;
                }
                if (id.startsWith('claim:')) {
                    await handleClaimButton(interaction);
                    return;
                }
                if (isTicketCustomId(id)) {
                    await handleTicketButton(interaction);
                    return;
                }
                return;
            }

            // ── User select menus ──
            if (interaction.isUserSelectMenu()) {
                if (isTicketCustomId(id)) {
                    await handleTicketUserSelect(interaction);
                    return;
                }
            }
        } catch (err) {
            console.error(`[!] Interaction error in ${what}:`, err);
            try {
                // Only Discord's own wording. Other errors can name internal addresses, so they stay in the log.
                const message = err?.rawError?.message || 'Something went wrong. Try again in a moment.';
                const payload = { content: `Error: ${message}`, ephemeral: true };
                if (interaction.replied || interaction.deferred) await interaction.followUp(payload).catch(() => {});
                else await interaction.reply(payload).catch(() => {});
            } catch {
                // ignore
            }
        } finally {
            // Discord shows "did not respond" after 3 seconds. Say which one did it.
            const ms = Date.now() - started;
            if (!interaction.replied && !interaction.deferred) console.error(`[!] Interaction left unanswered: ${what} (${ms} ms)`);
            else if (ms > 2500) console.warn(`[!] Slow interaction: ${what} (${ms} ms)`);
        }
    });
}
