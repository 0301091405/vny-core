// Counts calls per key in memory, in windows of a fixed length. Starting a new
// window drops everything, so a flood of keys cannot fill the memory for long.
const MAX_KEYS = 50_000;

export function createLimiter(max, windowMs) {
    let hits = new Map();
    let end = 0;
    return function allow(key) {
        const now = Date.now();
        if (now >= end) {
            hits = new Map();
            end = now + windowMs;
        }
        const count = (hits.get(key) || 0) + 1;
        if (count === 1 && hits.size >= MAX_KEYS) return true;
        hits.set(key, count);
        return count <= max;
    };
}

// Cloudflare sits in front of Render and overwrites this header, so a visitor
// cannot choose it. One IPv6 customer owns a whole /64, so that is one visitor.
export function clientKey(req) {
    const ip = String(req.headers['cf-connecting-ip'] || req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    return ip.includes(':') ? ip.split('::')[0].split(':').slice(0, 4).join(':') : ip;
}
