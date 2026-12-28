import { AttachmentBuilder } from 'discord.js';

function esc(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export async function fetchAllMessages(channel) {
    const collected = [];
    let lastId;
    for (let i = 0; i < 50; i++) {
        const batch = await channel.messages.fetch({ limit: 100, ...(lastId ? { before: lastId } : {}) });
        if (batch.size === 0) break;
        collected.push(...batch.values());
        lastId = batch.last().id;
        if (batch.size < 100) break;
    }
    return collected.sort((a, b) => a.createdTimestamp - b.createdTimestamp);
}

export function buildTranscriptHtml(ticket, messages, guildName) {
    const rows = messages.map((msg) => {
        const time = new Date(msg.createdTimestamp).toISOString().replace('T', ' ').slice(0, 19);
        const files = [...msg.attachments.values()].map((a) => `<div class="file"><a href="${esc(a.url)}">${esc(a.name)}</a></div>`).join('');
        const embeds = msg.embeds.length ? `<div class="embed">${esc(msg.embeds.map((e) => e.title || e.description || '[embed]').join(' | ')).slice(0, 500)}</div>` : '';
        return `<div class="msg">
            <span class="time">${esc(time)}</span>
            <span class="author">${esc(msg.author?.tag || msg.author?.id)}</span>
            <div class="body">${esc(msg.content) || '<em>[no text]</em>'}${embeds}${files}</div>
        </div>`;
    }).join('\n');

    const form = Object.entries(ticket.form || {})
        .map(([k, v]) => `<li><strong>${esc(k)}</strong>: ${esc(v)}</li>`)
        .join('');
    const notesBlock = (ticket.notes || []).length
        ? `<div class="form"><strong>Staff notes</strong><ul>${ticket.notes.map((n) => `<li>${esc(n.tag || n.userId)}: ${esc(n.text)}</li>`).join('')}</ul></div>`
        : '';

    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<title>Ticket #${String(ticket.id).padStart(4, '0')} — ${esc(guildName)}</title>
<style>
body{margin:0;font-family:Segoe UI,Whitney,sans-serif;background:#1e1f22;color:#dbdee1}
header{background:#111214;padding:24px 32px;border-bottom:3px solid #3362dd}
h1{margin:0 0 8px;color:#fff;font-size:22px}
meta{color:#949ba4;font-size:13px}
main{max-width:900px;margin:0 auto;padding:24px}
.form{background:#2b2d31;border-radius:8px;padding:16px;margin-bottom:24px}
.msg{padding:10px 12px;border-bottom:1px solid #3f4147}
.time{color:#80848e;font-size:12px;margin-right:8px}
.author{color:#3362dd;font-weight:600}
.body{margin-top:4px;white-space:pre-wrap;word-break:break-word}
.file a{color:#00a8fc}
.embed{margin-top:6px;padding:8px;border-left:3px solid #3362dd;background:#2b2d31;color:#b5bac1;font-size:13px}
</style></head>
<body>
<header>
  <h1>Ticket #${String(ticket.id).padStart(4, '0')} — ${esc(ticket.category)}</h1>
  <div>User: ${esc(ticket.userTag || ticket.userId)} · Closed: ${esc(ticket.closeReason || '')}</div>
</header>
<main>
  <div class="form"><strong>Form</strong><ul>${form}</ul></div>
  ${notesBlock}
  ${rows || '<p>No messages.</p>'}
</main>
</body></html>`;
}

export function transcriptAttachment(ticket, html) {
    return new AttachmentBuilder(Buffer.from(html, 'utf8'), {
        name: `transcript-${String(ticket.id).padStart(4, '0')}.html`
    });
}
