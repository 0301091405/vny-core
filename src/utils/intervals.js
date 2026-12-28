/**
 * Shared interval registry for graceful shutdown.
 * All setInterval() calls throughout the bot should use trackInterval()
 * so they can be cleaned up on SIGINT/SIGTERM.
 */

const tracked = [];

export function trackInterval(id) {
    tracked.push(id);
    return id;
}

export function clearAllIntervals() {
    for (const id of tracked) clearInterval(id);
    tracked.length = 0;
}
