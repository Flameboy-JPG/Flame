import { FastifyInstance } from "fastify";
import { and, eq, or } from "drizzle-orm";
import { db } from "../data/db";
import { friends, userBlocks, users } from "../data/schema";
import { getUserFromAccessToken } from "../lib/auth";
import { broadcast } from "../lib/realtime";
import { invalidateFriendCache } from "../lib/activityPresence";

export async function blocksRoutes(fastify: FastifyInstance) {
  // The users the caller has blocked, newest first.
  fastify.get("/api/blocks", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const rows = await db
      .select({
        id: userBlocks.id,
        createdAt: userBlocks.createdAt,
        user: {
          id: users.id,
          username: users.username,
          display: users.display,
          pfp: users.pfp,
        },
      })
      .from(userBlocks)
      .innerJoin(users, eq(userBlocks.blockedId, users.id))
      .where(eq(userBlocks.blockerId, me.id));
    rows.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return reply.send({ blocked: rows });
  });

  // Block a user by username. Blocking is idempotent, and it tears down any
  // friendship or pending request between the two so a block is a clean cut.
  fastify.post(
    "/api/blocks",
    { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const me = await getUserFromAccessToken(req);
      if (!me) return reply.status(401).send({ error: "Unauthorized" });
      const { username, userId } =
        (req.body as { username?: string; userId?: string }) ?? {};

      const [target] = await db
        .select({ id: users.id, username: users.username })
        .from(users)
        .where(
          userId ? eq(users.id, userId) : eq(users.username, username ?? ""),
        )
        .limit(1);
      if (!target) return reply.status(404).send({ error: "User not found" });
      if (target.id === me.id)
        return reply.status(400).send({ error: "You can't block yourself" });

      // Drop any friendship / pending request in either direction.
      await db
        .delete(friends)
        .where(
          or(
            and(eq(friends.userOneId, me.id), eq(friends.userTwoId, target.id)),
            and(eq(friends.userOneId, target.id), eq(friends.userTwoId, me.id)),
          ),
        );
      invalidateFriendCache(me.id);
      invalidateFriendCache(target.id);

      const [existing] = await db
        .select({ id: userBlocks.id })
        .from(userBlocks)
        .where(
          and(
            eq(userBlocks.blockerId, me.id),
            eq(userBlocks.blockedId, target.id),
          ),
        )
        .limit(1);
      if (!existing)
        await db.insert(userBlocks).values({
          blockerId: me.id,
          blockedId: target.id,
          createdAt: new Date().toISOString(),
        });

      // The other side's friend/DM lists just changed. Their client refetches
      // on this the same way it does for friend_removed.
      broadcast(`user:${target.id}`, { type: "friend_removed", from: me.username });
      return reply.send({ success: true });
    },
  );

  // Unblock. Already-unblocked is the state the caller asked for, so it's not
  // an error (keeps a double-click from surfacing a toast).
  fastify.post(
    "/api/blocks/remove",
    { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const me = await getUserFromAccessToken(req);
      if (!me) return reply.status(401).send({ error: "Unauthorized" });
      const { userId } = (req.body as { userId?: string }) ?? {};
      if (!userId) return reply.status(400).send({ error: "Missing userId" });
      await db
        .delete(userBlocks)
        .where(
          and(
            eq(userBlocks.blockerId, me.id),
            eq(userBlocks.blockedId, userId),
          ),
        );
      return reply.send({ success: true });
    },
  );
}
