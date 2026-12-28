import {
    MessageFlags,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ChannelType,
    EmbedBuilder,
    ModalBuilder,
    PermissionFlagsBits,
    TextInputBuilder,
    TextInputStyle,
    UserSelectMenuBuilder
} from 'discord.js';
import {
    AUTO_CLOSE_GRACE_MS,
    AUTO_CLOSE_MS,
    BRAND_ICON,
    BRAND_NAME,
    DEFAULT_TICKET_CATEGORIES,
    EMBED_COLOR,
    GUILD_ID,
    TICKET_OPEN_LIMIT,
    TICKET_STAFF_ROLE_ID
} from '../config.js';
import { sendTicketLog } from '../moderation/logs.js';
import {
    getGuildConfig,
    getOpenTickets,
    getOpenTicketsByUser,
    getStore,
    getTicket,
    isBlacklisted,
    mutate,
    patchGuildConfig
} from '../store.js';
import { createLimiter } from '../../web/lib/limit.js';
import { deleteQuietly } from '../utils/quietDelete.js';
import { canRunAdminSetup, isTicketStaff } from '../utils/auth.js';
import { formatDuration } from '../utils/time.js';
import { trackInterval } from '../utils/intervals.js';
import { PRIORITY, TICKET_CATEGORIES, ticketChannelName } from './categories.js';
import {
    buildPanelPayload,
    handleDesignerButton,
    handleDesignerModal,
    handleDesignerUserSelect,
    isDesignerCustomId,
    openTicketDesigner,
    startTicketDesigner
} from './panel.js';
import {
    getTicketGreetingConfig,
    handleGreetingButton,
    handleGreetingModal,
    isGreetingCustomId,
    openGreetingDesigner,
    parseColor,
    renderTicketGreeting,
    startGreetingDesigner
} from './greeting.js';
import { buildTranscriptHtml, fetchAllMessages, transcriptAttachment } from './transcript.js';
import { ensureStaffCategoryAccess, ensurePanelVisible, recoverTicketState, snowflakeTime } from './repair.js';

function staffRoleId() {
    return getGuildConfig().staffRoleId || TICKET_STAFF_ROLE_ID || '1016026211023077476';
}

export async function resolveTicketCategory(guild, key) {
    if (!guild) return '';
    const cfg = getGuildConfig();
    const configuredId = cfg.categories?.[key] || DEFAULT_TICKET_CATEGORIES[key];
    if (configuredId) {
        const existing = await guild.channels.fetch(configuredId).catch(() => null);
        if (existing) {
            if (cfg.categories?.[key] !== existing.id) {
                await patchGuildConfig({ categories: { [key]: existing.id } });
            }
            return existing.id;
        }
    }
    const cat = TICKET_CATEGORIES[key];
    if (!cat) return '';

    const channels = await guild.channels.fetch().catch(() => guild.channels.cache);
    const found = channels.find((c) =>
        c && c.type === ChannelType.GuildCategory &&
        (c.name.toLowerCase().includes(cat.categoryName.toLowerCase()) ||
         c.name.toLowerCase().includes(key.toLowerCase()) ||
         c.name.toLowerCase().includes(cat.label.toLowerCase()))
    );

    if (found) {
        await patchGuildConfig({
            categories: { [key]: found.id }
        });
        return found.id;
    }
    return '';
}

export async function autoBindTicketInfrastructure(guild) {
    if (!guild) return;
    const channels = await guild.channels.fetch().catch(() => guild.channels.cache);
    const cfg = getGuildConfig();
    const patch = { categories: {} };

    for (const [key, cat] of Object.entries(TICKET_CATEGORIES)) {
        let catId = cfg.categories?.[key] || DEFAULT_TICKET_CATEGORIES[key];
        if (catId && channels.has(catId)) {
            patch.categories[key] = catId;
            continue;
        }
        const found = channels.find((c) =>
            c && c.type === ChannelType.GuildCategory &&
            (c.name.toLowerCase().includes(cat.categoryName.toLowerCase()) ||
             c.name.toLowerCase().includes(key.toLowerCase()) ||
             c.name.toLowerCase().includes(cat.label.toLowerCase()))
        );
        if (found) {
            patch.categories[key] = found.id;
            console.log(`[+] Auto-bound ticket category "${key}": ${found.name} (${found.id})`);
        }
    }

    if (!cfg.transcriptChannelId || !channels.has(cfg.transcriptChannelId)) {
        const found = channels.find((c) => c && c.isTextBased() && /transcript/i.test(c.name));
        if (found) {
            patch.transcriptChannelId = found.id;
            console.log(`[+] Auto-bound ticket transcripts: #${found.name} (${found.id})`);
        }
    }

    if (!cfg.ticketLogChannelId || !channels.has(cfg.ticketLogChannelId)) {
        const found = channels.find((c) => c && c.isTextBased() && /ticket-log|ticket_log/i.test(c.name));
        if (found) {
            patch.ticketLogChannelId = found.id;
            console.log(`[+] Auto-bound ticket logs: #${found.name} (${found.id})`);
        }
    }

    if (Object.keys(patch.categories).length || patch.transcriptChannelId || patch.ticketLogChannelId) {
        await patchGuildConfig(patch);
    }

    // Self-heal: an empty data dir on a fresh container loses the counter, the
    // staff overwrite and the panel binding, which is what makes "tickets are
    // broken" appear out of nowhere. Rebuild all three from Discord.
    await recoverTicketState(guild).catch((err) => console.error('[!] Ticket state recovery:', err.message));
    await ensureStaffCategoryAccess(guild, getGuildConfig().staffRoleId).catch((err) => console.error('[!] Staff access repair:', err.message));
    await ensurePanelVisible(guild, buildPanelPayload).catch((err) => console.error('[!] Panel visibility repair:', err.message));
}

function ephemeral(interaction, content) {
    if (typeof interaction?.reply !== 'function') return;
    const payload = { content, flags: MessageFlags.Ephemeral };
    const failed = (err) => console.error(`[!] Ticket answer not delivered (${interaction.customId || 'command'}):`, err.message);
    if (interaction.replied || interaction.deferred) return interaction.followUp(payload).catch(failed);
    return interaction.reply(payload).catch(failed);
}

function ticketEmbed(ticket, extra = '') {
    const rendered = renderTicketGreeting(ticket);
    const description = [
        rendered.description,
        '',
        extra ? extra : ''
    ].filter(Boolean).join('\n').slice(0, 4096);

    return new EmbedBuilder()
        .setTitle(rendered.title)
        .setDescription(description)
        .setColor(rendered.color || EMBED_COLOR)
        .setFooter({ text: rendered.footer || `${BRAND_NAME} • Tickets`, iconURL: BRAND_ICON })
        .setTimestamp(ticket.createdAt);
}

function controlRows(ticket) {
    return [
        new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`ticket:close:${ticket.channelId}`).setLabel('Close').setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId(`ticket:add:${ticket.channelId}`).setLabel('Add user').setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId(`ticket:editmsg:${ticket.channelId}`).setLabel('Edit message').setStyle(ButtonStyle.Secondary)
        )
    ];
}

async function ensureCategory(guild, key, name, staffId) {
    const existingId = getGuildConfig().categories[key];
    if (existingId) {
        const existing = await guild.channels.fetch(existingId).catch(() => null);
        if (existing) return existing;
    }
    const overwrites = [
        { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
        { id: guild.members.me.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.SendMessages] }
    ];
    if (staffId) {
        overwrites.push({
            id: staffId,
            allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageMessages]
        });
    }
    const created = await guild.channels.create({
        name,
        type: ChannelType.GuildCategory,
        permissionOverwrites: overwrites
    }).catch(async (err) => {
        // Staff above the bot's top role: create the category, then attach the
        // staff overwrite separately. Losing staff visibility beats losing setup.
        console.error(`[!] Category "${name}" create with staff overwrite failed (${err.message}) — retrying without it`);
        const bare = await guild.channels.create({
            name,
            type: ChannelType.GuildCategory,
            permissionOverwrites: overwrites.slice(0, 2)
        });
        if (staffId) {
            await bare.permissionOverwrites.create(staffId, {
                ViewChannel: true, SendMessages: true, ReadMessageHistory: true, ManageMessages: true
            }).catch((e2) => console.error(`[!] Staff overwrite on "${name}" failed: ${e2.message}`));
        }
        return bare;
    });
    if (staffId && !created.permissionOverwrites.cache.has(staffId)) {
        await created.permissionOverwrites.create(staffId, {
            ViewChannel: true, SendMessages: true, ReadMessageHistory: true, ManageMessages: true
        }).catch(() => {});
    }
    return created;
}

async function ensureHiddenText(guild, name, topic, staffId) {
    const overwrites = [
        { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
        { id: guild.members.me.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages] }
    ];
    if (staffId) overwrites.push({ id: staffId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages] });
    const found = guild.channels.cache.find((c) => c.name === name && c.type === ChannelType.GuildText);
    if (found) return found;
    const created = await guild.channels.create({
        name,
        type: ChannelType.GuildText,
        topic,
        permissionOverwrites: overwrites
    }).catch(async (err) => {
        console.error(`[!] Hidden channel "${name}" create with staff overwrite failed (${err.message}) — retrying without it`);
        const bare = await guild.channels.create({ name, type: ChannelType.GuildText, topic, permissionOverwrites: overwrites.slice(0, 2) });
        if (staffId) {
            await bare.permissionOverwrites.create(staffId, { ViewChannel: true, SendMessages: true }).catch((e2) => console.error(`[!] Staff overwrite on "${name}" failed: ${e2.message}`));
        }
        return bare;
    });
    if (staffId && !created.permissionOverwrites.cache.has(staffId)) {
        await created.permissionOverwrites.create(staffId, { ViewChannel: true, SendMessages: true }).catch(() => {});
    }
    return created;
}

export async function runTicketSetup(interaction) {
    if (!canRunAdminSetup(interaction.member)) {
        return ephemeral(interaction, 'Not authorized.');
    }
    await interaction.deferReply({ ephemeral: true });

    const staff = interaction.options.getRole('staff_role');
    const panelChannel = interaction.options.getChannel('panel_channel') || interaction.channel;
    const staffId = staff?.id || staffRoleId();
    if (!staffId) {
        return interaction.editReply('Provide a staff role (`staff_role` option or `TICKET_STAFF_ROLE_ID`).');
    }

    const cats = {};
    for (const [key, meta] of Object.entries(TICKET_CATEGORIES)) {
        const created = await ensureCategory(interaction.guild, key, meta.categoryName, staffId);
        cats[key] = created.id;
    }

    const transcripts = await ensureHiddenText(interaction.guild, 'ticket-transcripts', 'Closed ticket transcripts', staffId);

    await patchGuildConfig({
        categories: cats,
        staffRoleId: staffId,
        transcriptChannelId: transcripts.id,
        panelChannelId: panelChannel.id
    });

    await openTicketDesigner(interaction.channel);
    await openGreetingDesigner(interaction.channel);
    return interaction.editReply(
        [
            'Ticket channels ready. Two designers are in this channel:',
            '1) Panel embed → **Publish panel**',
            '2) Inner ticket message → **Save template**',
            `Panel will publish to <#${panelChannel.id}>`,
            `Transcripts: <#${transcripts.id}> · Staff: <@&${staffId}>`,
            'Bind existing log channels with `/mod setup` (join / leave / message / mod / ticket).'
        ].join('\n')
    );
}

export async function postTicketPanel(interaction) {
    if (!canRunAdminSetup(interaction.member)) return ephemeral(interaction, 'Not authorized.');
    const supportCat = getGuildConfig().categories?.support || DEFAULT_TICKET_CATEGORIES.support || await resolveTicketCategory(interaction.guild, 'support');
    if (!supportCat) return ephemeral(interaction, 'Run `/ticket setup` first.');
    const channel = interaction.options.getChannel('channel') || interaction.channel;
    const posted = await channel.send(buildPanelPayload());
    await patchGuildConfig({ panelChannelId: channel.id, panelMessageId: posted.id });
    return ephemeral(interaction, `Panel posted in <#${channel.id}>`);
}

export async function handleTicketSelect(interaction) {
    if (interaction.customId === 'ticket:design:previewselect') {
        return ephemeral(interaction, 'Preview only. Publish the panel first, then members use that menu.');
    }

    const key = interaction.values[0];
    const cat = TICKET_CATEGORIES[key];
    if (!cat) return ephemeral(interaction, 'Unknown category.');
    let parentId = getGuildConfig().categories?.[key] || DEFAULT_TICKET_CATEGORIES[key];
    if (!parentId) {
        parentId = await resolveTicketCategory(interaction.guild, key);
    }
    if (!parentId) return ephemeral(interaction, 'Ticket system is not set up. Ask staff to run `/ticket setup`.');
    if (isBlacklisted(interaction.user.id)) return ephemeral(interaction, 'You are blacklisted from opening tickets.');
    if (getOpenTicketsByUser(interaction.user.id).length >= TICKET_OPEN_LIMIT) {
        const open = getOpenTicketsByUser(interaction.user.id)[0];
        return ephemeral(interaction, `You already have an open ticket: <#${open.channelId}>`);
    }

    const modal = new ModalBuilder()
        .setCustomId(`ticket:form:${key}`)
        .setTitle(cat.label);

    for (const field of cat.fields) {
        modal.addComponents(
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId(field.id)
                    .setLabel(field.label)
                    .setStyle(field.style === 'paragraph' ? TextInputStyle.Paragraph : TextInputStyle.Short)
                    .setPlaceholder(field.placeholder)
                    .setRequired(field.required)
                    .setMaxLength(field.max)
            )
        );
    }
    return interaction.showModal(modal);
}

// People whose ticket channel is being created right now.
const opening = new Set();
const mayOpenTicket = createLimiter(3, 60 * 60_000);
const mayRequestClose = createLimiter(1, 10 * 60_000);

export async function handleTicketModal(interaction) {
    if (isGreetingCustomId(interaction.customId)) {
        return handleGreetingModal(interaction);
    }
    if (interaction.customId.startsWith('ticket:design:')) {
        return handleDesignerModal(interaction);
    }
    if (interaction.customId.startsWith('ticket:close_reason:')) {
        return finishClose(interaction, interaction.customId.split(':')[2], interaction.fields.getTextInputValue('reason') || 'No reason provided');
    }
    if (interaction.customId.startsWith('ticket:editform:')) {
        return saveLiveTicketMessage(interaction);
    }
    if (!interaction.customId.startsWith('ticket:form:')) {
        return ephemeral(interaction, 'Unknown ticket form.');
    }

    const key = interaction.customId.split(':')[2];
    const cat = TICKET_CATEGORIES[key];
    if (!cat) return ephemeral(interaction, 'Unknown category.');
    if (isBlacklisted(interaction.user.id)) return ephemeral(interaction, 'You are blacklisted from opening tickets.');
    if (getOpenTicketsByUser(interaction.user.id).length >= TICKET_OPEN_LIMIT) {
        return ephemeral(interaction, 'You already have an open ticket.');
    }
    if (opening.has(interaction.user.id)) return ephemeral(interaction, 'Your ticket is already being created.');
    if (!mayOpenTicket(interaction.user.id)) {
        return ephemeral(interaction, 'You opened several tickets in a short time. Try again in an hour.');
    }
    opening.add(interaction.user.id);
    try {
        return await createTicket(interaction, key, cat);
    } finally {
        opening.delete(interaction.user.id);
    }
}

async function createTicket(interaction, key, cat) {
    await interaction.deferReply({ ephemeral: true });

    const form = {};
    for (const field of cat.fields) {
        form[field.label] = interaction.fields.getTextInputValue(field.id) || '';
    }

    const staffId = staffRoleId();
    let parentId = getGuildConfig().categories?.[key] || DEFAULT_TICKET_CATEGORIES[key];
    if (!parentId) {
        parentId = await resolveTicketCategory(interaction.guild, key);
    }
    if (!parentId) return interaction.editReply('Ticket system is not set up. Ask staff to run `/ticket setup`.');

    let number;
    await mutate((data) => {
        data.ticketCounter += 1;
        number = data.ticketCounter;
    });
    const channelName = ticketChannelName(number, interaction.user.username);
    const baseOverwrites = [
        { id: interaction.guild.id, deny: [PermissionFlagsBits.ViewChannel] },
        { id: interaction.client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ReadMessageHistory] },
        { id: interaction.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks] }
    ];
    const staffOverwrite = {
        id: staffId,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.ManageMessages]
    };

    // A staff role that sits above the bot's highest role makes Discord reject
    // the whole channel create. Losing the staff overwrite is survivable
    // (staff can be added after); losing the ticket is not.
    let channel = null;
    if (staffId) {
        channel = await interaction.guild.channels.create({
            name: channelName,
            type: ChannelType.GuildText,
            parent: parentId,
            topic: `ticket:${number} user:${interaction.user.id} category:${key}`,
            permissionOverwrites: [...baseOverwrites, staffOverwrite]
        }).catch((err) => {
            console.error(`[!] Ticket create with staff overwrite failed (${err.message}) — retrying without it`);
            return null;
        });
    }
    if (!channel) {
        channel = await interaction.guild.channels.create({
            name: channelName,
            type: ChannelType.GuildText,
            parent: parentId,
            topic: `ticket:${number} user:${interaction.user.id} category:${key}`,
            permissionOverwrites: baseOverwrites
        }).catch(async (err) => {
            // Both attempts failed: give the ticket number back so the next
            // attempt is not silently skipped.
            await mutate((data) => { data.ticketCounter = Math.max(0, data.ticketCounter - 1); });
            throw err;
        });
    }

    if (staffId && !channel.permissionOverwrites.cache.has(staffId)) {
        await channel.permissionOverwrites.create(staffId, {
            ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true, ManageMessages: true
        }).catch((err) => console.error(`[!] Could not add staff to <#${channel.id}>: ${err.message}`));
    }

    const ticket = {
        id: number,
        channelId: channel.id,
        userId: interaction.user.id,
        userTag: interaction.user.tag,
        category: key,
        claimedBy: null,
        claimedTag: null,
        priority: 'normal',
        createdAt: Date.now(),
        lastActivity: Date.now(),
        warnedAt: null,
        controlMessageId: null,
        form,
        notes: [],
        closed: false,
        closeReason: null,
        rating: null
    };

    await mutate((data) => {
        data.tickets[channel.id] = ticket;
    });

    const ping = staffId ? `<@&${staffId}>` : '';
    const control = await channel.send({
        content: `${ping} <@${interaction.user.id}>`,
        allowedMentions: { parse: ['users'], roles: staffId ? [staffId] : [] },
        embeds: [ticketEmbed(ticket)],
        components: controlRows(ticket)
    });

    await mutate((data) => {
        if (data.tickets[channel.id]) data.tickets[channel.id].controlMessageId = control.id;
    });

    await sendTicketLog(interaction.guild, ticketEmbed(ticket, `Channel: <#${channel.id}>`));
    return interaction.editReply(`Ticket created: <#${channel.id}>`);
}

async function refreshControl(channel, ticket) {
    if (!ticket.controlMessageId) return;
    const msg = await channel.messages.fetch(ticket.controlMessageId).catch(() => null);
    if (!msg) return;
    await msg.edit({ embeds: [ticketEmbed(ticket)], components: controlRows(ticket) }).catch(() => {});
}

async function saveLiveTicketMessage(interaction) {
    const channelId = interaction.customId.split(':')[2];
    const ticket = getTicket(channelId);
    if (!ticket || ticket.closed) return ephemeral(interaction, 'This ticket is closed or missing.');
    if (!isTicketStaff(interaction.member)) return ephemeral(interaction, 'Staff only.');

    const greeting = {
        ...(ticket.greeting || {}),
        title: interaction.fields.getTextInputValue('title').trim(),
        description: interaction.fields.getTextInputValue('description').trim(),
        footer: interaction.fields.getTextInputValue('footer').trim(),
        color: parseColor(interaction.fields.getTextInputValue('color'), (ticket.greeting && ticket.greeting.color) || getTicketGreetingConfig().color)
    };

    await mutate((data) => {
        if (data.tickets[channelId]) data.tickets[channelId].greeting = greeting;
    });
    const updated = getTicket(channelId);
    await refreshControl(interaction.channel, updated);
    return ephemeral(interaction, 'Ticket message updated.');
}

async function openLiveTicketEditor(interaction, ticket) {
    const cfg = { ...getTicketGreetingConfig(), ...(ticket.greeting || {}) };
    const hex = `#${(cfg.color || EMBED_COLOR).toString(16).padStart(6, '0')}`;
    const modal = new ModalBuilder()
        .setCustomId(`ticket:editform:${ticket.channelId}`)
        .setTitle('Edit ticket message')
        .addComponents(
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('title')
                    .setLabel('Title')
                    .setStyle(TextInputStyle.Short)
                    .setRequired(true)
                    .setMaxLength(256)
                    .setValue((cfg.title || '').slice(0, 256))
            ),
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('description')
                    .setLabel('Description ({user} {form} {category} {id})')
                    .setStyle(TextInputStyle.Paragraph)
                    .setRequired(true)
                    .setMaxLength(3900)
                    .setValue((cfg.description || '').slice(0, 3900))
            ),
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('footer')
                    .setLabel('Footer')
                    .setStyle(TextInputStyle.Short)
                    .setRequired(true)
                    .setMaxLength(200)
                    .setValue((cfg.footer || '').slice(0, 200))
            ),
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('color')
                    .setLabel('Embed color hex')
                    .setStyle(TextInputStyle.Short)
                    .setRequired(true)
                    .setMaxLength(10)
                    .setValue(hex)
                    .setPlaceholder('#3362dd')
            )
        );
    return interaction.showModal(modal);
}

export async function handleTicketButton(interaction) {
    if (isGreetingCustomId(interaction.customId)) {
        return handleGreetingButton(interaction);
    }
    if (isDesignerCustomId(interaction.customId)) {
        return handleDesignerButton(interaction);
    }

    const [, action, channelId] = interaction.customId.split(':');

    if (action === 'rate') {
        const ticketId = channelId;
        const score = parseInt(interaction.customId.split(':')[3], 10);
        // Answer first: Discord gives up after 3 seconds.
        await interaction.update({ content: `Thanks — you rated this ticket **${score}/5**.`, embeds: [], components: [] }).catch(() =>
            ephemeral(interaction, `Rated ${score}/5.`)
        );
        await mutate((data) => {
            data.ratings[ticketId] = { score, userId: interaction.user.id, at: Date.now() };
            const found = Object.values(data.tickets).find((t) => String(t.id) === String(ticketId));
            if (found) found.rating = score;
        });
        const guild = interaction.guild || await interaction.client.guilds.fetch(GUILD_ID).catch(() => null);
        if (guild) {
            await sendTicketLog(guild, new EmbedBuilder()
                .setTitle('Ticket rating')
                .setDescription(`Ticket #${String(ticketId).padStart(4, '0')} rated **${score}/5** by <@${interaction.user.id}>`)
                .setColor(EMBED_COLOR)
                .setTimestamp());
        }
        return;
    }

    const ticket = getTicket(channelId);
    if (!ticket || ticket.closed) return ephemeral(interaction, 'This ticket is closed or missing.');
    const channel = interaction.channel;

    if (action === 'claim') {
        return ephemeral(interaction, 'Claim feature has been disabled.');
    }

    if (action === 'editmsg') {
        if (!isTicketStaff(interaction.member)) return ephemeral(interaction, 'Staff only.');
        return openLiveTicketEditor(interaction, ticket);
    }

    if (action === 'add') {
        if (!isTicketStaff(interaction.member)) return ephemeral(interaction, 'Staff only.');
        return interaction.reply({
            content: 'Select a user to add to this ticket.',
            ephemeral: true,
            components: [
                new ActionRowBuilder().addComponents(
                    new UserSelectMenuBuilder()
                        .setCustomId(`ticket:addselect:${channelId}`)
                        .setPlaceholder('Select a user')
                        .setMinValues(1)
                        .setMaxValues(1)
                )
            ]
        });
    }

    if (action === 'close') {
        const isOpener = interaction.user.id === ticket.userId;
        const staff = isTicketStaff(interaction.member);
        if (!staff && !isOpener) return ephemeral(interaction, 'You cannot close this ticket.');
        if (!staff && isOpener) {
            if (!mayRequestClose(channelId)) return ephemeral(interaction, 'Staff already know that you want to close this ticket.');
            await ephemeral(interaction, 'Close request sent to staff.');
            await channel.send(`<@${interaction.user.id}> requested this ticket to be closed. Staff: confirm with **Close**.`);
            const staffId = staffRoleId();
            if (staffId) await channel.send({ content: `<@&${staffId}> close requested.`, allowedMentions: { roles: [staffId] } }).catch(() => {});
            return;
        }
        const modal = new ModalBuilder()
            .setCustomId(`ticket:close_reason:${channelId}`)
            .setTitle('Close ticket')
            .addComponents(
                new ActionRowBuilder().addComponents(
                    new TextInputBuilder()
                        .setCustomId('reason')
                        .setLabel('Close reason')
                        .setStyle(TextInputStyle.Paragraph)
                        .setRequired(true)
                        .setMaxLength(500)
                )
            );
        return interaction.showModal(modal);
    }
}

export async function handleTicketUserSelect(interaction) {
    if (interaction.customId === 'ticket:design:active') {
        return handleDesignerUserSelect(interaction);
    }
    const channelId = interaction.customId.split(':')[2];
    const ticket = getTicket(channelId);
    if (!ticket || ticket.closed) return ephemeral(interaction, 'Ticket missing.');
    if (!isTicketStaff(interaction.member)) return ephemeral(interaction, 'Staff only.');
    const user = interaction.users.first();
    if (!user) return ephemeral(interaction, 'No user selected.');
    // Three calls to Discord follow, often more than the 3 seconds it waits.
    await interaction.deferUpdate();
    const channel = await interaction.guild.channels.fetch(channelId);
    await channel.permissionOverwrites.edit(user.id, {
        ViewChannel: true,
        SendMessages: true,
        ReadMessageHistory: true,
        AttachFiles: true
    });
    await channel.send(`<@${user.id}> was added to the ticket by <@${interaction.user.id}>.`);
    return interaction.editReply({ content: `Added <@${user.id}>.`, components: [] });
}

async function finishClose(context, channelId, reason) {
    const ticket = getTicket(channelId);
    if (!ticket || ticket.closed) {
        if (typeof context?.reply === 'function' && !context.isChatInputCommand && !context.isButton && !context.isModalSubmit) {
            return context.reply('This ticket is already closed or does not exist.').catch(() => {});
        }
        return ephemeral(context, 'Already closed.');
    }

    const user = context.user || context.author;
    const closerIsBot = user?.id === context.client?.user?.id;
    if (!closerIsBot && !isTicketStaff(context.member) && user?.id !== ticket.userId) {
        if (typeof context?.reply === 'function' && !context.isChatInputCommand && !context.isButton && !context.isModalSubmit) {
            return context.reply('You do not have permission to close this ticket.').catch(() => {});
        }
        return ephemeral(context, 'You cannot close this ticket.');
    }

    if (typeof context.deferReply === 'function' && !context.deferred && !context.replied) {
        await context.deferReply({ ephemeral: true }).catch(() => {});
    }

    const channel = await context.guild.channels.fetch(channelId).catch(() => null);
    if (!channel) {
        if (typeof context.editReply === 'function') await context.editReply('Channel not found.').catch(() => {});
        return;
    }

    await mutate((data) => {
        const t = data.tickets[channelId];
        t.closed = true;
        t.closeReason = reason;
        t.closedAt = Date.now();
        t.closedBy = user.id;
    });

    const closed = { ...getTicket(channelId) };
    // Transcript loss is survivable; a closed record with a living channel is
    // not. Whatever fails above, the channel delete is guaranteed to run.
    try {
        const messages = await fetchAllMessages(channel);
        const html = buildTranscriptHtml(closed, messages, context.guild.name);
        const fileForLog = transcriptAttachment(closed, html);
        // The member's copy leaves out everything staff wrote for themselves.
        const forMember = messages.filter((m) => !/^\$\s*note\b/i.test(m.content || ''));
        const fileForDm = transcriptAttachment(closed, buildTranscriptHtml({ ...closed, notes: [] }, forMember, context.guild.name));

        const transcriptChannelId = getGuildConfig().transcriptChannelId;
        if (transcriptChannelId) {
            const logCh = await context.guild.channels.fetch(transcriptChannelId).catch(() => null);
            if (logCh) {
                await logCh.send({
                    embeds: [ticketEmbed(closed, `**Closed by:** <@${user.id}>\n**Reason:** ${reason}`)],
                    files: [fileForLog]
                }).catch((err) => console.error('[!] Failed to send transcript to log channel:', err.message));
            }
        }

        await sendTicketLog(context.guild, new EmbedBuilder()
            .setTitle(`Ticket #${String(closed.id).padStart(4, '0')} closed`)
            .setDescription(`<#${channelId}> • ${reason}`)
            .addFields(
                { name: 'Opener', value: `<@${closed.userId}>`, inline: true },
                { name: 'Closed by', value: `<@${user.id}>`, inline: true }
            )
            .setColor(0xE74C3C)
            .setTimestamp());

        const rateRow = new ActionRowBuilder().addComponents(
            [1, 2, 3, 4, 5].map((n) =>
                new ButtonBuilder()
                    .setCustomId(`ticket:rate:${closed.id}:${n}`)
                    .setLabel(String(n))
                    .setStyle(n >= 4 ? ButtonStyle.Success : n === 3 ? ButtonStyle.Secondary : ButtonStyle.Danger)
            )
        );

        const opener = await context.client.users.fetch(closed.userId).catch(() => null);
        if (opener) {
            await opener.send({
                embeds: [new EmbedBuilder()
                    .setTitle(`Ticket #${String(closed.id).padStart(4, '0')} closed`)
                    .setDescription(`**Reason:** ${reason}\nRate your support below.`)
                    .setColor(EMBED_COLOR)
                    .setFooter({ text: BRAND_NAME, iconURL: BRAND_ICON })],
                files: [fileForDm],
                components: [rateRow]
            }).catch(() => {});
        }

        await channel.send({ content: `**Ticket closed.** Channel will be deleted in 5 seconds.\n**Closed by:** <@${user.id}>\n**Reason:** ${reason}` }).catch(() => {});
        if (typeof context.editReply === 'function') {
            await context.editReply('Ticket closed. Transcript saved.').catch(() => {});
        }
    } catch (err) {
        console.error('[!] Ticket close pipeline error (channel still deleted):', err.message);
    } finally {
        setTimeout(() => channel.delete('Ticket closed').catch((e) => console.error('[!] Ticket channel delete failed:', e.message)), 5000);
    }
}

export async function handleTicketSlash(interaction) {
    const sub = interaction.options.getSubcommand();
    const ticket = getTicket(interaction.channelId);

    if (sub === 'setup') return runTicketSetup(interaction);
    if (sub === 'panel') return postTicketPanel(interaction);
    if (sub === 'embed') return startTicketDesigner(interaction);
    if (sub === 'greeting') return startGreetingDesigner(interaction);
    if (sub === 'list') {
        if (!isTicketStaff(interaction.member)) return ephemeral(interaction, 'Staff only.');
        const open = getOpenTickets().sort((a, b) => a.id - b.id).slice(0, 25);
        const lines = open.map((t) => {
            const pri = PRIORITY[t.priority] || PRIORITY.normal;
            return `#${String(t.id).padStart(4, '0')} [${pri.label}] <#${t.channelId}> · <@${t.userId}>`;
        });
        return interaction.reply({
            ephemeral: true,
            embeds: [new EmbedBuilder()
                .setTitle(`Open tickets (${open.length})`)
                .setDescription(lines.join('\n') || 'None')
                .setColor(EMBED_COLOR)]
        });
    }

    if (sub === 'stats') {
        if (!isTicketStaff(interaction.member)) return ephemeral(interaction, 'Staff only.');
        const all = Object.values(getStore().tickets);
        const open = all.filter((t) => !t.closed);
        const closed = all.filter((t) => t.closed);
        const ratings = Object.values(getStore().ratings);
        const avg = ratings.length ? (ratings.reduce((s, r) => s + r.score, 0) / ratings.length).toFixed(2) : 'n/a';
        const byCat = {};
        for (const t of all) byCat[t.category] = (byCat[t.category] || 0) + 1;
        const catLines = Object.entries(byCat).map(([k, n]) => `• ${k}: **${n}**`).join('\n') || 'None';
        return interaction.reply({
            ephemeral: true,
            embeds: [new EmbedBuilder()
                .setTitle('Ticket stats')
                .setColor(EMBED_COLOR)
                .setDescription(`Open: **${open.length}**\nClosed: **${closed.length}**\nTotal: **${all.length}**\nAvg rating: **${avg}** (${ratings.length} ratings)\n\n${catLines}`)]
        });
    }

    if (sub === 'blacklist' || sub === 'unblacklist') {
        if (!isTicketStaff(interaction.member)) return ephemeral(interaction, 'Staff only.');
        const user = interaction.options.getUser('user');
        await mutate((data) => {
            const id = String(user.id);
            if (sub === 'blacklist') {
                if (!data.blacklist.includes(id)) data.blacklist.push(id);
            } else {
                data.blacklist = data.blacklist.filter((x) => x !== id);
            }
        });
        return ephemeral(interaction, sub === 'blacklist' ? `Blacklisted <@${user.id}>.` : `Removed <@${user.id}> from blacklist.`);
    }

    if (!ticket || ticket.closed) return ephemeral(interaction, 'Run this inside an open ticket channel.');

    if (sub === 'info') {
        if (!isTicketStaff(interaction.member)) return ephemeral(interaction, 'Staff only.');
        const pri = PRIORITY[ticket.priority] || PRIORITY.normal;
        const form = Object.entries(ticket.form || {}).map(([k, v]) => `**${k}:** ${v}`).join('\n') || '—';
        const notes = (ticket.notes || []).map((n) => `• ${n.tag}: ${n.text}`).join('\n') || 'None';
        return interaction.reply({
            ephemeral: true,
            embeds: [new EmbedBuilder()
                .setTitle(`Ticket #${String(ticket.id).padStart(4, '0')}`)
                .setColor(pri.color)
                .setDescription(`**Category:** ${ticket.category}\n**Opener:** <@${ticket.userId}>\n**Priority:** ${pri.label} _(staff only)_\n**Opened:** <t:${Math.floor(ticket.createdAt / 1000)}:R>`)
                .addFields(
                    { name: 'Form', value: form.slice(0, 1024) },
                    { name: 'Staff notes', value: notes.slice(0, 1024) }
                )]
        });
    }

    if (sub === 'note') {
        if (!isTicketStaff(interaction.member)) return ephemeral(interaction, 'Staff only.');
        const text = interaction.options.getString('text').trim().slice(0, 500);
        await mutate((data) => {
            const t = data.tickets[interaction.channelId];
            if (!t.notes) t.notes = [];
            t.notes.push({ userId: interaction.user.id, tag: interaction.user.tag, text, at: Date.now() });
        });
        await sendTicketLog(interaction.guild, new EmbedBuilder()
            .setTitle(`Note on #${String(ticket.id).padStart(4, '0')}`)
            .setDescription(text)
            .addFields({ name: 'Staff', value: `<@${interaction.user.id}>`, inline: true })
            .setColor(EMBED_COLOR)
            .setTimestamp());
        return ephemeral(interaction, 'Note saved. Users cannot see it. It is in `/ticket info` and the transcript.');
    }

    if (sub === 'add') {
        if (!isTicketStaff(interaction.member)) return ephemeral(interaction, 'Staff only.');
        const user = interaction.options.getUser('user');
        await interaction.channel.permissionOverwrites.edit(user.id, {
            ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true
        });
        await interaction.channel.send(`<@${user.id}> was added by <@${interaction.user.id}>.`);
        return ephemeral(interaction, `Added <@${user.id}>.`);
    }

    if (sub === 'remove') {
        if (!isTicketStaff(interaction.member)) return ephemeral(interaction, 'Staff only.');
        const user = interaction.options.getUser('user');
        if (user.id === ticket.userId) return ephemeral(interaction, 'Cannot remove the ticket opener.');
        await interaction.channel.permissionOverwrites.delete(user.id);
        await interaction.channel.send(`<@${user.id}> was removed by <@${interaction.user.id}>.`);
        return ephemeral(interaction, `Removed <@${user.id}>.`);
    }

    if (sub === 'rename') {
        if (!isTicketStaff(interaction.member)) return ephemeral(interaction, 'Staff only.');
        const name = interaction.options.getString('name');
        await interaction.channel.setName(name.slice(0, 100));
        return ephemeral(interaction, 'Channel renamed.');
    }

    if (sub === 'move') {
        if (!isTicketStaff(interaction.member)) return ephemeral(interaction, 'Staff only.');
        const dest = interaction.options.getString('category');
        let parentId = getGuildConfig().categories?.[dest] || DEFAULT_TICKET_CATEGORIES[dest];
        if (!parentId) {
            parentId = await resolveTicketCategory(interaction.guild, dest);
        }
        if (!parentId) return ephemeral(interaction, 'That category is not set up.');
        await interaction.channel.setParent(parentId, { lockPermissions: false });
        await mutate((data) => {
            data.tickets[interaction.channelId].category = dest;
        });
        await interaction.channel.send(`Ticket moved to **${TICKET_CATEGORIES[dest].label}** by <@${interaction.user.id}>.`);
        return ephemeral(interaction, 'Moved.');
    }

    if (sub === 'priority') {
        if (!isTicketStaff(interaction.member)) return ephemeral(interaction, 'Staff only.');
        const level = interaction.options.getString('level');
        await mutate((data) => {
            data.tickets[interaction.channelId].priority = level;
        });
        if (level === 'high') {
            await interaction.channel.setPosition(0).catch(() => {});
        } else if (level === 'low') {
            const siblingCount = interaction.channel.parent?.children.cache.size || 20;
            await interaction.channel.setPosition(siblingCount).catch(() => {});
        }
        await sendTicketLog(interaction.guild, new EmbedBuilder()
            .setTitle(`Priority → ${PRIORITY[level].label}`)
            .setDescription(`#${String(ticket.id).padStart(4, '0')} • <#${interaction.channelId}> • <@${interaction.user.id}>`)
            .setColor(PRIORITY[level].color)
            .setTimestamp());
        return ephemeral(interaction, `Priority ${level}. Users cannot see this — the ticket moved in the category.`);
    }

    if (sub === 'close') {
        if (!isTicketStaff(interaction.member)) return ephemeral(interaction, 'Staff only.');
        const reason = interaction.options.getString('reason') || 'Closed by staff';
        return finishClose(interaction, interaction.channelId, reason);
    }
}

export async function touchTicketActivity(message) {
    const ticket = getTicket(message.channelId);
    if (!ticket || ticket.closed) return;
    // Each save rewrites the whole store, so a flood of messages saves once a minute.
    if (!ticket.warnedAt && Date.now() - ticket.lastActivity < 60_000) return;
    await mutate((data) => {
        const t = data.tickets[message.channelId];
        t.lastActivity = Date.now();
        t.warnedAt = null;
    });
}

export function startAutoClose(client) {
    trackInterval(setInterval(() => runAutoClose(client).catch((err) => console.error('[!] Autoclose:', err.message)), 5 * 60 * 1000));
}

export async function refreshOpenTicketControls(client) {
    for (const ticket of getOpenTickets()) {
        const channel = await client.channels.fetch(ticket.channelId).catch(() => null);
        if (channel) await refreshControl(channel, ticket);
    }
}

async function runAutoClose(client) {
    const now = Date.now();
    for (const ticket of getOpenTickets()) {
        const channel = await client.channels.fetch(ticket.channelId).catch(() => null);
        if (!channel) {
            // Channel deleted manually — retire the record, otherwise the
            // open-ticket limit locks the opener out forever.
            await mutate((data) => {
                if (data.tickets[ticket.channelId]) data.tickets[ticket.channelId].closed = true;
            });
            continue;
        }

        // Ground truth before any warning or closing: the channel's own last
        // message outranks the stored timestamp, which covers activity that
        // happened while the bot was down. The bot's own warning message is
        // posted right after lastActivity is stamped, so the 60s tolerance
        // never mistakes the warning itself for user activity.
        const msgMs = channel.lastMessageId ? snowflakeTime(channel.lastMessageId) : 0;
        const lastKnown = ticket.lastActivity || ticket.createdAt || 0;
        if (msgMs > lastKnown + 60_000) {
            await mutate((data) => {
                const t = data.tickets[ticket.channelId];
                if (t) { t.lastActivity = msgMs; t.warnedAt = null; }
            });
            continue;
        }

        const idle = now - lastKnown;

        if (!ticket.warnedAt && idle >= AUTO_CLOSE_MS) {
            await mutate((data) => {
                if (data.tickets[ticket.channelId]) {
                    data.tickets[ticket.channelId].warnedAt = now;
                    data.tickets[ticket.channelId].lastActivity = now;
                }
            });
            const idleDuration = formatDuration(AUTO_CLOSE_MS);
            await channel.send(`This ticket has been inactive for ${idleDuration}. It will close soon if there is no reply. <@${ticket.userId}>`);
            continue;
        }

        if (ticket.warnedAt && now - ticket.warnedAt >= AUTO_CLOSE_GRACE_MS) {
            const guild = channel.guild;
            const fakeInteraction = {
                guild,
                member: guild.members.me,
                user: client.user,
                client,
                channelId: channel.id,
                deferReply: async () => {},
                editReply: async () => {},
                replied: true,
                deferred: true
            };
            await finishClose(fakeInteraction, ticket.channelId, 'Automatically closed due to inactivity')
                .catch((err) => console.error('[!] Auto-close failed:', err.message));
        }
    }
}

export function isTicketCustomId(id) {
    return typeof id === 'string' && id.startsWith('ticket:');
}

export async function handleTicketMessage(message) {
    if (!message?.content || message.author?.bot) return false;
    const content = message.content.trim();
    if (!content.startsWith('$')) return false;

    const channelId = message.channelId;
    const ticket = getTicket(channelId);
    if (!ticket || ticket.closed) return false;

    const parts = content.slice(1).trim().split(/\s+/);
    const command = parts[0]?.toLowerCase();
    const args = parts.slice(1);
    const textArg = args.join(' ').trim();

    if (command === 'delete' || command === 'close') {
        const isOpener = message.author.id === ticket.userId;
        const staff = isTicketStaff(message.member);
        if (!staff && !isOpener) {
            await message.reply('You do not have permission to close this ticket.').catch(() => {});
            return true;
        }
        const reason = textArg || `Closed via $${command} (${message.author.tag})`;
        await finishClose(message, channelId, reason);
        return true;
    }

    if (command === 'add') {
        if (!isTicketStaff(message.member)) {
            await message.reply('Staff permission required.').catch(() => {});
            return true;
        }
        const targetUser = message.mentions.users.first() || (args[0] ? await message.client.users.fetch(args[0]).catch(() => null) : null);
        if (!targetUser) {
            await message.reply('Usage: `$add @user` or `$add <user_id>`').catch(() => {});
            return true;
        }
        await message.channel.permissionOverwrites.edit(targetUser.id, {
            ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true
        });
        await message.channel.send(`<@${targetUser.id}> added by <@${message.author.id}>.`);
        return true;
    }

    if (command === 'remove') {
        if (!isTicketStaff(message.member)) {
            await message.reply('Staff permission required.').catch(() => {});
            return true;
        }
        const targetUser = message.mentions.users.first() || (args[0] ? await message.client.users.fetch(args[0]).catch(() => null) : null);
        if (!targetUser) {
            await message.reply('Usage: `$remove @user` or `$remove <user_id>`').catch(() => {});
            return true;
        }
        if (targetUser.id === ticket.userId) {
            await message.reply('Cannot remove the ticket opener.').catch(() => {});
            return true;
        }
        await message.channel.permissionOverwrites.delete(targetUser.id);
        await message.channel.send(`<@${targetUser.id}> removed by <@${message.author.id}>.`);
        return true;
    }

    if (command === 'rename') {
        if (!isTicketStaff(message.member)) {
            await message.reply('Staff permission required.').catch(() => {});
            return true;
        }
        if (!textArg) {
            await message.reply('Usage: `$rename <channel-name>`').catch(() => {});
            return true;
        }
        const cleanName = textArg.toLowerCase().replace(/\s+/g, '-').slice(0, 100);
        await message.channel.setName(cleanName);
        await message.channel.send(`Channel renamed to **${cleanName}**.`);
        return true;
    }

    if (command === 'priority') {
        if (!isTicketStaff(message.member)) {
            await message.reply('Staff permission required.').catch(() => {});
            return true;
        }
        const level = args[0]?.toLowerCase();
        if (!['low', 'normal', 'high'].includes(level)) {
            await message.reply('Usage: `$priority <low|normal|high>`').catch(() => {});
            return true;
        }
        await mutate((data) => {
            data.tickets[channelId].priority = level;
        });
        if (level === 'high') {
            await message.channel.setPosition(0).catch(() => {});
        } else if (level === 'low') {
            const siblingCount = message.channel.parent?.children.cache.size || 20;
            await message.channel.setPosition(siblingCount).catch(() => {});
        }
        await sendTicketLog(message.guild, new EmbedBuilder()
            .setTitle(`Priority → ${PRIORITY[level].label}`)
            .setDescription(`#${String(ticket.id).padStart(4, '0')} • <#${channelId}> • <@${message.author.id}>`)
            .setColor(PRIORITY[level].color)
            .setTimestamp());
        await message.channel.send(`Priority set to **${PRIORITY[level].label}**.`);
        return true;
    }

    if (command === 'note') {
        if (!isTicketStaff(message.member)) {
            await message.reply('Staff permission required.').catch(() => {});
            return true;
        }
        if (!textArg) {
            await message.reply('Usage: `$note <staff note>`').catch(() => {});
            return true;
        }
        const noteText = textArg.slice(0, 500);
        await deleteQuietly(message);
        await mutate((data) => {
            const t = data.tickets[channelId];
            if (!t.notes) t.notes = [];
            t.notes.push({ userId: message.author.id, tag: message.author.tag, text: noteText, at: Date.now() });
        });
        await sendTicketLog(message.guild, new EmbedBuilder()
            .setTitle(`Note on #${String(ticket.id).padStart(4, '0')}`)
            .setDescription(noteText)
            .addFields({ name: 'Staff', value: `<@${message.author.id}>`, inline: true })
            .setColor(EMBED_COLOR)
            .setTimestamp());
        return true;
    }

    return false;
}

