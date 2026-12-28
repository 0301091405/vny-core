// Combined VNY reverse proxy: one Render URL -> Remnant backend / VNY TOOLS web.
const http = require('http');

const PORT = parseInt(process.env.PORT || '10000', 10);
const REMNANT_PORT = 10001;
const TOOLS_PORT = 10003;

const REMNANT_ADMIN = /^\/api\/admin\/(data|key|ban|unban|reset-hwid|note|dumps)(\/|$)/;

function choosePort(rawUrl) {
    const path = (rawUrl || '/').split('?')[0];
    if (path === '/l' || path === '/a' || path === '/h' || path === '/dump' || path === '/dashboard') {
        return REMNANT_PORT;
    }
    if (path.startsWith('/auth/')) return REMNANT_PORT;
    if (REMNANT_ADMIN.test(path)) return REMNANT_PORT;
    return TOOLS_PORT;
}

const server = http.createServer((req, res) => {
    const targetPort = choosePort(req.url);
    const headers = { ...req.headers, host: `127.0.0.1:${targetPort}` };
    const upstream = http.request({
        hostname: '127.0.0.1',
        port: targetPort,
        path: req.url,
        method: req.method,
        headers,
    }, (up) => {
        res.writeHead(up.statusCode || 502, up.headers);
        up.pipe(res);
    });
    upstream.on('error', (err) => {
        if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
        res.end(`upstream ${targetPort} error: ${err.message}`);
    });
    req.pipe(upstream);
});

server.listen(PORT, '0.0.0.0', () => {
    console.log(`[proxy] listening on 0.0.0.0:${PORT} -> remnant:${REMNANT_PORT} tools:${TOOLS_PORT}`);
});
