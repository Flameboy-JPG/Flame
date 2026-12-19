import { randomBytes } from "crypto";
import { hashToken } from "./auth";
import { EMAIL_VERIFY_TTL_HOURS } from "../config/constants";

export const VERIFY_SENDS_PER_HOUR = 3;
const HOUR_MS = 3_600_000;

/** The raw token goes in the mail; only its hash is stored, so a read of the
 * table cannot be turned into verified accounts. */
export function newVerifyToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString("hex");
  return { token, tokenHash: hashToken(token) };
}

export function verifyExpiry(now = Date.now()): string {
  return new Date(now + EMAIL_VERIFY_TTL_HOURS * HOUR_MS).toISOString();
}

export function isVerifyLive(
  row: { expiresAt: string; usedAt: string | null },
  now = Date.now(),
): boolean {
  return !row.usedAt && new Date(row.expiresAt).getTime() > now;
}

// In memory on purpose: a restart gives a person a fresh three, which costs
// nothing next to the mail provider's own caps.
const sends = new Map<string, number[]>();

/** True and counts the send when the user is under the cap. */
export function takeVerifySend(userId: string, now = Date.now()): boolean {
  const recent = (sends.get(userId) ?? []).filter((t) => now - t < HOUR_MS);
  if (recent.length >= VERIFY_SENDS_PER_HOUR) {
    sends.set(userId, recent);
    return false;
  }
  recent.push(now);
  sends.set(userId, recent);
  if (sends.size > 5000) {
    for (const [id, ts] of sends) if (ts.every((t) => now - t >= HOUR_MS)) sends.delete(id);
  }
  return true;
}

/** Gives back a slot when the mail never left, so a provider outage does not
 * burn the person's three. */
export function refundVerifySend(userId: string): void {
  sends.get(userId)?.pop();
}

export function resetVerifySends(): void {
  sends.clear();
}
