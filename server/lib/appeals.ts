import { createHash } from "crypto";
import { eq } from "drizzle-orm";
import { db } from "../data/db";
import { users } from "../data/schema";
import { activeHardwareBan } from "./hardwareBans";

/** Identifies one ban instance: a new ban on the same account has a new
 * expiry, and a re-banned device a new created_at, so each gets one appeal. */
export const accountBanKey = (userId: string, until: string) => `acct:${userId}:${until}`;
// Hashed: the key is returned with the appeal rows, and a full fingerprint
// must not reach the client from a field nobody reads.
export const deviceBanKey = (fingerprint: string, createdAt: string) =>
  `hw:${createHash("sha256").update(`${fingerprint}:${createdAt}`).digest("hex")}`;

export interface AppealBan {
  key: string;
  reason: string | null;
}

/**
 * The ban an appeal is about, as it stands right now: the account's if the
 * named account is banned, else the device's. Null when neither is, in which
 * case the appeal is unkeyed (nothing to limit, nothing to show).
 */
export async function currentBanForAppeal(
  username: string | null,
  fingerprint: string | null,
): Promise<AppealBan | null> {
  if (username) {
    const [u] = await db
      .select({ id: users.id, until: users.chatBannedUntil, reason: users.banReason })
      .from(users)
      .where(eq(users.username, username))
      .limit(1);
    if (u?.until && new Date(u.until).getTime() > Date.now())
      return { key: accountBanKey(u.id, u.until), reason: u.reason };
  }
  if (fingerprint) {
    const hw = await activeHardwareBan(fingerprint);
    if (hw) return { key: deviceBanKey(fingerprint, hw.createdAt), reason: hw.reason };
  }
  return null;
}
