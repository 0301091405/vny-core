// What admins can change from the dashboard. Only values that differ from the
// defaults are stored.
import { verifyUrl } from './discord.js';
import { HttpError } from './http.js';

export const DEFAULTS = {
    panel_text: [
        '🔒 **__Verification Required__**',
        'To stay connected with us, please verify with the button below.',
        '',
        '🌐 **__Visit our website__**',
        '**https://vnytools.xyz/**',
        '',
        'The verification process does not collect any sensitive information such as your password, IP address, or personal data. It’s simply a precaution to ensure we can reconnect with you in case of a server termination.',
        '',
        'Thank you for being part of the community!'
    ].join('\n'),
    panel_button: 'Verify',
    panel_footer: 'VNY | Administration Team',
    panel_color: '#65c2fd',
    panel_image: '',
    panel_logo: true,
    redirect_url: '',
    dm_text: '',
    require_avatar: false,
    join_missing: true,
    log_refused: false,
    tell_member: true
};

// What the bot writes to a member whose verification did not go through.
const CONTACT = 'If you think this is a mistake, contact the server staff.';
export const REASONS = {
    refused_blocked: `This account cannot verify. ${CONTACT}`,
    refused_banned: `This account cannot verify. ${CONTACT}`,
    refused_new_account: 'Your Discord account is too new to verify. Try again in a few days, or contact the server staff.',
    refused_no_avatar: 'Add a profile picture on Discord first, then press Verify again.',
    paused: 'Verification is paused right now. Please try again later.',
    error: 'Something went wrong while verifying you. Wait a minute, then press Verify again.'
};

const TEXTS = {
    panel_text: ['Message text', 3500], panel_button: ['Button text', 40], panel_footer: ['Footer', 200], dm_text: ['Direct message', 1500]
};
const LINKS = { panel_image: 'Banner image', redirect_url: 'Page after verifying' };
const LABELS = {
    ...Object.fromEntries(Object.entries(TEXTS).map(([key, [label]]) => [key, label])), ...LINKS,
    panel_color: 'Color', panel_logo: 'Logo', require_avatar: 'Profile picture rule', join_missing: 'Adding people', log_refused: 'Refusal log', tell_member: 'Telling members the reason'
};

const need = (condition, message) => { if (!condition) throw new HttpError(400, message); };
const tidy = (value) => String(value ?? '').replaceAll('\r\n', '\n').trim();

export const readCustom = (stored) => ({ ...DEFAULTS, ...stored });

export function cleanCustom(input) {
    const values = {};
    for (const [key, [label, max]] of Object.entries(TEXTS)) {
        values[key] = tidy(input[key] ?? DEFAULTS[key]);
        need(values[key].length <= max, `${label} can have up to ${max} characters`);
    }
    // Discord does not accept a message without these two.
    values.panel_text ||= DEFAULTS.panel_text;
    values.panel_button ||= DEFAULTS.panel_button;
    for (const [key, label] of Object.entries(LINKS)) {
        const value = tidy(input[key]);
        need(!value || (value.length <= 500 && URL.canParse(value) && new URL(value).protocol === 'https:'), `${label} has to be a link that starts with https://`);
        values[key] = value && new URL(value).href;
    }
    values.panel_color = tidy(input.panel_color ?? DEFAULTS.panel_color).toLowerCase();
    need(/^#[0-9a-f]{6}$/.test(values.panel_color), 'Color has to look like #65c2fd');
    for (const key of ['panel_logo', 'require_avatar', 'join_missing', 'log_refused', 'tell_member']) values[key] = Boolean(input[key] ?? DEFAULTS[key]);

    return Object.fromEntries(Object.entries(values).filter(([key, value]) => value !== DEFAULTS[key]));
}

export const changedLabels = (before, after) => Object.keys(LABELS)
    .filter((key) => JSON.stringify(readCustom(before)[key]) !== JSON.stringify(readCustom(after)[key]))
    .map((key) => LABELS[key]);

// The message in the verification channel. The bot and the dashboard both send
// it, so it is built in one place.
export function panelMessage({ clientId, redirectUrl, icon }, stored) {
    const custom = readCustom(stored);
    const embed = { color: Number.parseInt(custom.panel_color.slice(1), 16), description: custom.panel_text };
    if (custom.panel_logo) embed.thumbnail = { url: icon };
    if (custom.panel_image) embed.image = { url: custom.panel_image };
    if (custom.panel_footer) embed.footer = { text: custom.panel_footer, icon_url: icon };
    return {
        embeds: [embed],
        components: [{ type: 1, components: [{ type: 2, style: 5, label: custom.panel_button, url: verifyUrl({ clientId, redirectUrl }) }] }]
    };
}
