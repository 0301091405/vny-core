import { PermissionFlagsBits } from 'discord.js';
import { AUTHORIZED_USERS, TICKET_STAFF_ROLE_ID } from '../config.js';
import { getGuildConfig } from '../store.js';

export function isAuthorized(userId) {
    if (!userId) return false;
    return AUTHORIZED_USERS.includes(String(userId));
}

export function isSuperAdmin(memberOrUser) {
    if (!memberOrUser) return false;
    const id = String(memberOrUser.id || memberOrUser);
    if (isAuthorized(id)) return true;
    const permissions = memberOrUser.permissions;
    if (permissions?.has && permissions.has(PermissionFlagsBits.Administrator)) return true;
    return false;
}

export function canRunAdminSetup(member) {
    if (!member) return false;
    if (isAuthorized(member.id)) return true;
    if (!member.permissions) return false;
    if (member.permissions.has(PermissionFlagsBits.Administrator)) return true;
    if (member.permissions.has(PermissionFlagsBits.ManageGuild)) return true;
    return false;
}

// Like in Discord itself, staff can only act on people and roles below them.
export function isAbove(member, position) {
    return isAuthorized(member.id) || member.id === member.guild.ownerId || member.roles.highest.position > position;
}

export function isTicketStaff(member) {
    if (!member) return false;
    if (isAuthorized(member.id)) return true;
    if (!member.permissions) return false;
    if (member.permissions.has(PermissionFlagsBits.Administrator)) return true;
    if (member.permissions.has(PermissionFlagsBits.ManageGuild)) return true;
    const staffRoleId = getGuildConfig().staffRoleId || TICKET_STAFF_ROLE_ID;
    if (staffRoleId && member.roles?.cache?.has(staffRoleId)) return true;
    return false;
}

export function isStaffMember(member) {
    if (!member) return false;
    if (isAuthorized(member.id)) return true;
    if (!member.permissions) return false;
    if (member.permissions.has(PermissionFlagsBits.Administrator)) return true;
    if (member.permissions.has(PermissionFlagsBits.ManageGuild)) return true;
    if (member.permissions.has(PermissionFlagsBits.ModerateMembers)) return true;
    if (member.permissions.has(PermissionFlagsBits.ManageMessages)) return true;
    const staffRoleId = getGuildConfig().staffRoleId || TICKET_STAFF_ROLE_ID;
    if (staffRoleId && member.roles?.cache?.has(staffRoleId)) return true;
    return false;
}

