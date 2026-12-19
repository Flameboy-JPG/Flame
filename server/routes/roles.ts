import { FastifyInstance } from "fastify";
import { and, desc, eq } from "drizzle-orm";
import { db } from "../data/db";
import { roles, userRoles, users } from "../data/schema";
import { getUserFromAccessToken } from "../lib/auth";
import {
  ALL_PERMISSIONS,
  PERMISSIONS,
  assignableBits,
  can,
  getEffectivePermissions,
  getUserRank,
  grantableBits,
  sanitizeRoleBadges,
} from "../lib/permissions";
import { broadcastUserUpdate, broadcastUserUpdates } from "../lib/userMeta";
import { writeAuditEvent, type AuditEvent } from "../lib/auditLog";
import { canModerateUser, invalidateStaffUserIds } from "../lib/moderationHierarchy";
import { LruCache, invalidateAll, invalidateUser } from "../lib/userCache";

const UNGRANTABLE = "That role carries permissions you can't grant";

// /api/roles/colors and /api/roles/top each join all of user_roles and every
// chat open asks for both, so each is kept as its response string. Not keyed
// by user: a profile edit must not empty it. Every write to roles or
// user_roles is in this file and clears it, which is what lets the staff
// member who just assigned a role see it on the refetch; the TTL only bounds
// a write site added later without the clear.
const roleMaps = new LruCache<string>("roleMaps", 2, 60_000, Date.now, false);

export async function rolesRoutes(fastify: FastifyInstance) {
  const audit = async (
    me: { id: string; username: string },
    event: Omit<AuditEvent, "actor" | "at">,
  ) => writeAuditEvent({
    ...event,
    actor: { id: me.id, username: me.username },
    at: new Date().toISOString(),
  });
  
  fastify.get("/api/me/permissions", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const bits = await getEffectivePermissions(me);
    // Sent here so the composer can grey out its image and GIF buttons.
    const [u] = await db
      .select({ mediaRevoked: users.mediaRevoked })
      .from(users)
      .where(eq(users.id, me.id))
      .limit(1);
    return reply.send({ permissions: bits, mediaRevoked: !!u?.mediaRevoked });
  });

  
  fastify.get("/api/roles", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const rows = await db
      .select()
      .from(roles)
      .orderBy(desc(roles.position), desc(roles.id));
    return reply.send(rows);
  });

  
  fastify.get("/api/users/:id/roles", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const { id } = req.params as { id: string };
    const rows = await db
      .select({
        id: roles.id,
        name: roles.name,
        color: roles.color,
        permissions: roles.permissions,
        position: roles.position,
      })
      .from(userRoles)
      .innerJoin(roles, eq(roles.id, userRoles.roleId))
      .where(eq(userRoles.userId, id))
      .orderBy(desc(roles.position));
    return reply.send(rows);
  });

  // Every role each user holds, as { userId: roleId[] }. /api/roles/top and
  // /api/roles/colors deliberately collapse to the single highest role for
  // display; this one doesn't, because filtering ("who has Moderator?") has to
  // see roles that are outranked by another the user also holds.
  fastify.get("/api/roles/members", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const rows = await db
      .select({ userId: userRoles.userId, roleId: userRoles.roleId })
      .from(userRoles);
    const out: Record<string, number[]> = {};
    for (const r of rows) (out[r.userId] ??= []).push(r.roleId);
    return reply.send(out);
  });


  fastify.get("/api/roles/colors", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const json = await roleMaps.getOrLoad("colors", async () => {
      const rows = await db
        .select({
          userId: userRoles.userId,
          color: roles.color,
          position: roles.position,
        })
        .from(userRoles)
        .innerJoin(roles, eq(roles.id, userRoles.roleId));
      const best = new Map<string, { color: string; position: number }>();
      for (const r of rows) {
        if (!r.color) continue;
        const cur = best.get(r.userId);
        if (!cur || r.position > cur.position)
          best.set(r.userId, { color: r.color, position: r.position });
      }
      const out: Record<string, string> = {};
      for (const [uid, v] of best) out[uid] = v.color;
      return JSON.stringify(out);
    });
    return reply.type("application/json").send(json);
  });

  
  
  fastify.get("/api/roles/top", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const json = await roleMaps.getOrLoad("top", async () => {
      const rows = await db
        .select({
          userId: userRoles.userId,
          name: roles.name,
          color: roles.color,
          position: roles.position,
        })
        .from(userRoles)
        .innerJoin(roles, eq(roles.id, userRoles.roleId));
      const best = new Map<
        string,
        { name: string; color: string | null; position: number }
      >();
      for (const r of rows) {
        const cur = best.get(r.userId);
        if (!cur || r.position > cur.position)
          best.set(r.userId, {
            name: r.name,
            color: r.color,
            position: r.position,
          });
      }
      return JSON.stringify(Object.fromEntries(best));
    });
    return reply.type("application/json").send(json);
  });

  
  fastify.post("/api/roles/reorder", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    if (!can(await getEffectivePermissions(me), PERMISSIONS.MANAGE_ROLES))
      return reply.status(403).send({ error: "Missing Manage Roles" });
    const items =
      (req.body as { items?: { id: number; position: number }[] })?.items ?? [];
    const myRank = await getUserRank(me);
    const current = await db
      .select({ id: roles.id, position: roles.position })
      .from(roles);
    const curPos = new Map(current.map((r) => [r.id, r.position]));
    
    
    for (const it of items) {
      const id = Number(it.id);
      const newPos = Number(it.position) || 0;
      const cur = curPos.get(id);
      if (cur === undefined || cur === newPos) continue;
      if (myRank <= cur || myRank <= newPos)
        return reply.status(403).send({
          error: "You can't reorder roles at or above your highest role",
        });
    }
    for (const it of items) {
      await db
        .update(roles)
        .set({ position: Number(it.position) || 0 })
        .where(eq(roles.id, Number(it.id)));
    }
    invalidateAll();
    roleMaps.clear();
    const changed = items.filter((it) => curPos.get(Number(it.id)) !== (Number(it.position) || 0)).length;
    if (changed)
      await audit(me, { type: "role.reordered", count: changed });
    return reply.send({ success: true });
  });

  
  fastify.post("/api/roles", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const myBits = await getEffectivePermissions(me);
    if (!can(myBits, PERMISSIONS.MANAGE_ROLES))
      return reply.status(403).send({ error: "Missing Manage Roles" });

    const body = req.body as {
      name?: string;
      color?: string;
      permissions?: number;
      position?: number;
      badges?: unknown;
    };
    const name = String(body?.name ?? "").trim().slice(0, 32);
    if (!name) return reply.status(400).send({ error: "Name required" });
    const permissions = (Number(body?.permissions) || 0) & ALL_PERMISSIONS;
    if ((permissions & ~grantableBits(myBits)) !== 0)
      return reply.status(403).send({ error: UNGRANTABLE });
    // Position is rank: a role created at or above the actor's own would
    // outrank them the moment it is assigned to someone.
    const position = Number(body?.position) || 0;
    if (position >= (await getUserRank(me)))
      return reply
        .status(403)
        .send({ error: "You can't create a role at or above your highest role" });
    const [created] = await db
      .insert(roles)
      .values({
        name,
        color: body?.color ?? null,
        permissions,
        badges: JSON.stringify(sanitizeRoleBadges(body?.badges)),
        position,
        createdAt: new Date().toISOString(),
      })
      .returning();
    roleMaps.clear();
    await audit(me, {
      type: "role.created",
      target: { label: created.name },
      changes: `permissions=${created.permissions}, position=${created.position}`,
    });
    return reply.send(created);
  });

  
  fastify.patch("/api/roles/:id", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const myBits = await getEffectivePermissions(me);
    if (!can(myBits, PERMISSIONS.MANAGE_ROLES))
      return reply.status(403).send({ error: "Missing Manage Roles" });

    const id = Number((req.params as { id: string }).id);
    const body = req.body as {
      name?: string;
      color?: string | null;
      permissions?: number;
      position?: number;
      badges?: unknown;
    };
    const patch: Record<string, unknown> = {};
    if (body.name !== undefined) patch.name = String(body.name).trim().slice(0, 32);
    if (body.color !== undefined) patch.color = body.color;
    if (body.permissions !== undefined)
      patch.permissions = (Number(body.permissions) || 0) & ALL_PERMISSIONS;
    if (body.badges !== undefined)
      patch.badges = JSON.stringify(sanitizeRoleBadges(body.badges));
    if (body.position !== undefined) patch.position = Number(body.position) || 0;
    if (Object.keys(patch).length === 0)
      return reply.status(400).send({ error: "Nothing to update" });

    const [existing] = await db
      .select({
        name: roles.name,
        position: roles.position,
        permissions: roles.permissions,
      })
      .from(roles)
      .where(eq(roles.id, id))
      .limit(1);
    if (!existing) return reply.status(404).send({ error: "Role not found" });
    // Checks the bits the role already has as well as the new ones: an edit
    // lands on every holder with no canModerateUser check, so without this a
    // manager could strip ADMINISTRATOR off an owner role placed below theirs.
    const nextPermissions =
      (patch.permissions as number | undefined) ?? existing.permissions;
    if (
      ((existing.permissions | nextPermissions) & ~grantableBits(myBits)) !== 0
    )
      return reply.status(403).send({ error: UNGRANTABLE });
    const myRank = await getUserRank(me);
    if (myRank <= existing.position)
      return reply
        .status(403)
        .send({ error: "You can't edit a role at or above your highest role" });
    if (patch.position !== undefined && (patch.position as number) >= myRank)
      return reply
        .status(403)
        .send({ error: "You can't move a role above your highest role" });

    const [updated] = await db
      .update(roles)
      .set(patch)
      .where(eq(roles.id, id))
      .returning();
    if (!updated) return reply.status(404).send({ error: "Role not found" });
    invalidateAll();
    roleMaps.clear();
    if (patch.badges !== undefined) {
      const members = await db
        .select({ userId: userRoles.userId })
        .from(userRoles)
        .where(eq(userRoles.roleId, id));
      await broadcastUserUpdates(members.map((m) => m.userId));
    }
    await audit(me, {
      type: "role.updated",
      target: { label: existing.name },
      changes: Object.keys(patch).join(", "),
    });
    return reply.send(updated);
  });

  
  fastify.delete("/api/roles/:id", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const myBits = await getEffectivePermissions(me);
    if (!can(myBits, PERMISSIONS.MANAGE_ROLES))
      return reply.status(403).send({ error: "Missing Manage Roles" });
    const id = Number((req.params as { id: string }).id);
    const [existing] = await db
      .select({
        name: roles.name,
        position: roles.position,
        permissions: roles.permissions,
      })
      .from(roles)
      .where(eq(roles.id, id))
      .limit(1);
    if (!existing) return reply.send({ success: true });
    if ((existing.permissions & ~grantableBits(myBits)) !== 0)
      return reply.status(403).send({ error: UNGRANTABLE });
    if ((await getUserRank(me)) <= existing.position)
      return reply
        .status(403)
        .send({ error: "You can't delete a role at or above your highest role" });
    await db.delete(roles).where(eq(roles.id, id));
    invalidateAll();
    roleMaps.clear();
    await audit(me, { type: "role.deleted", target: { label: existing.name } });
    return reply.send({ success: true });
  });

  
  fastify.post("/api/roles/:id/assign", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const myBits = await getEffectivePermissions(me);
    if (!can(myBits, PERMISSIONS.MANAGE_ROLES))
      return reply.status(403).send({ error: "Missing Manage Roles" });
    const roleId = Number((req.params as { id: string }).id);
    const { userId } = (req.body as { userId?: string }) ?? {};
    if (!userId) return reply.status(400).send({ error: "Missing userId" });
    const targetAccess = await canModerateUser(me, userId);
    if (!targetAccess.allowed)
      return reply.status(targetAccess.status).send({ error: targetAccess.error });
    const [role] = await db
      .select({
        name: roles.name,
        position: roles.position,
        permissions: roles.permissions,
      })
      .from(roles)
      .where(eq(roles.id, roleId))
      .limit(1);
    if (!role) return reply.status(404).send({ error: "Role not found" });
    if ((role.permissions & ~assignableBits(myBits)) !== 0)
      return reply.status(403).send({ error: UNGRANTABLE });
    if ((await getUserRank(me)) <= role.position)
      return reply
        .status(403)
        .send({ error: "You can't assign a role at or above your highest role" });
    const [u] = await db
      .select({ id: users.id, username: users.username })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!u) return reply.status(404).send({ error: "User not found" });
    try {
      await db.insert(userRoles).values({ userId, roleId });
      invalidateUser(userId);
      roleMaps.clear();
      invalidateStaffUserIds();
    } catch {

    }
    await broadcastUserUpdate(userId);
    await audit(me, {
      type: "role.assigned",
      target: { id: userId, username: u.username },
      role: role.name,
    });
    return reply.send({ success: true });
  });

  
  fastify.post("/api/roles/:id/unassign", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    if (!can(await getEffectivePermissions(me), PERMISSIONS.MANAGE_ROLES))
      return reply.status(403).send({ error: "Missing Manage Roles" });
    const roleId = Number((req.params as { id: string }).id);
    const { userId } = (req.body as { userId?: string }) ?? {};
    if (!userId) return reply.status(400).send({ error: "Missing userId" });
    const targetAccess = await canModerateUser(me, userId);
    if (!targetAccess.allowed)
      return reply.status(targetAccess.status).send({ error: targetAccess.error });
    const [role] = await db
      .select({ name: roles.name, position: roles.position })
      .from(roles)
      .where(eq(roles.id, roleId))
      .limit(1);
    if (role && (await getUserRank(me)) <= role.position)
      return reply
        .status(403)
        .send({ error: "You can't remove a role at or above your highest role" });
    await db
      .delete(userRoles)
      .where(
        and(eq(userRoles.userId, userId), eq(userRoles.roleId, roleId)),
      );
    invalidateUser(userId);
    roleMaps.clear();
    invalidateStaffUserIds();
    await broadcastUserUpdate(userId);
    const [u] = await db
      .select({ username: users.username })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    await audit(me, {
      type: "role.unassigned",
      target: { id: userId, username: u?.username },
      role: role?.name ?? String(roleId),
    });
    return reply.send({ success: true });
  });
}
