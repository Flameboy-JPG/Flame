import { FastifyInstance } from "fastify";
import { and, desc, eq } from "drizzle-orm";
import { db } from "../data/db";
import { customBadges, roleCustomBadges, roles, userRoles } from "../data/schema";
import { getUserFromAccessToken } from "../lib/auth";
import {
  ALLOWED_BADGE_ICONS,
  HEX_COLOR_RE,
  PERMISSIONS,
  can,
  getEffectivePermissions,
  MAX_NAME_TAGS,
} from "../lib/permissions";
import { broadcastUserUpdates } from "../lib/userMeta";
import { writeAuditEvent, type AuditEvent } from "../lib/auditLog";
import { invalidateAll } from "../lib/userCache";

const MAX_TITLE_LENGTH = 24;

async function broadcastToRoleMembers(roleId: number) {
  const members = await db
    .select({ userId: userRoles.userId })
    .from(userRoles)
    .where(eq(userRoles.roleId, roleId));
  await broadcastUserUpdates(members.map((m) => m.userId));
}

export async function customBadgesRoutes(fastify: FastifyInstance) {
  const audit = async (
    me: { id: string; username: string },
    event: Omit<AuditEvent, "actor" | "at">,
  ) => writeAuditEvent({
    ...event,
    actor: { id: me.id, username: me.username },
    at: new Date().toISOString(),
  });

  fastify.get("/api/badges/custom", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const rows = await db
      .select()
      .from(customBadges)
      .orderBy(desc(customBadges.createdAt));
    return reply.send(rows);
  });


  fastify.post("/api/badges/custom", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    if (!can(await getEffectivePermissions(me), PERMISSIONS.MANAGE_ROLES))
      return reply.status(403).send({ error: "Missing Manage Roles" });

    const body = req.body as { title?: string; icon?: string | null; color?: string | null };
    const title = String(body?.title ?? "").trim().slice(0, MAX_TITLE_LENGTH);
    if (!title) return reply.status(400).send({ error: "Title required" });
    const iconRaw = body?.icon ? String(body.icon).trim() : null;
    const icon = iconRaw && ALLOWED_BADGE_ICONS.has(iconRaw) ? iconRaw : null;
    const colorRaw = body?.color ? String(body.color).trim() : null;
    const color = colorRaw && HEX_COLOR_RE.test(colorRaw) ? colorRaw : null;

    const [created] = await db
      .insert(customBadges)
      .values({
        title,
        color,
        icon: icon || null,
        createdBy: me.id,
        createdAt: new Date().toISOString(),
      })
      .returning();
    await audit(me, { type: "badge.created", target: { label: created.title } });
    return reply.send(created);
  });


  fastify.patch("/api/badges/custom/:id", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    if (!can(await getEffectivePermissions(me), PERMISSIONS.MANAGE_ROLES))
      return reply.status(403).send({ error: "Missing Manage Roles" });

    const id = Number((req.params as { id: string }).id);
    const [existing] = await db
      .select({ id: customBadges.id })
      .from(customBadges)
      .where(eq(customBadges.id, id))
      .limit(1);
    if (!existing) return reply.status(404).send({ error: "Badge not found" });

    const body = req.body as { title?: string; icon?: string | null; color?: string | null };
    const patch: Record<string, unknown> = {};
    if (body.title !== undefined) {
      const title = String(body.title).trim().slice(0, MAX_TITLE_LENGTH);
      if (!title) return reply.status(400).send({ error: "Title required" });
      patch.title = title;
    }
    if (body.icon !== undefined) {
      const iconRaw = body.icon ? String(body.icon).trim() : null;
      patch.icon = iconRaw && ALLOWED_BADGE_ICONS.has(iconRaw) ? iconRaw : null;
    }
    if (body.color !== undefined) {
      const colorRaw = body.color ? String(body.color).trim() : null;
      patch.color = colorRaw && HEX_COLOR_RE.test(colorRaw) ? colorRaw : null;
    }
    if (Object.keys(patch).length === 0)
      return reply.status(400).send({ error: "Nothing to update" });

    const [updated] = await db
      .update(customBadges)
      .set(patch)
      .where(eq(customBadges.id, id))
      .returning();
    invalidateAll();

    const grantedRoles = await db
      .select({ roleId: roleCustomBadges.roleId })
      .from(roleCustomBadges)
      .where(eq(roleCustomBadges.badgeId, id));
    await Promise.all(grantedRoles.map((r) => broadcastToRoleMembers(r.roleId)));

    await audit(me, {
      type: "badge.updated",
      target: { label: updated.title },
      changes: Object.keys(patch).join(", "),
    });
    return reply.send(updated);
  });


  fastify.delete("/api/badges/custom/:id", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    if (!can(await getEffectivePermissions(me), PERMISSIONS.MANAGE_ROLES))
      return reply.status(403).send({ error: "Missing Manage Roles" });

    const id = Number((req.params as { id: string }).id);
    const [existing] = await db
      .select({ id: customBadges.id, title: customBadges.title })
      .from(customBadges)
      .where(eq(customBadges.id, id))
      .limit(1);
    if (!existing) return reply.send({ success: true });

    const grantedRoles = await db
      .select({ roleId: roleCustomBadges.roleId })
      .from(roleCustomBadges)
      .where(eq(roleCustomBadges.badgeId, id));

    await db.delete(customBadges).where(eq(customBadges.id, id));
    invalidateAll();
    await Promise.all(grantedRoles.map((r) => broadcastToRoleMembers(r.roleId)));
    await audit(me, { type: "badge.deleted", target: { label: existing.title } });
    return reply.send({ success: true });
  });


  fastify.get("/api/roles/:id/custom-badges", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const roleId = Number((req.params as { id: string }).id);
    const rows = await db
      .select({
        id: customBadges.id,
        title: customBadges.title,
        icon: customBadges.icon,
        color: customBadges.color,
      })
      .from(roleCustomBadges)
      .innerJoin(customBadges, eq(customBadges.id, roleCustomBadges.badgeId))
      .where(eq(roleCustomBadges.roleId, roleId));
    return reply.send(rows);
  });


  fastify.post("/api/roles/:id/custom-badges", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    if (!can(await getEffectivePermissions(me), PERMISSIONS.MANAGE_ROLES))
      return reply.status(403).send({ error: "Missing Manage Roles" });

    const roleId = Number((req.params as { id: string }).id);
    const { badgeId } = (req.body as { badgeId?: number }) ?? {};
    if (!badgeId) return reply.status(400).send({ error: "Missing badgeId" });

    const [role] = await db
      .select({ id: roles.id, name: roles.name })
      .from(roles)
      .where(eq(roles.id, roleId))
      .limit(1);
    if (!role) return reply.status(404).send({ error: "Role not found" });
    const [badge] = await db
      .select({ id: customBadges.id, title: customBadges.title })
      .from(customBadges)
      .where(eq(customBadges.id, Number(badgeId)))
      .limit(1);
    if (!badge) return reply.status(404).send({ error: "Badge not found" });
    const held = await db
      .select({ badgeId: roleCustomBadges.badgeId })
      .from(roleCustomBadges)
      .where(eq(roleCustomBadges.roleId, roleId));
    if (held.length >= MAX_NAME_TAGS && !held.some((h) => h.badgeId === badge.id))
      return reply.status(409).send({
        error: `A role can carry ${MAX_NAME_TAGS} custom badges. Remove one first.`,
      });

    try {
      await db.insert(roleCustomBadges).values({ roleId, badgeId: Number(badgeId) });
      invalidateAll();
    } catch {

    }
    await broadcastToRoleMembers(roleId);
    await audit(me, {
      type: "badge.attached",
      target: { label: role.name },
      changes: badge.title,
    });
    return reply.send({ success: true });
  });


  fastify.delete("/api/roles/:id/custom-badges/:badgeId", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    if (!can(await getEffectivePermissions(me), PERMISSIONS.MANAGE_ROLES))
      return reply.status(403).send({ error: "Missing Manage Roles" });

    const { id, badgeId } = req.params as { id: string; badgeId: string };
    const roleId = Number(id);
    const [names] = await db
      .select({ role: roles.name, badge: customBadges.title })
      .from(roles)
      .innerJoin(roleCustomBadges, eq(roleCustomBadges.roleId, roles.id))
      .innerJoin(customBadges, eq(customBadges.id, roleCustomBadges.badgeId))
      .where(and(eq(roles.id, roleId), eq(customBadges.id, Number(badgeId))))
      .limit(1);
    await db
      .delete(roleCustomBadges)
      .where(
        and(
          eq(roleCustomBadges.roleId, roleId),
          eq(roleCustomBadges.badgeId, Number(badgeId)),
        ),
      );
    invalidateAll();
    await broadcastToRoleMembers(roleId);
    if (names)
      await audit(me, {
        type: "badge.detached",
        target: { label: names.role },
        changes: names.badge,
      });
    return reply.send({ success: true });
  });
}
