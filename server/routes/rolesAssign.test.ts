import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { inArray } from "drizzle-orm";
import Fastify from "fastify";
import { db } from "../data/db";
import { roles, userRoles, users } from "../data/schema";
import { createAccessToken } from "../lib/auth";
import { PERMISSIONS } from "../lib/permissions";
import { invalidateAll } from "../lib/userCache";
import { rolesRoutes } from "./roles";

// A manager's own role is lean on purpose: the staff tiers' bits sit on the
// roles they hand out, not on the manager. Assigning one of those roles must
// not depend on the manager holding every bit it carries.
const app = Fastify();
const tag = randomBytes(6).toString("hex");
const now = new Date().toISOString();
const manager = { id: `ra-manager-${tag}`, username: `ra_m_${tag}` };
const target = { id: `ra-target-${tag}`, username: `ra_t_${tag}` };
const headers = { authorization: `Bearer ${createAccessToken(manager.id, manager.username)}` };
const roleIds: Record<string, number> = {};

const ROLES: Record<string, { permissions: number; position: number }> = {
  manager: { permissions: PERMISSIONS.MANAGE_ROLES, position: 100 },
  trialMod: {
    permissions:
      PERMISSIONS.MUTE_MEMBERS | PERMISSIONS.WARN_MEMBERS | PERMISSIONS.MANAGE_MESSAGES | PERMISSIONS.MANAGE_REPORTS,
    position: 10,
  },
  mod: {
    permissions:
      PERMISSIONS.BAN_MEMBERS | PERMISSIONS.KICK_MEMBERS | PERMISSIONS.MANAGE_TRUST | PERMISSIONS.MANAGE_NETWORK_BANS |
      PERMISSIONS.VIEW_APPEALS | PERMISSIONS.PURGE_MESSAGES | PERMISSIONS.SET_SLOWMODE,
    position: 20,
  },
  admin: {
    permissions: PERMISSIONS.BAN_MEMBERS | PERMISSIONS.MANAGE_PROFILES | PERMISSIONS.MANAGE_CHANNELS | PERMISSIONS.VIEW_AUDIT_LOG,
    position: 30,
  },
  owner: { permissions: PERMISSIONS.ADMINISTRATOR, position: 5 },
  secondManager: { permissions: PERMISSIONS.MANAGE_ROLES, position: 5 },
  passwords: { permissions: PERMISSIONS.MUTE_MEMBERS | PERMISSIONS.RESET_PASSWORDS, position: 5 },
  aboveManager: { permissions: PERMISSIONS.MUTE_MEMBERS, position: 100 },
};

const assign = (role: string) =>
  app.inject({ method: "POST", url: `/api/roles/${roleIds[role]}/assign`, headers, payload: { userId: target.id } });

beforeAll(async () => {
  await app.register(rolesRoutes);
  await app.ready();
  for (const p of [manager, target])
    await db.insert(users).values({ id: p.id, username: p.username, passwordHash: "x", display: p.username, pfp: "", badges: "[]", createdAt: now, updatedAt: now });
  for (const [key, r] of Object.entries(ROLES)) {
    const [row] = await db
      .insert(roles)
      .values({ name: `ra-${key}-${tag}`, permissions: r.permissions, position: r.position, createdAt: now })
      .returning({ id: roles.id });
    roleIds[key] = row.id;
  }
  await db.insert(userRoles).values({ userId: manager.id, roleId: roleIds.manager });
  invalidateAll();
});

afterAll(async () => {
  const ids = Object.values(roleIds);
  await db.delete(userRoles).where(inArray(userRoles.roleId, ids));
  await db.delete(roles).where(inArray(roles.id, ids));
  await db.delete(users).where(inArray(users.id, [manager.id, target.id]));
  invalidateAll();
  await app.close();
});

test("a manager can assign the trial mod, mod and admin roles without holding their bits", async () => {
  for (const role of ["trialMod", "mod", "admin"]) expect((await assign(role)).statusCode).toBe(200);
});

test("a manager still cannot assign a role that makes an owner, a manager or a password reset", async () => {
  for (const role of ["owner", "secondManager", "passwords"]) {
    const res = await assign(role);
    expect(res.statusCode).toBe(403);
    expect(JSON.parse(res.body).error).toBe("That role carries permissions you can't grant");
  }
});

test("a role at or above the manager's own is still out of reach", async () => {
  expect((await assign("aboveManager")).statusCode).toBe(403);
});
