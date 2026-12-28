// Messages the bot removes to protect someone, such as the proof of an anonymous
// report. Their deletion must not show up in the message log or in /snipe.
const quiet = new Set();

export const isQuiet = (messageId) => quiet.has(messageId);

export async function deleteQuietly(message) {
    quiet.add(message.id);
    setTimeout(() => quiet.delete(message.id), 60_000).unref();
    await message.delete().catch((err) => console.error('[!] Quiet delete failed:', err.message));
}
