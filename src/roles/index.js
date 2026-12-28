import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    EmbedBuilder,
    PermissionFlagsBits,
    SlashCommandBuilder
} from 'discord.js';
import { isDangerousRole } from '../../web/lib/members.js';
import { BRAND_ICON, BRAND_NAME, CUSTOMER_ROLE_ID, EMBED_COLOR, OWNER_ROLE_ID, TICKET_STAFF_ROLE_ID } from '../config.js';
import { getGuildConfig, patchGuildConfig } from '../store.js';
import { canRunAdminSetup, isAbove } from '../utils/auth.js';
import { isVerificationRole } from '../verify/worker.js';

// Roles everyone can get must not carry staff powers, or replace buying and
// verifying.
export function openRoleProblem(guild, role) {
    if (role.managed || role.id === guild.id) return 'That role cannot be assigned.';
    const staff = getGuildConfig().staffRoleId || TICKET_STAFF_ROLE_ID;
    if ([OWNER_ROLE_ID, CUSTOMER_ROLE_ID, staff].includes(role.id)) return 'That role is not open to everyone.';
    if (isVerificationRole(role.id)) return 'Members get that role by verifying.';
    if (isDangerousRole({ permissions: role.permissions.bitfield })) return 'That role has staff permissions, so it cannot be open to everyone.';
    return null;
}

export const selfroleCommands = [
    new SlashCommandBuilder()
        .setName('selfrole')
        .setDescription('Button self-roles')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
        .addSubcommand((s) => s
            .setName('add')
            .setDescription('Add a role to the self-role panel')
            .addRoleOption((o) => o.setName('role').setDescription('Role').setRequired(true))
            .addStringOption((o) => o.setName('label').setDescription('Button label').setRequired(false)))
        .addSubcommand((s) => s
            .setName('remove')
            .setDescription('Remove a role from the panel')
            .addRoleOption((o) => o.setName('role').setDescription('Role').setRequired(true)))
        .addSubcommand((s) => s
            .setName('publish')
            .setDescription('Post the self-role panel in this channel'))
];

export async function handleSelfroleSlash(interaction) {
    if (!canRunAdminSetup(interaction.member) && !interaction.member.permissions.has(PermissionFlagsBits.ManageRoles)) {
        return interaction.reply({ content: 'Not authorized.', ephemeral: true });
    }
    const sub = interaction.options.getSubcommand();
    const list = [...(getGuildConfig().selfRoles || [])];

    if (sub === 'add') {
        const role = interaction.options.getRole('role');
        const problem = openRoleProblem(interaction.guild, role)
            || (isAbove(interaction.member, role.position) ? null : 'You can only offer roles below your highest role.');
        if (problem) return interaction.reply({ content: problem, ephemeral: true });
        if (list.some((r) => r.roleId === role.id)) {
            return interaction.reply({ content: 'Already on the panel.', ephemeral: true });
        }
        if (list.length >= 20) {
            return interaction.reply({ content: 'Max 20 self-roles.', ephemeral: true });
        }
        list.push({
            roleId: role.id,
            label: (interaction.options.getString('label') || role.name).slice(0, 80)
        });
        await patchGuildConfig({ selfRoles: list });
        return interaction.reply({ content: `Added <@&${role.id}>. Publish with \`/selfrole publish\`.`, ephemeral: true });
    }

    if (sub === 'remove') {
        const role = interaction.options.getRole('role');
        const next = list.filter((r) => r.roleId !== role.id);
        await patchGuildConfig({ selfRoles: next });
        return interaction.reply({ content: `Removed <@&${role.id}>.`, ephemeral: true });
    }

    if (!list.length) return interaction.reply({ content: 'Add roles with `/selfrole add` first.', ephemeral: true });

    const rows = [];
    for (let i = 0; i < list.length; i += 5) {
        const chunk = list.slice(i, i + 5);
        rows.push(new ActionRowBuilder().addComponents(
            chunk.map((r) =>
                new ButtonBuilder()
                    .setCustomId(`selfrole:toggle:${r.roleId}`)
                    .setLabel(r.label.slice(0, 80))
                    .setStyle(ButtonStyle.Secondary)
            )
        ));
    }

    await interaction.channel.send({
        embeds: [new EmbedBuilder()
            .setTitle('Self roles')
            .setDescription('Click a button to add or remove a role.')
            .setColor(EMBED_COLOR)
            .setFooter({ text: BRAND_NAME, iconURL: BRAND_ICON })],
        components: rows
    });
    return interaction.reply({ content: 'Panel posted.', ephemeral: true });
}

export function isSelfroleCustomId(id) {
    return typeof id === 'string' && id.startsWith('selfrole:');
}

export async function handleSelfroleButton(interaction) {
    const roleId = interaction.customId.split(':')[2];
    const member = interaction.member;
    if (!member || !roleId) {
        return interaction.reply({ content: 'Cannot assign that role.', ephemeral: true });
    }
    const allowed = (getGuildConfig().selfRoles || []).some((r) => r.roleId === roleId);
    if (!allowed) {
        return interaction.reply({ content: 'This role is no longer on the panel.', ephemeral: true });
    }
    const has = member.roles.cache.has(roleId);
    // Checked again here, the role may have been given permissions since.
    const role = interaction.guild.roles.cache.get(roleId);
    if (!has && (!role || openRoleProblem(interaction.guild, role))) {
        return interaction.reply({ content: 'This role is no longer available.', ephemeral: true });
    }
    try {
        if (has) await member.roles.remove(roleId, 'Self-role');
        else await member.roles.add(roleId, 'Self-role');
        return interaction.reply({
            content: has ? `Removed <@&${roleId}>.` : `Added <@&${roleId}>.`,
            ephemeral: true
        });
    } catch {
        return interaction.reply({ content: 'I cannot manage that role (hierarchy or missing permission).', ephemeral: true });
    }
}
