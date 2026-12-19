/**
 * Bulk writes to `messages`, a slice at a time.
 *
 * bun:sqlite is synchronous, so one DELETE over a whole log channel holds the
 * process (every socket and every timer in it) until the last row is gone,
 * and each row also passes through the search-index trigger. Sliced, the same
 * work is a run of short stalls with the event loop turning in between.
 *
 * Each slice commits on its own, so the whole is no longer atomic. A caller
 * orders its steps so a crash part-way leaves what the next attempt picks up:
 * the rows still to do must still match the caller's WHERE.
 */
import { and, desc, eq, gte, inArray, ne, notInArray } from "drizzle-orm";
import { db } from "../data/db";
import { channels, messageReactions, messages } from "../data/schema";
import { CHERRIBOT_ID } from "./cherribot";
import { messageIdBound } from "./messageDates";

// About 10 to 30 ms a slice for a delete on a development laptop, measured on
// a 300k-row table with the search index attached.
export const MESSAGE_BATCH = 2000;

/** Calls `step` until it reports fewer than `batch` rows, letting the event
 * loop run between calls. Returns the total. */
export async function inBatches(batch: number, step: () => Promise<number>): Promise<number> {
  let total = 0;
  for (;;) {
    const done = await step();
    total += done;
    if (done < batch) return total;
    // More is due: let the requests waiting behind this slice in first.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/** Deletes every message in a room, oldest first. Returns how many. */
export function deleteRoomMessages(room: string, batch = MESSAGE_BATCH): Promise<number> {
  const slice = db
    .select({ id: messages.id })
    .from(messages)
    .where(eq(messages.room, room))
    .orderBy(messages.id)
    .limit(batch);
  return inBatches(
    batch,
    async () =>
      (await db.delete(messages).where(inArray(messages.id, slice)).returning({ id: messages.id })).length,
  );
}

// Every deleted row is a `delete` frame to every socket in its channel, and
// chat runs close to saturation at peak: a ban clears the recent burst, not a
// history.
export const RECENT_DELETE_CAP = 200;

const recentColumns = {
  id: messages.id,
  room: messages.room,
  fromUserId: messages.fromUserId,
  username: messages.username,
  content: messages.content,
  imageUrl: messages.imageUrl,
  trackShareJson: messages.trackShareJson,
  sharedPlaylistId: messages.sharedPlaylistId,
  partyInviteJson: messages.partyInviteJson,
  linkCheckJson: messages.linkCheckJson,
  pollId: messages.pollId,
};
export type RecentMessage = Pick<typeof messages.$inferSelect, keyof typeof recentColumns>;

/** Deletes the newest `cap` channel messages `userId` sent at or after
 * `sinceIso`, `batch` at a time, handing each deleted slice to `onSlice`
 * before the next one starts. Server channels only: DMs share this table
 * (their room is a conversation id) and are not in `channels`. Never touches
 * CherriBot's rows or `skipRooms`. Returns how many. */
export async function deleteRecentUserMessages(
  userId: string,
  sinceIso: string,
  opts: {
    skipRooms: string[];
    onSlice: (rows: RecentMessage[]) => void | Promise<void>;
    cap?: number;
    batch?: number;
  },
): Promise<number> {
  const { skipRooms, onSlice, cap = RECENT_DELETE_CAP, batch = MESSAGE_BATCH } = opts;
  if (userId === CHERRIBOT_ID) return 0;
  // The id bound lets the (from_user_id, room) index seek instead of reading
  // every message a long-time member ever sent to filter on sent_at.
  const fromId = await messageIdBound(sinceIso);
  const rows = (await db
    .select(recentColumns)
    .from(messages)
    .where(
      and(
        eq(messages.fromUserId, userId),
        ne(messages.fromUserId, CHERRIBOT_ID),
        gte(messages.id, fromId),
        gte(messages.sentAt, sinceIso),
        inArray(messages.room, db.select({ name: channels.name }).from(channels)),
        skipRooms.length ? notInArray(messages.room, skipRooms) : undefined,
      ),
    )
    .orderBy(desc(messages.id))
    .limit(cap)) satisfies RecentMessage[];
  return inBatches(batch, async () => {
    const slice = rows.splice(0, batch);
    if (!slice.length) return 0;
    const ids = slice.map((row) => row.id);
    await db.delete(messageReactions).where(inArray(messageReactions.messageId, ids));
    const gone = new Set(
      (await db.delete(messages).where(inArray(messages.id, ids)).returning({ id: messages.id })).map((r) => r.id),
    );
    await onSlice(slice.filter((row) => gone.has(row.id)));
    return slice.length;
  });
}

/** Rewrites the avatar copied onto every message a user sent. Returns how many changed. */
export function setMessageAvatars(userId: string, avatarUrl: string, batch = MESSAGE_BATCH): Promise<number> {
  // A rewritten row no longer matches, which is what moves the slice on.
  const slice = db
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.fromUserId, userId), ne(messages.avatarUrl, avatarUrl)))
    .limit(batch);
  return inBatches(
    batch,
    async () =>
      (await db.update(messages).set({ avatarUrl }).where(inArray(messages.id, slice)).returning({ id: messages.id }))
        .length,
  );
}
