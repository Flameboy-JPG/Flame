/**
 * The writes of one chat send, as one commit.
 *
 * They were three (the message, the sender's coin, the log channel's copy),
 * each its own commit on the write path every send takes, with the coin and
 * the copy trailing the message as background work.
 */
import { db } from "../data/db";
import { messages } from "../data/schema";
import { MESSAGE_EARN, earnWrite, type EarnOutcome } from "./economy";

type NewMessage = typeof messages.$inferInsert;
export type StoredMessage = typeof messages.$inferSelect;

/**
 * Stores `values`, credits the sender's message coin and, when `logCopy` is
 * given, the row it builds from the stored message. Nothing is announced here:
 * the caller broadcasts once this has returned, which is after the commit.
 *
 * The coin and the copy are allowed to fail. Each comes back null and the
 * message is stored regardless.
 */
export function storeSentMessage(
  values: NewMessage,
  logCopy?: (message: StoredMessage) => NewMessage,
): { message: StoredMessage; earned: EarnOutcome | null; logCopy: StoredMessage | null } {
  // Synchronous on purpose: an awaited query inside the callback would run
  // after bun:sqlite had already committed.
  return db.transaction((tx) => {
    const message = tx.insert(messages).values(values).returning().get();
    // Each extra runs in a savepoint. A failure undoes that extra alone (so
    // never a ledger row without its balance) and leaves the message standing.
    let earned: EarnOutcome | null = null;
    try {
      earned = tx.transaction((sp) =>
        earnWrite(sp, message.fromUserId, MESSAGE_EARN.amount, MESSAGE_EARN.reason),
      );
    } catch (error) {
      console.error("[economy] message earn failed", error);
    }
    let copy: StoredMessage | null = null;
    if (logCopy) {
      try {
        copy = tx.transaction((sp) =>
          sp.insert(messages).values(logCopy(message)).returning().get(),
        );
      } catch (error) {
        console.error("[chat-log] delivery failed", error);
      }
    }
    return { message, earned, logCopy: copy };
  });
}
