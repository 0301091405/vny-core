/**
 * Customer role claiming via SellHub order IDs.
 *
 * Flow: a claim panel lives in the claims channel with a "Claim Role" button.
 * The button opens a modal, the user pastes the order ID from their SellHub
 * confirmation email, the bot validates the order against the SellHub API
 * (must be completed) and assigns the Customer role. Each order ID can only
 * ever be claimed once — used orders are kept in the database (ledger.js).
 */

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    ActionRowBuilder,
    AttachmentBuilder,
    ButtonBuilder,
    ButtonStyle,
    EmbedBuilder,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle
} from 'discord.js';
import { createDb } from '../../web/lib/db.js';
import { createLimiter } from '../../web/lib/limit.js';
import {
    BRAND_ICON,
    BRAND_NAME,
    CLAIM_CHANNEL_ID,
    CUSTOMER_ROLE_ID,
    EMBED_COLOR,
    SELLHUB_API_KEY,
    VERIFY_SUPABASE_KEY,
    VERIFY_SUPABASE_URL
} from '../config.js';
import { createLedger } from './ledger.js';

const ledger = VERIFY_SUPABASE_URL && VERIFY_SUPABASE_KEY
    ? createLedger(createDb({ url: VERIFY_SUPABASE_URL, serviceKey: VERIFY_SUPABASE_KEY }))
    : null;
const mayTry = createLimiter(5, 10 * 60_000);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// SellHub store API. Live-verified contract: GET
// https://dash.sellhub.cx/api/sellhub/invoices/{id} with the raw API key in
// the Authorization header. Unknown IDs answer 200 with an empty data object;
// real orders come back populated.
const SELLHUB_DASH_API = 'https://dash.sellhub.cx/api/sellhub/invoices/';

const CLAIM_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LOGO_FILE = join(CLAIM_ROOT, 'vny-logo-transparent.png');
const LOGO_ATTACHMENT_NAME = 'vny-logo.png';

export function isClaimCustomId(id) {
    return typeof id === 'string' && id.startsWith('claim:');
}

function buildClaimEmbed(attachmentName) {
    const embed = new EmbedBuilder()
        .setTitle('Claim Your Customer Role')
        .setDescription(
            'Bought something from the **VNY Tools** store? Claim the **Customer** role to unlock support tickets, HWID resets and customer-only channels.\n\n'
            + '**How it works**\n'
            + '1. Hit **Claim Role** below\n'
            + '2. Paste the order ID from your confirmation email\n'
            + '3. Your **Customer** role lands on your account instantly\n\n'
            + '**Your order ID looks like this**\n'
            + '`xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`\n\n'
            + '> Each order ID works **once**. Trouble claiming? Open a ticket instead.'
        )
        .setColor(EMBED_COLOR)
        .setFooter({ text: `${BRAND_NAME} • Customer Verification`, iconURL: BRAND_ICON })
        .setTimestamp();
    if (attachmentName) embed.setThumbnail(attachmentName);
    return embed;
}

export function buildClaimPayload() {
    let logo;
    try {
        logo = new AttachmentBuilder(readFileSync(LOGO_FILE), { name: LOGO_ATTACHMENT_NAME });
    } catch {
        logo = null;
    }

    const payload = {
        embeds: [buildClaimEmbed(logo ? `attachment://${LOGO_ATTACHMENT_NAME}` : null)],
        components: [
            new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId('claim:open')
                    .setLabel('Claim Role')
                    .setStyle(ButtonStyle.Success)
            )
        ]
    };
    if (logo) payload.files = [logo];
    return payload;
}

/**
 * Publishes the claim panel to the claims channel. Adoption-first: if a panel
 * this bot posted is still in the channel, it is left alone, so redeploys
 * never stack duplicate claim panels.
 */
export async function publishClaimPanel(client) {
    if (!CLAIM_CHANNEL_ID) return;
    const channel = await client.channels.fetch(CLAIM_CHANNEL_ID).catch((e) => {
        console.warn(`[claims] fetch #${CLAIM_CHANNEL_ID} failed: ${e.message}`);
        return null;
    });
    if (!channel || !channel.isTextBased()) return;

    const recent = await channel.messages.fetch({ limit: 50 }).catch(() => null);
    if (recent) {
        const existing = [...recent.values()].find((m) => m.author.id === client.user.id
            && m.components?.some((row) => row.components?.some(
                (c) => c.customId === 'claim:open' || c.data?.custom_id === 'claim:open'
            )));
        if (existing) {
            // Keep the live claim panel current with the latest design. An
            // edit that references attachment:// must resend the file.
            const desired = buildClaimPayload();
            const stale = JSON.stringify(existing.embeds[0]?.data || {}) !== JSON.stringify(desired.embeds[0]?.data);
            if (stale) {
                await existing.edit({
                    embeds: desired.embeds,
                    components: desired.components,
                    files: desired.files,
                    attachments: []
                }).then(() => console.log(`[+] Claim panel in #${channel.name} updated to the current design`))
                  .catch((e) => console.warn(`[!] Claim panel design update failed: ${e.message}`));
            }
            console.log(`[+] Claim panel already present in #${channel.name} — adopted`);
            return;
        }
    }

    await channel.send(buildClaimPayload())
        .then(() => console.log(`[+] Claim panel posted in #${channel.name}`))
        .catch((err) => console.error('[!] Claim panel publish failed:', err.message));
}

export async function handleClaimButton(interaction) {
    const modal = new ModalBuilder()
        .setCustomId('claim:submit')
        .setTitle('Claim Your Customer Role');

    const orderInput = new TextInputBuilder()
        .setCustomId('claim:orderid')
        .setLabel('Order ID from your confirmation email')
        .setPlaceholder('xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(64);

    modal.addComponents(new ActionRowBuilder().addComponents(orderInput));
    return interaction.showModal(modal);
}

async function fetchSellHubOrder(orderId) {
    try {
        const res = await fetch(SELLHUB_DASH_API + encodeURIComponent(orderId), {
            headers: {
                Authorization: SELLHUB_API_KEY,
                Accept: 'application/json'
            },
            signal: AbortSignal.timeout(10_000)
        });

        if (res.status === 401 || res.status === 403) {
            return { ok: false, error: 'Claim service rejected its credentials, try again shortly' };
        }
        if (!res.ok) {
            return { ok: false, error: `Claim service returned HTTP ${res.status}` };
        }

        const payload = await res.json().catch(() => null);
        const order = payload?.data;
        if (!order || typeof order !== 'object' || Object.keys(order).length === 0) {
            return { ok: false, error: 'Order not found' };
        }
        return { ok: true, order };
    } catch (err) {
        return { ok: false, error: err.message };
    }
}

function orderIsCompleted(order) {
    const status = String(order?.status || order?.state || '').toLowerCase();
    // A refunded order can still be marked as paid.
    if (/refund|disput|charge_?back|cancel|void|fail|expire/.test(status)) return false;
    if (order?.paid === true) return true;
    return ['completed', 'paid', 'fulfilled', 'settled'].includes(status);
}

export async function handleClaimModal(interaction) {
    const orderId = interaction.fields.getTextInputValue('claim:orderid').trim();

    if (!UUID_RE.test(orderId)) {
        return interaction.reply({
            content: `That does not look like an order ID. Copy the full ID from your confirmation email and try again.`,
            ephemeral: true
        });
    }

    if (!SELLHUB_API_KEY || !ledger) {
        console.error('[!] Claims need SELLHUB_API_KEY and the verification database');
        return interaction.reply({ content: 'Claiming is not available right now. Open a ticket and staff will help.', ephemeral: true });
    }
    if (!mayTry(interaction.user.id)) {
        return interaction.reply({ content: 'Too many tries. Wait ten minutes, or open a ticket.', ephemeral: true });
    }

    await interaction.deferReply({ ephemeral: true });

    const lookup = await fetchSellHubOrder(orderId);
    if (!lookup.ok) {
        return interaction.editReply({
            content: `Could not verify that order: ${lookup.error}. Double-check the ID from your confirmation email, or open a ticket if it keeps failing.`
        });
    }
    if (!orderIsCompleted(lookup.order)) {
        console.log(`[claims] order ${orderId} not completed: fields=${JSON.stringify(Object.keys(lookup.order))} status=${JSON.stringify(lookup.order?.status ?? lookup.order?.state ?? null)}`);
        return interaction.editReply({
            content: 'That order is not completed, or it was refunded. Claim the role once your payment is confirmed.'
        });
    }

    // Taken before the role is given, so an order shared with others works for
    // one account only, even when they all send it at the same moment.
    const reserved = await ledger.reserve(orderId.toLowerCase(), interaction.user.id).catch((err) => {
        console.error('[!] Order claim check failed:', err.message);
        return null;
    });
    if (reserved === null) return interaction.editReply({ content: 'Could not check that order right now. Try again in a few minutes.' });
    if (!reserved) return interaction.editReply({ content: 'This order ID has already been claimed. Each order works once.' });

    let roleGranted = false;
    if (CUSTOMER_ROLE_ID && interaction.member) {
        await interaction.member.roles.add(CUSTOMER_ROLE_ID, `Claimed order ${orderId}`)
            .then(() => { roleGranted = true; })
            .catch((err) => console.error('[!] Customer role grant failed:', err.message));
    }

    if (!roleGranted) {
        await ledger.release(orderId.toLowerCase(), interaction.user.id)
            .catch((err) => console.error('[!] Order claim release failed:', err.message));
    }

    const embed = new EmbedBuilder()
        .setTitle('Customer Role Claimed')
        .setDescription(
            roleGranted
                ? `Order verified and the **Customer** role is yours.\nWelcome to the inner circle.`
                : `Order verified, but I could not hand out the role (missing permissions). Open a ticket and staff will sort it.`
        )
        .setColor(0x2ECC71)
        .setFooter({ text: `${BRAND_NAME} • Customer Verification`, iconURL: BRAND_ICON })
        .setTimestamp();

    return interaction.editReply({ embeds: [embed] });
}
