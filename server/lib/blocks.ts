import { and, eq, or } from "drizzle-orm";
import { db } from "../data/db";
import { userBlocks } from "../data/schema";

/**
 * True when either user has blocked the other. Blocking is enforced
 * symmetrically — a block in one direction cuts off DMs and friend requests
 * both ways — so callers only ever need this "either direction" check.
 */
export async function isBlockedEither(a: string, b: string): Promise<boolean> {
  const [row] = await db
    .select({ id: userBlocks.id })
    .from(userBlocks)
    .where(
      or(
        and(eq(userBlocks.blockerId, a), eq(userBlocks.blockedId, b)),
        and(eq(userBlocks.blockerId, b), eq(userBlocks.blockedId, a)),
      ),
    )
    .limit(1);
  return !!row;
}
