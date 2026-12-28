import { EmbedBuilder } from 'discord.js';
import {
    BRAND_ICON,
    BRAND_NAME,
    CUSTOMER_ROLE_ID,
    EMBED_COLOR,
    PURCHASE_CHANNEL_ID,
    SUPPORT_CHANNEL_ID
} from '../config.js';

const ESC = '\u001b';
const GREEN_PLUS = `${ESC}[1;32m[+]${ESC}[0m`;

export const STATUS_LABELS = {
    undetected: 'Undetected',
    updating: 'Updating',
    detected: 'Detected',
    maintenance: 'Maintenance'
};

export const STATUS_COLORS = {
    undetected: 0x2ECC71,
    updating: 0xF1C40F,
    detected: 0xE74C3C,
    maintenance: 0x9B59B6
};

export function brandEmbed(title, description) {
    return new EmbedBuilder()
        .setTitle(title)
        .setDescription(description)
        .setColor(EMBED_COLOR)
        .setThumbnail(BRAND_ICON)
        .setFooter({ text: `${BRAND_NAME} • vnytools.xyz`, iconURL: BRAND_ICON })
        .setTimestamp();
}

export function parseUpdateMessage(content) {
    const rawLines = content.split('\n');

    let product = null;
    let version = null;
    for (const raw of rawLines) {
        const t = raw.trim();
        if (t.toLowerCase().startsWith('@product ')) product = t.substring(9).trim();
        if (t.toLowerCase().startsWith('@version ')) version = t.substring(9).trim();
    }
    if (!product || !version) return null;

    let titleIdx = -1;
    for (let i = 0; i < rawLines.length; i++) {
        const t = rawLines[i].trim();
        if (!t || t.startsWith('@')) continue;
        if (t.toUpperCase().includes('UPDATE')) {
            titleIdx = i;
            break;
        }
    }
    const title = titleIdx >= 0
        ? rawLines[titleIdx].trim()
        : `${product.toUpperCase()} ${version} UPDATE`;

    const isHeader = (t) =>
        /^(update\s+notes|changes)/i.test(t) ||
        /^(a\s+)?note$/i.test(t);

    let firstSectionIdx = -1;
    for (let i = titleIdx + 1; i < rawLines.length; i++) {
        if (isHeader(rawLines[i].trim())) {
            firstSectionIdx = i;
            break;
        }
    }

    let description = '';
    if (firstSectionIdx === -1) {
        description = rawLines.slice(titleIdx + 1).join('\n').trim();
    } else {
        description = rawLines.slice(titleIdx + 1, firstSectionIdx).join('\n').trim();
    }

    const notes = [];
    const extraNotes = [];
    let section = 'none';
    for (let i = (firstSectionIdx === -1 ? rawLines.length : firstSectionIdx); i < rawLines.length; i++) {
        const t = rawLines[i].trim();
        if (!t) continue;
        if (/^(update\s+notes|changes)/i.test(t)) {
            section = 'notes';
            continue;
        }
        if (/^(a\s+)?note$/i.test(t)) {
            section = 'extra';
            continue;
        }
        if (t.startsWith('+')) {
            const text = t.substring(1).trim();
            if (section === 'extra') extraNotes.push(text);
            else if (section === 'notes') notes.push(text);
        }
    }

    if (notes.length === 0) return null;
    return { product, version, title, description, notes, extraNotes };
}

export function buildUpdateEmbed(parsed) {
    const productTitle = parsed.product.toUpperCase();
    const version = parsed.version;
    const parts = [];

    if (parsed.status && STATUS_LABELS[parsed.status]) {
        parts.push(`**Status:** ${STATUS_LABELS[parsed.status]}`);
    }

    parts.push(`**Dear esteemed customers and proud <@&${CUSTOMER_ROLE_ID}>**`);

    if (parsed.description) {
        parts.push(parsed.description);
    }

    if (parsed.notes.length) {
        parts.push(`**VIEW v${version} UPDATED CHANGES BELOW:**`);
        parts.push('```ansi\n' + parsed.notes.map((n) => `${GREEN_PLUS} ${n}`).join('\n') + '```');
    }

    if (parsed.extraNotes && parsed.extraNotes.length) {
        parts.push(`**Note**\n> ${parsed.extraNotes.join('\n> ')}`);
    }

    parts.push(`**Website**\n> https://vnytools.xyz`);
    parts.push(`**Purchase & Support**\n> <#${SUPPORT_CHANNEL_ID}> <#${PURCHASE_CHANNEL_ID}>`);

    return new EmbedBuilder()
        .setTitle(`${productTitle} | UPDATE ${version}`)
        .setDescription(parts.join('\n\n'))
        .setColor(EMBED_COLOR)
        .setThumbnail(BRAND_ICON)
        .setFooter({ text: `${BRAND_NAME} - vnytools.xyz`, iconURL: BRAND_ICON })
        .setTimestamp();
}

export function buildAnnounceEmbed(title, message, colorHex) {
    let color = EMBED_COLOR;
    if (colorHex) {
        const parsed = parseInt(colorHex.replace(/^#/, ''), 16);
        color = Number.isFinite(parsed) ? parsed : EMBED_COLOR;
    }
    return new EmbedBuilder()
        .setTitle(title)
        .setDescription(message)
        .setColor(color)
        .setThumbnail(BRAND_ICON)
        .setFooter({ text: `${BRAND_NAME} • Announcements`, iconURL: BRAND_ICON })
        .setTimestamp();
}

export function buildStatusEmbed(product, status) {
    if (!STATUS_LABELS[status]) return null;
    return new EmbedBuilder()
        .setTitle(`${product} — Status Update`)
        .setDescription(`**Status:** ${STATUS_LABELS[status]}`)
        .setColor(STATUS_COLORS[status])
        .setThumbnail(BRAND_ICON)
        .setFooter({ text: `${BRAND_NAME} • Status`, iconURL: BRAND_ICON })
        .setTimestamp();
}

export function errorEmbed(text) {
    return new EmbedBuilder()
        .setDescription(text)
        .setColor(0xE74C3C);
}

export function successEmbed(text) {
    return new EmbedBuilder()
        .setDescription(text)
        .setColor(0x2ECC71);
}
