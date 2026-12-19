/**
 * In-memory inbox for @cherrion.top addresses.
 *
 * The Cloudflare Email Worker POSTs parsed messages to the main Fastify
 * server, which relays them here via POST /api/v1/inbound (localhost-only).
 * The cherrion.top provider reads from this store to satisfy getMail().
 *
 * TTL: messages are evicted 15 minutes after arrival — comfortably longer
 * than the RaccoonGame account-creation window, and short enough that the
 * map never grows unbounded on a long-running server.
 */

export interface StoredMail {
    from: string;
    to: string;
    subject: string;
    body: string;
    date: number;
}

const TTL_MS = 15 * 60 * 1000;
const MAX_PER_ADDRESS = 20;

// keyed by normalised lower-case address
const store = new Map<string, StoredMail[]>();

export function storeMail(mail: StoredMail): void {
    const key = mail.to.toLowerCase();
    const bucket = store.get(key) ?? [];
    bucket.push(mail);
    // cap per-address backlog so a hammered catch-all can't grow forever
    if (bucket.length > MAX_PER_ADDRESS) bucket.splice(0, bucket.length - MAX_PER_ADDRESS);
    store.set(key, bucket);
}

export function getMails(address: string): StoredMail[] {
    return store.get(address.toLowerCase()) ?? [];
}

// Sweep expired entries every minute.
setInterval(() => {
    const cutoff = Date.now() - TTL_MS;
    for (const [key, mails] of store) {
        const live = mails.filter(m => m.date > cutoff);
        if (live.length === 0) store.delete(key);
        else store.set(key, live);
    }
}, 60_000);
