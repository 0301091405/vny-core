import { EmbedBuilder } from 'discord.js';
import {
    BRAND_ICON,
    BRAND_NAME,
    CUSTOMER_ROLE_ID,
    GUILD_ID,
    PURCHASE_LOG_CHANNEL_ID,
    PURCHASE_MAX_AGE_MS,
    PURCHASE_POLL_MS,
    SELLAUTH_API_KEY,
    SELLAUTH_SHOP_ID
} from '../config.js';
import { getStore, hasSeenInvoice, mutate } from '../store.js';
import { trackInterval } from '../utils/intervals.js';

export function startPurchasePoller(client) {
    if (!SELLAUTH_API_KEY) {
        console.log('[!] No SELLAUTH_API_KEY set — purchase notifications disabled');
        return;
    }
    pollPurchases(client);
    trackInterval(setInterval(() => pollPurchases(client), PURCHASE_POLL_MS));
    console.log(`[+] Purchase poller started (every ${PURCHASE_POLL_MS / 1000}s) → <#${PURCHASE_LOG_CHANNEL_ID}>`);
}

async function pollPurchases(client) {
    try {
        const res = await fetch(
            `https://api.sellauth.com/v1/shops/${SELLAUTH_SHOP_ID}/invoices?limit=10`,
            {
                headers: {
                    Authorization: `Bearer ${SELLAUTH_API_KEY}`,
                    'Content-Type': 'application/json'
                }
            }
        );
        if (!res.ok) {
            if (res.status === 401 || res.status === 403) {
                console.error(`[!] SellAuth API auth error (${res.status}) — check SELLAUTH_API_KEY`);
            } else if (res.status === 429) {
                console.warn(`[!] SellAuth API rate limited (429)`);
            } else {
                console.error(`[!] SellAuth API error: ${res.status}`);
            }
            return;
        }
        const body = await res.json();
        const invoices = body.data || (Array.isArray(body) ? body : []);
        const completed = invoices.filter((inv) => inv.status === 'completed');
        const isFirstRun = getStore().seenInvoices.length === 0;

        for (const inv of completed) {
            const invId = String(inv.id);
            if (hasSeenInvoice(invId)) continue;

            await mutate((data) => {
                if (!data.seenInvoices.includes(invId)) data.seenInvoices.push(invId);
                if (data.seenInvoices.length > 500) data.seenInvoices = data.seenInvoices.slice(-400);
            });

            // Always try to assign customer role, even on first run
            await assignCustomerRole(client, inv);

            // Age gate — a stale seeded store must never replay old purchases.
            // An unparseable date fails CLOSED: no announcement rather than a
            // possible replay.
            const completedMs = Date.parse(inv.completed_at || inv.created_at || '');
            const isStale = !Number.isFinite(completedMs)
                || (Date.now() - completedMs) > PURCHASE_MAX_AGE_MS;

            if (isFirstRun || isStale) continue;

            const items = inv.items || [];
            const item = items[0] || {};
            const productName = item.product?.name || inv.product || 'Product';
            const variantName = item.variant?.name || inv.variant || '';

            const embed = new EmbedBuilder()
                .setTitle('New Purchase')
                .setDescription(`**${productName}**${variantName ? ` — ${variantName}` : ''}`)
                .addFields(
                    { name: 'Price', value: `${inv.currency || 'USD'} ${inv.price}`, inline: true },
                    { name: 'Gateway', value: inv.gateway || 'Unknown', inline: true },
                    { name: 'Email', value: inv.email || 'Unknown', inline: false },
                    { name: 'Country', value: inv.country_code || 'Unknown', inline: true },
                    { name: 'Invoice', value: `#${inv.id}`, inline: true },
                    { name: 'Time', value: Number.isFinite(completedMs) ? `<t:${Math.floor(completedMs / 1000)}:R>` : 'Unknown', inline: true }
                )
                .setColor(0x2ECC71)
                .setFooter({ text: `${BRAND_NAME} • Purchase Log`, iconURL: BRAND_ICON })
                .setTimestamp();

            const channel = await client.channels.fetch(PURCHASE_LOG_CHANNEL_ID).catch(() => null);
            if (channel) {
                await channel.send({ embeds: [embed] });
                console.log(`[+] Purchase ${inv.id} posted to purchase-logs`);
            }
        }
    } catch (err) {
        console.error('[!] Purchase poller error:', err.message);
    }
}

function invoiceDiscordId(inv) {
    const raw = inv.discord_id
        || inv.discordId
        || inv.customer?.discord_id
        || inv.customer?.discord
        || inv.user?.discord_id
        || inv.custom_fields?.discord
        || '';
    const id = String(raw).replace(/\D/g, '');
    return id.length >= 16 ? id : null;
}

async function assignCustomerRole(client, inv) {
    const discordId = invoiceDiscordId(inv);
    if (!discordId || !CUSTOMER_ROLE_ID || !GUILD_ID) return;
    const guild = await client.guilds.fetch(GUILD_ID).catch(() => null);
    if (!guild) return;
    const member = await guild.members.fetch(discordId).catch(() => null);
    if (!member) return;
    await member.roles.add(CUSTOMER_ROLE_ID, `Purchase invoice #${inv.id}`).catch(() => {});
}
