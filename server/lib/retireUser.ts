/**
 * Keeps a deleted account's messages in channel history instead of erasing
 * them, attributed to a permanent placeholder account.
 *
 * messages.from_user_id is NOT NULL and declared ON DELETE CASCADE, so with
 * foreign keys enforced, deleting a user would take their entire posting
 * history with it and leave conversations full of holes. Switching that column
 * to ON DELETE SET NULL would mean rebuilding the table and dropping the NOT
 * NULL, which is not something to do to a live database. Reassigning the rows
 * first gets the same result: nothing is left pointing at the deleted user, so
 * the cascade has nothing to take.
 *
 * Everything else a user owns -- coin ledger, achievements, playlists, saves,
 * inventory -- is theirs alone and is still removed with the account.
 */
import { eq, inArray } from "drizzle-orm";
import { db } from "../data/db";
import { chessReviews, messages, playPrizes, playRatingLog, playRatings, playScores, playSeats, users } from "../data/schema";
import { defaultPfp } from "./avatar";
import { MESSAGE_BATCH, inBatches } from "./messageBatches";

/** Fixed id, so the row is recognisable and can only ever exist once. */
export const DELETED_USER_ID = "deleted";
/** Real username: it has to satisfy USERNAME_REGEX so the profile route can
 * resolve it, and its presence in the users table is what stops anyone
 * registering the name. */
export const DELETED_USERNAME = "deleted";
export const DELETED_DISPLAY = "Deleted User";
const DELETED_PFP = defaultPfp("deleted");

/** Creates the placeholder account if it is missing. Safe to call on boot. */
export async function ensureDeletedUser(): Promise<void> {
  const now = new Date().toISOString();
  await db
    .insert(users)
    .values({
      id: DELETED_USER_ID,
      username: DELETED_USERNAME,
      // Not a hash of anything. Password checks compare against a stored hash,
      // and this value cannot be produced by the hasher, so no input matches.
      passwordHash: "!deleted-account-cannot-log-in",
      display: DELETED_DISPLAY,
      pfp: DELETED_PFP,
      badges: "[]",
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
}

/**
 * Reassigns a user's messages to the placeholder account. Call this before
 * deleting the account; afterwards the rows are gone and it is too late.
 *
 * Returns how many messages were moved.
 */
export async function retireUserContent(userId: string, batch = MESSAGE_BATCH): Promise<number> {
  if (userId === DELETED_USER_ID) return 0;
  await ensureDeletedUser();

  // Playables history has no foreign keys, so no cascade would ever reach it. A seat stays
  // for the week its match is kept, or other players' results would have holes in them,
  // but it stops naming them.
  await db.delete(playScores).where(eq(playScores.userId, userId));
  await db.delete(playRatings).where(eq(playRatings.userId, userId));
  // Only their own rows. A row naming them as the opponent is still what that person is owed.
  await db.delete(playRatingLog).where(eq(playRatingLog.userId, userId));
  await db.delete(chessReviews).where(eq(chessReviews.userId, userId));
  await db.delete(playPrizes).where(eq(playPrizes.userId, userId));
  await db.update(playSeats).set({ userId: null, username: null, pfp: null, name: DELETED_DISPLAY }).where(eq(playSeats.userId, userId));

  // ensureDeletedUser inserts with onConflictDoNothing, which also swallows a
  // clash on the unique username. If a real account somehow holds the name,
  // the placeholder row does not exist and reassigning to it would create the
  // exact orphans this function exists to prevent. Leave the rows alone --
  // they survive either way while foreign keys are unenforced, and this is
  // recoverable; a cascade is not.
  const [placeholder] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, DELETED_USER_ID))
    .limit(1);
  if (!placeholder) {
    console.error(
      `[retireUser] placeholder account "${DELETED_USER_ID}" is missing; ` +
        `leaving ${userId}'s messages as they are rather than orphaning them.`,
    );
    return 0;
  }

  // The stored username and avatar are what the client renders (it only falls
  // back to live user data when the author still exists), so they are rewritten
  // too -- otherwise deleted accounts would keep their name on every old post.
  //
  // In slices (see messageBatches.ts): one UPDATE over a prolific account's
  // whole history held the process for its length. A moved row no longer
  // matches from_user_id, so each slice takes the next ones, and a run that
  // dies part-way is finished by the next: the account is only deleted after
  // this returns. No ORDER BY, which would sort the whole history per slice;
  // the index hands back any `batch` of them for free.
  const slice = db
    .select({ id: messages.id })
    .from(messages)
    .where(eq(messages.fromUserId, userId))
    .limit(batch);
  return inBatches(
    batch,
    async () =>
      (
        await db
          .update(messages)
          .set({
            fromUserId: DELETED_USER_ID,
            username: DELETED_USERNAME,
            avatarUrl: DELETED_PFP,
          })
          .where(inArray(messages.id, slice))
          .returning({ id: messages.id })
      ).length,
  );
}
