import { FastifyInstance } from "fastify";
import { and, eq, inArray, or } from "drizzle-orm";
import { db } from "../data/db";
import { friends, users } from "../data/schema";
import { getUserFromAccessToken } from "../lib/auth";
import { broadcast } from "../lib/realtime";
import { invalidateFriendCache } from "../lib/activityPresence";
import { checkChatAccess } from "../lib/chatAccess";
import { isBlockedEither } from "../lib/blocks";
import { unlock } from "../lib/economy";
import { sql } from "drizzle-orm";

export async function friendsRoutes(fastify: FastifyInstance) {
  
  fastify.get("/api/friends", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const rows = await db
      .select()
      .from(friends)
      .where(or(eq(friends.userOneId, me.id), eq(friends.userTwoId, me.id)));

    const result: {
      friends: unknown[];
      incoming: unknown[];
      outgoing: unknown[];
    } = { friends: [], incoming: [], outgoing: [] };

    const otherIdOf = (r: (typeof rows)[number]) =>
      r.userOneId === me.id ? r.userTwoId : r.userOneId;
    const others = rows.length
      ? await db
          .select({
            id: users.id,
            username: users.username,
            display: users.display,
            pfp: users.pfp,
          })
          .from(users)
          .where(inArray(users.id, rows.map(otherIdOf)))
      : [];
    const byId = new Map(others.map((u) => [u.id, u]));

    for (const r of rows) {
      const u = byId.get(otherIdOf(r));
      if (!u) continue;
      const entry = { id: r.id, user: u, status: r.status };
      if (r.status === "accepted") result.friends.push(entry);
      else if (r.userTwoId === me.id) result.incoming.push(entry);
      else result.outgoing.push(entry);
    }
    return reply.send(result);
  });

  
  // Whether new requests to this account are accepted. Requests already
  // waiting stay waiting; this only closes the door on new ones.
  fastify.get("/api/friends/settings", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const [row] = await db
      .select({ acceptRequests: users.friendRequestsOpen })
      .from(users)
      .where(eq(users.id, me.id))
      .limit(1);
    return reply.send({ acceptRequests: row?.acceptRequests ?? true });
  });

  fastify.patch("/api/friends/settings", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const { acceptRequests } = (req.body as { acceptRequests?: unknown }) ?? {};
    if (typeof acceptRequests !== "boolean")
      return reply.status(400).send({ error: "acceptRequests must be true or false" });
    await db.update(users).set({ friendRequestsOpen: acceptRequests }).where(eq(users.id, me.id));
    return reply.send({ acceptRequests });
  });

  fastify.post("/api/friends/request", {
    config: { rateLimit: { max: 5, timeWindow: "1 minute" } },
  }, async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const blocked = await checkChatAccess(me.id, req);
    if (blocked)
      return reply.status(403).send({ error: "You are banned from chat", reason: blocked.reason });
    const { username } = (req.body as { username?: string }) ?? {};
    if (!username) return reply.status(400).send({ error: "Missing username" });

    const [target] = await db
      .select({ id: users.id, open: users.friendRequestsOpen })
      .from(users)
      .where(eq(users.username, username))
      .limit(1);
    if (!target) return reply.status(404).send({ error: "User not found" });
    if (target.id === me.id)
      return reply.status(400).send({ error: "You can't friend yourself" });
    // After the self check, before the block check: someone who closed their
    // requests is not telling you anything about a block.
    if (!target.open)
      return reply.status(403).send({ error: "This user isn't accepting friend requests" });

    // A block in either direction refuses the request. The message stays vague
    // ("can't send") rather than revealing who blocked whom.
    if (await isBlockedEither(me.id, target.id))
      return reply
        .status(403)
        .send({ error: "You can't send a friend request to this user" });

    const [existing] = await db
      .select({ id: friends.id })
      .from(friends)
      .where(
        or(
          and(
            eq(friends.userOneId, me.id),
            eq(friends.userTwoId, target.id),
          ),
          and(
            eq(friends.userOneId, target.id),
            eq(friends.userTwoId, me.id),
          ),
        ),
      )
      .limit(1);
    if (existing)
      return reply.status(409).send({ error: "Already friends or pending" });

    await db.insert(friends).values({
      userOneId: me.id,
      userTwoId: target.id,
      status: "pending",
      createdAt: new Date().toISOString(),
    });
    broadcast(`user:${target.id}`, { type: "friend_request", from: me.username });
    return reply.send({ success: true });
  });

  
  fastify.post("/api/friends/respond", {
    config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
  }, async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const { id, accept } = (req.body as { id?: number; accept?: boolean }) ?? {};
    if (!id) return reply.status(400).send({ error: "Missing id" });
    const [row] = await db
      .select()
      .from(friends)
      .where(eq(friends.id, id))
      .limit(1);
    if (!row || row.userTwoId !== me.id)
      return reply.status(404).send({ error: "Request not found" });
    if (accept)
      await db
        .update(friends)
        .set({ status: "accepted" })
        .where(eq(friends.id, id));
    else await db.delete(friends).where(eq(friends.id, id));
    invalidateFriendCache(me.id);
    invalidateFriendCache(row.userOneId);

    if (accept) {
      // Both sides just gained a friend. Fire off milestone checks for each.
      for (const uid of [me.id, row.userOneId]) {
        const [{ n = 0 } = { n: 0 }] = await db
          .select({ n: sql<number>`count(*)` })
          .from(friends)
          .where(
            sql`status = 'accepted' AND (user_one_id = ${uid} OR user_two_id = ${uid})`,
          );
        if (Number(n) >= 1) void unlock(uid, "first_friend");
        if (Number(n) >= 5) void unlock(uid, "five_friends");
      }
    }
    return reply.send({ success: true });
  });

  /**
   * Remove a friendship, in either direction and at any status.
   *
   * /respond only ever deletes a row where the caller is userTwoId (the
   * recipient), so before this there was no way to undo an accepted friendship
   * at all, and no way to take back a request you had sent -- an outgoing
   * "pending" row was permanent unless the other side acted on it, which also
   * meant /request would keep 409ing on "Already friends or pending" forever.
   *
   * Keyed by the other user's id rather than the friendship row id: the row id
   * is an internal detail the profile card never has, and matching on the pair
   * in both directions is what makes one endpoint cover unfriending,
   * cancelling, and declining.
   */
  fastify.post("/api/friends/remove", {
    config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
  }, async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const { userId } = (req.body as { userId?: string }) ?? {};
    if (!userId) return reply.status(400).send({ error: "Missing userId" });

    const [row] = await db
      .select({ id: friends.id })
      .from(friends)
      .where(
        or(
          and(eq(friends.userOneId, me.id), eq(friends.userTwoId, userId)),
          and(eq(friends.userOneId, userId), eq(friends.userTwoId, me.id)),
        ),
      )
      .limit(1);
    // Already gone is the state the caller asked for, so this is not an error
    // -- it keeps a double-click from surfacing a failure toast.
    if (!row) return reply.send({ success: true, removed: false });

    await db.delete(friends).where(eq(friends.id, row.id));
    invalidateFriendCache(me.id);
    invalidateFriendCache(userId);
    // The other side's list is now stale. Their client refetches on this the
    // same way it does for friend_request.
    broadcast(`user:${userId}`, { type: "friend_removed", from: me.username });
    return reply.send({ success: true, removed: true });
  });
}
