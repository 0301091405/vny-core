export function parseDuration(input, fallbackMs = 60_000) {
    if (!input) return fallbackMs;
    const match = String(input).trim().match(/^(\d+)\s*(s|m|h|d)$/i);
    if (!match) return null;
    const n = parseInt(match[1], 10);
    const unit = match[2].toLowerCase();
    const map = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
    return n * map[unit];
}

export function formatDuration(ms) {
    const sec = Math.round(ms / 1000);
    if (sec < 60) return `${sec}s`;
    if (sec < 3600) return `${Math.round(sec / 60)}m`;
    if (sec < 86400) return `${Math.round(sec / 3600)}h`;
    return `${Math.round(sec / 86400)}d`;
}
