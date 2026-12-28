// Keeps a copy of the store in the database. Render gives the container an empty
// disk on every start, so the local file alone forgets everything.
//
// Three rules keep the copy safe:
// - Nothing is written before the saved copy has been read. A database that is
//   down at start must never lead to an empty store replacing the real one.
// - One running bot owns the row. During a deploy the old and the new container
//   overlap for a moment, and the old one must not write over the new one.
// - Commands do not wait for the database. Changes are collected and sent
//   shortly after, and sent again if that fails.
import { randomUUID } from 'node:crypto';

const ROW = { id: 'eq.main' };

// Postgres refuses both of these inside json, and one bad message would then
// block every later save.
const clean = (_, value) => (typeof value === 'string' ? value.toWellFormed().replaceAll('\0', '') : value);
export const toText = (value) => JSON.stringify(value, clean);

// read: returns the store as text. adopt: takes a copy that arrived late.
export function createRemote(db, { read, adopt, saveMs = 1_000, retryMs = 15_000, reclaimMs = 5 * 60_000 }) {
    const me = randomUUID();
    let owner = false;
    let saved = '';
    let timer = null;
    let running = Promise.resolve();

    const later = (fn, ms) => setTimeout(fn, ms).unref();

    async function claim() {
        const [row] = await db.update('bot_store', ROW, { owner: me }, 'data');
        if (!row) throw new Error('the bot_store row is missing');
        return row.data;
    }

    async function save() {
        const text = read();
        if (!owner || text === saved) return;
        const rows = await db.update('bot_store', { ...ROW, owner: `eq.${me}` }, { data: JSON.parse(text), updated_at: new Date().toISOString() }, 'id');
        if (rows.length) {
            saved = text;
            return;
        }
        owner = false;
        console.log('[+] Store: a newer copy of the bot saves from now on');
        // Normally this one is stopped within a minute. If it is still here the
        // newer one failed to start, so this one has the real state.
        later(async () => {
            try {
                await claim();
                owner = true;
                console.log('[+] Store: saving again, the newer copy is gone');
                schedule();
            } catch (err) {
                console.error('[!] Store reclaim:', err.message);
            }
        }, reclaimMs);
    }

    function flush() {
        clearTimeout(timer);
        timer = null;
        running = running.then(save).catch((err) => {
            console.error('[!] Store not saved to the database, trying again:', err.message);
            schedule(retryMs);
        });
        return running;
    }

    function schedule(ms = saveMs) {
        if (owner && !timer) timer = later(flush, ms);
    }

    // Returns the saved copy, or null when the database cannot be reached. In
    // that case it keeps trying and hands the copy to `adopt` once it arrives.
    async function load(tries = 3) {
        for (let i = 1; i <= tries; i += 1) {
            try {
                const data = await claim();
                owner = true;
                return data;
            } catch (err) {
                console.error(`[!] Store read ${i}/${tries}:`, err.message);
                if (i < tries) await new Promise((r) => setTimeout(r, Math.min(retryMs, 2_000)));
            }
        }
        const again = async () => {
            try {
                const data = await claim();
                adopt(data);
                owner = true;
                console.log('[+] Store: saved copy arrived late and is in use');
                schedule();
            } catch {
                later(again, retryMs);
            }
        };
        later(again, retryMs);
        return null;
    }

    return { load, schedule, flush };
}
