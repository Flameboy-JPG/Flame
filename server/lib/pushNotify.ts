import { eq } from "drizzle-orm";
import { db } from "../data/db";
import { pushSubscriptions } from "../data/schema";
import { readVapidKeys, sendWebPush, type VapidKeys } from "./webPush";
import { ConcurrencyGate, GateBusyError } from "./concurrencyGate";

// Bridge between chat events and the browser push service. Keys are read
// once; without them every call is a no-op, so a deploy that never set up
// VAPID behaves exactly as before.
let cachedKeys: VapidKeys | null | undefined;
export function vapidKeys(): VapidKeys | null {
  if (cachedKeys === undefined) cachedKeys = readVapidKeys();
  return cachedKeys;
}

export type MentionPush = {
  room: string;
  from: string;
  preview: string;
  everyone?: boolean;
  staff?: boolean;
};

export function mentionPushPayload(m: MentionPush): string {
  const title = m.staff
    ? `@${m.from} pinged staff in #${m.room}`
    : m.everyone
      ? `@${m.from} pinged everyone in #${m.room}`
      : `@${m.from} mentioned you in #${m.room}`;
  return JSON.stringify({
    title,
    body: m.preview,
    url: `/chat?room=${encodeURIComponent(m.room)}`,
    tag: `mention:${m.room}`,
  });
}

/** Sends to every browser the user subscribed. Dead subscriptions are
 * dropped as the push service reports them. */
export async function pushMentionToUser(userId: string, m: MentionPush): Promise<void> {
  const keys = vapidKeys();
  if (!keys) return;
  const subs = await db
    .select()
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, userId));
  if (subs.length === 0) return;
  const payload = mentionPushPayload(m);
  await Promise.all(
    subs.map(async (sub) => {
      try {
        const result = await pushGate.run(() => sendWebPush(keys, sub, payload));
        if (!result.ok && result.gone)
          await db.delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, sub.endpoint));
      } catch (err) {
        // An @everyone in a big room fans out to every subscriber at once;
        // past the queue the rest are dropped rather than held in memory.
        if (!(err instanceof GateBusyError)) console.error("[push] delivery failed", err);
      }
    }),
  );
}

// Each send is an ECDH + AES-GCM + ECDSA plus an outbound request.
const pushGate = new ConcurrencyGate(8, 200);
