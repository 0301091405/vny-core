/**
 * License management commands:
 *   /fortnite <duration>     — Generate a Fortnite license key (Owner only)
 *   /reset <license>         — Customer self-service HWID reset (24h cooldown)
 *
 * Extensible: new product commands follow the same pattern.
 */

import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    EmbedBuilder,
    PermissionFlagsBits,
    SlashCommandBuilder
} from 'discord.js';
import {
    BRAND_ICON,
    BRAND_NAME,
    CUSTOMER_ROLE_ID,
    EMBED_COLOR,
    HWID_RESET_COOLDOWN_MS,
    OWNER_ROLE_ID,
    RESET_CHANNEL_ID
} from '../config.js';
import { generateLicense, adminResetHwid, lookupLicense, isAuthConfigured } from '../auth/api.js';
import { formatDuration } from '../utils/time.js';

// ── Slash command definitions ──

export const licensingCommands = [
    new SlashCommandBuilder()
        .setName('fortnite')
        .setDescription('Generate a Fortnite license key')
        .addStringOption((o) =>
            o.setName('duration')
                .setDescription('License duration')
                .setRequired(true)
                .addChoices(
                    { name: '1 Day', value: 'day' },
                    { name: '1 Week', value: 'week' },
                    { name: '1 Month', value: 'month' },
                    { name: 'Lifetime', value: 'lifetime' }
                ))
        .addIntegerOption((o) =>
            o.setName('count')
                .setDescription('Number of keys to generate (1-10)')
                .setRequired(false)
                .setMinValue(1)
                .setMaxValue(10))
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    new SlashCommandBuilder()
        .setName('reset')
        .setDescription('Reset your license key HWID (24h cooldown)')
        .addStringOption((o) =>
            o.setName('license')
                .setDescription('Your license key (XXXX-XXXX-XXXX-XXXX)')
                .setRequired(true))
];

// ── Permission helpers ──

function hasOwnerRole(member) {
    if (!member) return false;
    if (!OWNER_ROLE_ID) return false;
    return member.roles?.cache?.has(OWNER_ROLE_ID);
}

function hasCustomerRole(member) {
    if (!member) return false;
    if (!CUSTOMER_ROLE_ID) return false;
    return member.roles?.cache?.has(CUSTOMER_ROLE_ID);
}

// Owner-level for reset cooldown exemption: the owner role, or any guild
// administrator. Guards against a stale OWNER_ROLE_ID in the host env.
function isOwnerMember(member) {
    if (!member) return false;
    if (hasOwnerRole(member)) return true;
    return Boolean(member.permissions?.has?.(PermissionFlagsBits.Administrator));
}

// ── Cooldown formatting ──
// The 24h cooldown is enforced from the auth server's own record
// (license.last_hwid_reset_at). The bot keeps NO local cooldown state —
// a wiped store, a stale mirror, or a redeploy can never trap a user.

function formatCooldownTime(ms) {
    const hours = Math.floor(ms / 3_600_000);
    const minutes = Math.floor((ms % 3_600_000) / 60_000);
    const seconds = Math.floor((ms % 60_000) / 1000);
    const parts = [];
    if (hours > 0) parts.push(`${hours}h`);
    if (minutes > 0) parts.push(`${minutes}m`);
    if (seconds > 0 && hours === 0) parts.push(`${seconds}s`);
    return parts.join(' ') || '0s';
}

// ── Command handlers ──

export async function handleLicensingSlash(interaction) {
    const { commandName } = interaction;

    if (commandName === 'fortnite') {
        return handleFortniteCommand(interaction);
    }
    if (commandName === 'reset') {
        return handleResetCommand(interaction);
    }
}

async function handleFortniteCommand(interaction) {
    // Owner role check
    if (!hasOwnerRole(interaction.member)) {
        return interaction.reply({
            content: 'You do not have permission to use this command.',
            ephemeral: true
        });
    }

    if (!isAuthConfigured()) {
        return interaction.reply({
            content: 'Auth server is not configured. Set `AUTH_SERVER_URL` and `AUTH_ADMIN_KEY` in your environment.',
            ephemeral: true
        });
    }

    const duration = interaction.options.getString('duration');
    const count = interaction.options.getInteger('count') || 1;

    await interaction.deferReply({ ephemeral: true });

    const result = await generateLicense('fortnite', duration, count);

    if (!result.ok) {
        return interaction.editReply({
            content: `Failed to generate license: ${result.error}`
        });
    }

    const durationLabels = {
        day: '1 Day',
        week: '1 Week',
        month: '1 Month',
        lifetime: 'Lifetime'
    };

    const keysFormatted = result.keys.map((k) => `\`${k}\``).join('\n');
    if (!keysFormatted) {
        return interaction.editReply({ content: 'Auth server returned success but no keys. Check the auth server logs.' });
    }

    const embed = new EmbedBuilder()
        .setTitle('License Key Generated')
        .setColor(0x2ECC71)
        .addFields(
            { name: 'Product', value: 'Fortnite', inline: true },
            { name: 'Duration', value: durationLabels[duration] || duration, inline: true },
            { name: 'Count', value: String(count), inline: true },
            { name: count > 1 ? 'Keys' : 'Key', value: keysFormatted }
        )
        .setFooter({ text: `${BRAND_NAME} • License System`, iconURL: BRAND_ICON })
        .setTimestamp();

    return interaction.editReply({ embeds: [embed] });
}

async function handleResetCommand(interaction) {
    // Channel lock — reset only works in the reset channel
    if (RESET_CHANNEL_ID && interaction.channelId !== RESET_CHANNEL_ID) {
        return interaction.reply({
            content: `This command can only be used in <#${RESET_CHANNEL_ID}>.`,
            ephemeral: true
        });
    }

    // Customer role check
    if (!hasCustomerRole(interaction.member) && !hasOwnerRole(interaction.member)) {
        return interaction.reply({
            content: 'You need the Customer role to use this command.',
            ephemeral: true
        });
    }

    if (!isAuthConfigured()) {
        return interaction.reply({
            content: 'Auth server is not configured.',
            ephemeral: true
        });
    }

    const licenseKey = interaction.options.getString('license').trim().toUpperCase();
    const isOwner = isOwnerMember(interaction.member);
    console.log(`[reset] user=${interaction.user.id} isOwner=${isOwner} roleMatch=${hasOwnerRole(interaction.member)} admin=${Boolean(interaction.member?.permissions?.has?.(PermissionFlagsBits.Administrator))} roles=[${[...(interaction.member?.roles?.cache?.keys() || [])].join(',')}]`);

    await interaction.deferReply({ ephemeral: true });

    // ── Verify the license exists ──
    const lookup = await lookupLicense(licenseKey);
    if (!lookup.ok) {
        // Distinguish "typo'd key" from a server-side problem — an outage
        // must never read as a customer mistake.
        const notFound = lookup.error === 'License key not found';
        return interaction.editReply({
            content: notFound
                ? 'License key not found. Make sure you entered it correctly.'
                : `Could not verify your license right now: ${lookup.error}. Try again shortly.`
        });
    }

    // ── Cooldown — single source of truth: the auth server's record ──
    // Owners and guild administrators are exempt entirely.
    const license = lookup.license;
    if (!isOwner && license.last_hwid_reset_at) {
        const serverElapsed = Date.now() - license.last_hwid_reset_at;
        if (serverElapsed < HWID_RESET_COOLDOWN_MS) {
            const serverRemaining = HWID_RESET_COOLDOWN_MS - serverElapsed;

            const embed = new EmbedBuilder()
                .setTitle('HWID Reset Cooldown')
                .setDescription(
                    `You must wait **${formatCooldownTime(serverRemaining)}** before resetting again.\n\n` +
                    `Next reset available: <t:${Math.ceil((Date.now() + serverRemaining) / 1000)}:R>`
                )
                .setColor(0xE74C3C)
                .setFooter({ text: `${BRAND_NAME} • License System`, iconURL: BRAND_ICON })
                .setTimestamp();

            return interaction.editReply({ embeds: [embed] });
        }
    }

    // ── Perform the reset via auth server ──
    // Owners/admins send force:true — the server exempts them from the 24h.
    const resetResult = await adminResetHwid(licenseKey, { force: isOwner });
    if (!resetResult.ok) {
        const msg = resetResult.error || 'Auth server rejected the reset';
        const cooldownMatch = msg.match(/available in (\d+)\s*hour/i);
        if (cooldownMatch) {
            const remainingMs = parseInt(cooldownMatch[1], 10) * 3_600_000;
            const embed = new EmbedBuilder()
                .setTitle('HWID Reset Cooldown')
                .setDescription(
                    `You must wait **${formatCooldownTime(remainingMs)}** before resetting again.\n\n` +
                    `Next reset available: <t:${Math.ceil((Date.now() + remainingMs) / 1000)}:R>`
                )
                .setColor(0xE74C3C)
                .setFooter({ text: `${BRAND_NAME} • License System`, iconURL: BRAND_ICON })
                .setTimestamp();
            return interaction.editReply({ embeds: [embed] });
        }
        return interaction.editReply({
            content: `HWID reset failed: ${msg}`
        });
    }

    const embed = new EmbedBuilder()
        .setTitle('HWID Reset Successful')
        .setDescription(
            `Your HWID has been reset for license \`${licenseKey}\`.\n\n` +
            `You can now log in with a new device.\n` +
            `Next reset available: <t:${Math.ceil((Date.now() + HWID_RESET_COOLDOWN_MS) / 1000)}:R>`
        )
        .setColor(0x2ECC71)
        .setFooter({ text: `${BRAND_NAME} • License System`, iconURL: BRAND_ICON })
        .setTimestamp();

    return interaction.editReply({ embeds: [embed] });
}
