import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    EmbedBuilder,
    PermissionFlagsBits,
    SlashCommandBuilder
} from 'discord.js';
import { BRAND_ICON, BRAND_NAME, EMBED_COLOR } from '../config.js';
import { getStore, mutate } from '../store.js';
import { isStaffMember } from '../utils/auth.js';

const snipes = new Map();

export function recordSnipe(message) {
    if (!message?.guild || message.author?.bot) return;
    const atts = Array.isArray(message.attachments)
        ? message.attachments.map((a) => (typeof a === 'string' ? a : (a.url || a.proxyURL))).filter(Boolean)
        : [...(message.attachments?.values?.() || [])].map((a) => a.url || a.proxyURL).filter(Boolean);

    snipes.set(message.channelId, {
        content: message.content || '',
        authorId: message.author?.id || '',
        authorTag: message.author?.tag || message.author?.username || 'unknown',
        avatar: (typeof message.author?.displayAvatarURL === 'function' ? message.author.displayAvatarURL({ size: 128 }) : message.author?.avatarURL) || null,
        createdAt: message.createdTimestamp || Date.now(),
        deletedAt: Date.now(),
        attachments: atts.slice(0, 3)
    });
}

function reply(interaction, payload) {
    const body = typeof payload === 'string' ? { content: payload, ephemeral: true } : payload;
    if (interaction.replied || interaction.deferred) return interaction.followUp(body).catch(() => {});
    return interaction.reply(body).catch(() => {});
}

export const utilityCommands = [
    new SlashCommandBuilder()
        .setName('userinfo')
        .setDescription('Show information about a member')
        .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(false)),
    new SlashCommandBuilder()
        .setName('serverinfo')
        .setDescription('Show this server\'s information'),
    new SlashCommandBuilder()
        .setName('avatar')
        .setDescription('Show a user\'s avatar')
        .addUserOption((o) => o.setName('user').setDescription('User').setRequired(false)),
    new SlashCommandBuilder()
        .setName('snipe')
        .setDescription('Show the last deleted message in this channel')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),
    new SlashCommandBuilder()
        .setName('poll')
        .setDescription('Create a poll')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .addStringOption((o) => o.setName('question').setDescription('Question').setRequired(true))
        .addStringOption((o) => o.setName('options').setDescription('Options separated by | (2–5)').setRequired(true))
];

export async function handleUtilitySlash(interaction) {
    const { commandName, guild, member } = interaction;

    if (commandName === 'userinfo') {
        const user = interaction.options.getUser('user') || interaction.user;
        const gm = await guild.members.fetch(user.id).catch(() => null);
        const roles = gm
            ? gm.roles.cache.filter((r) => r.id !== guild.id).sort((a, b) => b.position - a.position).map((r) => `<@&${r.id}>`).slice(0, 20)
            : [];
        return interaction.reply({
            embeds: [new EmbedBuilder()
                .setTitle(user.tag)
                .setThumbnail(user.displayAvatarURL({ size: 256 }))
                .setColor(gm?.displayColor || EMBED_COLOR)
                .addFields(
                    { name: 'ID', value: user.id, inline: true },
                    { name: 'Bot', value: user.bot ? 'Yes' : 'No', inline: true },
                    { name: 'Account', value: `<t:${Math.floor(user.createdTimestamp / 1000)}:R>`, inline: true },
                    { name: 'Joined', value: gm?.joinedTimestamp ? `<t:${Math.floor(gm.joinedTimestamp / 1000)}:R>` : '—', inline: true },
                    { name: 'Nickname', value: gm?.nickname || '—', inline: true },
                    { name: 'Boosting', value: gm?.premiumSince ? `<t:${Math.floor(gm.premiumSinceTimestamp / 1000)}:R>` : 'No', inline: true },
                    { name: 'Roles', value: roles.join(' ') || 'None' }
                )
                .setFooter({ text: BRAND_NAME, iconURL: BRAND_ICON })]
        });
    }

    if (commandName === 'serverinfo') {
        const owner = await guild.fetchOwner().catch(() => null);
        return interaction.reply({
            embeds: [new EmbedBuilder()
                .setTitle(guild.name)
                .setThumbnail(guild.iconURL({ size: 256 }))
                .setColor(EMBED_COLOR)
                .addFields(
                    { name: 'Owner', value: owner ? `<@${owner.id}>` : '—', inline: true },
                    { name: 'Members', value: String(guild.memberCount), inline: true },
                    { name: 'Boosts', value: `${guild.premiumSubscriptionCount || 0} (lvl ${guild.premiumTier})`, inline: true },
                    { name: 'Channels', value: String(guild.channels.cache.size), inline: true },
                    { name: 'Roles', value: String(guild.roles.cache.size), inline: true },
                    { name: 'Created', value: `<t:${Math.floor(guild.createdTimestamp / 1000)}:R>`, inline: true }
                )
                .setFooter({ text: `ID ${guild.id}`, iconURL: BRAND_ICON })]
        });
    }

    if (commandName === 'avatar') {
        const user = interaction.options.getUser('user') || interaction.user;
        const url = user.displayAvatarURL({ size: 4096 });
        return interaction.reply({
            embeds: [new EmbedBuilder()
                .setTitle(`${user.tag} — avatar`)
                .setImage(url)
                .setColor(EMBED_COLOR)
                .setDescription(`[Open](${url})`)]
        });
    }

    if (commandName === 'snipe') {
        if (!isStaffMember(member)) {
            return reply(interaction, 'Not authorized.');
        }
        const hit = snipes.get(interaction.channelId);
        if (!hit) return reply(interaction, 'Nothing to snipe in this channel.');
        const embed = new EmbedBuilder()
            .setAuthor({ name: hit.authorTag, iconURL: hit.avatar || undefined })
            .setDescription(hit.content || '*no text*')
            .setColor(EMBED_COLOR)
            .setFooter({ text: `Deleted <t:${Math.floor(hit.deletedAt / 1000)}:R>` })
            .setTimestamp(hit.createdAt);
        if (hit.attachments[0]) embed.setImage(hit.attachments[0]);
        return interaction.reply({ embeds: [embed], ephemeral: true });
    }

    if (commandName === 'poll') {
        if (!isStaffMember(member) && !member.permissions.has(PermissionFlagsBits.ManageMessages)) {
            return reply(interaction, 'Not authorized.');
        }
        const question = interaction.options.getString('question').slice(0, 256);
        const options = interaction.options.getString('options').split('|').map((s) => s.trim()).filter(Boolean).slice(0, 5);
        if (options.length < 2) return reply(interaction, 'Need at least 2 options, separated by `|`.');
        const id = `${Date.now().toString(36)}${Math.floor(Math.random() * 1000).toString(36)}`;
        const record = {
            id,
            question,
            options,
            votes: Object.fromEntries(options.map((_, i) => [String(i), []])),
            channelId: interaction.channelId,
            messageId: '',
            hostId: interaction.user.id
        };
        const msg = await interaction.channel.send({
            embeds: [pollEmbed(record)],
            components: pollRows(record)
        });
        record.messageId = msg.id;
        await mutate((data) => {
            if (!data.polls) data.polls = {};
            data.polls[id] = record;
        });
        return reply(interaction, 'Poll posted.');
    }
}

function pollEmbed(poll) {
    const lines = poll.options.map((label, i) => {
        const voters = poll.votes[String(i)] || [];
        const bar = '█'.repeat(Math.min(12, voters.length)) || '·';
        return `**${i + 1}.** ${label}\n\`${bar}\` ${voters.length}`;
    });
    return new EmbedBuilder()
        .setTitle(poll.question)
        .setDescription(lines.join('\n\n'))
        .setColor(EMBED_COLOR)
        .setFooter({ text: `${BRAND_NAME} • Poll`, iconURL: BRAND_ICON });
}

function pollRows(poll) {
    return [
        new ActionRowBuilder().addComponents(
            poll.options.map((label, i) =>
                new ButtonBuilder()
                    .setCustomId(`poll:vote:${poll.id}:${i}`)
                    .setLabel(`${i + 1}`)
                    .setStyle(ButtonStyle.Primary)
            )
        )
    ];
}

export function isPollCustomId(id) {
    return typeof id === 'string' && id.startsWith('poll:');
}

export async function handlePollButton(interaction) {
    const [, , pollId, idx] = interaction.customId.split(':');
    const poll = getStore().polls?.[pollId];
    if (!poll) return reply(interaction, 'Poll not found.');
    const key = String(idx);
    if (!poll.votes[key]) return reply(interaction, 'Invalid option.');

    await mutate((data) => {
        const rec = data.polls[pollId];
        if (!rec) return;
        const uid = interaction.user.id;
        for (const k of Object.keys(rec.votes)) {
            rec.votes[k] = (rec.votes[k] || []).filter((id) => id !== uid);
        }
        rec.votes[key].push(uid);
    });

    const updated = getStore().polls[pollId];
    await interaction.update({
        embeds: [pollEmbed(updated)],
        components: pollRows(updated)
    }).catch(() => {});
}
