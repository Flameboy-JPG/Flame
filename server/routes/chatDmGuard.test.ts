import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import multipart from "@fastify/multipart";
import { randomBytes } from "crypto";
import { eq, inArray } from "drizzle-orm";
import Fastify from "fastify";
import { db } from "../data/db";
import { conversationMembers, conversations, dmDeletedMessages, messages, roles, userRoles, users } from "../data/schema";
import { runMigrations } from "../db/migrate";
import * as auditLog from "../lib/auditLog";
import { createAccessToken } from "../lib/auth";
import * as modActions from "../lib/modActions";
import { PERMISSIONS } from "../lib/permissions";
import { invalidateUser } from "../lib/userCache";
import { chatRoutes } from "./chat";

const app = Fastify();
const tag = randomBytes(6).toString("hex");
const mk = (n: string) => ({ id: `cdg-${n}-${tag}`, username: `cg${n}_${tag}` });
const alice = mk("al");
const bob = mk("bo");
const carol = mk("ca"); // not in the conversation
const mgr = mk("mg"); // VIEW_CONVERSATIONS
const msgMod = mk("mm"); // MANAGE_MESSAGES only
const everyone = [alice, bob, carol, mgr, msgMod];
const convId = `cdg-c1-${tag}`;
const deadConv = `cdg-c2-${tag}`;
let roleIds: number[] = [];
let aliceMsg = 0;
let aliceMsg2 = 0;
let deadMsg = 0;
const events: Record<string, unknown>[] = [];
const frames: { uid: string; payload: Record<string, unknown> }[] = [];
const spies: { mockRestore(): void }[] = [];

const as = (w: { id: string; username: string }) => ({
  authorization: `Bearer ${createAccessToken(w.id, w.username)}`,
});
const call = (w: { id: string; username: string }, method: "POST" | "PATCH" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url, headers: as(w), payload });

beforeAll(async () => {
  await runMigrations();
  await app.register(multipart);
  await app.register(chatRoutes);
  await app.ready();
  spies.push(
    spyOn(auditLog, "writeAuditEvent").mockImplementation(async (e) => {
      events.push(e as unknown as Record<string, unknown>);
    }),
    spyOn(modActions, "notifyUser").mockImplementation((uid, payload) => {
      frames.push({ uid, payload });
    }),
  );
  const now = new Date().toISOString();
  await db.insert(users).values(
    everyone.map((p) => ({ ...p, passwordHash: "x", display: p.username, pfp: "", badges: "[]", createdAt: now, updatedAt: now })),
  );
  const made = await db
    .insert(roles)
    .values([
      { name: `cdgm_${tag}`, position: 4, permissions: PERMISSIONS.VIEW_CONVERSATIONS | PERMISSIONS.MANAGE_MESSAGES, createdAt: now },
      { name: `cdgx_${tag}`, position: 3, permissions: PERMISSIONS.MANAGE_MESSAGES, createdAt: now },
    ])
    .returning();
  roleIds = made.map((r) => r.id);
  await db.insert(userRoles).values([
    { userId: mgr.id, roleId: made[0].id },
    { userId: msgMod.id, roleId: made[1].id },
  ]);
  await db.insert(conversations).values([
    { id: convId, kind: "dm", createdAt: now, lastMessageAt: now },
    { id: deadConv, kind: "dm", createdAt: now, lastMessageAt: now, deletedAt: now },
  ]);
  await db.insert(conversationMembers).values(
    [convId, deadConv].flatMap((c) => [alice, bob].map((u) => ({ conversationId: c, userId: u.id, joinedAt: now }))),
  );
  const row = (room: string, content: string) => ({
    fromUserId: alice.id, username: alice.username, avatarUrl: "", content, badges: "[]", sentAt: now, room,
  });
  const ins = await db
    .insert(messages)
    .values([row(convId, "one"), row(convId, "two"), row(deadConv, "dead")])
    .returning({ id: messages.id });
  [aliceMsg, aliceMsg2, deadMsg] = ins.map((r) => r.id);
  for (const p of everyone) invalidateUser(p.id);
});

afterAll(async () => {
  for (const s of spies) s.mockRestore();
  await db.delete(dmDeletedMessages).where(inArray(dmDeletedMessages.conversationId, [convId, deadConv]));
  await db.delete(messages).where(inArray(messages.room, [convId, deadConv]));
  await db.delete(conversations).where(inArray(conversations.id, [convId, deadConv]));
  await db.delete(userRoles).where(inArray(userRoles.roleId, roleIds));
  await db.delete(roles).where(inArray(roles.id, roleIds));
  await db.delete(users).where(inArray(users.id, everyone.map((p) => p.id)));
  for (const p of everyone) invalidateUser(p.id);
  await app.close();
});

test("editing a DM message through the channel route is a 404, even for its author", async () => {
  const res = await call(alice, "PATCH", `/api/chat/messages/${aliceMsg}`, { content: "rewritten" });
  expect(res.statusCode).toBe(404);
  const [row] = await db.select({ content: messages.content }).from(messages).where(eq(messages.id, aliceMsg));
  expect(row.content).toBe("one");
});

test("reacting to a DM message: members only, live conversations only, delivered per member", async () => {
  expect((await call(carol, "POST", `/api/chat/messages/${aliceMsg}/react`, { emoji: "👍" })).statusCode).toBe(404);
  expect((await call(mgr, "POST", `/api/chat/messages/${aliceMsg}/react`, { emoji: "👍" })).statusCode).toBe(404);
  expect((await call(bob, "POST", `/api/chat/messages/${deadMsg}/react`, { emoji: "👍" })).statusCode).toBe(404);
  frames.length = 0;
  const ok = await call(bob, "POST", `/api/chat/messages/${aliceMsg}/react`, { emoji: "👍" });
  expect(ok.statusCode).toBe(200);
  expect(frames.map((f) => f.uid).sort()).toEqual([alice.id, bob.id].sort());
  expect(frames[0].payload).toMatchObject({ type: "dm_reaction", conversationId: convId, messageId: aliceMsg });
});

test("deleting a DM message needs VIEW_CONVERSATIONS: MANAGE_MESSAGES and the author get 404", async () => {
  expect((await call(msgMod, "DELETE", `/api/chat/messages/${aliceMsg2}`)).statusCode).toBe(404);
  expect((await call(alice, "DELETE", `/api/chat/messages/${aliceMsg2}`)).statusCode).toBe(404);
  const [still] = await db.select({ id: messages.id }).from(messages).where(eq(messages.id, aliceMsg2));
  expect(still).toBeDefined();

  events.length = 0;
  frames.length = 0;
  const res = await call(mgr, "DELETE", `/api/chat/messages/${aliceMsg2}`);
  expect(res.statusCode).toBe(200);
  expect(await db.select({ id: messages.id }).from(messages).where(eq(messages.id, aliceMsg2))).toHaveLength(0);
  // Kept aside under the reviewer's id, and nowhere a moderator can read it.
  expect(db.select().from(dmDeletedMessages).where(eq(dmDeletedMessages.id, aliceMsg2)).get()).toMatchObject({
    conversationId: convId,
    fromUserId: alice.id,
    deletedBy: mgr.id,
  });
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ type: "conversation.message_deleted", actor: { id: mgr.id }, room: convId });
  expect(frames.map((f) => f.uid).sort()).toEqual([alice.id, bob.id].sort());
});
