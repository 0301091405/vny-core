import {
    ChannelType,
    EmbedBuilder,
    PermissionFlagsBits,
    SlashCommandBuilder
} from 'discord.js';
import { panelMessage } from '../../web/lib/custom.js';
import { isDangerousRole, logEvent } from '../../web/lib/members.js';
import { BRAND_ICON, DISCORD_CLIENT_ID, GUILD_ID, VERIFY_CHANNEL_ID, VERIFY_REDIRECT_URL, VERIFY_ROLE_ID, VERIFY_SITE_URL } from '../config.js';
import { canRunAdminSetup } from '../utils/auth.js';
import { ctx, loadSettings, saveSettings, verifyReady } from './worker.js';

export const verifyCommands = [
    new SlashCommandBuilder()
        .setName('verify')
        .setDescription('Member verification')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addSubcommand((s) => s
            .setName('setup')
            .setDescription('Choose the member role and post the verification panel')
            .addRoleOption((o) => o.setName('role').setDescription('Role given after verifying').setRequired(true))
            .addChannelOption((o) => o.setName('channel').setDescription('Panel channel (default: here)').addChannelTypes(ChannelType.GuildText).setRequired(false))
            .addChannelOption((o) => o.setName('log_channel').setDescription('Where each verification is logged').addChannelTypes(ChannelType.GuildText).setRequired(false))
            .addIntegerOption((o) => o.setName('min_account_age').setDescription('Minimum Discord account age in days').setMinValue(0).setMaxValue(365).setRequired(false)))
        .addSubcommand((s) => s
            .setName('panel')
            .setDescription('Post the verification panel again')
            .addChannelOption((o) => o.setName('channel').setDescription('Panel channel (default: here)').addChannelTypes(ChannelType.GuildText).setRequired(false)))
        .addSubcommand((s) => s
            .setName('status')
            .setDescription('Counts and a check of roles, permissions and channels'))
        .addSubcommand((s) => s
            .setName('lookup')
            .setDescription('Check whether someone is verified')
            .addUserOption((o) => o.setName('user').setDescription('User').setRequired(true)))
];

export const buildPanel = (custom) =>
    panelMessage({ clientId: DISCORD_CLIENT_ID, redirectUrl: VERIFY_REDIRECT_URL, icon: BRAND_ICON }, custom);

async function publishPanel(channel, actorId) {
    const before = await loadSettings();
    const message = await channel.send(buildPanel(before.custom));
    await saveSettings({ panel_channel_id: channel.id, panel_message_id: message.id });
    await logEvent(ctx.db, { type: 'panel_published', actor_id: actorId, detail: `#${channel.name}` });
    // Only one live panel: the previous one goes once the new one is up.
    if (before.panel_message_id) {
        const old = await channel.guild.channels.fetch(before.panel_channel_id).catch(() => null);
        await old?.messages.delete(before.panel_message_id).catch(() => {});
    }
    return message;
}

function roleProblem(guild, role) {
    const me = guild.members.me;
    if (role.managed || role.id === guild.id) return 'That role cannot be assigned.';
    if (isDangerousRole({ permissions: role.permissions.bitfield })) return 'That role has staff permissions. Everyone who verifies would get them.';
    if (!me.permissions.has(PermissionFlagsBits.ManageRoles)) return 'I need the Manage Roles permission.';
    if (role.position >= me.roles.highest.position) return 'Move my role above that role first.';
    return null;
}

function checkSetup(guild, settings) {
    const problems = [];
    const role = guild.roles.cache.get(settings.role_id);
    const me = guild.members.me;
    const everyone = guild.roles.everyone;
    if (!settings.enabled) problems.push('Verification is paused in the dashboard.');
    if (!role) problems.push('No member role is set. Run `/verify setup`.');
    else if (roleProblem(guild, role)) problems.push(roleProblem(guild, role));
    if (!me.permissions.has(PermissionFlagsBits.CreateInstantInvite)) {
        problems.push('I need the Create Invite permission to add people who are not in the server.');
    }
    const panel = guild.channels.cache.get(settings.panel_channel_id);
    if (!panel) problems.push('The panel is not posted. Run `/verify panel`.');
    else if (!panel.permissionsFor(everyone).has(PermissionFlagsBits.ViewChannel)) {
        problems.push(`New members cannot see ${panel}. Allow View Channel for @everyone there.`);
    }
    if (role) {
        const open = guild.channels.cache.filter((c) => c.isTextBased() && !c.isThread() && c.id !== panel?.id
            && c.permissionsFor(everyone).has(PermissionFlagsBits.ViewChannel));
        if (open.size) {
            const names = [...open.values()].slice(0, 15).map(String).join(' ');
            problems.push(`${open.size} channels are visible without verifying: ${names}${open.size > 15 ? ' and more' : ''}`);
        }
    }
    return problems;
}

// Discord refuses the login when the return address is not listed in the
// Developer Portal, so a panel posted before that would lead nowhere.
async function linkWorks(client) {
    const app = await client.rest.get('/applications/@me');
    if (app.redirect_uris?.includes(VERIFY_REDIRECT_URL)) return true;
    console.warn(`[!] Verification panel is waiting: add ${VERIFY_REDIRECT_URL} under OAuth2, Redirects in the Developer Portal`);
    return false;
}

// Brings the posted panel up to date after a text or address change.
async function refreshPanel(client, guild, settings) {
    const channel = guild.channels.cache.get(settings.panel_channel_id);
    const message = await channel?.messages.fetch(settings.panel_message_id).catch(() => null);
    if (!message) return;
    const panel = buildPanel(settings.custom);
    const look = (embed, button) => JSON.stringify([
        embed?.description, embed?.color, embed?.footer?.text, embed?.image?.url, Boolean(embed?.thumbnail), button?.label, button?.url
    ]);
    const buttons = message.components[0]?.components || [];
    const same = buttons.length === 1
        && look(message.embeds[0]?.data, buttons[0]) === look(panel.embeds[0], panel.components[0].components[0]);
    if (same || !(await linkWorks(client))) return;
    await message.edit(panel);
    console.log(`[+] Verification panel updated, Discord returns to ${VERIFY_REDIRECT_URL}`);
}

// First start: use the default role and channel, so nobody has to run a setup
// command. The panel waits until the role can really be given.
export async function autoSetup(client) {
    if (!verifyReady) return;
    const guild = client.guilds.cache.get(GUILD_ID);
    let settings = await loadSettings();
    if (!guild || !settings) return;
    if (!settings.role_id && guild.roles.cache.has(VERIFY_ROLE_ID)) settings = await saveSettings({ role_id: VERIFY_ROLE_ID });
    if (settings.panel_message_id) return refreshPanel(client, guild, settings);
    const role = guild.roles.cache.get(settings.role_id);
    const channel = guild.channels.cache.get(VERIFY_CHANNEL_ID);
    if (!role || !channel) return;
    const problem = roleProblem(guild, role);
    if (problem) {
        console.warn(`[!] Verification panel not posted: ${problem}`);
        return;
    }
    if (!(await linkWorks(client))) return;
    await publishPanel(channel, client.user.id);
    console.log(`[+] Verification panel posted in #${channel.name}`);
}

const time = (value, style = 'R') => `<t:${Math.floor(new Date(value).getTime() / 1000)}:${style}>`;

export async function handleVerifySlash(interaction) {
    if (!canRunAdminSetup(interaction.member)) {
        return interaction.reply({ content: 'Not authorized.', ephemeral: true });
    }
    if (!verifyReady) {
        return interaction.reply({
            content: 'Verification is not configured. Set `VERIFY_SECRET` and `DISCORD_CLIENT_SECRET` for the bot.',
            ephemeral: true
        });
    }
    if (interaction.guildId !== GUILD_ID) {
        return interaction.reply({ content: 'Verification runs only in the main server.', ephemeral: true });
    }
    await interaction.deferReply({ ephemeral: true });
    const sub = interaction.options.getSubcommand();
    const channel = interaction.options.getChannel('channel') || interaction.channel;

    if (sub === 'setup') {
        const role = interaction.options.getRole('role');
        const problem = roleProblem(interaction.guild, role);
        if (problem) return interaction.editReply(problem);
        const log = interaction.options.getChannel('log_channel');
        const age = interaction.options.getInteger('min_account_age');
        await saveSettings({
            enabled: true,
            role_id: role.id,
            ...(log ? { log_channel_id: log.id } : {}),
            ...(age !== null ? { min_account_age_days: age } : {})
        });
        await publishPanel(channel, interaction.user.id);
        const problems = checkSetup(interaction.guild, await loadSettings());
        return interaction.editReply({
            content: [`Panel posted in ${channel}. Verified members get ${role}.`, ...problems.map((p) => `• ${p}`)].join('\n').slice(0, 2000),
            allowedMentions: { parse: [] }
        });
    }

    if (sub === 'panel') {
        const message = await publishPanel(channel, interaction.user.id);
        return interaction.editReply(`Panel posted: ${message.url}`);
    }

    if (sub === 'status') {
        const [settings, stats] = await Promise.all([loadSettings(), ctx.db.rpc('verify_stats', { p_days: 1 })]);
        const problems = checkSetup(interaction.guild, settings);
        const embed = new EmbedBuilder()
            .setColor(problems.length ? 0xE67E22 : 0x2ECC71)
            .setTitle('Verification status')
            .setDescription((problems.map((p) => `• ${p}`).join('\n') || 'Everything is set up correctly.').slice(0, 4000))
            .addFields(
                { name: 'Verified', value: String(stats.total), inline: true },
                { name: 'In server', value: String(stats.in_guild), inline: true },
                { name: 'Last 7 days', value: String(stats.last7), inline: true },
                { name: 'Restorable', value: String(stats.restorable), inline: true },
                { name: 'Permission withdrawn', value: String(stats.revoked), inline: true },
                { name: 'Dashboard', value: `${VERIFY_SITE_URL}/admin`, inline: true }
            );
        return interaction.editReply({ embeds: [embed] });
    }

    const user = interaction.options.getUser('user');
    const [row, block] = await Promise.all([
        ctx.db.one('verify_members', { user_id: `eq.${user.id}`, select: 'status,role_state,verified_at,last_verified_at' }),
        ctx.db.one('verify_blocks', { user_id: `eq.${user.id}`, select: 'reason' })
    ]);
    const lines = [row ? `${user} verified ${time(row.verified_at)}.` : `${user} is not verified.`];
    if (row?.status === 'revoked') lines.push('They removed the app, so they cannot be added back until they verify again.');
    if (row && row.role_state !== 'granted') lines.push(`Member role: ${row.role_state}.`);
    if (block) lines.push(`Blocked${block.reason ? `: ${block.reason}` : '.'}`);
    return interaction.editReply({ content: lines.join('\n'), allowedMentions: { parse: [] } });
}
