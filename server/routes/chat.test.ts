import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import multipart from "@fastify/multipart";
import { randomBytes } from "crypto";
import { and, eq, inArray, like } from "drizzle-orm";
import Fastify from "fastify";
import { db } from "../data/db";
import {
  achievements,
  channelPostRoles,
  channelViewRoles,
  channels,
  coinLedger,
  conversationMembers,
  conversations,
  filterHits,
  messages,
  riskEvents,
  roles,
  userRoles,
  users,
} from "../data/schema";
import { createAccessToken } from "../lib/auth";
import { getChatLogChannel } from "../lib/chatLog";
import * as contentAi from "../lib/contentFilterAi";
import * as imageModeration from "../lib/imageModeration";
import * as modActions from "../lib/modActions";
import { PERMISSIONS } from "../lib/permissions";
import * as siteSettings from "../lib/siteSettings";
import { LINKS_BY_DM_ERROR } from "../lib/linkAllow";
import { invalidateUser } from "../lib/userCache";
import { buildFtsQuery, chatRoutes } from "./chat";

test("buildFtsQuery prefix-matches terms of 3+ characters and whole-word matches shorter ones", () => {
  expect(buildFtsQuery("cat")).toBe('"cat"*');
  expect(buildFtsQuery("a")).toBe('"a"');
  expect(buildFtsQuery("th")).toBe('"th"');
  expect(buildFtsQuery("a cat th")).toBe('"a" "cat"* "th"');
});

test("buildFtsQuery strips FTS syntax and returns null when nothing is left", () => {
  expect(buildFtsQuery("  ")).toBeNull();
  expect(buildFtsQuery('"* -()')).toBeNull();
  expect(buildFtsQuery('ca"t* OR')).toBe('"cat"* "OR"');
  // Only the first eight terms are searched.
  expect(buildFtsQuery("aaa bbb ccc ddd eee fff ggg hhh iii")!.split(" ")).toHaveLength(8);
});

// --- POST /api/chat/channels/:name/messages, end to end ---------------------
const app = Fastify();
const tag = randomBytes(6).toString("hex");
const sender = { id: `send-route-${tag}`, username: `sr_${tag}` };
const room = `send-route-${tag}`;
// Rooms for the edit, caption and bot gates below; cleaned up with the rest.
const trustedRoom = `${room}-t`;
const lockedRoom = `${room}-l`;
const dmRoom = `${room}-dm`;
const headers = { authorization: `Bearer ${createAccessToken(sender.id, sender.username)}` };
const send = (content: string) =>
  app.inject({ method: "POST", url: `/api/chat/channels/${room}/messages`, headers, payload: { content } });
const setSender = (patch: Partial<typeof users.$inferInsert>) =>
  db.update(users).set(patch).where(eq(users.id, sender.id));

// classifyErp is env-gated and on by default, so a suspicious-but-not-regex
// text would reach the real provider. Stubbed for the whole file; the regex
// tier is what these tests mostly exercise.
const classify = spyOn(contentAi, "classifyErp");
// The sender is a new account, so screening runs on every send. Its outside
// calls are stubbed the same way, and the ban itself, which would post a
// notice and an audit row. Automod is forced on (it is the ban's kill switch)
// and risk mode to log, whatever the dev database says.
const realLockdown = siteSettings.getLockdown;
const lockdown = spyOn(siteSettings, "getLockdown");
const omni = spyOn(imageModeration, "moderateTextOmni");
const watched = spyOn(contentAi, "classifyWatched");
const ban = spyOn(modActions, "banAccount");

beforeAll(async () => {
  lockdown.mockImplementation(async () => ({ ...(await realLockdown()), automodEnabled: true, riskMode: "log" }));
  omni.mockImplementation(async () => null);
  watched.mockImplementation(async () => ({ block: false, kind: null, confidence: 0, reason: "" }));
  ban.mockImplementation(async () => ({ until: "9999-12-31T00:00:00.000Z", hwBanned: false, deviceKeys: [] }));
  classify.mockImplementation(async (text: string) =>
    text.includes("nsfw talk") ? { reason: "sexual_roleplay", label: "ai_sexual_roleplay" } : null,
  );
  await app.register(multipart);
  await app.register(chatRoutes);
  await app.ready();
  const now = new Date().toISOString();
  await db.insert(users).values({ id: sender.id, username: sender.username, passwordHash: "x", display: "Send Route", pfp: "", badges: "[]", createdAt: now, updatedAt: now });
  await db.insert(channels).values({ name: room, createdBy: sender.id, createdAt: now });
  await db.insert(channels).values({ name: trustedRoom, trustedOnly: true, createdBy: sender.id, createdAt: now });
  await db.insert(channels).values({ name: lockedRoom, locked: true, createdBy: sender.id, createdAt: now });
  await db.insert(conversations).values({ id: dmRoom, createdAt: now });
  await db.insert(conversationMembers).values({ conversationId: dmRoom, userId: sender.id, joinedAt: now });
});

afterAll(async () => {
  // The milestone check behind a send is not awaited by the route.
  await new Promise((resolve) => setTimeout(resolve, 50));
  const logChannel = await getChatLogChannel();
  if (logChannel)
    await db.delete(messages).where(and(eq(messages.room, logChannel), like(messages.content, `%#${room} %`)));
  for (const r of [room, trustedRoom, lockedRoom, dmRoom])
    await db.delete(messages).where(eq(messages.room, r));
  await db.delete(conversationMembers).where(eq(conversationMembers.conversationId, dmRoom));
  await db.delete(conversations).where(eq(conversations.id, dmRoom));
  await db.delete(filterHits).where(eq(filterHits.userId, sender.id));
  await db.delete(achievements).where(eq(achievements.userId, sender.id));
  await db.delete(coinLedger).where(eq(coinLedger.userId, sender.id));
  for (const r of [room, trustedRoom, lockedRoom]) await db.delete(channels).where(eq(channels.name, r));
  classify.mockRestore();
  for (const spy of [lockdown, omni, watched, ban]) spy.mockRestore();
  await db.delete(riskEvents).where(eq(riskEvents.userId, sender.id));
  await db.delete(users).where(eq(users.id, sender.id));
  invalidateUser(sender.id);
  await app.close();
});

test("a send answers with the stored row, pays one coin and leaves one log copy", async () => {
  const res = await send("send route hello");
  expect(res.statusCode).toBe(200);
  const sent = JSON.parse(res.body);
  const [stored] = await db.select().from(messages).where(eq(messages.id, sent.id));
  expect(sent).toEqual(JSON.parse(JSON.stringify(stored)));
  expect(stored).toMatchObject({ room, fromUserId: sender.id, content: "send route hello" });

  const paid = await db
    .select()
    .from(coinLedger)
    .where(and(eq(coinLedger.userId, sender.id), eq(coinLedger.reason, "message")));
  expect(paid.map((row) => row.delta)).toEqual([1]);

  // Chat logging is a setting of the database the suite runs against.
  const logChannel = await getChatLogChannel();
  if (logChannel) {
    const copies = await db
      .select()
      .from(messages)
      .where(and(eq(messages.room, logChannel), like(messages.content, `%sent message ${sent.id} at%`)));
    expect(copies).toHaveLength(1);
    expect(copies[0].content).toContain("Content: send route hello");
  }
});

test("a timed-out or banned sender gets the same refusals as before", async () => {
  const until = new Date(Date.now() + 60_000).toISOString();
  await setSender({ chatMutedUntil: until, muteReason: "calm down" });
  const muted = await send("while muted");
  expect(muted.statusCode).toBe(403);
  expect(JSON.parse(muted.body)).toEqual({ error: "You are timed out", reason: "calm down", until });

  // A ban is reported ahead of a timeout.
  await setSender({ chatBannedUntil: until, banReason: "spam" });
  const banned = await send("while banned");
  expect(banned.statusCode).toBe(403);
  expect(JSON.parse(banned.body)).toEqual({ error: "You are banned from chat", reason: "spam", until });

  await setSender({ chatMutedUntil: null, muteReason: null, chatBannedUntil: null, banReason: null });
  expect((await send("free again")).statusCode).toBe(200);
  expect(await db.select().from(messages).where(eq(messages.room, room))).toHaveLength(2);
});

// --- the same text checks on the paths that skip the send handler -----------
const ERP = "wanna sext me";
const edit = (id: number, content: string) =>
  app.inject({ method: "PATCH", url: `/api/chat/messages/${id}`, headers, payload: { content } });
const seed = async (inRoom: string, content: string) => {
  const [row] = await db
    .insert(messages)
    .values({ fromUserId: sender.id, username: sender.username, avatarUrl: "", content, badges: "[]", sentAt: new Date().toISOString(), room: inRoom })
    .returning();
  return row.id;
};
const contentOf = async (id: number) =>
  (await db.select({ content: messages.content }).from(messages).where(eq(messages.id, id)))[0].content;

test("an edit into ERP text is refused with the send path's status and body", async () => {
  const id = await seed(room, "edit target before");
  const sent = await send(ERP);
  const edited = await edit(id, ERP);
  expect(sent.statusCode).toBe(400);
  expect(JSON.parse(sent.body)).toMatchObject({ code: "erp_request" });
  expect(edited.statusCode).toBe(sent.statusCode);
  expect(edited.body).toBe(sent.body);
  expect(await contentOf(id)).toBe("edit target before");
});

test("an edit that reaches the AI tier is refused too, and clean text never does", async () => {
  const id = await seed(room, "edit target ai");
  classify.mockClear();
  const flagged = await edit(id, "just some nsfw talk here");
  expect(flagged.statusCode).toBe(400);
  expect(JSON.parse(flagged.body).code).toBe("ai_sexual_roleplay");
  expect(await contentOf(id)).toBe("edit target ai");

  const callsBefore = classify.mock.calls.length;
  expect((await edit(id, "perfectly ordinary words")).statusCode).toBe(200);
  expect(classify.mock.calls.length).toBe(callsBefore);
});

test("an edit to clean text goes through", async () => {
  const id = await seed(room, "edit target clean");
  const res = await edit(id, "edited into something fine");
  expect(res.statusCode).toBe(200);
  const body = JSON.parse(res.body);
  expect(body).toMatchObject({ id, content: "edited into something fine" });
  expect(body.editedAt).toBeTruthy();
  expect(await contentOf(id)).toBe("edited into something fine");
});

test("an edit in a trusted-only channel is refused until the account is trusted", async () => {
  const id = await seed(trustedRoom, "trusted room before");
  const refused = await edit(id, "trusted room after");
  expect(refused.statusCode).toBe(403);
  expect(JSON.parse(refused.body).error).toContain("trusted members");
  expect(await contentOf(id)).toBe("trusted room before");

  await setSender({ trustOverride: "granted" });
  try {
    expect((await edit(id, "trusted room after")).statusCode).toBe(200);
    expect(await contentOf(id)).toBe("trusted room after");
  } finally {
    await setSender({ trustOverride: null });
  }
});

test("an edit in a locked channel is still refused as locked", async () => {
  const id = await seed(lockedRoom, "locked room before");
  const res = await edit(id, "locked room after");
  expect(res.statusCode).toBe(403);
  expect(JSON.parse(res.body)).toEqual({ error: "This channel is locked." });
});

// DM edits go through /api/dms, which gates and screens them; this route
// would edit a DM into anything unscreened, so it does not know DM rooms.
test("a DM message cannot be edited through the channel route", async () => {
  const id = await seed(dmRoom, "dm before");
  const res = await edit(id, "dm after");
  expect(res.statusCode).toBe(404);
  expect(JSON.parse(res.body)).toEqual({ error: "Message not found" });
});

const boundary = `----gap${tag}`;
const upload = (caption: string) =>
  app.inject({
    method: "POST",
    url: `/api/chat/channels/${room}/upload`,
    headers: { ...headers, "content-type": `multipart/form-data; boundary=${boundary}` },
    payload: [
      `--${boundary}\r\nContent-Disposition: form-data; name="caption"\r\n\r\n${caption}\r\n`,
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\nContent-Type: image/png\r\n\r\nnot-a-real-png\r\n`,
      `--${boundary}--\r\n`,
    ].join(""),
  });

test("an upload caption meets the ERP block before any other gate", async () => {
  const sent = await send(ERP);
  const refused = await upload(ERP);
  expect(refused.statusCode).toBe(400);
  expect(refused.body).toBe(sent.body);
  expect((await upload("just some nsfw talk here")).statusCode).toBe(400);
  // A clean caption gets past it and meets the next gate: this account is new,
  // so images are not unlocked. That is the control for the two refusals above.
  const clean = await upload("a nice picture");
  expect(clean.statusCode).toBe(403);
  expect(JSON.parse(clean.body).code).toBe("not_trusted");
  expect(await db.select().from(messages).where(and(eq(messages.room, room), like(messages.imageUrl, "/uploads/%")))).toHaveLength(0);
});

test("/8ball does not echo ERP text", async () => {
  const sent = await send(ERP);
  const bot = (arg: string) =>
    app.inject({ method: "POST", url: `/api/chat/channels/${room}/bot`, headers, payload: { command: "8ball", arg } });
  const refused = await bot(ERP);
  expect(refused.statusCode).toBe(400);
  expect(refused.body).toBe(sent.body);
  const ai = await bot("some nsfw talk to the ball");
  expect(ai.statusCode).toBe(400);
  expect(JSON.parse(ai.body).code).toBe("ai_sexual_roleplay");
  expect(await db.select().from(messages).where(and(eq(messages.room, room), like(messages.content, "%asked:%")))).toHaveLength(0);
});

// --- the slur guard on a new account ----------------------------------------
// ROT13 and a leetspeak swap, so this file never spells the word.
const DISGUISED = "avttre"
  .replace(/[a-z]/g, (c) => String.fromCharCode(((c.charCodeAt(0) - 84) % 26) + 97))
  .replace(/i/g, "1")
  .replace(/e/g, "3");

test("a disguised slur sent from a new account bans it, and nothing is stored", async () => {
  ban.mockClear();
  const res = await send(`you are a ${DISGUISED}`);
  expect(res.statusCode).toBe(403);
  expect(JSON.parse(res.body)).toMatchObject({ error: "You are banned from chat", code: "banned" });
  expect(ban).toHaveBeenCalledTimes(1);
  expect(ban.mock.calls[0][1]).toBe(sender.id);
  expect(await db.select().from(messages).where(and(eq(messages.room, room), like(messages.content, `%${DISGUISED}%`)))).toHaveLength(0);
  const autobans = await db
    .select()
    .from(riskEvents)
    .where(and(eq(riskEvents.userId, sender.id), eq(riskEvents.event, "autoban")));
  expect(autobans.length).toBeGreaterThan(0);
});

test("the same slur edited in bans it too, and the message keeps its text", async () => {
  ban.mockClear();
  const id = await seed(room, "edit target slur");
  const res = await edit(id, `edited: ${DISGUISED}`);
  expect(res.statusCode).toBe(403);
  expect(JSON.parse(res.body).code).toBe("banned");
  expect(ban).toHaveBeenCalledTimes(1);
  expect(await contentOf(id)).toBe("edit target slur");
});

test("a clean send from a new account goes through", async () => {
  ban.mockClear();
  const res = await send("a perfectly normal hello from a new account");
  expect(res.statusCode).toBe(200);
  expect(ban).not.toHaveBeenCalled();
});

test("offering a link by DM is refused, also when the link word is in the message replied to", async () => {
  const url = `/api/chat/channels/${room}/messages`;
  const asked = JSON.parse((await send("when is the link?")).body);
  const offer = { content: "to breeze? can dm it", replyToId: asked.id };
  const refused = await app.inject({ method: "POST", url, headers, payload: offer });
  expect(refused.statusCode).toBe(403);
  expect(JSON.parse(refused.body)).toEqual({ error: LINKS_BY_DM_ERROR });
  const hits = await db.select().from(filterHits).where(eq(filterHits.userId, sender.id));
  expect(hits.map((h) => h.words)).toContain('["link by DM"]');

  // The same words under nothing about a link are ordinary chat.
  expect((await send(offer.content)).statusCode).toBe(200);
  expect((await send("dm me for the link")).statusCode).toBe(403);
});

// --- channel role lists bind everyone below the manager tier ----------------
// (who skips them is in chatChannelRoles.test.ts; these are the routes around it)
describe("a channel posted to by the Manager role only", () => {
  const admin = { id: `send-route-adm-${tag}`, username: `sra_${tag}` };
  const manager = { id: `send-route-mgr-${tag}`, username: `srm_${tag}` };
  const postRoom = `${room}-mgr`;
  const viewRoom = `${room}-mgrv`;
  const trustRoom = `${room}-mgrt`;
  const roleIds: number[] = [];
  const as = (who: { id: string; username: string }) => ({
    authorization: `Bearer ${createAccessToken(who.id, who.username)}`,
  });
  const sendAs = (who: typeof admin, inRoom: string, content: string) =>
    app.inject({ method: "POST", url: `/api/chat/channels/${inRoom}/messages`, headers: as(who), payload: { content } });

  beforeAll(async () => {
    const now = new Date().toISOString();
    for (const u of [admin, manager])
      await db.insert(users).values({ ...u, passwordHash: "x", display: u.username, pfp: "", badges: "[]", createdAt: now, updatedAt: now });
    const [adminRole] = await db
      .insert(roles)
      .values({ name: `adm-${tag}`, permissions: PERMISSIONS.MANAGE_CHANNELS | PERMISSIONS.MANAGE_MESSAGES, createdAt: now })
      .returning();
    const [managerRole] = await db
      .insert(roles)
      .values({ name: `mgr-${tag}`, permissions: PERMISSIONS.MANAGE_ROLES, createdAt: now })
      .returning();
    roleIds.push(adminRole.id, managerRole.id);
    await db.insert(userRoles).values([
      { userId: admin.id, roleId: adminRole.id },
      { userId: manager.id, roleId: managerRole.id },
    ]);
    await db.insert(channels).values([
      { name: postRoom, createdBy: manager.id, createdAt: now },
      { name: viewRoom, createdBy: manager.id, createdAt: now },
      { name: trustRoom, trustedOnly: true, createdBy: manager.id, createdAt: now },
    ]);
    await db.insert(channelPostRoles).values({ channelName: postRoom, roleId: managerRole.id });
    await db.insert(channelViewRoles).values({ channelName: viewRoom, roleId: managerRole.id });
  });

  afterAll(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const ids = [admin.id, manager.id];
    const rooms = [postRoom, viewRoom, trustRoom];
    const logChannel = await getChatLogChannel();
    if (logChannel)
      for (const r of rooms)
        await db.delete(messages).where(and(eq(messages.room, logChannel), like(messages.content, `%#${r} %`)));
    await db.delete(messages).where(inArray(messages.fromUserId, ids));
    await db.delete(channels).where(inArray(channels.name, rooms));
    await db.delete(roles).where(inArray(roles.id, roleIds));
    for (const t of [achievements, coinLedger, filterHits, riskEvents])
      await db.delete(t).where(inArray(t.userId, ids));
    await db.delete(users).where(inArray(users.id, ids));
    for (const id of ids) invalidateUser(id);
  });

  test("the channel list shows the admin a read-only channel and hides a manager-only one", async () => {
    const list = async (who: typeof admin) => {
      const res = await app.inject({ method: "GET", url: "/api/chat/channels", headers: as(who) });
      expect(res.statusCode).toBe(200);
      return new Map((JSON.parse(res.body) as { name: string; canPost: boolean }[]).map((c) => [c.name, c]));
    };
    const forAdmin = await list(admin);
    expect(forAdmin.get(postRoom)?.canPost).toBe(false);
    expect(forAdmin.has(viewRoom)).toBe(false);
    expect(forAdmin.get(trustRoom)?.canPost).toBe(true);
    const forManager = await list(manager);
    expect(forManager.get(postRoom)?.canPost).toBe(true);
    expect(forManager.get(viewRoom)?.canPost).toBe(true);
  });

  test("losing the Manage Channels shortcut doesn't shut staff out of trusted-only channels", async () => {
    expect((await sendAs(admin, trustRoom, "staff are trusted by the job")).statusCode).toBe(200);
  });

  test("the admin can't edit or delete their way back in", async () => {
    const shutOut = { error: "Only managers can change a channel you can't post in." };
    for (const target of [postRoom, viewRoom]) {
      const patched = await app.inject({
        method: "PATCH",
        url: `/api/chat/channels/${target}`,
        headers: as(admin),
        payload: { postRoleIds: [], viewRoleIds: [] },
      });
      expect(patched.statusCode).toBe(403);
      expect(JSON.parse(patched.body)).toEqual(shutOut);
      const deleted = await app.inject({ method: "DELETE", url: `/api/chat/channels/${target}`, headers: as(admin) });
      expect(deleted.statusCode).toBe(403);
      expect(JSON.parse(deleted.body)).toEqual(shutOut);
    }
    const kept = await db.select().from(channelPostRoles).where(eq(channelPostRoles.channelName, postRoom));
    expect(kept.map((r) => r.roleId)).toEqual([roleIds[1]]);
    expect(await db.select().from(channels).where(inArray(channels.name, [postRoom, viewRoom]))).toHaveLength(2);
  });
});
