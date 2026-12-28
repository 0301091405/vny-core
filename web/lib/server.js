// Serves the site from a plain Node HTTP server: files from public/, everything
// else through the app. The bot mounts this on the server it already runs.
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { SECURITY_HEADERS } from './http.js';
import { clientKey, createLimiter } from './limit.js';

const ROOT = fileURLToPath(new URL('../public', import.meta.url));
const TYPES = {
    '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8'
};
const MAX_BODY = 64 * 1024;
const FILE_HEADERS = {
    ...SECURITY_HEADERS,
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' https://cdn.discordapp.com; font-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    'X-Robots-Tag': 'noindex'
};

async function sendFile(pathname, res) {
    const file = pathname === '/admin' || pathname === '/admin/' ? join(ROOT, 'admin', 'index.html') : normalize(join(ROOT, pathname));
    const type = TYPES[extname(file)];
    if (!type || !file.startsWith(ROOT + sep)) return false;
    const body = await readFile(file).catch(() => null);
    if (!body) return false;
    res.writeHead(200, {
        'Content-Type': type,
        'Cache-Control': type === 'font/woff2' ? 'public, max-age=31536000, immutable' : 'no-cache',
        ...FILE_HEADERS
    });
    res.end(body);
    return true;
}

export function createSite(env) {
    const app = createApp(env);
    // Generous for people behind one shared address, low enough to stop a flood.
    const mayAsk = createLimiter(600, 60_000);
    const maySignIn = createLimiter(30, 60_000);
    return async function site(req, res) {
        try {
            const url = new URL(req.url, 'http://site');
            const visitor = clientKey(req);
            if (!mayAsk(visitor) || (url.pathname.startsWith('/callback') && !maySignIn(visitor))) {
                res.writeHead(429, { ...SECURITY_HEADERS, 'Retry-After': '60', 'Content-Type': 'application/json', Connection: 'close' });
                res.end('{"error":"Too many requests. Wait a minute and try again"}');
                return;
            }
            if (req.method === 'GET' && await sendFile(url.pathname, res)) return;

            const chunks = [];
            let size = 0;
            for await (const chunk of req) {
                size += chunk.length;
                if (size > MAX_BODY) {
                    res.writeHead(413, { Connection: 'close' });
                    res.end();
                    return;
                }
                chunks.push(chunk);
            }
            const reply = await app(new Request(url, {
                method: req.method,
                headers: Object.entries(req.headers).filter(([, value]) => typeof value === 'string'),
                body: req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(chunks)
            }));
            const headers = Object.fromEntries(reply.headers);
            delete headers['set-cookie'];
            const cookies = reply.headers.getSetCookie();
            res.writeHead(reply.status, cookies.length ? { ...headers, 'set-cookie': cookies } : headers);
            res.end(Buffer.from(await reply.arrayBuffer()));
        } catch (err) {
            // A malformed request must never reach the bot process as a crash.
            console.error('[!] Site request:', err.message);
            if (!res.headersSent) res.writeHead(400);
            res.end();
        }
    };
}
