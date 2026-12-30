// Combined VNY reverse proxy: one Render URL -> Remnant backend / VNY TOOLS web / VNY HUB health.
const http = require('http');

const PORT = parseInt(process.env.PORT || '10000', 10);
const REMNANT_PORT = 10001;
const HUB_PORT = 10002;
const TOOLS_PORT = 10003;

const REMNANT_ADMIN = /^\/api\/admin\/(data|key|ban|unban|reset-hwid|note|dumps)(\/|$)/;

function chooseTarget(rawUrl) {
    const [path, query] = (rawUrl || '/').split('?');
    const suffix = query ? `?${query}` : '';
    if (path === '/hub/health') return { port: HUB_PORT, path: `/health${suffix}` };
    if (path === '/sys/remnant' || path === '/sys/oauth') return { port: REMNANT_PORT, path: rawUrl };
    if (path === '/l' || path === '/a' || path === '/h' || path === '/dump' || path === '/dashboard') {
        return { port: REMNANT_PORT, path: rawUrl };
    }
    if (path === '/app.js' || path === '/app.css') return { port: REMNANT_PORT, path: rawUrl };
    if (path.startsWith('/auth/')) return { port: REMNANT_PORT, path: rawUrl };
    if (REMNANT_ADMIN.test(path)) return { port: REMNANT_PORT, path: rawUrl };
    return { port: TOOLS_PORT, path: rawUrl };
}

const server = http.createServer((req, res) => {
    const target = chooseTarget(req.url);
    const headers = { ...req.headers, host: `127.0.0.1:${target.port}` };
    const upstream = http.request({
        hostname: '127.0.0.1',
        port: target.port,
        path: target.path,
        method: req.method,
        headers,
    }, (up) => {
        res.writeHead(up.statusCode || 502, up.headers);
        up.pipe(res);
    });
    upstream.on('error', (err) => {
        if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: `upstream ${target.port} unavailable` }));
    });
    req.pipe(upstream);
});

server.listen(PORT, '0.0.0.0', () => {
    console.log(`[proxy] listening on 0.0.0.0:${PORT} -> remnant:${REMNANT_PORT} hub:${HUB_PORT} tools:${TOOLS_PORT}`);
});
