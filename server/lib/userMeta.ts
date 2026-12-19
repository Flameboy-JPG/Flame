import { eq } from "drizzle-orm";
import { db } from "../data/db";
import { shopItems, userEquipped, users } from "../data/schema";
import { getEffectiveBadges } from "./permissions";
import { broadcastToPresenceWatchers } from "./realtime";
import { addEquippedRow } from "./shopTags";

// Same shape as GET /api/users/:username/equipped. Every open chat page gets
// user_meta, and each one used to refetch this on receipt: on 2026-10-05 that
// was 1.48M of chat's 2.2M requests, enough to stall it. One query here
// replaces a request per client.
async function equippedFor(userId: string, usernameStyle: string | null) {
  const rows = await db
    .select({ slot: userEquipped.slot, itemId: userEquipped.itemId, payload: shopItems.payload })
    .from(userEquipped)
    .innerJoin(shopItems, eq(shopItems.id, userEquipped.itemId))
    .where(eq(userEquipped.userId, userId))
    .orderBy(userEquipped.equippedAt);
  const out: Record<string, unknown> = {};
  for (const r of rows) addEquippedRow(out, r.slot, r.itemId, r.payload);
  if (usernameStyle) {
    try {
      out.username_color = { itemId: "custom", payload: JSON.parse(usernameStyle) };
    } catch { /* ignore corrupt json */ }
  }
  return out;
}

export async function broadcastUserUpdate(userId: string): Promise<void> {
  const [u] = await db
    .select({
      id: users.id,
      username: users.username,
      pfp: users.pfp,
      badges: users.badges,
      display: users.display,
      usernameStyle: users.usernameStyle,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!u) return;
  const payload = {
    type: "user_meta",
    userId: u.id,
    // The client's equipped-item cache (decoration, username style, name tag)
    // is keyed by username, so it needs this to know whose entry went stale.
    username: u.username,
    avatarUrl: u.pfp,
    // Message headers render this, so a display-name change has to reach other
    // people's open clients the same way an avatar or badge change does.
    display: u.display,
    badges: await getEffectiveBadges(u),
    equipped: await equippedFor(u.id, u.usernameStyle),
  };
  // Only the chat page handles user_meta, on the notify socket it opts in to
  // presence with. Addressing every `user:<id>` socket also reached the
  // ActivityReporter socket of each tab and every user on another page, none
  // of which read it.
  broadcastToPresenceWatchers(payload);
}

/**
 * Fans broadcastUserUpdate over many users without starving the event loop:
 * each update is a handful of queries plus a frame to every online user, so a
 * role with hundreds of members pushed through Promise.all was one long
 * synchronous stall. Sequential, yielding every few users.
 */
export async function broadcastUserUpdates(userIds: Iterable<string>): Promise<void> {
  let n = 0;
  for (const id of userIds) {
    await broadcastUserUpdate(id);
    if (++n % 25 === 0) await new Promise((r) => setImmediate(r));
  }
}
