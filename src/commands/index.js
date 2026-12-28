import {
    ActionRowBuilder,
    ChannelType,
    EmbedBuilder,
    PermissionFlagsBits,
    SlashCommandBuilder,
    StringSelectMenuBuilder
} from 'discord.js';
import {
    ANNOUNCEMENTS_CHANNEL_ID,
    BRAND_ICON,
    BRAND_NAME,
    EMBED_COLOR,
    getTargetChannelId
} from '../config.js';
import { handleModerationCommand } from '../moderation/index.js';
import { handleGiveawaySlash } from '../giveaways/index.js';
import { handleInvitesSlash } from '../invites/index.js';
import { handleStatsSlash } from '../stats/index.js';
import { handleTicketSlash } from '../tickets/index.js';
import { handleWelcomeSlash, welcomeCommands } from '../welcome/index.js';
import { handleSelfroleSlash, selfroleCommands } from '../roles/index.js';
import { handleSuggestSlash, suggestionCommands } from '../suggestions/index.js';
import { handleStatusBoardSlash, productCommands, refreshStatusBoard, upsertProductStatus } from '../products/index.js';
import { handleVerifySlash, verifyCommands } from '../verify/index.js';
import { handleUtilitySlash, utilityCommands } from '../utility/index.js';
import { handleLicensingSlash, licensingCommands } from '../licensing/index.js';
import { handleReportSlash, reportCommands } from '../reports/index.js';
import { canRunAdminSetup, isAuthorized, isStaffMember, isSuperAdmin, isTicketStaff } from '../utils/auth.js';
import { buildAnnounceEmbed, buildStatusEmbed, buildUpdateEmbed } from '../utils/embeds.js';

const STATUS_CHOICES = [
    { name: 'Undetected', value: 'undetected' },
    { name: 'Updating', value: 'updating' },
    { name: 'Detected', value: 'detected' },
    { name: 'Maintenance', value: 'maintenance' }
];

export function buildHelpPayload(category = 'overview', member = null) {
    const footer = { text: `${BRAND_NAME} • Command Reference`, iconURL: BRAND_ICON };
    const embed = new EmbedBuilder().setColor(EMBED_COLOR).setFooter(footer).setTimestamp();

    if (category === 'tickets') {
        embed
            .setTitle(`${BRAND_NAME} — Ticket System & Chat Shortcuts`)
            .setDescription('Ticket management, intake forms, and staff channel shortcuts.')
            .addFields(
                {
                    name: 'Chat Shortcuts (Ticket Channels)',
                    value: [
                        '`$delete [reason]` / `$close` — Closes ticket, saves HTML transcript, deletes channel in 5s.',
                        '`$add <@user | id>` — Adds a user to the ticket channel. (Staff)',
                        '`$remove <@user | id>` — Removes a user from the ticket channel. (Staff)',
                        '`$rename <name>` — Renames the ticket channel. (Staff)',
                        '`$priority <low | normal | high>` — Updates ticket category priority. (Staff)',
                        '`$note <text>` — Adds an internal staff note. Only the staff copy of the transcript shows it. (Staff)'
                    ].join('\n')
                },
                {
                    name: 'Ticket Slash Commands',
                    value: [
                        '`/ticket close [reason]` — Closes the active ticket channel. (Staff)',
                        '`/ticket list` — Lists active tickets and priorities. (Staff)',
                        '`/ticket info` — Displays ticket details, intake form, and staff notes. (Staff)',
                        '`/ticket note <text>` — Adds an internal note to the active ticket. (Staff)',
                        '`/ticket priority <level>` — Updates channel priority (high, normal, low). (Staff)',
                        '`/ticket move <category>` — Moves ticket to another department. (Staff)',
                        '`/ticket add / remove <user>` — Manages member access to the ticket. (Staff)',
                        '`/ticket stats` — Displays ticket volume and rating averages. (Staff)',
                        '`/ticket blacklist / unblacklist <user>` — Blocks or restores ticket access. (Staff)'
                    ].join('\n')
                },
                {
                    name: 'Ticket Setup & Designer (Admin)',
                    value: [
                        '`/ticket setup [staff_role] [channel]` — Provisions categories and binds designers.',
                        '`/ticket embed` — Launches the panel designer in the channel.',
                        '`/ticket greeting` — Configures the greeting template for new tickets.',
                        '`/ticket panel [channel]` — Posts the saved ticket panel to a channel.'
                    ].join('\n')
                }
            );
    } else if (category === 'moderation') {
        embed
            .setTitle(`${BRAND_NAME} — Moderation & Automod`)
            .setDescription('Sanction commands, channel controls, and background protection.')
            .addFields(
                {
                    name: 'Enforcement Commands',
                    value: [
                        '`/warn <user> [reason]` — Issues a formal warning logged to cases. (Staff)',
                        '`/timeout <user> <duration> [reason]` — Applies a temporary timeout (e.g. 10m, 1h, 1d; max 28d). (Staff)',
                        '`/kick <user> [reason]` — Kicks a member from the server. (Admin / Kick)',
                        '`/ban <user> [reason] [days]` — Bans a member and optionally purges message history. (Admin / Ban)',
                        '`/unban <user> [reason]` — Revokes a server ban. (Admin / Ban)',
                        '`/warnings [user]` — Retrieves case history for a user. (Staff)'
                    ].join('\n')
                },
                {
                    name: 'Channel & Server Controls',
                    value: [
                        '`/purge <amount>` — Bulk deletes 1–100 messages in the channel. (Staff)',
                        '`/lock [reason]` & `/unlock` — Locks or restores channel send permissions. (Staff)',
                        '`/slowmode <seconds> [reason]` — Sets per-user message cooldown (0–21600s). (Staff)',
                        '`/nickname <user> [nick]` — Updates or clears a member nickname. (Staff)',
                        '`/role add / remove <user> <role> [reason]` — Assigns or strips a server role. (Admin)',
                        '`/mod setup` — Binds existing log channels (join, leave, message, mod, ticket). (Admin)'
                    ].join('\n')
                },
                {
                    name: 'Automod Rules',
                    value: 'Background filters monitor invite links, message flooding, caps abuse, mention spam, and join raids.'
                }
            );
    } else if (category === 'management') {
        embed
            .setTitle(`${BRAND_NAME} — Management & Product Feeds`)
            .setDescription('Product status feeds, announcements, and server configurations.')
            .addFields(
                {
                    name: 'Product & Announcement Feeds',
                    value: [
                        '`/update <product> <version> <notes> [status] [channel]` — Posts a formatted update embed (`|` separates bullet points). (Authorized)',
                        '`/announce <title> <message> [color] [channel]` — Broadcasts a general server announcement. (Authorized)',
                        '`/status <product> <status>` — Sets product status (Undetected, Updating, Detected, Maintenance) and refreshes live boards. (Authorized)',
                        '`/statusboard publish` — Posts a persistent, auto-refreshing status board. (Admin)'
                    ].join('\n')
                },
                {
                    name: 'Server Setup',
                    value: [
                        '`/welcome setup <channel> [message]` / `disable` — Sets the public welcome channel and template. (Admin)',
                        '`/autorole set <role>` / `clear` — Configures the default role given to new joins. (Admin)',
                        '`/verify setup <role> [channel]` / `panel` / `status` / `lookup` — Member verification and its panel. (Admin)',
                        '`/selfrole add <role> [label]` / `remove` / `publish` — Constructs button-based role assignment panels. (Admin)',
                        '`/suggest setup <channel>` — Sets the channel for member suggestions. (Admin)'
                    ].join('\n')
                }
            );
    } else if (category === 'utility') {
        embed
            .setTitle(`${BRAND_NAME} — Utility, Invites & Tools`)
            .setDescription('Invite tracking, member tools, giveaways, and operational utilities.')
            .addFields(
                {
                    name: 'Metrics & Invites',
                    value: [
                        '`/invites user [user]` — Inspects joins, leaves, fake accounts, and net invites. (Everyone)',
                        '`/invites leaderboard` — Displays top server inviters. (Everyone)',
                        '`/stats setup [members] [humans] [bots]` — Converts voice or text channels into live counters. (Admin)'
                    ].join('\n')
                },
                {
                    name: 'Giveaways',
                    value: [
                        '`/giveaway start <prize> <duration> [winners] [required_role] [channel]` — Launches an automated giveaway. (Staff)',
                        '`/giveaway end <message_id>` — Ends a giveaway immediately and rolls winners. (Staff)',
                        '`/giveaway reroll <message_id>` — Rerolls winners for an ended giveaway. (Staff)',
                        '`/giveaway list` — Lists active giveaways. (Everyone)'
                    ].join('\n')
                },
                {
                    name: 'Community & Server Tools',
                    value: [
                        '`/suggest send` — Opens a suggestion form with reasoning. (Everyone)',
                        '`/report send` — Opens a report form for bugs, issues, or bans. (Everyone)',
                        '`/poll <question> <options>` — Deploys a button poll (`|` separates options). (Staff)',
                        '`/snipe` — Shows the last deleted message in the channel. (Staff)',
                        '`/userinfo [user]` & `/avatar [user]` — Displays account details and avatar. (Everyone)',
                        '`/serverinfo` — Displays server statistics and booster count. (Everyone)',
                        '`/ping` — Displays bot API and WebSocket latency. (Everyone)'
                    ].join('\n')
                },
                {
                    name: 'License Management',
                    value: [
                        '`/fortnite <duration> [count]` — Generate Fortnite license keys. (Owner)',
                        '`/reset <license>` — Reset HWID for your license key (24h cooldown). (Customer)'
                    ].join('\n')
                }
            );
    } else if (category === 'all') {
        embed
            .setTitle(`${BRAND_NAME} — Full Command Reference`)
            .setDescription('Complete command index across all modules.')
            .addFields(
                {
                    name: 'Tickets & Shortcuts',
                    value: '`$delete [reason]`, `$close [reason]`, `$add <@user | id>`, `$remove <@user | id>`, `$rename <name>`, `$priority <level>`, `$note <text>`\n`/ticket setup`, `/ticket embed`, `/ticket greeting`, `/ticket panel`, `/ticket close`, `/ticket list`, `/ticket info`, `/ticket note`, `/ticket priority`, `/ticket move`, `/ticket add`, `/ticket remove`, `/ticket stats`, `/ticket blacklist`'
                },
                {
                    name: 'Moderation',
                    value: '`/warn`, `/timeout`, `/kick`, `/ban`, `/unban`, `/warnings`, `/purge`, `/lock`, `/unlock`, `/slowmode`, `/nickname`, `/role add/remove`, `/mod setup`'
                },
                {
                    name: 'Management & Products',
                    value: '`/update`, `/announce`, `/status`, `/statusboard publish`, `/welcome setup`, `/autorole set`, `/verify setup/panel/status/lookup`, `/selfrole add/publish`, `/suggest setup`'
                },
                {
                    name: 'Utility & Tools',
                    value: '`/invites user/leaderboard`, `/stats setup`, `/giveaway start/end/reroll/list`, `/poll`, `/snipe`, `/suggest send`, `/report send`, `/userinfo`, `/serverinfo`, `/avatar`, `/ping`'
                },
                {
                    name: 'Licensing',
                    value: '`/fortnite <duration> [count]`, `/reset <license>`'
                }
            );
    } else {
        const isAuth = member ? isSuperAdmin(member) : false;
        const isAdmin = member ? canRunAdminSetup(member) : false;
        const isTick = member ? isTicketStaff(member) : false;
        const isStaff = member ? isStaffMember(member) : false;

        const roleText = isAuth
            ? 'Owner / Authorized'
            : isAdmin
            ? 'Administrator'
            : isTick
            ? 'Ticket Staff'
            : isStaff
            ? 'Moderator'
            : 'Standard Member';

        embed
            .setTitle(`${BRAND_NAME} — Documentation & Command Directory`)
            .setDescription([
                'Select a category from the dropdown below to view command details, parameters, and permission requirements.',
                '',
                `• Access Level: **${roleText}**`,
                '• Ticket Shortcuts: In active ticket channels, `$delete`, `$close`, `$add`, `$remove`, `$rename`, `$priority`, and `$note` are available.',
                '• Permission Model: Restricted commands enforce role and ID authorization on both client and server.'
            ].join('\n'))
            .addFields(
                { name: 'Tickets & Shortcuts', value: 'Ticket creation, custom panel designer, intake forms, and chat shortcuts.', inline: true },
                { name: 'Moderation & Automod', value: 'Sanction cases, timeouts, channel lockdowns, and automated raid/spam mitigation.', inline: true },
                { name: 'Management & Products', value: 'Live product status board, customer release notes, and server configuration.', inline: true },
                { name: 'Utility & Community', value: 'Giveaways, member counters, invite analytics, polls, and user lookup.', inline: true }
            );
    }

    const selectRow = new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId('help:category')
            .setPlaceholder('Select a category...')
            .addOptions([
                { label: 'Overview', value: 'overview', description: 'System overview and your current access level', default: category === 'overview' },
                { label: 'Tickets & Shortcuts', value: 'tickets', description: 'Ticket commands, forms, and chat shortcuts', default: category === 'tickets' },
                { label: 'Moderation & Automod', value: 'moderation', description: 'Sanctions, channel controls, and automod', default: category === 'moderation' },
                { label: 'Management & Products', value: 'management', description: 'Updates, announcements, and product status', default: category === 'management' },
                { label: 'Utility & Tools', value: 'utility', description: 'Giveaways, invites, polls, and server tools', default: category === 'utility' },
                { label: 'All Commands', value: 'all', description: 'Complete reference manual across all modules', default: category === 'all' }
            ])
    );

    return { embeds: [embed], components: [selectRow] };
}

export async function handleHelpSelect(interaction) {
    const category = interaction.values[0] || 'overview';
    const payload = buildHelpPayload(category, interaction.member);
    return interaction.update(payload).catch(() => {});
}

export const slashCommands = [
    new SlashCommandBuilder()
        .setName('update')
        .setDescription('Post a product update announcement')
        .addStringOption((opt) => opt.setName('product').setDescription('Product name (e.g. Fortnite, Valorant Internal)').setRequired(true))
        .addStringOption((opt) => opt.setName('version').setDescription('Version number (e.g. 1.1, 2.4)').setRequired(true))
        .addStringOption((opt) => opt.setName('notes').setDescription('Update notes (use | to separate bullet points)').setRequired(true))
        .addStringOption((opt) => opt.setName('status').setDescription('Status badge').setRequired(false).addChoices(...STATUS_CHOICES))
        .addChannelOption((opt) => opt.setName('channel').setDescription('Channel to post in (defaults to updates)').setRequired(false))
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),

    new SlashCommandBuilder()
        .setName('announce')
        .setDescription('Post a general announcement')
        .addStringOption((opt) => opt.setName('title').setDescription('Announcement title').setRequired(true))
        .addStringOption((opt) => opt.setName('message').setDescription('Announcement body text').setRequired(true))
        .addStringOption((opt) => opt.setName('color').setDescription('Embed color hex (e.g. #FF0000)').setRequired(false))
        .addChannelOption((opt) => opt.setName('channel').setDescription('Channel to post in (defaults to announcements)').setRequired(false))
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),

    new SlashCommandBuilder()
        .setName('status')
        .setDescription('Update product status')
        .addStringOption((opt) => opt.setName('product').setDescription('Product name').setRequired(true))
        .addStringOption((opt) => opt.setName('status').setDescription('New status').setRequired(true).addChoices(...STATUS_CHOICES))
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),

    new SlashCommandBuilder()
        .setName('help')
        .setDescription('Show all bot commands'),

    new SlashCommandBuilder()
        .setName('ping')
        .setDescription('Check bot latency'),

    new SlashCommandBuilder()
        .setName('ticket')
        .setDescription('Ticket system')
        .addSubcommand((s) => s
            .setName('setup')
            .setDescription('Create ticket categories, log channels, and post the panel')
            .addRoleOption((o) => o.setName('staff_role').setDescription('Staff role that can see tickets').setRequired(false))
            .addChannelOption((o) => o.setName('panel_channel').setDescription('Where Publish will post the panel').addChannelTypes(ChannelType.GuildText).setRequired(false)))
        .addSubcommand((s) => s
            .setName('embed')
            .setDescription('Open the ticket panel designer in this channel (preview + publish)'))
        .addSubcommand((s) => s
            .setName('greeting')
            .setDescription('Open the inner ticket message designer (edit, preview, save template)'))
        .addSubcommand((s) => s
            .setName('panel')
            .setDescription('Re-post the ticket panel')
            .addChannelOption((o) => o.setName('channel').setDescription('Channel').addChannelTypes(ChannelType.GuildText).setRequired(false)))
        .addSubcommand((s) => s
            .setName('add')
            .setDescription('Add a user to this ticket')
            .addUserOption((o) => o.setName('user').setDescription('User to add').setRequired(true)))
        .addSubcommand((s) => s
            .setName('remove')
            .setDescription('Remove a user from this ticket')
            .addUserOption((o) => o.setName('user').setDescription('User to remove').setRequired(true)))
        .addSubcommand((s) => s
            .setName('rename')
            .setDescription('Rename this ticket channel')
            .addStringOption((o) => o.setName('name').setDescription('New channel name').setRequired(true)))
        .addSubcommand((s) => s
            .setName('move')
            .setDescription('Move this ticket to another category')
            .addStringOption((o) => o.setName('category').setDescription('Destination').setRequired(true)
                .addChoices(
                    { name: 'Support', value: 'support' },
                    { name: 'Purchase', value: 'purchase' },
                    { name: 'HWID reset', value: 'hwid' },
                    { name: 'Media', value: 'media' }
                )))
        .addSubcommand((s) => s
            .setName('priority')
            .setDescription('Staff only: move ticket in category (users cannot see priority)')
            .addStringOption((o) => o.setName('level').setDescription('Priority').setRequired(true)
                .addChoices(
                    { name: 'Low', value: 'low' },
                    { name: 'Normal', value: 'normal' },
                    { name: 'High', value: 'high' }
                )))
        .addSubcommand((s) => s
            .setName('close')
            .setDescription('Close this ticket')
            .addStringOption((o) => o.setName('reason').setDescription('Close reason').setRequired(false)))
        .addSubcommand((s) => s
            .setName('blacklist')
            .setDescription('Block a user from opening tickets')
            .addUserOption((o) => o.setName('user').setDescription('User').setRequired(true)))
        .addSubcommand((s) => s
            .setName('unblacklist')
            .setDescription('Allow a user to open tickets again')
            .addUserOption((o) => o.setName('user').setDescription('User').setRequired(true)))
        .addSubcommand((s) => s
            .setName('stats')
            .setDescription('Ticket statistics'))
        .addSubcommand((s) => s
            .setName('list')
            .setDescription('List open tickets (staff)'))
        .addSubcommand((s) => s
            .setName('info')
            .setDescription('Staff view of this ticket (priority + notes)'))
        .addSubcommand((s) => s
            .setName('note')
            .setDescription('Add a staff-only note to this ticket')
            .addStringOption((o) => o.setName('text').setDescription('Note').setRequired(true))),

    new SlashCommandBuilder()
        .setName('warn')
        .setDescription('Warn a member')
        .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
        .addStringOption((o) => o.setName('reason').setDescription('Reason').setRequired(false))
        .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers),

    new SlashCommandBuilder()
        .setName('timeout')
        .setDescription('Timeout a member')
        .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
        .addStringOption((o) => o.setName('duration').setDescription('Duration (e.g. 10m, 1h, 1d)').setRequired(true))
        .addStringOption((o) => o.setName('reason').setDescription('Reason').setRequired(false))
        .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers),

    new SlashCommandBuilder()
        .setName('kick')
        .setDescription('Kick a member')
        .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
        .addStringOption((o) => o.setName('reason').setDescription('Reason').setRequired(false))
        .setDefaultMemberPermissions(PermissionFlagsBits.KickMembers),

    new SlashCommandBuilder()
        .setName('ban')
        .setDescription('Ban a member')
        .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
        .addStringOption((o) => o.setName('reason').setDescription('Reason').setRequired(false))
        .addIntegerOption((o) => o.setName('days').setDescription('Delete message history (0–7 days)').setRequired(false).setMinValue(0).setMaxValue(7))
        .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers),

    new SlashCommandBuilder()
        .setName('unban')
        .setDescription('Unban a user')
        .addUserOption((o) => o.setName('user').setDescription('User').setRequired(true))
        .addStringOption((o) => o.setName('reason').setDescription('Reason').setRequired(false))
        .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers),

    new SlashCommandBuilder()
        .setName('purge')
        .setDescription('Bulk delete messages in this channel')
        .addIntegerOption((o) => o.setName('amount').setDescription('1–100').setRequired(true).setMinValue(1).setMaxValue(100))
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),

    new SlashCommandBuilder()
        .setName('lock')
        .setDescription('Lock this channel')
        .addStringOption((o) => o.setName('reason').setDescription('Reason').setRequired(false))
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels),

    new SlashCommandBuilder()
        .setName('unlock')
        .setDescription('Unlock this channel')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels),

    new SlashCommandBuilder()
        .setName('slowmode')
        .setDescription('Set slowmode for this channel')
        .addIntegerOption((o) => o.setName('seconds').setDescription('0–21600').setRequired(true).setMinValue(0).setMaxValue(21600))
        .addStringOption((o) => o.setName('reason').setDescription('Reason').setRequired(false))
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels),

    new SlashCommandBuilder()
        .setName('mod')
        .setDescription('Moderation setup')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addSubcommand((s) => s
            .setName('setup')
            .setDescription('Bind existing log channels (does not create any)')
            .addChannelOption((o) => o.setName('join').setDescription('Join logs').addChannelTypes(ChannelType.GuildText).setRequired(false))
            .addChannelOption((o) => o.setName('leave').setDescription('Leave logs').addChannelTypes(ChannelType.GuildText).setRequired(false))
            .addChannelOption((o) => o.setName('message').setDescription('Message edit/delete logs').addChannelTypes(ChannelType.GuildText).setRequired(false))
            .addChannelOption((o) => o.setName('mod').setDescription('Moderation logs').addChannelTypes(ChannelType.GuildText).setRequired(false))
            .addChannelOption((o) => o.setName('ticket').setDescription('Ticket logs').addChannelTypes(ChannelType.GuildText).setRequired(false))),

    new SlashCommandBuilder()
        .setName('invites')
        .setDescription('Invite tracker')
        .addSubcommand((s) => s
            .setName('user')
            .setDescription('Show invite stats for a user')
            .addUserOption((o) => o.setName('user').setDescription('User').setRequired(false)))
        .addSubcommand((s) => s
            .setName('leaderboard')
            .setDescription('Top inviters')),

    new SlashCommandBuilder()
        .setName('stats')
        .setDescription('Server counter channels')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addSubcommand((s) => s
            .setName('setup')
            .setDescription('Bind existing channels as live counters (text or voice)')
            .addChannelOption((o) => o.setName('members').setDescription('Total members counter').addChannelTypes(ChannelType.GuildText, ChannelType.GuildVoice).setRequired(false))
            .addChannelOption((o) => o.setName('humans').setDescription('Humans counter').addChannelTypes(ChannelType.GuildText, ChannelType.GuildVoice).setRequired(false))
            .addChannelOption((o) => o.setName('bots').setDescription('Bots counter').addChannelTypes(ChannelType.GuildText, ChannelType.GuildVoice).setRequired(false))),

    new SlashCommandBuilder()
        .setName('giveaway')
        .setDescription('Giveaways')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .addSubcommand((s) => s
            .setName('start')
            .setDescription('Start a giveaway')
            .addStringOption((o) => o.setName('prize').setDescription('Prize').setRequired(true))
            .addStringOption((o) => o.setName('duration').setDescription('e.g. 10m, 1h, 1d').setRequired(true))
            .addIntegerOption((o) => o.setName('winners').setDescription('Winner count').setRequired(false).setMinValue(1).setMaxValue(20))
            .addRoleOption((o) => o.setName('required_role').setDescription('Role required to enter').setRequired(false))
            .addChannelOption((o) => o.setName('channel').setDescription('Channel').addChannelTypes(ChannelType.GuildText).setRequired(false)))
        .addSubcommand((s) => s
            .setName('end')
            .setDescription('End a giveaway now')
            .addStringOption((o) => o.setName('message_id').setDescription('Giveaway message ID').setRequired(true)))
        .addSubcommand((s) => s
            .setName('reroll')
            .setDescription('Reroll winners')
            .addStringOption((o) => o.setName('message_id').setDescription('Giveaway message ID').setRequired(true)))
        .addSubcommand((s) => s
            .setName('list')
            .setDescription('List active giveaways')),

    new SlashCommandBuilder()
        .setName('warnings')
        .setDescription('Show moderation cases for a user')
        .addUserOption((o) => o.setName('user').setDescription('User').setRequired(false))
        .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers),

    new SlashCommandBuilder()
        .setName('nickname')
        .setDescription('Set or reset a member nickname')
        .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
        .addStringOption((o) => o.setName('nick').setDescription('New nickname (empty = reset)').setRequired(false))
        .addStringOption((o) => o.setName('reason').setDescription('Reason').setRequired(false))
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageNicknames),

    new SlashCommandBuilder()
        .setName('role')
        .setDescription('Add or remove a role')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
        .addSubcommand((s) => s
            .setName('add')
            .setDescription('Give a role')
            .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
            .addRoleOption((o) => o.setName('role').setDescription('Role').setRequired(true))
            .addStringOption((o) => o.setName('reason').setDescription('Reason').setRequired(false)))
        .addSubcommand((s) => s
            .setName('remove')
            .setDescription('Take a role')
            .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
            .addRoleOption((o) => o.setName('role').setDescription('Role').setRequired(true))
            .addStringOption((o) => o.setName('reason').setDescription('Reason').setRequired(false))),

    ...utilityCommands,
    ...welcomeCommands,
    ...selfroleCommands,
    ...suggestionCommands,
    ...productCommands,
    ...licensingCommands,
    ...reportCommands,
    ...verifyCommands
];

const MOD_COMMANDS = new Set(['warn', 'timeout', 'kick', 'ban', 'unban', 'purge', 'lock', 'unlock', 'slowmode', 'mod', 'warnings', 'nickname', 'role']);

export async function handleChatCommand(interaction) {
    const { commandName, user, options } = interaction;

    if (commandName === 'ticket') return handleTicketSlash(interaction);
    if (commandName === 'invites') return handleInvitesSlash(interaction);
    if (commandName === 'stats') return handleStatsSlash(interaction);
    if (commandName === 'giveaway') return handleGiveawaySlash(interaction);
    if (commandName === 'welcome' || commandName === 'autorole') return handleWelcomeSlash(interaction);
    if (commandName === 'verify') return handleVerifySlash(interaction);
    if (commandName === 'selfrole') return handleSelfroleSlash(interaction);
    if (commandName === 'suggest') return handleSuggestSlash(interaction);
    if (commandName === 'statusboard') return handleStatusBoardSlash(interaction);
    if (commandName === 'report') return handleReportSlash(interaction);
    if (commandName === 'fortnite' || commandName === 'reset') return handleLicensingSlash(interaction);
    if (['userinfo', 'serverinfo', 'avatar', 'snipe', 'poll'].includes(commandName)) {
        return handleUtilitySlash(interaction);
    }
    if (MOD_COMMANDS.has(commandName)) return handleModerationCommand(interaction);

    if (commandName === 'update') {
        if (!isAuthorized(user.id) && !canRunAdminSetup(interaction.member)) {
            return interaction.reply({ content: 'Not authorized.', ephemeral: true }).catch(() => {});
        }
        const product = options.getString('product');
        const version = options.getString('version');
        const notes = options.getString('notes');
        const status = options.getString('status') || null;
        const targetCh = options.getChannel('channel');
        const chId = getTargetChannelId(targetCh ? targetCh.id : null);
        const channel = await interaction.client.channels.fetch(chId);
        if (!channel) return interaction.reply({ content: 'Channel not found.', ephemeral: true }).catch(() => {});
        const embed = buildUpdateEmbed({
            product,
            version,
            title: `${product.toUpperCase()} ${version} UPDATE`,
            description: '',
            notes: notes.split('|').map((n) => n.trim()).filter(Boolean),
            extraNotes: [],
            status
        });
        await channel.send({ embeds: [embed] });
        return interaction.reply({ content: `Update posted to <#${chId}>`, ephemeral: true }).catch(() => {});
    }

    if (commandName === 'announce') {
        if (!isAuthorized(user.id) && !canRunAdminSetup(interaction.member)) {
            return interaction.reply({ content: 'Not authorized.', ephemeral: true }).catch(() => {});
        }
        const title = options.getString('title');
        const message = options.getString('message');
        const color = options.getString('color');
        const targetCh = options.getChannel('channel');
        const chId = targetCh ? targetCh.id : ANNOUNCEMENTS_CHANNEL_ID;
        const channel = await interaction.client.channels.fetch(chId);
        if (!channel) return interaction.reply({ content: 'Channel not found.', ephemeral: true }).catch(() => {});
        await channel.send({ embeds: [buildAnnounceEmbed(title, message, color)] });
        return interaction.reply({ content: `Announcement posted to <#${chId}>`, ephemeral: true }).catch(() => {});
    }

    if (commandName === 'status') {
        if (!isAuthorized(user.id) && !canRunAdminSetup(interaction.member)) {
            return interaction.reply({ content: 'Not authorized.', ephemeral: true }).catch(() => {});
        }
        const product = options.getString('product');
        const status = options.getString('status');
        const channel = await interaction.client.channels.fetch(getTargetChannelId());
        if (!channel) return interaction.reply({ content: 'Channel not found.', ephemeral: true }).catch(() => {});
        const embed = buildStatusEmbed(product, status);
        if (!embed) return interaction.reply({ content: 'Invalid status.', ephemeral: true }).catch(() => {});
        await upsertProductStatus(product, status);
        await channel.send({ embeds: [embed] });
        await refreshStatusBoard(interaction.client).catch(() => {});
        return interaction.reply({ content: 'Status update posted.', ephemeral: true }).catch(() => {});
    }

    if (commandName === 'help') {
        const payload = buildHelpPayload('overview', interaction.member);
        return interaction.reply({ ...payload, ephemeral: true });
    }

    if (commandName === 'ping') {
        const sent = await interaction.reply({ content: 'Pinging...', fetchReply: true }).catch(() => null);
        if (!sent) return;
        const latency = sent.createdTimestamp - interaction.createdTimestamp;
        return interaction.editReply(`Pong! Latency: ${latency}ms | API: ${Math.round(interaction.client.ws.ping)}ms`).catch(() => {});
    }
}
