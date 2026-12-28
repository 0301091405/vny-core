// Which store orders were already used for the Customer role. The bot's own
// store is wiped on every restart, so this lives in the database.
export const createLedger = (db) => ({
    // False when someone already used the order. Throws when that is unknown.
    async reserve(orderId, userId) {
        try {
            await db.insert('order_claims', { order_id: orderId, user_id: userId });
            return true;
        } catch (err) {
            if (err.code === '23505') return false;
            throw err;
        }
    },
    release: (orderId, userId) => db.remove('order_claims', { order_id: `eq.${orderId}`, user_id: `eq.${userId}` })
});
