import { FastifyRequest } from "fastify";
import { eq } from "drizzle-orm";
import { db } from "../data/db";
import { users } from "../data/schema";
import { getTokenFromHeader, tokenDid } from "./auth";
import { activeHardwareBanAny, hwBanBlocks } from "./hardwareBans";

// Chat/social endpoints call this before doing any mutating work. Returns a
// user-visible reason string when the caller is blocked, or null when
// they're allowed through. Bans are scoped: the user can still browse the
// rest of Cherri, they just can't post/DM/join voice while either of these
// checks fires. There is no IP check; the request is where the session's
// device id comes from (see chatBlockFor).
export async function checkChatAccess(
  userId: string,
  req: FastifyRequest,
  opts: { fingerprint?: string | null } = {},
): Promise<{ reason: string; until?: string | null; appealable: boolean } | null> {
  const [u] = await db
    .select({
      chatBannedUntil: users.chatBannedUntil,
      banReason: users.banReason,
      banNoAppeal: users.banNoAppeal,
      lastFingerprint: users.lastFingerprint,
      deviceBanExempt: users.deviceBanExempt,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return chatBlockFor(u, req, opts.fingerprint);
}

/** checkChatAccess for a caller that has already read the user's row (the
 * chat send reads it once for this and for its timeout check). `req` is the
 * caller's request: the device id signed into its access token is checked
 * too, which also catches an alt that signed in on a banned browser before
 * the ban. */
export async function chatBlockFor(
  u:
    | {
        chatBannedUntil: string | null;
        banReason: string | null;
        banNoAppeal: boolean;
        lastFingerprint: string | null;
        deviceBanExempt: boolean;
      }
    | undefined,
  req?: FastifyRequest | null,
  fingerprintOverride?: string | null,
): Promise<{ reason: string; until?: string | null; appealable: boolean } | null> {
  const now = Date.now();
  if (u?.chatBannedUntil && new Date(u.chatBannedUntil).getTime() > now) {
    return {
      reason: u.banReason || "You've been banned from chat.",
      until: u.chatBannedUntil,
      appealable: !u.banNoAppeal,
    };
  }

  // An excluded account is let through whatever device it is on: the
  // exclusion is staff saying this person is not who the device ban is for.
  if (!u?.deviceBanExempt) {
    const fingerprint = fingerprintOverride ?? u?.lastFingerprint ?? null;
    // A token this server signed (any other header, say a webhook's, reads
    // as no device). One query for both keys, the browser's first: a ban on
    // the fingerprint that does not block (hwBanBlocks) must not hide one on
    // the browser behind it.
    const did = tokenDid(getTokenFromHeader(req?.headers?.authorization as string | undefined));
    const hwBan = await activeHardwareBanAny([did ? `did:${did}` : null, fingerprint]);
    if (hwBan && hwBanBlocks(hwBan)) {
      return {
        reason: hwBan.reason || "This device is banned from chat.",
        appealable: !hwBan.noAppeal,
      };
    }
  }

  return null;
}

// Separate from checkChatAccess: the standing page and friend requests call
// that one and must keep working for someone who is only timed out.
export async function checkChatTimeout(
  userId: string,
): Promise<{ until: string; reason: string | null } | null> {
  const [u] = await db
    .select({ until: users.chatMutedUntil, reason: users.muteReason })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!u?.until || new Date(u.until).getTime() <= Date.now()) return null;
  return { until: u.until, reason: u.reason ?? null };
}
