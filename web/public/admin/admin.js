// Every value reaches the page through textContent or attributes, never as HTML:
// usernames are chosen by strangers.
const app = document.getElementById('app');
const SVG = 'http://www.w3.org/2000/svg';

function fill(node, props, children) {
    for (const [key, value] of Object.entries(props || {})) {
        if (value === undefined || value === null || value === false) continue;
        if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
        else if (key === 'value' || key === 'checked') node[key] = value;
        else node.setAttribute(key, value === true ? '' : value);
    }
    node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
    return node;
}
const h = (tag, props, ...children) => fill(document.createElement(tag), props, children);
const s = (tag, props, ...children) => fill(document.createElementNS(SVG, tag), props, children);

// Lucide outlines
const ICONS = {
    overview: 'M3 3v16a2 2 0 0 0 2 2h16M8 17v-3M13 17V9M18 17V5',
    members: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
    restore: 'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5M12 7v5l4 2',
    blocks: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M4.9 4.9l14.2 14.2',
    events: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
    admins: 'M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z',
    settings: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M2 14h4M10 8h4M18 16h4'
};
const icon = (name) => s('svg', { class: 'icon', viewBox: '0 0 24 24', 'aria-hidden': 'true' }, s('path', { d: ICONS[name] }));

const number = (n) => Number(n || 0).toLocaleString('en-GB');
const plural = (n, one, many = `${one}s`) => `${number(n)} ${Number(n) === 1 ? one : many}`;
const date = (value, withTime = true) => new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}) });
function ago(value) {
    const seconds = Math.round((new Date(value) - Date.now()) / 1000);
    const format = new Intl.RelativeTimeFormat('en', { numeric: 'auto', style: 'short' });
    for (const [unit, size] of [['year', 31536000], ['month', 2592000], ['day', 86400], ['hour', 3600], ['minute', 60]]) {
        if (Math.abs(seconds) >= size) return format.format(Math.trunc(seconds / size), unit);
    }
    return 'just now';
}
const avatar = (user, big) => h('img', {
    class: big ? 'avatar big' : 'avatar',
    alt: '',
    loading: 'lazy',
    src: user.avatar ? `https://cdn.discordapp.com/avatars/${user.user_id || user.id}/${user.avatar}.png?size=${big ? 128 : 64}` : '/logo.svg'
});
const state = (tone, label, title) => h('span', { class: `state ${tone}`, title }, label);

class ApiError extends Error {}
async function api(path, { method = 'GET', body } = {}) {
    const res = await fetch(`/api/admin${path}`, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined
    }).catch(() => { throw new ApiError('The server did not answer. Check your connection'); });
    if (res.status === 401) {
        login();
        throw new ApiError('Your session ended');
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(data?.error || `Error ${res.status}`);
    return data;
}

function toast(message, bad) {
    document.querySelector('.toast')?.remove();
    const node = h('div', { class: bad ? 'toast bad' : 'toast', role: 'status' }, message);
    // An open dialog sits above everything else, so the toast has to live in it.
    ([...document.querySelectorAll('dialog[open]')].at(-1) || document.body).append(node);
    setTimeout(() => node.remove(), bad ? 7000 : 3500);
}

// Runs an action with its button disabled and reports failures.
async function run(button, action, success) {
    button.disabled = true;
    try {
        const result = await action();
        if (success) toast(success);
        return result ?? true;
    } catch (err) {
        toast(err.message, true);
        return null;
    } finally {
        button.disabled = false;
    }
}

const newestEvent = async () => (await api('/pulse')).event;

// Asks for the newest activity every 4 seconds and redraws when there is some.
// A redraw every minute keeps waiting roles and "2 min ago" right. When redraw
// returns false it was not a good moment, and the next round tries again.
async function follow(alive, seen, redraw) {
    for (let round = 1; ; round += 1) {
        await new Promise((resolve) => setTimeout(resolve, 4000));
        if (!alive()) return;
        if (document.hidden) continue;
        try {
            const event = await newestEvent();
            if (event === seen && round % 15) continue;
            if (alive() && await redraw() !== false) seen = event;
        } catch { /* The next round tries again. */ }
    }
}
const live = () => state('good', 'Live', 'New members and activity show up on their own');

function openDialog(content, drawer) {
    const dialog = h('dialog', { class: drawer ? 'drawer' : null }, content);
    dialog.addEventListener('close', () => dialog.remove());
    dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
    document.body.append(dialog);
    dialog.showModal();
    return dialog;
}

function ask({ title, text, action, danger = true, reason = false }) {
    return new Promise((resolve) => {
        const input = reason ? h('input', { maxlength: 300, placeholder: 'Optional' }) : null;
        let answer = null;
        const dialog = openDialog(h('form', {
            method: 'dialog',
            onsubmit: () => { answer = { reason: input?.value || '' }; }
        },
        h('h2', {}, title), h('p', { class: 'soft' }, text),
        h('div', { class: 'form' },
            input && h('label', { class: 'field' }, h('span', {}, 'Reason'), input),
            h('div', { class: 'row end' },
                h('button', { class: 'btn plain', type: 'button', onclick: () => dialog.close() }, 'Cancel'),
                h('button', { class: `btn ${danger ? 'danger' : 'primary'}` }, action)))));
        dialog.addEventListener('close', () => resolve(answer));
    });
}

const EVENTS = {
    verified: 'verified', reverified: 'verified again', revoked: 'withdrew permission',
    refused_blocked: 'was refused, blocked account', refused_banned: 'was refused, banned from the server',
    refused_new_account: 'was refused, account too new', refused_no_avatar: 'was refused, no profile picture', role_granted: 'was given the role', role_removed: 'lost the role',
    blocked: 'was blocked', unblocked: 'was unblocked', deleted: 'A member record was deleted',
    admin_login: 'opened the dashboard', admin_added: 'can now open the dashboard', admin_removed: 'can no longer open the dashboard', settings: 'Settings changed', exported: 'Member list exported',
    restore_started: 'Restore started', restore_done: 'Restore finished', restore_failed: 'Restore stopped', restore_cancelled: 'Restore cancelled',
    panel_published: 'Verification message posted'
};
const eventText = (event) => {
    const subject = event.username || event.user_id;
    const label = EVENTS[event.type] || event.type;
    return `${subject ? `${subject} ${label}` : label}${event.detail ? `: ${event.detail}` : ''}`;
};
const eventList = (events) => (events.length
    ? h('ul', { class: 'events' }, events.map((event) => h('li', {}, h('span', {}, eventText(event)),
        h('time', { class: 'muted', title: date(event.created_at) }, ago(event.created_at)))))
    : h('p', { class: 'soft' }, 'Nothing here yet'));

const PROBLEMS = {
    paused: ['warn', 'Verification is off. Turn it on in Settings'],
    bot_offline: ['bad', 'The bot worker has been silent for 3 minutes. Restores and waiting roles continue when it is back'],
    no_panel: ['warn', 'The verification message is not posted yet. Post it in Settings'],
    no_role: ['bad', 'No member role is set, so nobody gets a role. Choose one in Settings'],
    no_manage_roles: ['bad', 'The bot needs the Manage Roles permission'],
    no_invite: ['warn', 'The bot needs the Create Invite permission to add people who are not in the server'],
    role_missing: ['bad', 'The member role was deleted in Discord. Choose another one in Settings'],
    role_above_bot: ['bad', 'The member role sits above the bot, so it cannot be given. Move the bot role higher in Discord, under Server Settings, Roles'],
    role_staff_permissions: ['bad', 'The member role has staff permissions. Everyone who verifies would get them'],
    discord_unreachable: ['bad', 'Discord did not answer, or the bot is not in the server']
};
const notices = (health) => (health.length
    ? h('ul', { class: 'notices' }, health.map((key) => h('li', {}, state(PROBLEMS[key][0], PROBLEMS[key][1]))))
    : null);

const head = (title, ...actions) => h('header', { class: 'head' }, h('h1', {}, title), h('div', { class: 'row' }, actions));
const table = (heads, rows) => h('div', { class: 'table' }, h('table', {}, h('thead', {}, h('tr', {}, heads)), h('tbody', {}, rows)));

/* Overview */

// Daily bars. The last 7 days carry the accent, the days before stay neutral.
function chart(series) {
    const width = 720; const height = 280; const left = 32; const bottom = 24; const top = 8;
    const peak = Math.max(4, ...series.map((d) => d.n));
    const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000].find((n) => peak / n <= 4) || Math.ceil(peak / 4);
    const max = Math.ceil(peak / step) * step;
    const y = (n) => top + (height - top - bottom) * (1 - n / max);
    const slot = (width - left) / series.length;
    const day = (value, options) => new Date(`${value}T12:00:00`).toLocaleDateString('en-GB', options);
    const tip = h('div', { class: 'tip', hidden: true });
    const box = h('div', { class: 'chart' });
    const svg = s('svg', { viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: 'none', role: 'group', 'aria-label': 'New verifications per day, last 30 days' });
    const labels = [];

    for (let n = 0; n <= max; n += step) {
        svg.append(s('line', { class: 'grid', x1: left, x2: width, y1: y(n), y2: y(n), 'vector-effect': 'non-scaling-stroke' }));
        labels.push([0, y(n), number(n), 'start']);
    }
    series.forEach((d, i) => {
        const x = left + i * slot + 2;
        const w = slot - 4;
        const barTop = d.n ? Math.min(y(d.n), y(0) - 2) : y(0);
        const r = Math.min(4, y(0) - barTop);
        const show = () => {
            tip.replaceChildren(h('strong', {}, plural(d.n, 'new member')), h('div', { class: 'muted small' }, day(d.day, { day: 'numeric', month: 'long', weekday: 'long' })));
            tip.hidden = false;
            tip.style.left = `${Math.min(Math.max(((x + w / 2) / width) * box.clientWidth, 88), box.clientWidth - 88)}px`;
            tip.style.top = `${Math.max(barTop, 48)}px`;
        };
        const hide = () => { tip.hidden = true; };
        svg.append(
            s('rect', { class: 'hit', x: left + i * slot, y: top, width: slot, height: height - top - bottom, role: 'img', tabindex: d.n ? 0 : null, 'aria-label': `${day(d.day, { day: 'numeric', month: 'long' })}: ${d.n}`, onpointerenter: show, onpointerleave: hide, onfocus: show, onblur: hide }),
            s('path', { class: i >= series.length - 7 ? 'bar recent' : 'bar', 'pointer-events': 'none', d: d.n ? `M${x} ${y(0)}V${barTop + r}q0 ${-r} ${r} ${-r}H${x + w - r}q${r} 0 ${r} ${r}V${y(0)}Z` : 'M0 0' })
        );
        if ((series.length - 1 - i) % 7 === 0) labels.push([x + w / 2, height, day(d.day, { day: 'numeric', month: 'short' }), i === series.length - 1 ? 'end' : 'middle']);
    });
    // Text is drawn at its real size in a second layer, because the bars stretch.
    const text = s('svg', { 'aria-hidden': 'true' });
    new ResizeObserver(() => {
        text.replaceChildren(...labels.map(([x, yy, label, anchor]) => s('text', {
            x: anchor === 'start' ? 0 : anchor === 'end' ? box.clientWidth : (x / width) * box.clientWidth,
            y: anchor === 'start' ? yy + 4 : yy - 4,
            'text-anchor': anchor
        }, label)));
    }).observe(box);
    box.append(svg, h('div', { class: 'labels' }, text), tip);
    return box;
}

async function overview(view, alive) {
    const seen = await newestEvent();
    const known = new Set();
    await drawOverview(view, known);
    await follow(alive, seen, () => drawOverview(view, known));
}

async function drawOverview(view, known) {
    const { stats, newest, events, health } = await api('/overview');
    const fresh = new Set(known.size ? newest.map((m) => m.user_id).filter((id) => !known.has(id)) : []);
    newest.forEach((m) => known.add(m.user_id));
    const tableOpen = view.querySelector('details')?.open;
    const change = stats.last7 - stats.prev7;
    const group = (label, count, filter) => h('li', {}, h('a', {
        href: filter === 'blocks' ? '#blocks' : '#members',
        onclick: () => { if (filter !== 'blocks') Object.assign(memberQuery, { q: '', filter, page: 0 }); }
    }, label, h('strong', {}, number(count))));
    view.replaceChildren(...[
        head('Overview', live()),
        notices(health),
        h('section', { class: 'split' },
            h('div', { class: 'stack' },
                h('div', { class: 'card' },
                    h('div', { class: 'lead' },
                        h('div', {}, h('div', { class: 'figure' }, number(stats.total)), h('p', { class: 'soft' }, Number(stats.total) === 1 ? 'verified member' : 'verified members')),
                        h('dl', {},
                            h('div', {}, h('dt', {}, 'Last 7 days'), h('dd', {}, number(stats.last7)), h('div', { class: 'soft' }, change === 0 ? 'same as the 7 before' : `${number(Math.abs(change))} ${change > 0 ? 'more' : 'fewer'} than the 7 before`)),
                            h('div', {}, h('dt', {}, 'Can be restored'), h('dd', {}, number(stats.restorable)), h('div', { class: 'soft' }, `${stats.total ? Math.round((stats.restorable / stats.total) * 100) : 0}% of members`)))),
                    chart(stats.series),
                    h('details', { open: tableOpen }, h('summary', {}, 'Show as table'),
                        h('div', { class: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Day'), h('th', {}, 'New members'))),
                            h('tbody', {}, [...stats.series].reverse().map((d) => h('tr', {}, h('td', {}, date(`${d.day}T12:00:00`, false)), h('td', {}, number(d.n))))))))),
                h('div', { class: 'card' }, h('h2', {}, 'Activity'), eventList(events.filter((e) => e.type !== 'verified').slice(0, 5)))),
            h('div', { class: 'stack' },
                h('div', { class: 'card' }, h('h2', {}, 'Newest members'), newest.length
                    ? h('div', { class: 'people' }, newest.map((m) => h('button', { class: fresh.has(m.user_id) ? 'fresh' : null, onclick: () => memberDrawer(m.user_id, () => {}) }, avatar(m), h('span', {}, m.global_name || m.username), h('time', { class: 'muted', title: date(m.verified_at) }, ago(m.verified_at)))))
                    : h('p', { class: 'soft' }, 'Nobody has verified yet')),
                h('div', { class: 'card' }, h('h2', {}, 'Where members stand'), h('ul', { class: 'groups' },
                    group('In the server', stats.in_guild, 'in_guild'), group('Left', stats.total - stats.in_guild, 'left'),
                    group('Withdrew permission', stats.revoked, 'revoked'), group('Role not given', stats.role_issue, 'role_issue'),
                    group('Blocked accounts', stats.blocked, 'blocks')))))
    ].filter(Boolean));
}

/* Members */

const ROLE = {
    granted: ['good', 'Member'], pending: ['warn', 'Role on its way'], failed: ['bad', 'Role not given'], removed: ['bad', 'Role removed']
};
function memberState(m) {
    if (m.blocked) return state('bad', 'Blocked');
    if (m.status === 'revoked') return state('bad', 'Withdrew permission', 'They removed the app from their Discord account and cannot be restored');
    if (!m.in_guild) return state('idle', 'Left');
    return state(...ROLE[m.role_state], m.role_error);
}

const memberQuery = { q: '', filter: 'all', sort: 'newest', page: 0 };

async function members(view, alive) {
    const seen = await newestEvent();
    const known = new Set();
    const picked = new Set();
    const list = h('div', {});
    const count = h('span', { class: 'soft' });
    let latest = 0;

    const select = (key, options) => h('select', {
        'aria-label': key === 'filter' ? 'Filter' : 'Sort',
        onchange: (event) => { memberQuery[key] = event.target.value; memberQuery.page = 0; load(); }
    }, options.map(([value, label]) => h('option', { value, selected: memberQuery[key] === value }, label)));

    let timer;
    const search = h('input', {
        type: 'search', placeholder: 'Username or ID', 'aria-label': 'Search members', value: memberQuery.q,
        oninput: (event) => {
            clearTimeout(timer);
            timer = setTimeout(() => { memberQuery.q = event.target.value; memberQuery.page = 0; load(); }, 250);
        }
    });

    async function bulk(button, action, label, text) {
        const answer = await ask({ title: `${label}: ${plural(picked.size, 'member')}`, text, action: label, danger: action !== 'grant_role', reason: action === 'block' });
        if (!answer) return;
        const result = await run(button, () => api('/bulk', { method: 'POST', body: { action, ids: [...picked], reason: answer.reason } }));
        if (!result) return;
        toast(result.failed.length ? `${result.done} done, ${result.failed.length} failed: ${result.failed[0].error}` : `Done for ${plural(result.done, 'member')}`, result.failed.length > 0);
        load();
    }

    // quiet: a redraw nobody asked for, so it never disturbs a selection.
    async function load(quiet = false) {
        const ticket = ++latest;
        let data;
        try {
            data = await api(`/members?${new URLSearchParams(memberQuery)}`);
        } catch (err) {
            if (!quiet) toast(err.message, true);
            return false;
        }
        // A slower, older search must not replace a newer one.
        if (ticket !== latest || (quiet && picked.size)) return false;
        picked.clear();
        const focused = list.contains(document.activeElement) ? document.activeElement.closest('tr')?.dataset.id : null;
        const fresh = new Set(quiet ? data.rows.map((m) => m.user_id).filter((id) => !known.has(id)) : []);
        data.rows.forEach((m) => known.add(m.user_id));
        count.textContent = plural(data.total, 'member');

        const bar = h('div', { class: 'bulk', hidden: true });
        const all = h('input', { type: 'checkbox', 'aria-label': 'Select everyone on this page' });
        const rows = data.rows.map((m) => {
            const box = h('input', { type: 'checkbox', 'aria-label': `Select ${m.username}` });
            const row = h('tr', { class: fresh.has(m.user_id) ? 'link fresh' : 'link', 'data-id': m.user_id, onclick: () => memberDrawer(m.user_id, () => load()) },
                h('td', { class: 'pick', onclick: (event) => event.stopPropagation() }, box),
                h('td', {}, h('div', { class: 'person' }, avatar(m), h('div', {},
                    h('button', { type: 'button' }, m.global_name || m.username), h('span', { class: 'muted small' }, m.username)))),
                h('td', {}, memberState(m)),
                h('td', { class: 'wide soft' }, date(m.verified_at)),
                h('td', { class: 'wide soft' }, date(m.account_created_at, false)),
                h('td', { class: 'wide muted' }, m.user_id));
            box.addEventListener('change', () => { mark(m.user_id, box, row); paint(); });
            return { box, row, id: m.user_id };
        });
        const mark = (id, box, row) => {
            if (box.checked) picked.add(id); else picked.delete(id);
            row.classList.toggle('picked', box.checked);
        };
        const paint = () => {
            all.checked = picked.size === rows.length;
            all.indeterminate = picked.size > 0 && picked.size < rows.length;
            bar.hidden = !picked.size;
            const button = (action, label, text) => h('button', { class: `btn ${action === 'grant_role' ? '' : 'danger'}`, onclick: (event) => bulk(event.currentTarget, action, label, text) }, label);
            bar.replaceChildren(h('span', {}, `${picked.size} selected`),
                button('grant_role', 'Give role', 'Everyone selected gets the member role again.'),
                button('block', 'Block', 'They lose the member role, cannot verify again and are left out of restores.'),
                button('delete', 'Delete record', 'The record and the permission to restore them are deleted for good. Discord roles stay as they are.'));
        };
        all.addEventListener('change', () => { rows.forEach(({ id, box, row }) => { box.checked = all.checked; mark(id, box, row); }); paint(); });

        const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
        const turn = (delta) => () => { memberQuery.page += delta; load(); };
        list.replaceChildren(
            data.rows.length
                ? table([h('th', { class: 'pick' }, all), h('th', {}, 'Member'), h('th', {}, 'Status'), h('th', { class: 'wide' }, 'Verified'), h('th', { class: 'wide' }, 'Account created'), h('th', { class: 'wide' }, 'Discord ID')], rows.map((r) => r.row))
                : h('div', { class: 'card empty' }, memberQuery.q || memberQuery.filter !== 'all' ? 'No member matches this search' : 'Nobody has verified yet'),
            ...(pages > 1 ? [h('nav', { class: 'pager', 'aria-label': 'Pages' },
                h('button', { class: 'btn', disabled: data.page === 0, onclick: turn(-1) }, 'Previous'),
                h('span', { class: 'soft' }, `${data.page + 1} of ${pages}`),
                h('button', { class: 'btn', disabled: data.page + 1 >= pages, onclick: turn(1) }, 'Next'))] : []),
            bar);
        if (focused) list.querySelector(`tr[data-id="${focused}"] .person button`)?.focus();
        return true;
    }

    view.replaceChildren(
        head('Members', live(), count, h('button', {
            class: 'btn',
            onclick: () => { location.href = `/api/admin/export?${new URLSearchParams({ q: memberQuery.q, filter: memberQuery.filter })}`; }
        }, 'Download CSV')),
        h('div', { class: 'tools' }, search,
            select('filter', [['all', 'Everyone'], ['in_guild', 'In the server'], ['left', 'Left'], ['role_issue', 'Role not given'], ['revoked', 'Withdrew permission'], ['new_account', 'New accounts'], ['blocked', 'Blocked']]),
            select('sort', [['newest', 'Newest first'], ['oldest', 'Oldest first'], ['name', 'By name'], ['youngest', 'Youngest account']])),
        list);
    await load();
    await follow(alive, seen, () => (picked.size ? false : load(true)));
}

async function memberDrawer(id, changed) {
    const body = h('div', {}, h('p', { class: 'muted' }, 'Loading'));
    const dialog = openDialog(body, true);
    const load = async () => {
        let data;
        try { data = await api(`/members/${id}`); } catch (err) {
            body.replaceChildren(h('div', { class: 'form' }, h('p', { class: 'soft' }, err.message), h('button', { class: 'btn', onclick: () => dialog.close() }, 'Close')));
            return;
        }
        const { member: m, events, block, live } = data;
        const act = (action, success, question) => async (event) => {
            const button = event.currentTarget;
            const answer = question ? await ask(question) : {};
            if (!answer) return;
            const result = await run(button, () => api(`/members/${id}`, { method: 'POST', body: { action, reason: answer.reason } }), success);
            if (!result) return;
            if (action === 'check') toast(result.active ? 'Permission is valid, they can be restored' : 'They withdrew permission');
            changed();
            if (action === 'delete') dialog.close(); else load();
        };
        const name = m.global_name || m.username;
        const pair = (label, value) => [h('dt', {}, label), h('dd', {}, value)];
        body.replaceChildren(
            h('div', { class: 'person' }, avatar(m, true), h('div', {}, h('h2', {}, name), h('span', { class: 'soft' }, m.username)),
                h('button', { class: 'btn plain close', onclick: () => dialog.close() }, 'Close')),
            h('dl', { class: 'pairs' },
                pair('Status', memberState(m)),
                m.role_error ? pair('Role error', m.role_error) : [],
                block ? pair('Block reason', block.reason || 'None given') : [],
                pair('Discord ID', m.user_id),
                pair('Account created', `${date(m.account_created_at, false)} (${ago(m.account_created_at)})`),
                pair('First verified', date(m.verified_at)),
                pair('Last verified', date(m.last_verified_at)),
                live ? pair('Joined server', date(live.joined_at)) : pair('Left server', m.left_at ? date(m.left_at) : 'Unknown'),
                live ? pair('Roles', live.roles.join(', ') || 'None') : []),
            h('div', { class: 'row' },
                h('button', { class: 'btn', onclick: act('grant_role', 'Role given') }, 'Give role'),
                h('button', { class: 'btn', onclick: act('remove_role', 'Role removed') }, 'Remove role'),
                h('button', { class: 'btn', onclick: act('check') }, 'Check permission'),
                block
                    ? h('button', { class: 'btn', onclick: async (event) => { if (await run(event.currentTarget, () => api(`/blocks/${id}`, { method: 'DELETE' }), 'Unblocked')) { changed(); load(); } } }, 'Unblock')
                    : h('button', { class: 'btn danger', onclick: act('block', 'Member blocked', { title: `Block ${name}?`, text: 'They lose the member role, cannot verify again and are left out of restores.', action: 'Block', reason: true }) }, 'Block'),
                h('button', { class: 'btn danger', onclick: act('delete', 'Record deleted', { title: `Delete the record for ${name}?`, text: 'The record and the permission to restore them are deleted for good. Their Discord role stays as it is.', action: 'Delete record' }) }, 'Delete record')),
            h('h3', {}, 'History'), eventList(events));
    };
    await load();
}

/* Restore */

const FAILURES = { revoked: 'Withdrew permission', banned: 'Banned in that server', guild_limit: 'Reached Discord\'s server limit', blocked: 'Blocked' };
const JOBS = { pending: ['warn', 'Waiting for the bot'], running: ['warn', 'Running'], done: ['good', 'Finished'], cancelled: ['idle', 'Cancelled'], failed: ['bad', 'Stopped'] };

const roleOptions = (roles, chosen) => roles.map((r) => h('option', { value: r.id, disabled: Boolean(r.problem), selected: r.id === chosen },
    r.name + (r.problem === 'above_bot' ? ' (above the bot)' : r.problem ? ' (staff permissions)' : '')));

async function restore(view, alive) {
    const [first, guilds] = await Promise.all([api('/restores'), api('/guilds')]);
    const jobs = h('div', { class: 'jobs' });
    const estimate = h('p', { class: 'soft' });
    const roles = h('select', { disabled: true }, h('option', { value: '' }, 'No role'));
    const left = h('input', { type: 'checkbox', onchange: () => updateEstimate() });
    const confirm = h('input', { autocomplete: 'off' });
    const start = h('button', { class: 'btn primary', disabled: true }, 'Start restore');
    let stats = first.stats;
    let active = false;

    const target = h('select', {
        onchange: async () => {
            roles.replaceChildren(h('option', { value: '' }, 'No role'));
            roles.disabled = true;
            check();
            if (!target.value) return;
            const chosen = target.value;
            const options = await run(target, () => api(`/guilds/${chosen}`));
            if (!options || target.value !== chosen) return;
            roles.append(...roleOptions(options.roles));
            roles.disabled = false;
        }
    }, h('option', { value: '' }, 'Choose a server'), guilds.map((g) => h('option', { value: g.id }, g.main ? `${g.name} (main server)` : g.name)));

    const guildName = () => guilds.find((g) => g.id === target.value)?.name || '';
    const check = () => {
        confirm.placeholder = guildName();
        start.disabled = active || !target.value || confirm.value.trim() !== guildName().trim();
    };
    confirm.addEventListener('input', check);
    const updateEstimate = () => {
        const n = left.checked ? stats.restorable : stats.restorable_present;
        const minutes = Math.ceil(n / 50);
        estimate.textContent = n ? `Adds ${plural(n, 'member')}, about ${minutes < 90 ? plural(minutes, 'minute') : plural(Math.round(minutes / 60), 'hour')}` : 'Nobody can be added yet';
    };

    function jobCard(job) {
        const done = job.total - job.pending;
        const segment = (kind, n) => { const node = h('i', { class: kind }); node.style.width = `${job.total ? (n / job.total) * 100 : 0}%`; return node; };
        const live = job.status === 'pending' || job.status === 'running';
        const actions = [
            job.failed ? h('button', { class: 'btn', onclick: (event) => showFailures(event.currentTarget, job) }, 'Show who was not added') : null,
            live ? h('button', { class: 'btn danger', onclick: async (event) => {
                const button = event.currentTarget;
                const answer = await ask({ title: 'Stop this restore?', text: 'Members already added stay in the server. The rest are not added.', action: 'Stop restore' });
                if (answer && await run(button, () => api(`/restores/${job.id}/cancel`, { method: 'POST', body: {} }), 'Restore stopped')) refresh();
            } }, 'Stop') : null
        ].filter(Boolean);
        return h('article', { class: 'card' },
            h('div', { class: 'title' }, h('div', {}, h('h2', {}, job.target_guild_name), h('span', { class: 'muted' }, date(job.created_at))), state(...JOBS[job.status])),
            h('div', { class: 'progress', role: 'progressbar', 'aria-valuenow': done, 'aria-valuemax': job.total, 'aria-label': 'Progress' },
                segment('done', job.added), segment('same', job.already), segment('fail', job.failed)),
            h('p', { class: 'soft' }, `${number(done)} of ${number(job.total)} done: ${number(job.added)} added, ${number(job.already)} already there, ${number(job.failed)} not added`),
            job.error ? h('p', { class: 'soft' }, `Reason: ${job.error}`) : null,
            actions.length ? h('div', { class: 'row actions' }, actions) : null);
    }

    async function showFailures(button, job) {
        const items = await run(button, () => api(`/restores/${job.id}/failures`));
        if (!items) return;
        const dialog = openDialog([h('h2', {}, 'Not added'),
            h('div', { class: 'scroll' }, h('table', {}, h('tbody', {}, items.map((item) => h('tr', {}, h('td', {}, item.verify_members?.username || item.user_id), h('td', { class: 'soft' }, FAILURES[item.error] || item.error)))))),
            h('div', { class: 'row end' }, h('button', { class: 'btn', onclick: () => dialog.close() }, 'Close'))]);
    }

    let signature = '';
    function paint(data) {
        stats = data.stats;
        active = data.jobs.some((job) => job.status === 'pending' || job.status === 'running');
        // Redraw only on change, so focus and hover survive the polling.
        if (JSON.stringify(data.jobs) !== signature) {
            signature = JSON.stringify(data.jobs);
            jobs.replaceChildren(...(data.jobs.length ? data.jobs.map(jobCard) : [h('div', { class: 'card empty' }, 'No restore has been run yet')]));
        }
        updateEstimate();
        check();
    }
    async function refresh() {
        try { paint(await api('/restores')); } catch (err) { toast(err.message, true); }
    }

    start.addEventListener('click', async () => {
        const name = guildName();
        const job = await run(start, () => api('/restores', { method: 'POST', body: { guild_id: target.value, role_id: roles.value, include_left: left.checked, confirm: confirm.value } }), `Restore to ${name} started`);
        if (job) { confirm.value = ''; await refresh(); } else check();
    });

    view.replaceChildren(...[
        head('Restore'),
        notices(first.health.filter((key) => key === 'bot_offline')),
        h('section', { class: 'split' }, jobs,
            h('div', { class: 'card' }, h('h2', {}, 'New restore'), h('div', { class: 'form' },
                h('p', { class: 'soft' }, 'Adds verified members to another server. The bot has to be in it. ', h('a', { href: first.inviteUrl, target: '_blank', rel: 'noopener' }, 'Invite the bot')),
                h('label', { class: 'field' }, h('span', {}, 'Server'), target),
                h('label', { class: 'field' }, h('span', {}, 'Role to give'), roles),
                h('label', { class: 'check' }, left, h('span', {}, 'Include members who left'), h('span', { class: 'muted small' }, 'Needed after a mass kick. Also adds people who left on their own')),
                estimate,
                h('label', { class: 'field' }, h('span', {}, 'Type the server name to confirm'), confirm),
                start)))
    ].filter(Boolean));
    paint(first);

    while (alive()) {
        await new Promise((resolve) => setTimeout(resolve, 5000));
        if (alive() && active && !document.hidden) await refresh();
    }
}

/* Blocked, activity, settings */

async function blocks(view) {
    const rows = await api('/blocks');
    const reload = () => blocks(view).catch((err) => toast(err.message, true));
    const id = h('input', { placeholder: '17 to 20 digits', inputmode: 'numeric' });
    const reason = h('input', { placeholder: 'Optional', maxlength: 300 });
    view.replaceChildren(head('Blocked'), h('section', { class: 'split' },
        rows.length ? table([h('th', {}, 'Account'), h('th', {}, 'Reason'), h('th', { class: 'wide' }, 'Blocked'), h('th', { 'aria-label': 'Actions' })], rows.map((b) => h('tr', {},
            h('td', {}, h('div', {}, b.username || 'Never verified'), h('span', { class: 'muted small' }, b.user_id)),
            h('td', { class: 'soft' }, b.reason || 'None given'), h('td', { class: 'wide soft' }, date(b.created_at)),
            h('td', {}, h('button', { class: 'btn', onclick: async (event) => { if (await run(event.currentTarget, () => api(`/blocks/${b.user_id}`, { method: 'DELETE' }), 'Unblocked')) reload(); } }, 'Unblock')))))
            : h('div', { class: 'card empty' }, 'No account is blocked'),
        h('form', { class: 'card', onsubmit: async (event) => {
            event.preventDefault();
            if (await run(event.submitter, () => api('/blocks', { method: 'POST', body: { user_id: id.value.trim(), reason: reason.value } }), 'Account blocked')) reload();
        } }, h('h2', {}, 'Block an account'), h('div', { class: 'form' },
            h('p', { class: 'soft' }, 'A blocked account cannot verify and is left out of restores. It is not banned from the server.'),
            h('label', { class: 'field' }, h('span', {}, 'Discord ID'), id),
            h('label', { class: 'field' }, h('span', {}, 'Reason'), reason),
            h('button', { class: 'btn primary' }, 'Block')))));
}

async function activity(view, alive) {
    const seen = await newestEvent();
    const list = h('div', { class: 'card' });
    const rows = [];
    const more = h('button', { class: 'btn' }, 'Show older');
    async function load() {
        const page = await api(`/events${rows.length ? `?before=${rows.at(-1).id}` : ''}`);
        rows.push(...page);
        list.replaceChildren(eventList(rows));
        more.hidden = page.length < 100;
    }
    more.addEventListener('click', () => run(more, load));
    await load();
    view.replaceChildren(head('Activity', live()), list, h('div', { class: 'pager' }, more));
    await follow(alive, seen, async () => {
        const page = await api('/events');
        rows.unshift(...page.filter((event) => !rows.length || event.id > rows[0].id));
        list.replaceChildren(eventList(rows));
    });
}

async function admins(view) {
    const data = await api('/admins');
    const reload = () => admins(view).catch((err) => toast(err.message, true));
    const id = h('input', { placeholder: '17 to 20 digits', inputmode: 'numeric' });
    const name = (user) => user.global_name || user.username || 'Unknown account';
    const row = (user, owner) => h('tr', {},
        h('td', {}, h('div', { class: 'person' }, avatar(user), h('div', {}, h('div', {}, name(user)), h('span', { class: 'muted small' }, user.user_id)))),
        h('td', { class: 'wide' }, owner ? 'Owner' : 'Admin'),
        h('td', { class: 'wide soft' }, owner ? 'Set on Render' : date(user.created_at)),
        h('td', { class: 'end' }, owner || !data.canEdit ? null : h('button', { class: 'btn danger', onclick: async (event) => {
            const button = event.currentTarget;
            const answer = await ask({ title: `Remove ${name(user)}?`, text: 'They lose access to the dashboard at once.', action: 'Remove' });
            if (answer && await run(button, () => api(`/admins/${user.user_id}`, { method: 'DELETE' }), 'Admin removed')) reload();
        } }, 'Remove')));
    view.replaceChildren(head('Admins'), h('section', { class: 'split' },
        table([h('th', {}, 'Account'), h('th', { class: 'wide' }, 'Access'), h('th', { class: 'wide' }, 'Added'), h('th', { 'aria-label': 'Actions' })],
            [...data.owners.map((user) => row(user, true)), ...data.admins.map((user) => row(user, false))]),
        data.canEdit
            ? h('form', { class: 'card', onsubmit: async (event) => {
                event.preventDefault();
                const result = await run(event.submitter, () => api('/admins', { method: 'POST', body: { user_id: id.value.trim() } }));
                if (result) { toast(`${result.name} can now open the dashboard`); reload(); }
            } }, h('h2', {}, 'Add an admin'), h('div', { class: 'form' },
                h('p', { class: 'soft' }, 'An admin can see members, block them, run restores and change settings. Only owners can add or remove admins.'),
                h('label', { class: 'field' }, h('span', {}, 'Discord ID'), id, h('span', { class: 'muted small' }, 'In Discord, right-click the person and choose Copy User ID')),
                h('button', { class: 'btn primary' }, 'Add admin')))
            : h('div', { class: 'card soft' }, 'Only owners can add or remove admins')));
}

// Bold and underline as Discord shows them, enough for the preview.
function rich(text) {
    let bold = false;
    let line = false;
    return text.split(/(\*\*|__)/).map((part) => {
        if (part === '**') { bold = !bold; return null; }
        if (part === '__') { line = !line; return null; }
        return part ? h('span', { class: [bold && 'bold', line && 'line'].filter(Boolean).join(' ') || null }, part) : null;
    });
}

async function settings(view) {
    const data = await api('/settings');
    const { custom, defaults } = data;
    const field = (label, control, note) => h('label', { class: 'field' }, h('span', {}, label), control, note && h('span', { class: 'muted small' }, note));
    const check = (checked, label, note) => {
        const input = h('input', { type: 'checkbox', checked });
        return [input, h('label', { class: 'check' }, input, h('span', {}, label), note && h('span', { class: 'muted small' }, note))];
    };
    const channels = (chosen, none) => h('select', {}, h('option', { value: '' }, none),
        data.options.channels.map((c) => h('option', { value: c.id, selected: c.id === chosen }, `#${c.name}`)));

    const [enabled, enabledRow] = check(data.enabled, 'Accept new verifications', 'Members who already verified are not affected');
    const role = h('select', {}, h('option', { value: '' }, 'None'), roleOptions(data.options.roles, data.role_id));
    const age = h('input', { type: 'number', min: 0, max: 365, value: data.min_account_age_days, required: true });
    const [picture, pictureRow] = check(custom.require_avatar, 'Require a profile picture', 'Accounts without one are refused');
    const [join, joinRow] = check(custom.join_missing, 'Add people who are not in the server', 'When off, they have to join with an invite');

    const text = h('textarea', { rows: 12, maxlength: 3500, value: custom.panel_text });
    const button = h('input', { maxlength: 40, value: custom.panel_button });
    const footer = h('input', { maxlength: 200, value: custom.panel_footer });
    const color = h('input', { type: 'color', value: custom.panel_color });
    const image = h('input', { type: 'url', maxlength: 500, placeholder: 'https://', value: custom.panel_image });
    const [logo, logoRow] = check(custom.panel_logo, 'Show the logo');

    const next = h('input', { type: 'url', maxlength: 500, placeholder: data.website, value: custom.redirect_url });
    const dm = h('textarea', { rows: 3, maxlength: 1500, placeholder: 'Off', value: custom.dm_text });
    const log = channels(data.log_channel_id, 'Off');
    const [refused, refusedRow] = check(custom.log_refused, 'Also log refused attempts');
    const [tell, tellRow] = check(custom.tell_member, 'Tell members why they were refused', 'In a direct message. If theirs are closed, the bot mentions them in the verification channel and deletes that after a minute');

    const preview = h('div', { class: 'message' });
    const paint = () => {
        preview.style.setProperty('--edge', color.value);
        preview.replaceChildren(
            h('div', { class: 'embed' }, logo.checked && h('img', { src: '/logo.svg', alt: '', width: 56, height: 56 }),
                h('div', { class: 'body' }, rich(text.value.trim() || defaults.panel_text)),
                image.value && h('div', { class: 'banner' }, 'Banner image'),
                footer.value.trim() && h('div', { class: 'small foot' }, footer.value.trim())),
            h('span', { class: 'press' }, button.value.trim() || defaults.panel_button));
    };

    const where = h('div', { class: 'soft' });
    const channel = channels(data.panel_channel_id, 'Choose a channel');
    const showWhere = ({ panel_channel_id: channelId, panel_message_id: messageId }) => where.replaceChildren(messageId
        ? h('a', { href: `https://discord.com/channels/${data.guildId}/${channelId}/${messageId}`, target: '_blank', rel: 'noopener' }, 'Open the message in Discord')
        : 'Not posted yet');
    const post = h('button', { class: 'btn', type: 'button', onclick: async () => {
        if (!channel.value) { toast('Choose a channel first', true); return; }
        const answer = await ask({ title: 'Post the message again?', text: `A new message goes to ${channel.selectedOptions[0].textContent} with the saved text. The old one is deleted.`, action: 'Post', danger: false });
        const result = answer && await run(post, () => api('/panel', { method: 'POST', body: { channel_id: channel.value } }), 'Message posted');
        if (result) showWhere(result);
    } }, 'Post again');

    const bar = h('div', { class: 'bulk', hidden: true }, h('span', {}, 'Unsaved changes'),
        h('button', { class: 'btn plain', type: 'button', onclick: () => settings(view).catch((err) => toast(err.message, true)) }, 'Discard'),
        h('button', { class: 'btn primary' }, 'Save'));
    const changed = () => { bar.hidden = false; paint(); };
    const reset = () => {
        text.value = defaults.panel_text; button.value = defaults.panel_button; footer.value = defaults.panel_footer;
        color.value = defaults.panel_color; image.value = defaults.panel_image; logo.checked = defaults.panel_logo;
        changed();
    };

    const form = h('form', { class: 'split', onsubmit: async (event) => {
        event.preventDefault();
        const result = await run(event.submitter, () => api('/settings', { method: 'PUT', body: {
            enabled: enabled.checked, role_id: role.value, log_channel_id: log.value, min_account_age_days: Number(age.value),
            custom: {
                panel_text: text.value, panel_button: button.value, panel_footer: footer.value, panel_color: color.value, panel_image: image.value, panel_logo: logo.checked,
                redirect_url: next.value, dm_text: dm.value, require_avatar: picture.checked, join_missing: join.checked, log_refused: refused.checked, tell_member: tell.checked
            }
        } }));
        if (!result) return;
        bar.hidden = true;
        toast(result.warning || 'Settings saved', Boolean(result.warning));
    } },
    h('div', { class: 'stack' },
        h('section', { class: 'card' }, h('h2', {}, 'Rules'), h('div', { class: 'form' },
            enabledRow,
            field('Member role', role, 'Given to everyone who verifies. Roles with staff permissions cannot be chosen'),
            field('Minimum account age in days', age, 'Younger Discord accounts are refused. 0 means no limit'),
            pictureRow, joinRow)),
        h('section', { class: 'card' }, h('h2', {}, 'Message in Discord'), h('div', { class: 'form' },
            field('Text', text, '**bold** and __underline__ work as in Discord'),
            h('div', { class: 'pair' }, field('Button', button), field('Color', color)),
            field('Footer', footer, 'Leave empty for none'),
            field('Banner image', image, 'A link to an image. Leave empty for none'),
            logoRow,
            h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: reset }, 'Use the default message')))),
        h('section', { class: 'card' }, h('h2', {}, 'After verifying'), h('div', { class: 'form' },
            field('Page that opens', next, 'Leave empty for the main website'),
            field('Direct message to the member', dm, 'Sent once, after the first verification. {user} mentions them. Leave empty for none'),
            tellRow,
            field('Log channel', log, 'Every verification is posted there'), refusedRow)),
        bar),
    h('aside', { class: 'card aside' }, h('h2', {}, 'Preview'), preview,
        h('div', { class: 'form' }, where, field('Channel', channel), post)));
    form.addEventListener('input', (event) => { if (event.target !== channel) changed(); });
    showWhere(data);
    paint();
    view.replaceChildren(head('Settings'), form);
}

/* Shell */

const VIEWS = {
    overview: ['Overview', overview], members: ['Members', members], restore: ['Restore', restore],
    blocks: ['Blocked', blocks], events: ['Activity', activity], admins: ['Admins', admins], settings: ['Settings', settings]
};
let current = 0;

const SIGN_IN = {
    no_access: 'This Discord account has no access. Ask an owner to add it, or sign in with another account',
    unfinished: 'Sign in was not finished. Try again'
};

function login() {
    current += 1;
    const problem = SIGN_IN[new URLSearchParams(location.search).get('problem')];
    document.querySelectorAll('dialog').forEach((dialog) => dialog.close());
    app.replaceChildren(h('main', { class: 'login' }, h('img', { src: '/logo.svg', alt: '', width: 720, height: 720 }), h('h1', {}, 'Verification dashboard'),
        h('p', { class: problem ? 'bad' : null, role: problem ? 'alert' : null }, problem || 'Only authorized Discord accounts can sign in'), h('a', { class: 'btn primary', href: '/login/admin' }, 'Sign in with Discord')));
}

async function open(main, nav) {
    const key = VIEWS[location.hash.slice(1)] ? location.hash.slice(1) : 'overview';
    const ticket = ++current;
    const view = h('div', {});
    nav.querySelectorAll('a').forEach((a) => (a.hash === `#${key}` ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
    document.title = `${VIEWS[key][0]} · Verification`;
    main.replaceChildren(view);
    try {
        await VIEWS[key][1](view, () => ticket === current);
    } catch (err) {
        if (ticket !== current) return;
        view.replaceChildren(head(VIEWS[key][0]), h('div', { class: 'card empty' }, h('p', {}, err.message), h('button', { class: 'btn', onclick: () => open(main, nav) }, 'Try again')));
    }
}

async function boot() {
    let me;
    try { me = await api('/me'); } catch (err) {
        if (!app.querySelector('.login')) app.replaceChildren(h('p', { class: 'boot' }, err.message));
        return;
    }
    if (location.search) history.replaceState(null, '', location.pathname + location.hash);
    const main = h('main', { class: 'view' });
    const nav = h('nav', { class: 'nav', 'aria-label': 'Sections' }, Object.entries(VIEWS).map(([key, [label]]) => h('a', { href: `#${key}` }, icon(key), label)));
    app.replaceChildren(h('div', { class: 'shell' }, h('aside', { class: 'side' },
        h('div', { class: 'brand' }, h('img', { src: '/logo.svg', alt: '', width: 24, height: 24 }), me.brand), nav,
        h('div', { class: 'who' }, avatar(me), h('span', {}, me.name))), main));
    window.addEventListener('hashchange', () => open(main, nav));
    open(main, nav);
}

boot();
