import 'dotenv/config';

const DEFAULT_UPDATES = '979525960464498778';

function env(name, fallback = '') {
    const value = process.env[name];
    return value === undefined || value === '' ? fallback : value;
}

function envInt(name, fallback) {
    const raw = process.env[name];
    const parsed = parseInt(raw, 10);
    return Number.isFinite(parsed) ? parsed : fallback;
}

function envBool(name, fallback = false) {
    const raw = process.env[name];
    if (raw === undefined || raw === '') return fallback;
    return ['1', 'true', 'yes', 'on'].includes(raw.toLowerCase());
}

export const TOKEN = env('DISCORD_BOT_TOKEN');
export const GUILD_ID = env('DISCORD_GUILD_ID');

export const UPDATES_CHANNEL_ID = env('DISCORD_UPDATES_CHANNEL_ID', DEFAULT_UPDATES);
export const ANNOUNCEMENTS_CHANNEL_ID = env('DISCORD_ANNOUNCEMENTS_CHANNEL_ID', UPDATES_CHANNEL_ID);
export const CUSTOMER_ROLE_ID = env('DISCORD_CUSTOMER_ROLE_ID', '1016026213384454284');

export const BRAND_NAME = env('BRAND_NAME', 'VNY TOOLS');
export const BRAND_ICON = env('BRAND_ICON_URL', 'https://cdn.discordapp.com/emojis/1540936121918300330.png');
export const EMBED_COLOR = (() => {
    const raw = env('BRAND_COLOR', '3362dd').replace(/^#/, '').replace(/^0x/i, '');
    const parsed = parseInt(raw, 16);
    return Number.isFinite(parsed) ? parsed : 0x3362DD;
})();
export const PORT = envInt('PORT', 3000);

export const TEST_CHANNEL_ID = env('DISCORD_TEST_CHANNEL_ID', '1355652751706685450');
export const USE_TEST_CHANNEL = envBool('USE_TEST_CHANNEL', false);

export const LISTEN_CHANNEL_IDS = env('DISCORD_LISTEN_CHANNEL_IDS', `1527092169620455606,${UPDATES_CHANNEL_ID}`)
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);

export const SUPPORT_CHANNEL_ID = env('DISCORD_SUPPORT_CHANNEL_ID', '1352993588325384237');
export const PURCHASE_CHANNEL_ID = env('DISCORD_PURCHASE_CHANNEL_ID', '1464295249072488460');

export const SELLAUTH_API_KEY = env('SELLAUTH_API_KEY');
export const SELLAUTH_SHOP_ID = env('SELLAUTH_SHOP_ID', '103206');
export const PURCHASE_LOG_CHANNEL_ID = env('PURCHASE_LOG_CHANNEL_ID', '1297692801106182237');
export const PURCHASE_POLL_MS = envInt('PURCHASE_POLL_MS', 30000);
// Never announce invoices older than this, no matter what the store says.
// Protects against stale seenInvoices being seeded on a fresh deploy.
export const PURCHASE_MAX_AGE_MS = envInt('PURCHASE_MAX_AGE_MS', 24 * 60 * 60 * 1000);

// SellHub (order claims)
export const SELLHUB_API_KEY = env('SELLHUB_API_KEY');
export const SELLHUB_STORE_URL = env('SELLHUB_STORE_URL', 'https://vnytools.sellhub.cx').replace(/\/$/, '');
export const CLAIM_CHANNEL_ID = env('CLAIM_CHANNEL_ID', '1558970312383537312');

export const SUPABASE_URL = env('SUPABASE_URL').replace(/\/$/, '');
export const SUPABASE_SERVICE_KEY = env('SUPABASE_SERVICE_KEY');

// Member verification. The bot serves the site itself, so on Render the address
// is already known. Set VERIFY_SITE_URL only when using a custom domain.
export const VERIFY_SITE_URL = env('VERIFY_SITE_URL', env('RENDER_EXTERNAL_URL')).replace(/\/$/, '');
// The address Discord shows in its permission window. Another site of yours can
// stand here if it forwards the visitor, with the query, to VERIFY_SITE_URL/callback.
export const VERIFY_REDIRECT_URL = env('VERIFY_REDIRECT_URL', `${VERIFY_SITE_URL}/callback`);
export const VERIFY_SECRET = env('VERIFY_SECRET');
// Members live in their own Supabase project. Without one, the bot's is used.
export const VERIFY_SUPABASE_URL = env('VERIFY_SUPABASE_URL', SUPABASE_URL).replace(/\/$/, '');
export const VERIFY_SUPABASE_KEY = env('VERIFY_SUPABASE_KEY', SUPABASE_SERVICE_KEY);
// The first part of a bot token is the application id.
export const DISCORD_CLIENT_ID = env('DISCORD_CLIENT_ID', Buffer.from(TOKEN.split('.')[0], 'base64').toString());
export const DISCORD_CLIENT_SECRET = env('DISCORD_CLIENT_SECRET');
export const VERIFY_ROLE_ID = env('VERIFY_ROLE_ID', '1016026212126162964');
export const VERIFY_CHANNEL_ID = env('VERIFY_CHANNEL_ID', '1354841834102329604');

export const AUTHORIZED_USERS = env('AUTHORIZED_USERS')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);

export const TICKET_STAFF_ROLE_ID = env('TICKET_STAFF_ROLE_ID', '1016026211023077476');

// Channel the panel is published to. The store value wins, but this env
// fallback survives a wiped store — which is the normal state on a fresh
// Render container with no persistent disk mounted. 1464295249072488460 is
// the member-readable 『📨』ticket channel; 1352997856168120360 (the old
// store value) has @everyone + Member DENY ViewChannel, so a panel published
// there is invisible to every customer.
export const TICKET_PANEL_CHANNEL_ID = env('TICKET_PANEL_CHANNEL_ID', '1464295249072488460');

export const TICKET_CATEGORY_SUPPORT_ID = env('TICKET_CATEGORY_SUPPORT_ID', '1542647094941065337');
export const TICKET_CATEGORY_PURCHASE_ID = env('TICKET_CATEGORY_PURCHASE_ID', '1542647095952023554');
export const TICKET_CATEGORY_HWID_ID = env('TICKET_CATEGORY_HWID_ID', '1542647097508102196');
export const TICKET_CATEGORY_MEDIA_ID = env('TICKET_CATEGORY_MEDIA_ID', '1542647099102076931');

export const DEFAULT_TICKET_CATEGORIES = {
    support: TICKET_CATEGORY_SUPPORT_ID,
    purchase: TICKET_CATEGORY_PURCHASE_ID,
    hwid: TICKET_CATEGORY_HWID_ID,
    media: TICKET_CATEGORY_MEDIA_ID
};

export const JOIN_LOG_CHANNEL_ID = env('JOIN_LOG_CHANNEL_ID', '1355598015532110036');
export const WELCOME_CHANNEL_ID = env('WELCOME_CHANNEL_ID', JOIN_LOG_CHANNEL_ID);
export const LEAVE_LOG_CHANNEL_ID = env('LEAVE_LOG_CHANNEL_ID', '1355651683719319702');
export const MESSAGE_LOG_CHANNEL_ID = env('MESSAGE_LOG_CHANNEL_ID', '1355652751706685450');
export const MOD_LOG_CHANNEL_ID = env('MOD_LOG_CHANNEL_ID', '1542647103610945588');
export const TICKET_LOG_CHANNEL_ID = env('TICKET_LOG_CHANNEL_ID', '1542647102570504212');
export const TRANSCRIPT_LOG_CHANNEL_ID = env('TRANSCRIPT_LOG_CHANNEL_ID', '1542647100989374576');

export const AUTO_CLOSE_MS = envInt('TICKET_AUTO_CLOSE_MS', 24 * 60 * 60 * 1000);
export const AUTO_CLOSE_GRACE_MS = envInt('TICKET_AUTO_CLOSE_GRACE_MS', 6 * 60 * 60 * 1000);
export const TICKET_OPEN_LIMIT = envInt('TICKET_OPEN_LIMIT', 1);

export const RAID_WINDOW_MS = envInt('RAID_WINDOW_MS', 10_000);
export const RAID_JOIN_THRESHOLD = envInt('RAID_JOIN_THRESHOLD', 5);
export const RAID_MODE_MS = envInt('RAID_MODE_MS', 5 * 60 * 1000);
export const RAID_TIMEOUT_MS = envInt('RAID_TIMEOUT_MS', 10 * 60 * 1000);

export const SPAM_WINDOW_MS = envInt('SPAM_WINDOW_MS', 5000);
export const SPAM_MESSAGE_THRESHOLD = envInt('SPAM_MESSAGE_THRESHOLD', 5);
export const SPAM_REPEAT_THRESHOLD = envInt('SPAM_REPEAT_THRESHOLD', 3);
export const MENTION_FLOOD_THRESHOLD = envInt('MENTION_FLOOD_THRESHOLD', 5);
export const SPAM_TIMEOUT_MS = envInt('SPAM_TIMEOUT_MS', 5 * 60 * 1000);

// ── Sayro Auth Server ──
export const AUTH_SERVER_URL = env('AUTH_SERVER_URL', 'https://sayro-auth.vercel.app').replace(/\/$/, '');
export const AUTH_ADMIN_KEY = env('AUTH_ADMIN_KEY');

// ── Role IDs ──
export const OWNER_ROLE_ID = env('OWNER_ROLE_ID', '1358880669651960118');

// ── Report, Suggestion & Reset channels ──
export const REPORT_CHANNEL_ID = env('REPORT_CHANNEL_ID', '1558529361307762808');
export const SUGGEST_CHANNEL_ID = env('SUGGEST_CHANNEL_ID', '1558529435106279475');
export const RESET_CHANNEL_ID = env('RESET_CHANNEL_ID', '1558529484947324978');

// ── HWID Reset ──
export const HWID_RESET_COOLDOWN_MS = envInt('HWID_RESET_COOLDOWN_MS', 24 * 60 * 60 * 1000);

// ── Reports ──
export const REPORT_COOLDOWN_MS = envInt('REPORT_COOLDOWN_MS', 24 * 60 * 60 * 1000);

export function getTargetChannelId(override) {
    if (override) return override;
    if (USE_TEST_CHANNEL) return TEST_CHANNEL_ID;
    return UPDATES_CHANNEL_ID;
}
