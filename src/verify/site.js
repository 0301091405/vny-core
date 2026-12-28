import { createSite } from '../../web/lib/server.js';
import { BRAND_ICON, BRAND_NAME, DISCORD_CLIENT_ID, VERIFY_REDIRECT_URL, VERIFY_SITE_URL, VERIFY_SUPABASE_KEY, VERIFY_SUPABASE_URL } from '../config.js';
import { verifyReady } from './worker.js';

// Null until the secrets are set; the bot then only answers its health checks.
export const site = verifyReady
    ? createSite({
        ...process.env,
        VERIFY_SITE_URL,
        DISCORD_CLIENT_ID,
        BRAND_NAME,
        BRAND_ICON_URL: BRAND_ICON,
        VERIFY_REDIRECT_URL,
        SUPABASE_URL: VERIFY_SUPABASE_URL,
        SUPABASE_SERVICE_KEY: VERIFY_SUPABASE_KEY
    })
    : null;
