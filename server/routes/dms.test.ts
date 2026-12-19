import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { randomBytes } from "crypto";
import { eq, inArray } from "drizzle-orm";
import Fastify from "fastify";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { db } from "../data/db";
import { runMigrations } from "../db/migrate";
import { conversationMembers, conversations, dmDeclines, dmDeletedMessages, dmFlags, dmSafetyNotices, messages, roles, userBlocks, userRoles, users } from "../data/schema";
import { createAccessToken } from "../lib/auth";
import { resetSendLimiter } from "../lib/dmGate";
import * as dmSafety from "../lib/dmSafety";
import * as modActions from "../lib/modActions";
import * as trust from "../lib/trust";
import { getLockdown, setLockdown } from "../lib/siteSettings";
import { PERMISSIONS } from "../lib/permissions";
import { invalidateStaffUserIds } from "../lib/moderationHierarchy";
import { invalidateAll, invalidateUser } from "../lib/userCache";
import { dmsRoutes } from "./dms";
import * as giphy from "./giphy";

const app = Fastify();
const tag = randomBytes(6).toString("hex");
const mk = (n: string) => ({ id: `dms-${n}-${tag}`, username: `dm${n}_${tag}` });
const a = mk("a"); // trusted
const b = mk("b"); // trusted
const c = mk("c"); // locked
const d = mk("d"); // limited
const e = mk("e"); // trusted, never in a conversation
const f = mk("f");
const g = mk("g");
const h = mk("h");
const everyone = [a, b, c, d, e, f, g, h];
const tiers: Record<string, trust.TrustTier> = {
  [a.id]: "trusted",
  [b.id]: "trusted",
  [c.id]: "locked",
  [d.id]: "limited",
  [e.id]: "trusted",
  [f.id]: "trusted",
  [g.id]: "trusted",
  [h.id]: "trusted",
};
let priorAccess: "off" | "staff" | "everyone" = "off";
let trustSpy: ReturnType<typeof spyOn>;
let screenSpy: ReturnType<typeof spyOn>;
let notifySpy: ReturnType<typeof spyOn>;
let frames: { to: string; payload: Record<string, unknown> }[] = [];
let screenResult: dmSafety.DmScreenResult = { action: "allow", labels: [], score: 0 };

type Who = { id: string; username: string };
const as = (who: Who) => ({ authorization: `Bearer ${createAccessToken(who.id, who.username)}` });
const call = (who: Who, method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url, headers: as(who), payload });
const json = (res: { body: string }) => JSON.parse(res.body);
const convIds: string[] = [];
const track = (id: string) => {
  convIds.push(id);
  return id;
};
const countIn = (conv: string) => db.select().from(messages).where(eq(messages.room, conv)).all().length;

beforeAll(async () => {
  await runMigrations();
  await app.register(dmsRoutes);
  await app.ready();
  const now = new Date().toISOString();
  await db.insert(users).values(
    everyone.map((p) => ({ ...p, passwordHash: "x", display: p.username, pfp: "", badges: "[]", createdAt: now, updatedAt: now })),
  );
  trustSpy = spyOn(trust, "getTrust").mockImplementation(async (userId: string) => {
    const tier = tiers[userId] ?? "locked";
    return {
      trusted: tier === "trusted",
      tier,
      override: null,
      via: tier === "trusted" ? "earned" : null,
      progress: {
        messages: { have: 0, need: 750, met: false },
        ageDays: { have: 0, need: 14, met: false },
        clean: { ok: true, days: 30 },
      },
    } as Awaited<ReturnType<typeof trust.getTrust>>;
  });
  screenSpy = spyOn(dmSafety, "screenDm").mockImplementation(async () => screenResult);
  notifySpy = spyOn(modActions, "notifyUser").mockImplementation((to: string, payload: Record<string, unknown>) => {
    frames.push({ to, payload });
  });
  for (const p of everyone) invalidateUser(p.id);
  priorAccess = (await getLockdown()).dmAccess;
  await setLockdown({ dmAccess: "everyone" }, a.id);
});

beforeEach(() => {
  frames = [];
  resetSendLimiter();
  screenResult = { action: "allow", labels: [], score: 0 };
});

afterAll(async () => {
  await setLockdown({ dmAccess: priorAccess }, a.id);
  trustSpy.mockRestore();
  screenSpy.mockRestore();
  notifySpy.mockRestore();
  const ids = everyone.map((p) => p.id);
  if (convIds.length) {
    await db.delete(dmFlags).where(inArray(dmFlags.conversationId, convIds));
    await db.delete(dmDeletedMessages).where(inArray(dmDeletedMessages.conversationId, convIds));
    await db.delete(messages).where(inArray(messages.room, convIds));
    await db.delete(conversationMembers).where(inArray(conversationMembers.conversationId, convIds));
    await db.delete(conversations).where(inArray(conversations.id, convIds));
  }
  await db.delete(dmDeclines).where(inArray(dmDeclines.userId, ids));
  await db.delete(userBlocks).where(inArray(userBlocks.blockerId, ids));
  await db.delete(users).where(inArray(users.id, ids));
  for (const p of everyone) invalidateUser(p.id);
  await app.close();
});

test("a trusted member opens a request, the other side replies, and non-members get 404", async () => {
  const opened = await call(a, "POST", "/api/dms/open", { userId: b.id });
  expect(opened.statusCode).toBe(200);
  const conv = json(opened).conversation;
  track(conv.id);
  expect(conv).toMatchObject({ kind: "dm", request: "outgoing", unread: 0 });

  // Not visible to the other side until something is sent.
  expect(json(await call(b, "GET", "/api/dms/requests")).conversations).toHaveLength(0);

  const sent = await call(a, "POST", `/api/dms/${conv.id}/messages`, { text: "hi b" });
  expect(sent.statusCode).toBe(200);
  expect(json(sent).message).toMatchObject({ content: "hi b", room: conv.id, fromUserId: a.id });

  const reqs = json(await call(b, "GET", "/api/dms/requests")).conversations;
  expect(reqs).toHaveLength(1);
  expect(reqs[0]).toMatchObject({ id: conv.id, request: "incoming", unread: 1 });
  expect(reqs[0].lastMessage).toMatchObject({ text: "hi b", fromUserId: a.id });

  // The recipient can read the preview, but a stranger cannot tell the conversation exists.
  expect((await call(b, "GET", `/api/dms/${conv.id}/messages`)).statusCode).toBe(200);
  for (const [method, url] of [
    ["GET", `/api/dms/${conv.id}/messages`],
    ["POST", `/api/dms/${conv.id}/messages`],
    ["POST", `/api/dms/${conv.id}/read`],
    ["POST", `/api/dms/${conv.id}/typing`],
    ["POST", `/api/dms/${conv.id}/accept`],
    ["POST", `/api/dms/${conv.id}/leave`],
  ] as const) {
    const res = await call(e, method, url, { text: "x" });
    expect(res.statusCode).toBe(404);
  }
  expect((await call(e, "GET", "/api/dms/not-a-real-id/messages")).statusCode).toBe(404);

  const accepted = await call(b, "POST", `/api/dms/${conv.id}/accept`);
  expect(json(accepted)).toEqual({ ok: true });
  expect(json(await call(b, "GET", "/api/dms")).conversations[0]).toMatchObject({ id: conv.id, request: null });

  // Edits are own-only.
  const msgId = json(sent).message.id;
  expect((await call(b, "PATCH", `/api/dms/${conv.id}/messages/${msgId}`, { text: "nope" })).statusCode).toBe(403);
  const edited = await call(a, "PATCH", `/api/dms/${conv.id}/messages/${msgId}`, { text: "hi again" });
  expect(json(edited).message).toMatchObject({ content: "hi again" });
  expect((await call(a, "DELETE", `/api/dms/${conv.id}/messages/${msgId}`)).statusCode).toBe(200);
  expect(countIn(conv.id)).toBe(0);
  // The text is gone for both members but kept aside, as it last read.
  expect(db.select().from(dmDeletedMessages).where(eq(dmDeletedMessages.id, msgId)).get()).toMatchObject({
    conversationId: conv.id,
    fromUserId: a.id,
    content: "hi again",
    deletedBy: a.id,
  });
});

test("a locked account cannot open or send", async () => {
  const res = await call(c, "POST", "/api/dms/open", { userId: a.id });
  expect(res.statusCode).toBe(403);
  const status = json(await call(c, "GET", "/api/dms/status"));
  expect(status).toMatchObject({ enabled: true, tier: "locked", trusted: false });
});

test("a limited account cannot open, but can reply where the other person wrote first", async () => {
  const cold = await call(d, "POST", "/api/dms/open", { userId: a.id });
  expect(cold.statusCode).toBe(403);

  const conv = json(await call(a, "POST", "/api/dms/open", { userId: d.id })).conversation;
  track(conv.id);
  expect((await call(a, "POST", `/api/dms/${conv.id}/messages`, { text: "hello d" })).statusCode).toBe(200);

  const reply = await call(d, "POST", `/api/dms/${conv.id}/messages`, { text: "hello back" });
  expect(reply.statusCode).toBe(200);
  expect(countIn(conv.id)).toBe(2);
  // Images stay closed to a limited sender.
  expect((await call(d, "POST", `/api/dms/${conv.id}/messages`, { text: "see https://example.com/x" })).statusCode).toBe(403);
});

test("a GIF goes by id, is stored as the image, and stays closed to a limited sender", async () => {
  const gif = "https://media1.giphy.com/media/abc123/200w.gif";
  const spy = spyOn(giphy, "resolveGiphyGif").mockImplementation(async (id: unknown) => (id === "abc123" ? gif : null));
  try {
    const conv = json(await call(a, "POST", "/api/dms/open", { userId: d.id })).conversation;
    track(conv.id);
    const before = countIn(conv.id);
    const sent = await call(a, "POST", `/api/dms/${conv.id}/messages`, { gifId: "abc123" });
    expect(sent.statusCode).toBe(200);
    expect(json(sent).message).toMatchObject({ content: "", imageUrl: gif });
    expect((await call(a, "POST", `/api/dms/${conv.id}/messages`, { gifId: "nope" })).statusCode).toBe(400);
    expect((await call(d, "POST", `/api/dms/${conv.id}/messages`, { gifId: "abc123" })).statusCode).toBe(403);
    expect(countIn(conv.id)).toBe(before + 1);
  } finally {
    spy.mockRestore();
  }
});

test("a block stops sending in a 1:1", async () => {
  const conv = json(await call(a, "POST", "/api/dms/open", { userId: e.id })).conversation;
  track(conv.id);
  expect((await call(a, "POST", `/api/dms/${conv.id}/messages`, { text: "before" })).statusCode).toBe(200);
  await db.insert(userBlocks).values({ blockerId: e.id, blockedId: a.id, createdAt: new Date().toISOString() });
  const res = await call(a, "POST", `/api/dms/${conv.id}/messages`, { text: "after" });
  expect(res.statusCode).toBe(403);
  expect((await call(e, "POST", `/api/dms/${conv.id}/messages`, { text: "after" })).statusCode).toBe(403);
  expect(countIn(conv.id)).toBe(1);
  expect((await call(a, "POST", "/api/dms/open", { userId: e.id })).statusCode).toBe(403);
  await db.delete(userBlocks).where(eq(userBlocks.blockerId, e.id));
});

test("a message the screen blocks is refused and nothing is stored; a flagged one is stored and queued", async () => {
  const conv = json(await call(a, "POST", "/api/dms/open", { userId: b.id })).conversation;
  const before = countIn(conv.id);

  screenResult = { action: "block", reason: "Nope.", labels: ["slur"], score: 1 };
  const blocked = await call(a, "POST", `/api/dms/${conv.id}/messages`, { text: "bad" });
  expect(blocked.statusCode).toBe(400);
  expect(json(blocked)).toEqual({ error: "Nope." });
  expect(countIn(conv.id)).toBe(before);

  screenResult = { action: "flag", labels: ["sexual_content"], score: 0.6 };
  const flagged = await call(a, "POST", `/api/dms/${conv.id}/messages`, { text: "borderline" });
  expect(flagged.statusCode).toBe(200);
  const rows = await db.select().from(dmFlags).where(eq(dmFlags.conversationId, conv.id));
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ source: "auto", senderId: a.id, messageId: String(json(flagged).message.id) });

  // An edit is screened too.
  screenResult = { action: "block", reason: "Nope.", labels: [], score: 1 };
  const id = json(flagged).message.id;
  expect((await call(a, "PATCH", `/api/dms/${conv.id}/messages/${id}`, { text: "worse" })).statusCode).toBe(400);
});

test("a report becomes a dm_flags row, and only a member may file one", async () => {
  const conv = json(await call(a, "POST", "/api/dms/open", { userId: b.id })).conversation;
  const sent = json(await call(a, "POST", `/api/dms/${conv.id}/messages`, { text: "rude" })).message;
  expect((await call(e, "POST", `/api/dms/${conv.id}/report`, { messageId: sent.id, reason: "x" })).statusCode).toBe(404);
  expect((await call(a, "POST", `/api/dms/${conv.id}/report`, { messageId: sent.id, reason: "x" })).statusCode).toBe(400);
  const ok = await call(b, "POST", `/api/dms/${conv.id}/report`, { messageId: sent.id, reason: "rude to me" });
  expect(json(ok)).toEqual({ ok: true });
  const rows = await db.select().from(dmFlags).where(eq(dmFlags.conversationId, conv.id));
  expect(rows.some((r) => r.source === "report" && r.reporterId === b.id && r.senderId === a.id)).toBe(true);
});

test("declining closes the request and blocks a re-open for the cooldown", async () => {
  const conv = json(await call(e, "POST", "/api/dms/open", { userId: b.id })).conversation;
  track(conv.id);
  await call(e, "POST", `/api/dms/${conv.id}/messages`, { text: "hey" });
  expect((await call(b, "POST", `/api/dms/${conv.id}/decline`)).statusCode).toBe(200);
  expect((await call(b, "GET", `/api/dms/${conv.id}/messages`)).statusCode).toBe(404);
  expect((await call(e, "POST", "/api/dms/open", { userId: b.id })).statusCode).toBe(403);
});

test("the kill switch turns every endpoint but /status off", async () => {
  const script = `
    import Fastify from "fastify";
    import { dmsRoutes } from ${JSON.stringify(path.resolve("server/routes/dms"))};
    const app = Fastify();
    await app.register(dmsRoutes);
    await app.ready();
    const get = await app.inject({ method: "GET", url: "/api/dms" });
    const post = await app.inject({ method: "POST", url: "/api/dms/open", payload: {} });
    const status = await app.inject({ method: "GET", url: "/api/dms/status" });
    console.log(JSON.stringify([get.statusCode, get.json(), post.statusCode, status.statusCode]));
    process.exit(0);
  `;
  // A file, not `bun -e`: eval mode has no top-level await.
  const file = path.join(tmpdir(), `dms-kill-${tag}.ts`);
  await Bun.write(file, script);
  const proc = Bun.spawn(["bun", "run", file], {
    cwd: process.cwd(),
    env: { ...process.env, DMS_ENABLED: "0" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const out = await new Response(proc.stdout).text();
  await proc.exited;
  await rm(file, { force: true });
  const line = out.trim().split("\n").pop() ?? "[]";
  const [getCode, getBody, postCode, statusCode] = JSON.parse(line);
  expect(getCode).toBe(403);
  expect(getBody).toEqual({ error: "Direct messages are turned off right now." });
  expect(postCode).toBe(403);
  // /status still answers (401 here only because the probe is signed out).
  expect(statusCode).toBe(401);
});

const listed = async (who: Who) => (json(await call(who, "GET", "/api/dms")).conversations as { id: string }[]).map((x) => x.id);

test("a sender gets three messages into an unaccepted request, then must wait", async () => {
  const conv = json(await call(f, "POST", "/api/dms/open", { userId: g.id })).conversation;
  track(conv.id);
  for (const n of [1, 2, 3]) expect((await call(f, "POST", `/api/dms/${conv.id}/messages`, { text: `m${n}` })).statusCode).toBe(200);
  const fourth = await call(f, "POST", `/api/dms/${conv.id}/messages`, { text: "m4" });
  expect(fourth.statusCode).toBe(403);
  expect(json(fourth)).toEqual({ error: "Wait for them to accept your request." });
  expect(countIn(conv.id)).toBe(3);
  // Replying accepts, and the cap no longer applies.
  expect((await call(g, "POST", `/api/dms/${conv.id}/messages`, { text: "ok" })).statusCode).toBe(200);
  expect((await call(f, "POST", `/api/dms/${conv.id}/messages`, { text: "m4" })).statusCode).toBe(200);
});

test("leaving or closing an unaccepted request counts as a decline", async () => {
  for (const verb of ["leave", "close"] as const) {
    const to = verb === "leave" ? h : e;
    const conv = json(await call(f, "POST", "/api/dms/open", { userId: to.id })).conversation;
    track(conv.id);
    await call(f, "POST", `/api/dms/${conv.id}/messages`, { text: "hey" });
    expect((await call(to, "POST", `/api/dms/${conv.id}/${verb}`)).statusCode).toBe(200);
    const rows = await db.select().from(dmDeclines).where(eq(dmDeclines.userId, to.id));
    expect(rows.some((r) => r.fromUserId === f.id)).toBe(true);
    expect((await call(f, "POST", "/api/dms/open", { userId: to.id })).statusCode).toBe(403);
  }
});

test("close hides a conversation for the caller only, and a new message brings it back", async () => {
  const conv = json(await call(a, "POST", "/api/dms/open", { userId: b.id })).conversation;
  await call(b, "POST", `/api/dms/${conv.id}/accept`);
  await call(a, "POST", `/api/dms/${conv.id}/messages`, { text: "one" });
  expect(await listed(a)).toContain(conv.id);
  expect((await call(a, "POST", `/api/dms/${conv.id}/close`)).statusCode).toBe(200);
  expect(await listed(a)).not.toContain(conv.id);
  expect(await listed(b)).toContain(conv.id);

  frames = [];
  await call(b, "POST", `/api/dms/${conv.id}/messages`, { text: "two" });
  expect(await listed(a)).toContain(conv.id);
  expect(frames.some((x) => x.to === a.id && x.payload.type === "dm_conversation")).toBe(true);

  // Leaving a 1:1 behaves like close: the other side keeps their history.
  expect((await call(a, "POST", `/api/dms/${conv.id}/leave`)).statusCode).toBe(200);
  expect(await listed(a)).not.toContain(conv.id);
  expect((await call(b, "GET", `/api/dms/${conv.id}/messages`)).statusCode).toBe(200);
  expect(await listed(b)).toContain(conv.id);
});

test("typing and read are held to the send rules and skip blocked members", async () => {
  const conv = json(await call(f, "POST", "/api/dms/open", { userId: a.id })).conversation;
  track(conv.id);
  await call(f, "POST", `/api/dms/${conv.id}/messages`, { text: "hi" });
  await call(a, "POST", `/api/dms/${conv.id}/accept`);
  frames = [];
  expect((await call(a, "POST", `/api/dms/${conv.id}/typing`)).statusCode).toBe(200);
  expect(frames.some((x) => x.to === f.id && x.payload.type === "dm_typing")).toBe(true);

  await db.insert(userBlocks).values({ blockerId: f.id, blockedId: a.id, createdAt: new Date().toISOString() });
  frames = [];
  expect((await call(a, "POST", `/api/dms/${conv.id}/typing`)).statusCode).toBe(403);
  expect((await call(a, "POST", `/api/dms/${conv.id}/read`)).statusCode).toBe(403);
  expect(frames).toHaveLength(0);
  await db.delete(userBlocks).where(eq(userBlocks.blockerId, f.id));

  // A locked member of a conversation cannot send ambient frames either.
  const now = new Date().toISOString();
  await db.insert(conversationMembers).values({ conversationId: conv.id, userId: c.id, joinedAt: now });
  expect((await call(c, "POST", `/api/dms/${conv.id}/typing`)).statusCode).toBe(403);
  expect((await call(c, "POST", `/api/dms/${conv.id}/read`)).statusCode).toBe(403);
  await db.delete(conversationMembers).where(eq(conversationMembers.userId, c.id));
});

test("a group member only sees messages from after they joined", async () => {
  const id = track(`dms-grp-${tag}`);
  const t = (n: number) => new Date(Date.now() + n * 1000).toISOString();
  await db.insert(conversations).values({ id, kind: "group", ownerId: a.id, createdAt: t(-100), lastMessageAt: t(-1) });
  await db.insert(conversationMembers).values([
    { conversationId: id, userId: a.id, joinedAt: t(-100) },
    { conversationId: id, userId: b.id, joinedAt: t(-100) },
    { conversationId: id, userId: h.id, joinedAt: t(-10) },
  ]);
  const row = (sentAt: string, content: string) => ({
    fromUserId: a.id, username: a.username, avatarUrl: "", content, badges: "[]", sentAt, room: id,
  });
  await db.insert(messages).values([row(t(-50), "old"), row(t(-5), "new")]);
  const seen = async (who: Who) => (json(await call(who, "GET", `/api/dms/${id}/messages`)).messages as { content: string }[]).map((m) => m.content);
  expect(await seen(a)).toEqual(["old", "new"]);
  expect(await seen(h)).toEqual(["new"]);
});

test("list rows and messages carry the caller's stored safety notice", async () => {
  const opened = await call(a, "POST", "/api/dms/open", { userId: f.id });
  const conv = json(opened).conversation;
  track(conv.id);
  await call(a, "POST", `/api/dms/${conv.id}/messages`, { text: "hello" });
  await db.insert(dmSafetyNotices).values({ conversationId: conv.id, userId: f.id, kind: "grooming", createdAt: new Date().toISOString() });
  const msgs = json(await call(f, "GET", `/api/dms/${conv.id}/messages`));
  expect(msgs.safetyNotice).toMatchObject({ kind: "grooming" });
  const mine = json(await call(a, "GET", `/api/dms/${conv.id}/messages`));
  expect(mine.safetyNotice).toBeNull();
  const reqs = json(await call(f, "GET", "/api/dms")).conversations.find((c: { id: string }) => c.id === conv.id);
  expect(reqs.safetyNotice).toMatchObject({ kind: "grooming" });
  await db.delete(dmSafetyNotices).where(eq(dmSafetyNotices.conversationId, conv.id));
});

test("the owner's switch: off closes every DM endpoint, staff opens it to staff only, everyone is unchanged", async () => {
  const roleRows = await db
    .insert(roles)
    .values({ name: `dmstaff_${tag}`, position: 2, permissions: PERMISSIONS.KICK_MEMBERS, createdAt: new Date().toISOString() })
    .returning();
  const roleId = roleRows[0].id;
  await db.insert(userRoles).values([{ userId: e.id, roleId }, { userId: f.id, roleId }]);
  invalidateAll();
  invalidateStaffUserIds();
  try {
    await setLockdown({ dmAccess: "off" }, a.id);
    for (const who of [a, e]) {
      const res = await call(who, "GET", "/api/dms");
      expect(res.statusCode).toBe(403);
      expect(json(res)).toEqual({ error: "Direct messages are turned off right now." });
    }
    const off = json(await call(e, "GET", "/api/dms/status"));
    expect(off).toMatchObject({ enabled: false, access: "off" });

    await setLockdown({ dmAccess: "staff" }, a.id);
    // Non-staff are shut out of every endpoint; staff reach them.
    const shut = await call(a, "GET", "/api/dms");
    expect(shut.statusCode).toBe(403);
    expect(json(shut)).toEqual({ error: "Direct messages are only open to staff right now." });
    expect((await call(e, "GET", "/api/dms")).statusCode).toBe(200);
    expect(json(await call(a, "GET", "/api/dms/status"))).toMatchObject({ enabled: false, access: "staff" });
    expect(json(await call(e, "GET", "/api/dms/status"))).toMatchObject({ enabled: true, access: "staff" });

    // Staff to staff works; staff to a member does not.
    const ok = await call(e, "POST", "/api/dms/open", { userId: f.id });
    expect(ok.statusCode).toBe(200);
    track(json(ok).conversation.id);
    const toMember = await call(e, "POST", "/api/dms/open", { userId: a.id });
    expect(toMember.statusCode).toBe(403);
    expect(json(toMember)).toEqual({ error: "Direct messages are only open to staff right now." });
    // Sending into the staff thread works; a member can't open or send at all.
    const convId = json(ok).conversation.id;
    expect((await call(e, "POST", `/api/dms/${convId}/messages`, { text: "hi f" })).statusCode).toBe(200);
    expect((await call(a, "POST", "/api/dms/open", { userId: e.id })).statusCode).toBe(403);

    await setLockdown({ dmAccess: "everyone" }, a.id);
    const open = await call(a, "POST", "/api/dms/open", { userId: b.id });
    expect(open.statusCode).toBe(200);
    track(json(open).conversation.id);
    expect(json(await call(a, "GET", "/api/dms/status"))).toMatchObject({ enabled: true, access: "everyone" });
  } finally {
    await setLockdown({ dmAccess: "everyone" }, a.id);
    await db.delete(userRoles).where(eq(userRoles.roleId, roleId));
    await db.delete(roles).where(eq(roles.id, roleId));
    invalidateAll();
    invalidateStaffUserIds();
  }
});

test("staff's switch on one person closes every endpoint for them and stops others reaching them", async () => {
  const set = (disabled: boolean) => db.update(users).set({ dmsDisabled: disabled }).where(eq(users.id, h.id));
  await set(true);
  try {
    const shut = await call(h, "GET", "/api/dms");
    expect(shut.statusCode).toBe(403);
    expect(json(shut)).toEqual({ error: "Staff turned off direct messages for you." });
    expect(json(await call(h, "GET", "/api/dms/status"))).toMatchObject({ enabled: false, disabled: true });
    // Vague on purpose, like a block: the sender is not told why.
    const reach = await call(b, "POST", "/api/dms/open", { userId: h.id });
    expect(reach.statusCode).toBe(403);
    expect(json(reach)).toEqual({ error: "You can't message this user." });
    const group = await call(b, "POST", "/api/dms/group", { userIds: [h.id, g.id] });
    expect(group.statusCode).toBe(403);
  } finally {
    await set(false);
  }
  expect(json(await call(h, "GET", "/api/dms/status"))).toMatchObject({ enabled: true, disabled: false });
  const open = await call(b, "POST", "/api/dms/open", { userId: h.id });
  expect(open.statusCode).toBe(200);
  track(json(open).conversation.id);
});
