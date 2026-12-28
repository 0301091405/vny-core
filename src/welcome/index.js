import { ChannelType, EmbedBuilder, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { BRAND_ICON, BRAND_NAME, EMBED_COLOR } from '../config.js';
import { getGuildConfig, patchGuildConfig } from '../store.js';
import { openRoleProblem } from '../roles/index.js';
import { canRunAdminSetup, isAbove } from '../utils/auth.js';
import { isVerificationRole } from '../verify/worker.js';

const DEFAULT_WELCOME = 'Welcome {user} to **{server}**. You are member #{membercount}.';

export const welcomeCommands = [
    new SlashCommandBuilder()
        .setName('welcome')
        .setDescription('Public welcome message')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addSubcommand((s) => s
            .setName('setup')
            .setDescription('Set the public welcome channel and message')
            .addChannelOption((o) => o.setName('channel').setDescription('Welcome channel').addChannelTypes(ChannelType.GuildText).setRequired(true))
            .addStringOption((o) => o.setName('message').setDescription('Use {user} {server} {membercount}').setRequired(false)))
        .addSubcommand((s) => s
            .setName('disable')
            .setDescription('Turn off the public welcome message')),
    new SlashCommandBuilder()
        .setName('autorole')
        .setDescription('Role given to new members')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addSubcommand((s) => s
            .setName('set')
            .setDescription('Give this role to new members')
            .addRoleOption((o) => o.setName('role').setDescription('Role').setRequired(true)))
        .addSubcommand((s) => s
            .setName('clear')
            .setDescription('Stop giving a role on join'))
];

function fillWelcome(template, member) {
    return String(template || DEFAULT_WELCOME)
        .replaceAll('{user}', `<@${member.id}>`)
        .replaceAll('{server}', member.guild.name)
        .replaceAll('{membercount}', String(member.guild.memberCount))
        .slice(0, 2000);
}

export async function handleWelcomeSlash(interaction) {
    if (!canRunAdminSetup(interaction.member)) {
        return interaction.reply({ content: 'Not authorized.', ephemeral: true });
    }
    if (interaction.commandName === 'welcome') {
        const sub = interaction.options.getSubcommand();
        if (sub === 'disable') {
            await patchGuildConfig({ welcomeChannelId: '', welcomeMessage: '' });
            return interaction.reply({ content: 'Welcome messages disabled.', ephemeral: true });
        }
        const channel = interaction.options.getChannel('channel');
        const message = interaction.options.getString('message') || DEFAULT_WELCOME;
        await patchGuildConfig({ welcomeChannelId: channel.id, welcomeMessage: message });
        return interaction.reply({
            content: `Welcome posts will go to <#${channel.id}>.\nPreview: ${fillWelcome(message, interaction.member)}`,
            ephemeral: true
        });
    }

    const sub = interaction.options.getSubcommand();
    if (sub === 'clear') {
        await patchGuildConfig({ autoroleId: '' });
        return interaction.reply({ content: 'Autorole cleared.', ephemeral: true });
    }
    const role = interaction.options.getRole('role');
    const problem = openRoleProblem(interaction.guild, role)
        || (isAbove(interaction.member, role.position) ? null : 'You can only choose roles below your highest role.');
    if (problem) return interaction.reply({ content: problem, ephemeral: true });
    const me = interaction.guild.members.me;
    if (me && role.position >= me.roles.highest.position) {
        return interaction.reply({ content: 'Move my role above that role first.', ephemeral: true });
    }
    await patchGuildConfig({ autoroleId: role.id });
    return interaction.reply({ content: `New members will get <@&${role.id}>.`, ephemeral: true });
}

export async function greetNewMember(member) {
    if (!member || !member.guild) return;
    const cfg = getGuildConfig();
    // The verification role has to be earned, so autorole must not hand it out.
    if (cfg.autoroleId && !isVerificationRole(cfg.autoroleId)) {
        await member.roles.add(cfg.autoroleId, 'Autorole').catch((err) => {
            console.error('[!] Autorole add error:', err.message);
        });
    }

    const channelId = cfg.welcomeChannelId || process.env.WELCOME_CHANNEL_ID || cfg.joinLogChannelId;
    if (!channelId) return;

    const channel = member.guild.channels.cache.get(channelId) || await member.guild.channels.fetch(channelId).catch(() => null);
    if (!channel || !channel.isTextBased()) return;

    let user = member.user;
    if (!user && member.id) {
        user = await member.client.users.fetch(member.id).catch(() => null);
    }
    const userTag = user ? (user.tag || user.username) : member.id;
    const avatarUrl = user?.displayAvatarURL?.({ size: 256 }) || undefined;

    const embed = new EmbedBuilder()
        .setColor(EMBED_COLOR)
        .setTitle(`Welcome to ${member.guild.name}!`)
        .setDescription(fillWelcome(cfg.welcomeMessage, member))
        .setFooter({ text: `${BRAND_NAME} • Member #${member.guild.memberCount}`, iconURL: BRAND_ICON })
        .setTimestamp();

    if (avatarUrl) {
        embed.setThumbnail(avatarUrl);
        embed.setAuthor({ name: userTag, iconURL: avatarUrl });
    } else {
        embed.setAuthor({ name: userTag });
    }

    await channel.send({
        content: `<@${member.id}>`,
        embeds: [embed]
    }).catch((err) => {
        console.error(`[!] Failed to send welcome message to #${channel.name || channelId}:`, err.message);
    });
}
