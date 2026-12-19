import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { eq, inArray } from "drizzle-orm";
import Fastify from "fastify";
import { db } from "../data/db";
import { roles, userRoles, users } from "../data/schema";
import { createAccessToken } from "../lib/auth";
import { PERMISSIONS } from "../lib/permissions";
import { invalidateUser } from "../lib/userCache";
import { rolesRoutes } from "./roles";

const app = Fastify();
const tag = randomBytes(6).toString("hex");
const staff = { id: `role-test-a-${tag}`, username: `rta_${tag}` };
const member = { id: `role-test-b-${tag}`, username: `rtb_${tag}` };
const headers = { authorization: `Bearer ${createAccessToken(staff.id, staff.username)}` };
let roleId = 0;

const map = async (which: "colors" | "top") =>
  JSON.parse((await app.inject({ method: "GET", url: `/api/roles/${which}`, headers })).body) as Record<string, unknown>;

beforeAll(async () => {
  await app.register(rolesRoutes);
  await app.ready();
  const now = new Date().toISOString();
  for (const p of [staff, member])
    await db.insert(users).values({ id: p.id, username: p.username, passwordHash: "x", display: p.username, pfp: "", badges: "[]", createdAt: now, updatedAt: now });
  const [role] = await db
    .insert(roles)
    .values({ name: `rt_${tag}`, color: "#123456", permissions: PERMISSIONS.MANAGE_ROLES, badges: "[]", position: 1, createdAt: now })
    .returning();
  roleId = role.id;
  await db.insert(userRoles).values({ userId: staff.id, roleId });
});

afterAll(async () => {
  await db.delete(userRoles).where(eq(userRoles.roleId, roleId));
  await db.delete(roles).where(eq(roles.id, roleId));
  await db.delete(users).where(inArray(users.id, [staff.id, member.id]));
  for (const p of [staff, member]) invalidateUser(p.id);
  await app.close();
});

test("the role maps are served from the cache until a role write drops them", async () => {
  expect((await map("colors"))[staff.id]).toBe("#123456");
  expect((await map("top"))[staff.id]).toEqual({ name: `rt_${tag}`, color: "#123456", position: 1 });

  // Written behind the route's back, so nothing drops the cached strings.
  await db.insert(userRoles).values({ userId: member.id, roleId });
  expect((await map("colors"))[member.id]).toBeUndefined();
  expect((await map("top"))[member.id]).toBeUndefined();

  // An empty reorder is the one role write that posts no audit event.
  const res = await app.inject({ method: "POST", url: "/api/roles/reorder", headers, payload: { items: [] } });
  expect(res.statusCode).toBe(200);
  expect((await map("colors"))[member.id]).toBe("#123456");
  expect((await map("top"))[member.id]).toEqual({ name: `rt_${tag}`, color: "#123456", position: 1 });
});
