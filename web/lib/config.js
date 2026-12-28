const REQUIRED = [
    'DISCORD_BOT_TOKEN', 'DISCORD_GUILD_ID', 'DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET',
    'SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'VERIFY_SECRET', 'VERIFY_SITE_URL', 'AUTHORIZED_USERS'
];

export function readConfig(env) {
    const missing = REQUIRED.filter((name) => !env[name]);
    if (missing.length) throw new Error(`Missing environment variables: ${missing.join(', ')}`);
    return {
        guildId: env.DISCORD_GUILD_ID,
        clientId: env.DISCORD_CLIENT_ID,
        secret: env.VERIFY_SECRET,
        origin: new URL(env.VERIFY_SITE_URL).origin,
        redirectUrl: env.VERIFY_REDIRECT_URL || `${new URL(env.VERIFY_SITE_URL).origin}/callback`,
        admins: env.AUTHORIZED_USERS.split(',').map((id) => id.trim()).filter(Boolean),
        brand: env.BRAND_NAME || 'VNY TOOLS',
        icon: env.BRAND_ICON_URL || 'https://cdn.discordapp.com/emojis/1540936121918300330.png',
        website: env.BRAND_WEBSITE || 'https://vnytools.xyz',
        db: { url: env.SUPABASE_URL, serviceKey: env.SUPABASE_SERVICE_KEY },
        discord: {
            botToken: env.DISCORD_BOT_TOKEN,
            clientId: env.DISCORD_CLIENT_ID,
            clientSecret: env.DISCORD_CLIENT_SECRET,
            // Tests and local runs point this at a stand-in server.
            ...(env.DISCORD_API_BASE ? { api: env.DISCORD_API_BASE } : {})
        },
        authorizeUrl: env.DISCORD_AUTHORIZE_URL || 'https://discord.com/oauth2/authorize'
    };
}
