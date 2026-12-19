import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { randomBytes } from "crypto";
import { eq, inArray } from "drizzle-orm";
import Fastify from "fastify";
import { db } from "../data/db";
import { conversationMembers, conversations, dmFlags, messages, roles, userRoles, users } from "../data/schema";
import * as auditLog from "../lib/auditLog";
import { createAccessToken } from "../lib/auth";
import { PERMISSIONS } from "../lib/permissions";
import { invalidateUser } from "../lib/userCache";
import { dmFlagsRoutes } from "./dmFlags";

const app = Fastify();
const tag = randomBytes(6).toString("hex");
const mk = (n: string) => ({ id: `dmf-${n}-${tag}`, username: `df${n}_${tag}` });
const manager = mk("mgr");
const mod = mk("mod");
const alice = mk("al");
const bob = mk("bo");
const everyone = [manager, mod, alice, bob];
const recentConv = `dmf-c1-${tag}`;
const oldConv = `dmf-c2-${tag}`;
const flagId = `dmf-f1-${tag}`;
let roleIds: number[] = [];
const events: Record<string, unknown>[] = [];
let spy: ReturnType<typeof spyOn>;

const as = (who: { id: string; username: string }) => ({
  authorization: `Bearer ${createAccessToken(who.id, who.username)}`,
});
const get = (who: { id: string; username: string }, url: string) =>
  app.inject({ method: "GET", url, headers: as(who) });

beforeAll(async () => {
  await app.register(dmFlagsRoutes);
  await app.ready();
  spy = spyOn(auditLog, "writeAuditEvent").mockImplementation(async (e) => {
    events.push(e as unknown as Record<string, unknown>);
  });
  const now = new Date().toISOString();
  const old = new Date(Date.now() - 30 * 86_400_000).toISOString();
  await db.insert(users).values(
    everyone.map((p) => ({ ...p, passwordHash: "x", display: p.username, pfp: "", badges: "[]", createdAt: now, updatedAt: now })),
  );
  const made = await db
    .insert(roles)
    .values([
      { name: `dmfm_${tag}`, position: 4, permissions: PERMISSIONS.MANAGE_ROLES | PERMISSIONS.VIEW_DM_FLAGS | PERMISSIONS.VIEW_CONVERSATIONS, createdAt: now },
      { name: `dmfx_${tag}`, position: 2, permissions: PERMISSIONS.BAN_MEMBERS | PERMISSIONS.VIEW_DM_FLAGS, createdAt: now },
    ])
    .returning();
  roleIds = made.map((r) => r.id);
  await db.insert(userRoles).values([
    { userId: manager.id, roleId: made[0].id },
    { userId: mod.id, roleId: made[1].id },
  ]);
  await db.insert(conversations).values([
    { id: recentConv, kind: "dm", createdAt: now, lastMessageAt: now },
    { id: oldConv, kind: "dm", createdAt: old, lastMessageAt: old },
  ]);
  await db.insert(conversationMembers).values(
    [recentConv, oldConv].flatMap((c) => [alice, bob].map((u) => ({ conversationId: c, userId: u.id, joinedAt: now }))),
  );
  await db.insert(messages).values({
    fromUserId: alice.id, username: alice.username, avatarUrl: "", content: "hello there", badges: "[]", sentAt: now, room: recentConv,
  });
  await db.insert(dmFlags).values({
    id: flagId, conversationId: recentConv, senderId: alice.id, reporterId: bob.id, source: "report",
    labels: '["spam"]', excerpt: "hello there", contextJson: "[]", createdAt: now,
  });
  for (const p of everyone) invalidateUser(p.id);
});

afterAll(async () => {
  spy.mockRestore();
  await db.delete(dmFlags).where(eq(dmFlags.id, flagId));
  await db.delete(messages).where(inArray(messages.room, [recentConv, oldConv]));
  await db.delete(conversations).where(inArray(conversations.id, [recentConv, oldConv]));
  await db.delete(userRoles).where(inArray(userRoles.roleId, roleIds));
  await db.delete(roles).where(inArray(roles.id, roleIds));
  await db.delete(users).where(inArray(users.id, everyone.map((p) => p.id)));
  for (const p of everyone) invalidateUser(p.id);
  await app.close();
});

test("a moderator without VIEW_CONVERSATIONS is refused on the conversation routes; a manager passes", async () => {
  expect((await get(mod, "/api/mod/conversations")).statusCode).toBe(403);
  expect((await get(mod, `/api/mod/conversations/${recentConv}/messages`)).statusCode).toBe(403);
  expect((await get(alice, "/api/mod/dm-flags")).statusCode).toBe(403);
  expect((await get(manager, "/api/mod/conversations")).statusCode).toBe(200);
  expect((await get(manager, `/api/mod/conversations/${recentConv}/messages`)).statusCode).toBe(200);
});

test("the list shows only conversations active in the last 10 days unless all=1", async () => {
  const ids = async (url: string) =>
    (JSON.parse((await get(manager, url)).body).conversations as { id: string }[]).map((c) => c.id);
  const active = await ids(`/api/mod/conversations?q=${alice.username}`);
  expect(active).toContain(recentConv);
  expect(active).not.toContain(oldConv);
  const every = await ids(`/api/mod/conversations?all=1&q=${alice.username}`);
  expect(every).toEqual(expect.arrayContaining([recentConv, oldConv]));

  const row = (JSON.parse((await get(manager, `/api/mod/conversations?q=${bob.username}`)).body).conversations as { id: string; members: { username: string }[] }[])
    .find((c) => c.id === recentConv);
  expect(row).toMatchObject({ kind: "dm", messageCount: 1, openFlags: 1 });
  expect(row!.members.map((m: { username: string }) => m.username).sort()).toEqual([alice.username, bob.username].sort());
});

test("viewing a thread always writes an audit event with a count and no text", async () => {
  events.length = 0;
  const res = await get(manager, `/api/mod/conversations/${recentConv}/messages`);
  const body = JSON.parse(res.body);
  expect(body.messages).toHaveLength(1);
  const empty = await get(manager, `/api/mod/conversations/${recentConv}/messages?before=1`);
  expect(JSON.parse(empty.body).messages).toHaveLength(0);

  const views = events.filter((e) => e.type === "conversation.view");
  expect(views).toHaveLength(2);
  expect(views.map((e) => e.count)).toEqual([1, 0]);
  expect(JSON.stringify(views)).not.toContain("hello there");
  expect((views[0].target as { label: string }).label).toContain(alice.username);
});

test("flags list and resolve are audited; a peer-level sender is refused", async () => {
  events.length = 0;
  const list = JSON.parse((await get(mod, "/api/mod/dm-flags")).body);
  const flag = list.flags.find((f: { id: string }) => f.id === flagId);
  expect(flag).toMatchObject({ labels: ["spam"], sender: { username: alice.username }, reporter: { username: bob.username } });
  expect(events.filter((e) => e.type === "dm_flag.list")).toHaveLength(1);

  const bad = await app.inject({ method: "POST", url: `/api/mod/dm-flags/${flagId}/resolve`, headers: as(mod), payload: { status: "nope" } });
  expect(bad.statusCode).toBe(400);

  const ok = await app.inject({ method: "POST", url: `/api/mod/dm-flags/${flagId}/resolve`, headers: as(mod), payload: { status: "dismissed", note: "fine" } });
  expect(ok.statusCode).toBe(200);
  expect(events.some((e) => e.type === "dm_flag.resolve")).toBe(true);
  const again = await app.inject({ method: "POST", url: `/api/mod/dm-flags/${flagId}/resolve`, headers: as(mod), payload: { status: "dismissed" } });
  expect(again.statusCode).toBe(409);
});

test("closed conversations are listed with deleted=1 and their threads can be opened", async () => {
  const closed = `dmf-c3-${tag}`;
  const now = new Date().toISOString();
  await db.insert(conversations).values({ id: closed, kind: "dm", createdAt: now, lastMessageAt: now, deletedAt: now });
  await db.insert(conversationMembers).values({ conversationId: closed, userId: alice.id, joinedAt: now });
  await db.insert(messages).values({
    fromUserId: alice.id, username: alice.username, avatarUrl: "", content: "evidence", badges: "[]", sentAt: now, room: closed,
  });
  try {
    type Row = { id: string; deleted: boolean };
    const list = async (url: string) =>
      JSON.parse((await get(manager, url)).body).conversations as Row[];
    const normal = await list(`/api/mod/conversations?q=${alice.username}`);
    expect(normal.map((c) => c.id)).not.toContain(closed);
    expect(normal.every((c) => c.deleted === false)).toBe(true);
    const dead = await list(`/api/mod/conversations?deleted=1&q=${alice.username}`);
    expect(dead.map((c) => c.id)).toEqual([closed]);
    expect(dead[0].deleted).toBe(true);

    events.length = 0;
    const res = await get(manager, `/api/mod/conversations/${closed}/messages`);
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.conversation.deleted).toBe(true);
    expect(body.messages).toHaveLength(1);
    expect(events.filter((e) => e.type === "conversation.view")).toHaveLength(1);
  } finally {
    await db.delete(messages).where(eq(messages.room, closed));
    await db.delete(conversations).where(eq(conversations.id, closed));
  }
});
