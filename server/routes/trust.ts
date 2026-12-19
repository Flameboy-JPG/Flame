import { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { db } from "../data/db";
import { users } from "../data/schema";
import { getUserFromAccessToken } from "../lib/auth";
import { writeAuditEvent } from "../lib/auditLog";
import { canModerateUser } from "../lib/moderationHierarchy";
import { PERMISSIONS, getEffectivePermissions } from "../lib/permissions";
import { requireActor } from "../lib/requireActor";
import { getTrust, parseTrustOverride, trustHint } from "../lib/trust";
import { invalidateUser } from "../lib/userCache";
import { broadcastUserUpdate } from "../lib/userMeta";

export async function trustRoutes(fastify: FastifyInstance) {
  // The caller's own standing, for the "what do I still need" line.
  fastify.get("/api/me/trust", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const trust = await getTrust(me.id, await getEffectivePermissions(me));
    return reply.send({
      trusted: trust.trusted,
      via: trust.via,
      override: trust.override,
      progress: trust.progress,
      hint: trust.trusted ? "" : trustHint(trust.progress),
    });
  });

  // Staff's word on one person: "granted" makes them trusted whatever their
  // history, "revoked" takes it away (and with it images, GIFs and the
  // trusted-only channels), null goes back to the automatic result.
  fastify.post("/api/mod/trust", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_TRUST });
    if (!me) return;
    const { userId, override } = (req.body as { userId?: string; override?: unknown }) ?? {};
    if (!userId) return reply.status(400).send({ error: "Missing userId" });
    const next = parseTrustOverride(override);
    if (next === undefined)
      return reply.status(400).send({ error: 'override must be "granted", "revoked" or null' });
    const access = await canModerateUser(me, userId);
    if (!access.allowed) return reply.status(access.status).send({ error: access.error });
    const [target] = await db
      .select({ username: users.username })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!target) return reply.status(404).send({ error: "User not found" });
    await db.update(users).set({ trustOverride: next }).where(eq(users.id, userId));
    invalidateUser(userId);
    // The checkmark beside their name is a badge, so open chats need the new list.
    await broadcastUserUpdate(userId);
    await writeAuditEvent({
      type: "account.trust_changed",
      actor: { id: me.id, username: me.username },
      target: { id: userId, username: target.username },
      changes: next ?? "automatic",
      at: new Date().toISOString(),
    });
    return reply.send({ ok: true, override: next });
  });
}
