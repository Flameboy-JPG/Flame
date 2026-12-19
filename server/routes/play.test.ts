import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import cookie from "@fastify/cookie";
import { randomBytes } from "crypto";
import { and, eq, inArray } from "drizzle-orm";
import Fastify from "fastify";
import { db, sqlite } from "../data/db";
import { achievements, channels, chessReviews, coinLedger, friends, messages, playMatches, playPrizes, playRatingLog, playRatings, playScores, playSeats, roles, userBlocks, userRoles, users } from "../data/schema";
import { runMigrations } from "../db/migrate";
import { createAccessToken } from "../lib/auth";
import { getLockdown, setLockdown, type PlayAccess } from "../lib/siteSettings";
import { PERMISSIONS } from "../lib/permissions";
import { retireUserContent } from "../lib/retireUser";
import { invalidateAll, invalidateUser } from "../lib/userCache";
import * as userDevices from "../lib/userDevices";
import { earnedToday, ledgerWrite } from "../lib/economy";
import { CARDS_PER_WINDOW, forgetWindows } from "../lib/play/limits";
import { GAMES } from "../lib/play/registry";
import { DAILY_REWARD, RATING_FLOOR, WEEKLY_PRIZES, lastFullWeek } from "../lib/play/settle";
import { PLAYABLES_CHANNEL, threadName } from "../lib/play/thread";
import type { Engine } from "../lib/play/types";
import { getTrust, invalidateTrust } from "../lib/trust";
import { dueVoiceMutes } from "../lib/voiceMute";
import { IDLE_MS, LOBBY_MS, RATING_LOG_MS, altLinks, awardWeeklyPrizes, duePlay, playRoutes, prunePlay, seedPlayables, sweepPlay } from "./play";
import { canViewChannel, chatRoutes } from "./chat";

const app = Fastify();
const tag = randomBytes(6).toString("hex");
const acct = { id: `play-test-a-${tag}`, username: `playa_${tag}`.slice(0, 20) };
let accountToken = "";
let hostGuest = "";
let joinGuest = "";
let thirdGuest = "";
let previousAccess: PlayAccess = "off";
const matchIds: string[] = [];

type Match = {
  id: string;
  code: string | null;
  status: string;
  version: number;
  you: number | null;
  seats: { seat: number; name: string; guest: boolean; left: boolean; place: number | null }[];
  view: { legal: number[]; turn: number; board: number[] } | null;
  result: { places: number[] } | null;
};

async function call(method: "GET" | "POST", url: string, token: string | null, payload?: unknown) {
  const res = await app.inject({
    method,
    url,
    headers: token ? { authorization: `Bearer ${token}` } : {},
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
  return { status: res.statusCode, body: res.json() as Record<string, unknown> & { match: Match; error?: string } };
}

function deviceToken() {
  const id = Bun.randomUUIDv7();
  return app.signCookie(id);
}

const readSeatCount = (matchId: string) => db.select().from(playSeats).where(eq(playSeats.matchId, matchId)).all().length;

const newRoom = async (token: string, extra: object = {}) => {
  const out = await call("POST", "/api/play/matches", token, { game: "connect4", ...extra });
  expect(out.status).toBe(200);
  matchIds.push(out.body.match.id);
  return out.body.match;
};

beforeAll(async () => {
  // The money tests play connect4 because it's the shortest game. It isn't staked for real.
  GAMES.connect4 = { ...GAMES.connect4, stakes: true };
  await runMigrations();
  await app.register(cookie, { secret: "play-test-secret" });
  await app.register(playRoutes);
  await app.register(chatRoutes);
  await app.ready();
  await seedPlayables();
  const now = new Date().toISOString();
  await db.insert(users).values({
    id: acct.id,
    username: acct.username,
    passwordHash: "x",
    display: "Test Player",
    pfp: "",
    badges: "[]",
    createdAt: now,
    updatedAt: now,
  });
  invalidateUser(acct.id);
  accountToken = createAccessToken(acct.id, acct.username);
  previousAccess = (await getLockdown()).playAccess;
  await setLockdown({ playAccess: "everyone" }, "play-test");
});

// New browsers per test: one guest holding every test's rooms would hit the live-game limit.
beforeEach(async () => {
  hostGuest = deviceToken();
  joinGuest = deviceToken();
  thirdGuest = deviceToken();
  forgetWindows();
  await db.delete(playSeats).where(eq(playSeats.userId, acct.id));
});

afterAll(async () => {
  delete GAMES.connect4.stakes;
  await setLockdown({ playAccess: previousAccess }, "play-test");
  if (matchIds.length) {
    const rooms = matchIds.map(threadName);
    await db.delete(messages).where(inArray(messages.room, rooms));
    await db.delete(channels).where(inArray(channels.name, rooms));
    await db.delete(messages).where(eq(messages.room, PLAYABLES_CHANNEL));
    await db.delete(playSeats).where(inArray(playSeats.matchId, matchIds));
    await db.delete(playMatches).where(inArray(playMatches.id, matchIds));
  }
  await db.delete(users).where(inArray(users.id, [acct.id]));
  invalidateUser(acct.id);
  await app.close();
});

test("two guests play a whole game by code", async () => {
  const room = await newRoom(hostGuest);
  expect(room.status).toBe("lobby");
  expect(room.you).toBe(0);
  expect(room.code).toHaveLength(5);

  const joined = await call("POST", "/api/play/join", joinGuest, { code: room.code!.toLowerCase() });
  expect(joined.status).toBe(200);
  expect(joined.body.match.you).toBe(1);
  expect(joined.body.match.seats.every((s) => s.guest)).toBe(true);
  expect(joined.body.match.seats[0].name).not.toBe(joined.body.match.seats[1].name);

  const refused = await call("POST", `/api/play/${room.id}/start`, joinGuest);
  expect(refused.status).toBe(403);

  const started = await call("POST", `/api/play/${room.id}/start`, hostGuest);
  expect(started.body.match.status).toBe("active");

  const tokens = [hostGuest, joinGuest];
  let match = started.body.match;
  // Whoever goes first fills column 0 while the other fills column 1.
  for (let i = 0; i < 7; i++) {
    const seat = match.view!.turn;
    const out = await call("POST", `/api/play/${room.id}/act`, tokens[seat], { input: i % 2 });
    expect(out.status).toBe(200);
    match = out.body.match;
  }
  expect(match.status).toBe("done");
  expect(match.result!.places.sort()).toEqual([1, 2]);
  expect(match.seats.map((s) => s.place).sort()).toEqual([1, 2]);
});

test("a stranger is refused a move, and someone else's turn is refused", async () => {
  const room = await newRoom(hostGuest);
  await call("POST", "/api/play/join", joinGuest, { code: room.code });
  const started = await call("POST", `/api/play/${room.id}/start`, hostGuest);
  const stranger = await call("POST", `/api/play/${room.id}/act`, thirdGuest, { input: 0 });
  expect(stranger.status).toBe(403);
  const waiting = started.body.match.view!.turn === 0 ? joinGuest : hostGuest;
  const early = await call("POST", `/api/play/${room.id}/act`, waiting, { input: 0 });
  expect(early.status).toBe(400);
  expect(early.body.error).toBe("It's not your turn");
});

test("a private room's id alone opens nothing", async () => {
  const room = await newRoom(hostGuest);
  const byId = await call("POST", "/api/play/join", thirdGuest, { id: room.id });
  expect(byId.status).toBe(404);
  const look = await call("GET", `/api/play/${room.id}`, thirdGuest);
  expect(look.status).toBe(404);
  const withCode = await call("GET", `/api/play/${room.id}?c=${room.code}`, thirdGuest);
  expect(withCode.status).toBe(200);
  expect(withCode.body.match.you).toBeNull();
  expect(withCode.body.match.code).toBeNull();
});

test("guests can't start or join public matches, and accounts can", async () => {
  const start = await call("POST", "/api/play/matches", hostGuest, { game: "connect4", visibility: "public" });
  expect(start.status).toBe(403);
  expect(start.body.signup).toBe(true);

  const room = await newRoom(accountToken, { visibility: "public" });
  const guest = await call("POST", "/api/play/join", joinGuest, { code: room.code });
  expect(guest.status).toBe(403);
  expect(guest.body.signup).toBe(true);

  const listed = await call("GET", "/api/play/live", joinGuest);
  expect(listed.status).toBe(200);
});

test("a bad session token is a 401, never a guest", async () => {
  const room = await newRoom(hostGuest);
  const out = await call("POST", "/api/play/join", "aaa.bbb.ccc", { code: room.code });
  expect(out.status).toBe(401);
  const none = await call("POST", "/api/play/join", null, { code: room.code });
  expect(none.status).toBe(401);
  const forged = await call("POST", "/api/play/join", `${Bun.randomUUIDv7()}.forged-signature-here`, { code: room.code });
  expect(forged.status).toBe(401);
});

test("the switch closes it for everyone, and staff mode shuts guests out", async () => {
  const room = await newRoom(hostGuest);
  await setLockdown({ playAccess: "off" }, "play-test");
  expect((await call("GET", `/api/play/${room.id}`, hostGuest)).status).toBe(403);
  expect((await call("GET", "/api/play/me", accountToken)).body.open).toBe(false);
  await setLockdown({ playAccess: "staff" }, "play-test");
  expect((await call("POST", "/api/play/matches", hostGuest, { game: "connect4" })).status).toBe(403);
  await setLockdown({ playAccess: "everyone" }, "play-test");
  expect((await call("GET", "/api/play/me", hostGuest)).body.open).toBe(true);
});

test("the host leaving a lobby hands it to the next seat", async () => {
  const room = await newRoom(hostGuest);
  await call("POST", "/api/play/join", joinGuest, { code: room.code });
  await call("POST", `/api/play/${room.id}/leave`, hostGuest);
  const after = await call("GET", `/api/play/${room.id}`, joinGuest);
  expect(after.body.match.you).toBe(0);
  expect(after.body.match.seats).toHaveLength(1);
  const started = await call("POST", `/api/play/${room.id}/start`, joinGuest);
  expect(started.status).toBe(409);
  await call("POST", `/api/play/${room.id}/leave`, joinGuest);
  const empty = await call("GET", `/api/play/${room.id}?c=${room.code}`, joinGuest);
  expect(empty.body.match.status).toBe("abandoned");
});

test("walking out of a live game loses it", async () => {
  const room = await newRoom(hostGuest);
  await call("POST", "/api/play/join", joinGuest, { code: room.code });
  await call("POST", `/api/play/${room.id}/start`, hostGuest);
  await call("POST", `/api/play/${room.id}/leave`, joinGuest);
  const after = await call("GET", `/api/play/${room.id}`, hostGuest);
  expect(after.body.match.status).toBe("done");
  expect(after.body.match.result!.places).toEqual([1, 2]);
});

test("someone the host removes can't come back in", async () => {
  const room = await newRoom(hostGuest);
  await call("POST", "/api/play/join", joinGuest, { code: room.code });
  expect((await call("POST", `/api/play/${room.id}/kick`, joinGuest, { seat: 0 })).status).toBe(403);
  const kicked = await call("POST", `/api/play/${room.id}/kick`, hostGuest, { seat: 1 });
  expect(kicked.body.match.seats).toHaveLength(1);
  const back = await call("POST", "/api/play/join", joinGuest, { code: room.code });
  expect(back.status).toBe(403);
});

test("a late click settles the clock instead of beating it", async () => {
  const room = await newRoom(hostGuest);
  await call("POST", "/api/play/join", joinGuest, { code: room.code });
  const started = await call("POST", `/api/play/${room.id}/start`, hostGuest);
  const mover = started.body.match.view!.turn === 0 ? hostGuest : joinGuest;
  db.update(playMatches).set({ deadlineAt: new Date(Date.now() - 1000).toISOString() }).where(inArray(playMatches.id, [room.id])).run();
  const late = await call("POST", `/api/play/${room.id}/act`, mover, { input: 0 });
  expect(late.status).toBe(409);
  expect(late.body.error).toBe("Time's up");
  // The auto-played move landed, so the turn has passed.
  expect(late.body.match.view!.board.filter(Boolean)).toHaveLength(1);
});

test("the sweeper closes an idle lobby and forfeits an idle game", async () => {
  const idle = await newRoom(hostGuest);
  sweepPlay(Date.now() + LOBBY_MS + 1000);
  const after = await call("GET", `/api/play/${idle.id}?c=${idle.code}`, joinGuest);
  expect(after.body.match.status).toBe("abandoned");
  expect((await call("POST", "/api/play/join", joinGuest, { code: idle.code })).status).toBe(404);

  const room = await newRoom(hostGuest);
  await call("POST", "/api/play/join", joinGuest, { code: room.code });
  await call("POST", `/api/play/${room.id}/start`, hostGuest);
  sweepPlay(Date.now() + 31_000);
  sweepPlay(Date.now() + 62_000);
  sweepPlay(Date.now() + 93_000);
  const done = await call("GET", `/api/play/${room.id}`, hostGuest);
  expect(done.body.match.status).toBe("done");
});

test("polling says when nothing moved", async () => {
  const room = await newRoom(hostGuest);
  const same = await call("GET", `/api/play/${room.id}?since=${room.version}`, hostGuest);
  expect(same.body.unchanged).toBe(true);
  await call("POST", "/api/play/join", joinGuest, { code: room.code });
  const moved = await call("GET", `/api/play/${room.id}?since=${room.version}`, hostGuest);
  expect(moved.body.match.seats).toHaveLength(2);
});

test("a guest who signs up in the same browser keeps the seat", async () => {
  const room = await newRoom(hostGuest);
  const did = hostGuest.slice(0, hostGuest.indexOf("."));
  const signedIn = createAccessToken(acct.id, acct.username, did);
  const look = await call("GET", `/api/play/${room.id}`, signedIn);
  expect(look.body.match.you).toBe(0);
});

test("quick chat takes a phrase number and nothing else", async () => {
  const room = await newRoom(hostGuest);
  expect((await call("POST", `/api/play/${room.id}/say`, hostGuest, { phrase: 2 })).status).toBe(200);
  expect((await call("POST", `/api/play/${room.id}/say`, hostGuest, { phrase: "hello" })).status).toBe(400);
  expect((await call("POST", `/api/play/${room.id}/say`, joinGuest, { phrase: 2 })).status).toBe(403);
});

test("finished matches are removed after a week", async () => {
  const room = await newRoom(hostGuest);
  await call("POST", `/api/play/${room.id}/leave`, hostGuest);
  await prunePlay(Date.now() + 8 * 86_400_000);
  const gone = await call("GET", `/api/play/${room.id}?c=${room.code}`, hostGuest);
  expect(gone.status).toBe(404);
});

// ---------------------------------------------------------------- threads and cards

const cardOf = (id: string) => {
  const row = db.select({ cardMessageId: playMatches.cardMessageId }).from(playMatches).where(eq(playMatches.id, id)).get();
  if (!row?.cardMessageId) return null;
  const msg = db.select().from(messages).where(eq(messages.id, row.cardMessageId)).get();
  return msg?.playJson ? (JSON.parse(msg.playJson) as Record<string, unknown>) : null;
};

async function postInThread(room: string, token: string, content: string) {
  return call("POST", `/api/chat/channels/${room}/messages`, token, { content });
}

test("a public match posts a card and opens a thread at once, with no code on the card", async () => {
  const room = await newRoom(accountToken, { visibility: "public" });
  expect((room as unknown as { thread: string }).thread).toBe(threadName(room.id));
  const card = cardOf(room.id)!;
  expect(card.public).toBe(true);
  expect(JSON.stringify(card)).not.toContain(room.code!);
  const chan = db.select().from(channels).where(eq(channels.name, threadName(room.id))).get()!;
  expect(chan.private).toBe(true);
  expect(chan.kind).toBe("match");
  expect(chan.allowMedia).toBe(false);
});

test("a code room gets no card until someone signed in opens a thread, and a guest can't", async () => {
  const room = await newRoom(accountToken);
  expect(cardOf(room.id)).toBeNull();
  const guestRoom = await newRoom(hostGuest);
  const refused = await call("POST", `/api/play/${guestRoom.id}/thread`, hostGuest);
  expect(refused.status).toBe(403);
  expect(refused.body.signup).toBe(true);
  expect((await call("POST", `/api/play/${guestRoom.id}/thread`, accountToken)).status).toBe(403);

  const opened = await call("POST", `/api/play/${room.id}/thread`, accountToken);
  expect(opened.body.thread).toBe(threadName(room.id));
  const card = cardOf(room.id)!;
  expect(card.public).toBe(false);
  expect(JSON.stringify(card)).not.toContain(room.code!);
  // Opening it twice is the same thread, and only one card.
  const again = await call("POST", `/api/play/${room.id}/thread`, accountToken);
  expect(again.body.thread).toBe(threadName(room.id));
  const cards = db.select().from(messages).where(and(eq(messages.room, PLAYABLES_CHANNEL), eq(messages.content, "A game is on in Playables."))).all();
  expect(cards.filter((c) => JSON.parse(c.playJson!).matchId === room.id)).toHaveLength(1);
});

test("the thread reads and sends through the chat routes, and locks when the match ends", async () => {
  const room = await newRoom(accountToken, { visibility: "public" });
  const name = threadName(room.id);
  const sent = await postInThread(name, accountToken, "good luck");
  expect(sent.status).toBe(200);
  const read = await call("GET", `/api/chat/channels/${name}/messages`, accountToken);
  expect((read.body as unknown as { content: string }[]).map((m) => m.content)).toEqual(["good luck"]);
  await call("POST", `/api/play/${room.id}/leave`, accountToken);
  const locked = await postInThread(name, accountToken, "too late");
  expect(locked.status).toBe(403);
  expect(db.select().from(channels).where(eq(channels.name, name)).get()!.locked).toBe(true);
  expect(cardOf(room.id)!.status).toBe("abandoned");
});

test("a thread answers to #playables, so locking the channel shuts its threads", async () => {
  const room = await newRoom(accountToken, { visibility: "public" });
  const name = threadName(room.id);
  await db.update(channels).set({ locked: true }).where(eq(channels.name, PLAYABLES_CHANNEL));
  const out = await postInThread(name, accountToken, "hello");
  await db.update(channels).set({ locked: false }).where(eq(channels.name, PLAYABLES_CHANNEL));
  expect(out.status).toBe(403);
  expect(await canViewChannel(acct.id, 0, name)).toBe(true);
});

test("a card is a post in #playables: a timeout or a locked channel refuses it", async () => {
  const cards = () => db.select().from(messages).where(eq(messages.room, PLAYABLES_CHANNEL)).all().length;
  const codeRoom = await newRoom(accountToken);
  const before = cards();
  const publicRoom = () => call("POST", "/api/play/matches", accountToken, { game: "connect4", visibility: "public" });

  await db.update(users).set({ chatMutedUntil: new Date(Date.now() + 60_000).toISOString() }).where(eq(users.id, acct.id));
  const thread = await call("POST", `/api/play/${codeRoom.id}/thread`, accountToken);
  await call("POST", `/api/play/${codeRoom.id}/leave`, accountToken);
  const muted = await publicRoom();
  await db.update(users).set({ chatMutedUntil: null }).where(eq(users.id, acct.id));
  expect(thread.status).toBe(403);
  expect(muted.status).toBe(403);
  expect(muted.body.error).toBe("You are timed out");

  await db.update(channels).set({ locked: true }).where(eq(channels.name, PLAYABLES_CHANNEL));
  const locked = await publicRoom();
  await db.update(channels).set({ locked: false }).where(eq(channels.name, PLAYABLES_CHANNEL));
  expect(locked.status).toBe(403);
  expect(cards()).toBe(before);

  // Timed out, they can still play: only the post is refused.
  await newRoom(accountToken);
});

test("starting and leaving public matches can't flood #playables with cards", async () => {
  let refused = 0;
  for (let i = 0; i < CARDS_PER_WINDOW + 2; i++) {
    const out = await call("POST", "/api/play/matches", accountToken, { game: "connect4", visibility: "public" });
    if (out.status === 429) refused++;
    else {
      expect(out.status).toBe(200);
      matchIds.push(out.body.match.id);
      await call("POST", `/api/play/${out.body.match.id}/leave`, accountToken);
    }
  }
  expect(refused).toBeGreaterThan(0);
});

test("threads stay out of the channel list and search", async () => {
  const room = await newRoom(accountToken, { visibility: "public" });
  const name = threadName(room.id);
  const word = `playthreadword${tag}`;
  await postInThread(name, accountToken, word);
  const list = await app.inject({ method: "GET", url: "/api/chat/channels", headers: { authorization: `Bearer ${accountToken}` } });
  expect(list.body).not.toContain(name);
  expect(list.body).toContain(`"${PLAYABLES_CHANNEL}"`);
  const search = await app.inject({ method: "GET", url: `/api/chat/search?q=${word}`, headers: { authorization: `Bearer ${accountToken}` } });
  expect(search.body).not.toContain(word);
});

test("thread messages don't count toward trust, so deleting them can't take it away", async () => {
  const room = await newRoom(accountToken, { visibility: "public" });
  invalidateTrust(acct.id);
  const before = (await getTrust(acct.id, 0)).progress.messages.have;
  await postInThread(threadName(room.id), accountToken, "counting");
  invalidateTrust(acct.id);
  expect((await getTrust(acct.id, 0)).progress.messages.have).toBe(before);
});

test("a thread and its messages go a week after the match, and the card says so", async () => {
  const room = await newRoom(accountToken, { visibility: "public" });
  const name = threadName(room.id);
  await postInThread(name, accountToken, "bye");
  await call("POST", `/api/play/${room.id}/leave`, accountToken);
  const cardId = db.select({ id: playMatches.cardMessageId }).from(playMatches).where(eq(playMatches.id, room.id)).get()!.id!;
  await prunePlay(Date.now() + 8 * 86_400_000);
  expect(db.select().from(channels).where(eq(channels.name, name)).get()).toBeUndefined();
  expect(db.select().from(messages).where(eq(messages.room, name)).all()).toEqual([]);
  const card = JSON.parse(db.select().from(messages).where(eq(messages.id, cardId)).get()!.playJson!);
  expect(card.thread).toBeNull();
  expect(card.gone).toBe(true);
});

test("invites go to friends only", async () => {
  const friendId = `play-test-f-${tag}`;
  const friendName = `playf_${tag}`.slice(0, 20);
  const now = new Date().toISOString();
  await db.insert(users).values({ id: friendId, username: friendName, passwordHash: "x", display: "F", pfp: "", badges: "[]", createdAt: now, updatedAt: now });
  const room = await newRoom(accountToken);
  const stranger = await call("POST", `/api/play/${room.id}/invite`, accountToken, { username: friendName });
  expect(stranger.status).toBe(404);
  await db.insert(friends).values({ userOneId: acct.id, userTwoId: friendId, status: "accepted", createdAt: now });
  const ok = await call("POST", `/api/play/${room.id}/invite`, accountToken, { username: `@${friendName}` });
  await db.delete(friends).where(eq(friends.userTwoId, friendId));
  await db.delete(users).where(eq(users.id, friendId));
  expect(ok.status).toBe(200);
});

test("staff can open a code room from a report, and nobody else can", async () => {
  const room = await newRoom(hostGuest);
  expect((await call("GET", `/api/play/${room.id}`, accountToken)).status).toBe(404);
  const roleId = 900_000 + Math.floor(Math.random() * 90_000);
  const now = new Date().toISOString();
  await db.insert(roles).values({ id: roleId, name: `play-test-${tag}`, permissions: PERMISSIONS.MANAGE_MESSAGES, createdAt: now });
  await db.insert(userRoles).values({ userId: acct.id, roleId });
  invalidateAll();
  const staff = await call("GET", `/api/play/${room.id}`, accountToken);
  await db.delete(userRoles).where(eq(userRoles.roleId, roleId));
  await db.delete(roles).where(eq(roles.id, roleId));
  invalidateAll();
  expect(staff.status).toBe(200);
  expect(staff.body.match.you).toBeNull();
  // Watching isn't holding the code.
  expect(staff.body.match.code).toBeNull();
});

// ---------------------------------------------------------------- money and rankings

const second = { id: `play-test-b-${tag}`, username: `playb_${tag}`.slice(0, 20) };
const third = { id: `play-test-c-${tag}`, username: `playc_${tag}`.slice(0, 20) };
const OLD = new Date(Date.now() - 60 * 86_400_000).toISOString();
let secondToken = "";
let thirdToken = "";

beforeAll(async () => {
  const now = new Date().toISOString();
  for (const p of [second, third])
    await db.insert(users).values({ id: p.id, username: p.username, passwordHash: "x", display: p.username, pfp: "", badges: "[]", createdAt: now, updatedAt: now });
  secondToken = createAccessToken(second.id, second.username);
  thirdToken = createAccessToken(third.id, third.username);
});

beforeEach(async () => {
  const ids = [acct.id, second.id, third.id];
  await db.delete(playSeats).where(inArray(playSeats.userId, ids));
  await db.delete(playRatings).where(inArray(playRatings.userId, ids));
  await db.delete(playRatingLog).where(inArray(playRatingLog.userId, ids));
  await db.delete(coinLedger).where(inArray(coinLedger.userId, ids));
  await db.delete(playScores).where(inArray(playScores.userId, ids));
  await db.delete(playMatches).where(inArray(playMatches.id, matchIds));
  await db.update(users).set({ coins: 1000 }).where(inArray(users.id, ids));
});

afterAll(async () => {
  const ids = [acct.id, second.id, third.id];
  await db.delete(coinLedger).where(inArray(coinLedger.userId, ids));
  await db.delete(playRatings).where(inArray(playRatings.userId, ids));
  await db.delete(playRatingLog).where(inArray(playRatingLog.userId, ids));
  await db.delete(playScores).where(inArray(playScores.userId, ids));
  await db.delete(achievements).where(inArray(achievements.userId, ids));
  await db.delete(users).where(inArray(users.id, [second.id, third.id]));
});

const coinsOf = (id: string) => db.select({ coins: users.coins }).from(users).where(eq(users.id, id)).get()!.coins;
const ledgerOf = (id: string) => db.select().from(coinLedger).where(eq(coinLedger.userId, id)).all();

async function duel(extra: object = {}, tokens = [accountToken, secondToken]) {
  const room = await newRoom(tokens[0], extra);
  const joined = await call("POST", "/api/play/join", tokens[1], { code: room.code, stake: room.stake });
  expect(joined.status).toBe(200);
  const started = await call("POST", `/api/play/${room.id}/start`, tokens[0]);
  expect(started.status).toBe(200);
  return started.body.match;
}

/** Whoever moves first wins, down column 0 against column 1. Returns the winner's seat. */
async function playOut(match: Match, tokens: string[]) {
  let m = match;
  const first = m.view!.turn;
  for (let i = 0; i < 7; i++) {
    const seat = m.view!.turn;
    const out = await call("POST", `/api/play/${m.id}/act`, tokens[seat], { input: i % 2 });
    expect(out.status).toBe(200);
    m = out.body.match;
  }
  expect(m.status).toBe("done");
  return { winner: first, match: m };
}

test("a staked duel takes both stakes, pays the winner the pot less 10%, and burns the rest", async () => {
  const tokens = [accountToken, secondToken];
  const ids = [acct.id, second.id];
  const match = await duel({ stake: 100 }, tokens);
  expect(coinsOf(acct.id)).toBe(900);
  expect(coinsOf(second.id)).toBe(900);
  const { winner } = await playOut(match, tokens);
  expect(coinsOf(ids[winner])).toBe(900 + 180);
  expect(coinsOf(ids[1 - winner])).toBe(900);
  // Debits equal payouts plus the burn.
  const rows = [...ledgerOf(acct.id), ...ledgerOf(second.id)];
  expect(rows.filter((r) => r.delta < 0).reduce((n, r) => n + r.delta, 0)).toBe(-200);
  expect(rows.filter((r) => r.delta > 0).reduce((n, r) => n + r.delta, 0)).toBe(180);
  expect(rows.map((r) => r.reason).sort()).toEqual(["play:bet:connect4", "play:bet:connect4", "play:pay:connect4"]);
});

test("a link can't take coins: joining a staked room needs the amount agreed", async () => {
  const room = await newRoom(accountToken, { stake: 100 });
  for (const stake of [undefined, 50, "100"]) {
    const out = await call("POST", "/api/play/join", secondToken, { code: room.code, stake });
    expect(out.status).toBe(409);
    expect(out.body.stake).toBe(100);
    expect(coinsOf(second.id)).toBe(1000);
  }
  expect((await call("POST", "/api/play/join", secondToken, { code: room.code, stake: 100 })).status).toBe(200);
  expect(coinsOf(second.id)).toBe(900);
  // Coming back to a seat you already paid for doesn't ask again.
  expect((await call("POST", "/api/play/join", secondToken, { code: room.code })).status).toBe(200);
  expect(coinsOf(second.id)).toBe(900);
});

test("every way out of a lobby gives the stake back", async () => {
  const leave = await newRoom(accountToken, { stake: 50 });
  expect(coinsOf(acct.id)).toBe(950);
  await call("POST", `/api/play/${leave.id}/leave`, accountToken);
  expect(coinsOf(acct.id)).toBe(1000);

  const kick = await newRoom(accountToken, { stake: 50 });
  await call("POST", "/api/play/join", secondToken, { code: kick.code, stake: 50 });
  expect(coinsOf(second.id)).toBe(950);
  await call("POST", `/api/play/${kick.id}/kick`, accountToken, { seat: 1 });
  expect(coinsOf(second.id)).toBe(1000);

  const expire = await newRoom(thirdToken, { stake: 50 });
  await call("POST", "/api/play/join", secondToken, { code: expire.code, stake: 50 });
  expect(coinsOf(third.id)).toBe(950);
  expect(coinsOf(second.id)).toBe(950);
  sweepPlay(Date.now() + LOBBY_MS + 1000);
  expect(coinsOf(third.id)).toBe(1000);
  expect(coinsOf(second.id)).toBe(1000);
});

test("walking out of a live staked game pays the other player", async () => {
  const match = await duel({ stake: 100 });
  await call("POST", `/api/play/${match.id}/leave`, secondToken);
  expect(coinsOf(acct.id)).toBe(900 + 180);
  expect(coinsOf(second.id)).toBe(900);
});

test("you can't stake what you don't have, and nothing is left half done", async () => {
  await db.update(users).set({ coins: 10 }).where(eq(users.id, second.id));
  const room = await newRoom(accountToken, { stake: 100 });
  const out = await call("POST", "/api/play/join", secondToken, { code: room.code, stake: 100 });
  expect(out.status).toBe(402);
  expect(coinsOf(second.id)).toBe(10);
  const after = await call("GET", `/api/play/${room.id}`, accountToken);
  expect(after.body.match.seats).toHaveLength(1);

  await db.update(users).set({ coins: 10 }).where(eq(users.id, third.id));
  expect((await call("POST", "/api/play/matches", thirdToken, { game: "connect4", stake: 100 })).status).toBe(402);
});

test("one game at a time, until you leave it", async () => {
  const room = await newRoom(accountToken);
  const again = await call("POST", "/api/play/matches", accountToken, { game: "reversi" });
  expect(again.status).toBe(409);
  expect((again.body as unknown as { inGame: string }).inGame).toBe(room.id);

  const other = await newRoom(secondToken);
  const join = await call("POST", "/api/play/join", accountToken, { code: other.code });
  expect(join.status).toBe(409);
  expect((join.body as unknown as { inGame: string }).inGame).toBe(room.id);

  // Coming back to the seat you already have isn't a second game.
  expect((await call("POST", "/api/play/join", accountToken, { code: room.code })).status).toBe(200);

  await call("POST", `/api/play/${room.id}/leave`, accountToken);
  expect((await call("POST", "/api/play/join", accountToken, { code: other.code })).status).toBe(200);
});

test("watching a game isn't being in it, and a daily puzzle doesn't count either way", async () => {
  const started = await duel();
  const watching = await call("POST", "/api/play/join", thirdToken, { code: started.code });
  expect(watching.status).toBe(200);
  expect(watching.body.match.you).toBeNull();
  await newRoom(thirdToken);

  const puzzle = await call("POST", "/api/play/matches", thirdToken, { game: "dailyword" });
  expect(puzzle.status).toBe(200);
  matchIds.push(puzzle.body.match.id);

  await call("POST", `/api/play/${started.id}/leave`, secondToken);
  await newRoom(secondToken);
  const puzzleFirst = await call("POST", "/api/play/matches", accountToken, { game: "dailyword" });
  matchIds.push(puzzleFirst.body.match.id);
  await newRoom(accountToken);
});

test("a full lobby lets anyone in to watch, and asks nothing a seat would", async () => {
  const room = await newRoom(accountToken, { visibility: "public", stake: 100 });
  expect((await call("POST", "/api/play/join", secondToken, { id: room.id, stake: 100 })).status).toBe(200);

  // A guest couldn't sit at a public table, and the other is already in a game. Neither agreed the stake.
  await newRoom(thirdToken);
  for (const token of [joinGuest, thirdToken]) {
    const watching = await call("POST", "/api/play/join", token, { id: room.id });
    expect(watching.status).toBe(200);
    expect(watching.body.match.you).toBeNull();
    expect(watching.body.match.seats).toHaveLength(2);
  }
  expect(coinsOf(third.id)).toBe(1000);
});

test("a game nobody has moved in for 10 minutes is called off with stakes back, and a move resets the wait", async () => {
  const match = await duel({ stake: 100 });
  expect(coinsOf(acct.id)).toBe(900);
  const stale = new Date(Date.now() - IDLE_MS - 1000).toISOString();
  const due = new Date(Date.now() - 1000).toISOString();
  const statusOf = async () => (await call("GET", `/api/play/${match.id}`, accountToken)).body.match.status;

  await db.update(playMatches).set({ startedAt: stale }).where(eq(playMatches.id, match.id));
  const tokens = [accountToken, secondToken];
  expect((await call("POST", `/api/play/${match.id}/act`, tokens[match.view!.turn], { input: 0 })).status).toBe(200);
  await db.update(playMatches).set({ deadlineAt: due }).where(eq(playMatches.id, match.id));
  sweepPlay();
  expect(await statusOf()).toBe("active");

  await db.update(playMatches).set({ actedAt: stale, deadlineAt: due }).where(eq(playMatches.id, match.id));
  sweepPlay();
  expect(await statusOf()).toBe("abandoned");
  expect(coinsOf(acct.id)).toBe(1000);
  expect(coinsOf(second.id)).toBe(1000);
});

test("a game a bot could win for you can't be played for coins", async () => {
  for (const game of ["chess", "reversi", "checkers", "seabattle", "minesweeper", "wordspy", "dailyword"]) {
    const out = await call("POST", "/api/play/matches", accountToken, { game, stake: 100 });
    expect(out.status).toBe(400);
  }
  expect(coinsOf(acct.id)).toBe(1000);
});

test("the host sets the time per turn, and only from the list", async () => {
  const room = await newRoom(accountToken, { turn: 10 });
  expect((room as unknown as { turnSeconds: number }).turnSeconds).toBe(10);
  await call("POST", "/api/play/join", secondToken, { code: room.code });
  const before = Date.now();
  const started = await call("POST", `/api/play/${room.id}/start`, accountToken);
  expect(started.body.match.deadlineAt).toBeGreaterThanOrEqual(before + 10_000);
  expect(started.body.match.deadlineAt).toBeLessThan(before + 15_000);

  for (const turn of [15, 0, -1, "soon"]) expect((await call("POST", "/api/play/matches", accountToken, { game: "connect4", turn })).status).toBe(400);
  expect((await call("POST", "/api/play/matches", accountToken, { game: "chess", turn: 10 })).status).toBe(400);
});

test("rent day's board is on show in the lobby, and the host sets its length", async () => {
  const room = await newRoom(accountToken, { game: "rentday", board: "10" });
  const view = room.view as unknown as { squares: unknown[]; legal: unknown[]; cash: number[] };
  expect(view.squares).toHaveLength(40);
  expect(view.legal).toEqual([]);
  expect(view.cash).toHaveLength(1);
  expect((await call("POST", "/api/play/join", secondToken, { code: room.code })).body.match.view.cash).toHaveLength(2);
  const before = Date.now();
  const started = await call("POST", `/api/play/${room.id}/start`, accountToken);
  const capAt = (started.body.match.view as unknown as { capAt: number }).capAt;
  expect(capAt).toBeGreaterThanOrEqual(before + 10 * 60_000);
  expect(capAt).toBeLessThan(before + 11 * 60_000);
  const plain = await newRoom(thirdToken);
  expect(plain.view).toBeNull();
});

test("guests can't play for coins, and stakes stay in range", async () => {
  const start = await call("POST", "/api/play/matches", hostGuest, { game: "connect4", stake: 100 });
  expect(start.status).toBe(403);
  expect(start.body.signup).toBe(true);
  const room = await newRoom(accountToken, { stake: 100 });
  const join = await call("POST", "/api/play/join", joinGuest, { code: room.code });
  expect(join.status).toBe(403);
  expect(join.body.signup).toBe(true);
  for (const stake of [5, 5001, 1.5, -10, "lots"])
    expect((await call("POST", "/api/play/matches", accountToken, { game: "connect4", stake })).status).toBe(400);
});

test("a ranked duel moves ratings and records, and shows on the board once played enough", async () => {
  const tokens = [accountToken, secondToken];
  const ids = [acct.id, second.id];
  const match = await duel({}, tokens);
  expect((match as unknown as { ranked: boolean }).ranked).toBe(true);
  const { winner, match: done } = await playOut(match, tokens);
  const rows = db.select().from(playRatings).where(inArray(playRatings.userId, ids)).all();
  const won = rows.find((r) => r.userId === ids[winner])!;
  const lost = rows.find((r) => r.userId === ids[1 - winner])!;
  expect(won.rating).toBe(1016);
  expect(lost.rating).toBe(984);
  expect([won.wins, won.losses, lost.wins, lost.losses]).toEqual([1, 0, 0, 1]);
  expect((done.seats[winner] as unknown as { ratingDelta: number }).ratingDelta).toBe(16);
  // Under the minimum games, so not on the board yet.
  const board = await call("GET", "/api/play/boards?game=connect4&board=rating", null);
  expect(JSON.stringify(board.body)).not.toContain(ids[winner]);
  const log = db.select().from(playRatingLog).where(eq(playRatingLog.matchId, match.id)).all();
  expect(log.map((l) => [l.userId, l.oppId, l.delta]).sort((a, b) => Number(b[2]) - Number(a[2]))).toEqual([
    [ids[winner], ids[1 - winner], 16],
    [ids[1 - winner], ids[winner], -16],
  ]);
});

/** Plays the first legal move for whoever is up, `plies` times, then the host resigns. */
async function chessGame(plies: number) {
  const tokens = [accountToken, secondToken];
  let m = await duel({ game: "chess" }, tokens);
  for (let i = 0; i < plies; i++) {
    const seat = m.view!.turn;
    const seen = await call("GET", `/api/play/${m.id}`, tokens[seat]);
    const out = await call("POST", `/api/play/${m.id}/act`, tokens[seat], { input: seen.body.match.view!.legal[0] });
    expect(out.status).toBe(200);
    m = out.body.match;
  }
  const left = await call("POST", `/api/play/${m.id}/leave`, tokens[0]);
  expect(left.status).toBe(200);
  return m;
}

const reviewsOf = (matchId: string) => db.select().from(chessReviews).where(eq(chessReviews.matchId, matchId)).all();

test("a finished ranked chess game goes in the review queue, one row per side, outliving the match", async () => {
  const m = await chessGame(20);
  const rows = reviewsOf(m.id);
  try {
    expect((m as unknown as { ranked: boolean }).ranked).toBe(true);
    expect(rows.map((r) => r.userId).sort()).toEqual([acct.id, second.id].sort());
    expect(rows.map((r) => r.white).sort()).toEqual([false, true]);
    for (const r of rows) {
      expect(r.status).toBe("queued");
      expect(JSON.parse(r.moves).length).toBe(20);
      expect(JSON.parse(r.spent!).length).toBe(20);
      // Rated from 1000 in this test, and the game just played doesn't count toward it.
      expect([r.rating, r.oppRating]).toEqual([1000, 1000]);
    }
    expect(rows.map((r) => r.place).sort()).toEqual([1, 2]);
    await prunePlay(Date.now() + 8 * 86_400_000);
    expect(readSeatCount(m.id)).toBe(0);
    expect(reviewsOf(m.id).length).toBe(2);
  } finally {
    await db.delete(chessReviews).where(eq(chessReviews.matchId, m.id));
  }
});

test("a chess game too short to say anything isn't reviewed", async () => {
  const m = await chessGame(19);
  expect(reviewsOf(m.id)).toEqual([]);
});

test("an unranked chess game isn't reviewed, and nor is any other game", async () => {
  const tokens = [accountToken, joinGuest];
  let m = await duel({ game: "chess" }, tokens);
  expect((m as unknown as { ranked: boolean }).ranked).toBe(false);
  for (let i = 0; i < 20; i++) {
    const seat = m.view!.turn;
    const seen = await call("GET", `/api/play/${m.id}`, tokens[seat]);
    m = (await call("POST", `/api/play/${m.id}/act`, tokens[seat], { input: seen.body.match.view!.legal[0] })).body.match;
  }
  await call("POST", `/api/play/${m.id}/leave`, tokens[0]);
  expect(reviewsOf(m.id)).toEqual([]);
  const ranked = await duel({}, [accountToken, secondToken]);
  await playOut(ranked, [accountToken, secondToken]);
  expect(reviewsOf(ranked.id)).toEqual([]);
});

test("the rating log holds what really moved, and outlives the match", async () => {
  const tokens = [accountToken, secondToken];
  const ids = [acct.id, second.id];
  const now = new Date().toISOString();
  // Both on the floor: the loser can't go lower, so nothing is owed back to them.
  await db.insert(playRatings).values(ids.map((userId) => ({ userId, game: "connect4", rating: RATING_FLOOR, updatedAt: now })));
  const match = await duel({}, tokens);
  const { winner } = await playOut(match, tokens);
  const deltas = () => db.select().from(playRatingLog).where(eq(playRatingLog.matchId, match.id)).all().map((l) => [l.userId, l.delta]);
  expect(deltas().sort((a, b) => Number(b[1]) - Number(a[1]))).toEqual([[ids[winner], 16], [ids[1 - winner], 0]]);
  // Past the week a match is kept, and still there.
  await prunePlay(Date.now() + 8 * 86_400_000);
  expect(readSeatCount(match.id)).toBe(0);
  expect(deltas().length).toBe(2);
  await prunePlay(Date.now() + RATING_LOG_MS + 86_400_000);
  expect(deltas().length).toBe(0);
});

test("a guest at the table means nobody's rating moves", async () => {
  const match = await duel({}, [accountToken, joinGuest]);
  expect((match as unknown as { ranked: boolean }).ranked).toBe(false);
  await playOut(match, [accountToken, joinGuest]);
  expect(db.select().from(playRatings).where(eq(playRatings.userId, acct.id)).all()).toEqual([]);
});

test("the same two accounts only rank three games a UTC day", async () => {
  const tokens = [accountToken, secondToken];
  for (let i = 0; i < 3; i++) {
    const m = await duel({}, tokens);
    expect((m as unknown as { ranked: boolean }).ranked).toBe(true);
    await playOut(m, tokens);
  }
  const fourth = await duel({}, tokens);
  expect((fourth as unknown as { ranked: boolean }).ranked).toBe(false);
  await playOut(fourth, tokens);
});

test("blocking keeps someone from sitting down with you", async () => {
  const room = await newRoom(accountToken);
  await db.insert(userBlocks).values({ blockerId: second.id, blockedId: acct.id, createdAt: new Date().toISOString() });
  invalidateAll();
  const out = await call("POST", "/api/play/join", secondToken, { code: room.code });
  await db.delete(userBlocks).where(eq(userBlocks.blockerId, second.id));
  invalidateAll();
  expect(out.status).toBe(403);
});

// A solo game with no rules: a move finishes it with that score. Registered only here.
const scoreEngine: Engine<Record<string, never>> = {
  seats: [1, 1],
  start: () => ({ state: {}, deadlineAt: null }),
  act: (s, _seat, input) => ({ state: s, deadlineAt: null, result: { places: [1], score: Number(input) } }),
  tick: (s) => ({ state: s, deadlineAt: null, result: { places: [1] } }),
  drop: (s) => ({ state: s, deadlineAt: null, result: { places: [1] } }),
  view: () => ({ legal: [] }),
};

async function soloRun(token: string, game: string, value: number, board?: string) {
  const made = await call("POST", "/api/play/matches", token, { game, ...(board ? { board } : {}) });
  expect(made.status).toBe(200);
  matchIds.push(made.body.match.id);
  return call("POST", `/api/play/${made.body.match.id}/act`, token, { input: value });
}

test("solo runs: a score lands, the board ranks it, and the daily reward pays once", async () => {
  GAMES.testsolo = { engine: scoreEngine, boards: ["x"], solo: { lowerIsBetter: true } };
  try {
    await soloRun(accountToken, "testsolo", 900, "x");
    await soloRun(accountToken, "testsolo", 700, "x");
    await soloRun(secondToken, "testsolo", 800, "x");
    expect(ledgerOf(acct.id).filter((r) => r.reason === "play:daily").map((r) => r.delta)).toEqual([DAILY_REWARD]);
    const board = await call("GET", "/api/play/boards?game=testsolo&board=x", accountToken);
    const rows = board.body.rows as unknown as { rank: number; value: number; user: { id: string } }[];
    const mine = rows.filter((r) => [acct.id, second.id].includes(r.user.id));
    expect(mine.map((r) => [r.user.id, r.value])).toEqual([[acct.id, 700], [second.id, 800]]);
    expect((board.body.me as unknown as { value: number }).value).toBe(700);
  } finally {
    delete GAMES.testsolo;
  }
});

test("a guest's run isn't ranked until they sign up in that browser, and then it's marked claimed", async () => {
  GAMES.testsolo = { engine: scoreEngine, boards: ["y"], solo: { lowerIsBetter: true } };
  try {
    const out = await soloRun(hostGuest, "testsolo", 500, "y");
    expect(out.status).toBe(200);
    const board = await call("GET", "/api/play/boards?game=testsolo&board=y", null);
    expect(board.body.rows).toEqual([]);
    expect(ledgerOf(acct.id).filter((r) => r.reason === "play:daily")).toEqual([]);

    const did = hostGuest.slice(0, hostGuest.indexOf("."));
    const signedIn = createAccessToken(acct.id, acct.username, did);
    const claim = await call("POST", "/api/play/claim", signedIn);
    expect(claim.body.scores).toBe(1);
    const row = db.select().from(playScores).where(eq(playScores.userId, acct.id)).get()!;
    expect(row.claimed).toBe(true);
    expect(row.guestId).toBeNull();
    // Claiming twice finds nothing more.
    expect((await call("POST", "/api/play/claim", signedIn)).body.scores).toBe(0);
    // Someone else with no browser id can't take it.
    expect((await call("POST", "/api/play/claim", secondToken)).body.scores).toBe(0);
  } finally {
    delete GAMES.testsolo;
  }
});

test("a daily puzzle gives one go, and starting again reopens it", async () => {
  const held = GAMES.dailyword;
  GAMES.dailyword = { engine: scoreEngine, solo: { lowerIsBetter: true, daily: true, weekPoints: () => 1 } };
  try {
    const first = await call("POST", "/api/play/matches", accountToken, { game: "dailyword" });
    matchIds.push(first.body.match.id);
    const again = await call("POST", "/api/play/matches", accountToken, { game: "dailyword" });
    expect(again.body.match.id).toBe(first.body.match.id);
    await call("POST", `/api/play/${first.body.match.id}/act`, accountToken, { input: 3 });
    const third = await call("POST", "/api/play/matches", accountToken, { game: "dailyword" });
    expect(third.body.match.id).toBe(first.body.match.id);
    expect(third.body.match.status).toBe("done");
    const today = await call("GET", "/api/play/boards?game=dailyword&board=today", accountToken);
    expect((today.body.me as unknown as { value: number }).value).toBe(3);
  } finally {
    if (held) GAMES.dailyword = held;
    else delete GAMES.dailyword;
  }
});

/** Runs `fn` with acct and second linked and neither on today's puzzle yet. */
async function withLinkedDaily(fn: () => Promise<void>) {
  const held = GAMES.dailyword;
  GAMES.dailyword = { engine: scoreEngine, solo: { lowerIsBetter: true, daily: true, weekPoints: () => 1 } };
  const spy = spyOn(userDevices, "findStrongAltLinks").mockImplementation(async (id) => {
    const other = id === acct.id ? second.id : id === second.id ? acct.id : null;
    return other ? [{ id: other, strength: "definitive", why: [], kinds: ["did"] }] : [];
  });
  const pair = [acct.id, second.id];
  await db.delete(playScores).where(and(eq(playScores.game, "dailyword"), inArray(playScores.userId, pair)));
  await db.delete(playSeats).where(inArray(playSeats.userId, pair));
  try {
    await fn();
  } finally {
    spy.mockRestore();
    if (held) GAMES.dailyword = held;
    else delete GAMES.dailyword;
    await db.delete(playScores).where(and(eq(playScores.game, "dailyword"), inArray(playScores.userId, pair)));
    await db.delete(playSeats).where(inArray(playSeats.userId, pair));
  }
}

const dailyRuns = (userId: string) =>
  db.select().from(playScores).where(and(eq(playScores.game, "dailyword"), eq(playScores.userId, userId))).all().length;
const isOffBoard = (match: Match) => (match.result as { offBoard?: boolean } | null)?.offBoard === true;

test("only the first of someone's linked accounts to guess stays on a daily puzzle's board", () =>
  withLinkedDaily(async () => {
    // Opening the puzzle shows nothing, so an open tab on the alt costs the main nothing.
    const opened = await call("POST", "/api/play/matches", secondToken, { game: "dailyword" });
    matchIds.push(opened.body.match.id);
    const first = await soloRun(accountToken, "dailyword", 3);
    expect(isOffBoard(first.body.match)).toBe(false);
    expect(dailyRuns(acct.id)).toBe(1);

    const later = await call("POST", `/api/play/${opened.body.match.id}/act`, secondToken, { input: 1 });
    expect(later.status).toBe(200);
    expect(later.body.match.status).toBe("done");
    expect(isOffBoard(later.body.match)).toBe(true);
    expect(dailyRuns(second.id)).toBe(0);
    expect(dailyRuns(acct.id)).toBe(1);
    // It stays that way when the run is reopened.
    expect(isOffBoard((await call("POST", "/api/play/matches", secondToken, { game: "dailyword" })).body.match)).toBe(true);
  }));

test("a guest is asked to sign up before a daily puzzle, and sees nothing of it", async () => {
  const out = await call("POST", "/api/play/matches", hostGuest, { game: "dailyword" });
  expect(out.status).toBe(403);
  expect(out.body.signup).toBe(true);
  expect(out.body.match).toBeUndefined();
});

test("weekly prizes go to the top three once, skipping new accounts and claimed runs", async () => {
  const held = GAMES.testsolo;
  GAMES.testsolo = { engine: scoreEngine, boards: ["w"], solo: { lowerIsBetter: true } };
  const now = Date.now();
  const { from, key } = lastFullWeek(now);
  const inWeek = new Date(Date.parse(from) + 3_600_000).toISOString();
  const row = (userId: string, value: number, claimed = false) => ({ id: randomBytes(6).toString("hex"), game: "testsolo", board: "w", userId, value, matchId: "x", claimed, at: inWeek });
  try {
    // Old enough, apart from `third`, who should be passed over however good the run.
    await db.update(users).set({ createdAt: OLD }).where(inArray(users.id, [acct.id, second.id]));
    await db.insert(playScores).values([row(third.id, 1), row(acct.id, 200), row(second.id, 100, true), row(second.id, 300)]);
    awardWeeklyPrizes(now);
    expect(ledgerOf(acct.id).filter((r) => r.reason.startsWith("play:prize")).map((r) => r.delta)).toEqual([WEEKLY_PRIZES[0]]);
    expect(ledgerOf(second.id).filter((r) => r.reason.startsWith("play:prize")).map((r) => r.delta)).toEqual([WEEKLY_PRIZES[1]]);
    expect(ledgerOf(third.id).filter((r) => r.reason.startsWith("play:prize"))).toEqual([]);
    // A second pass, as after a restart, pays nothing more.
    const before = coinsOf(acct.id);
    awardWeeklyPrizes(now);
    expect(coinsOf(acct.id)).toBe(before);
  } finally {
    await db.delete(playPrizes).where(eq(playPrizes.week, key));
    await db.update(users).set({ createdAt: new Date().toISOString() }).where(inArray(users.id, [acct.id, second.id]));
    if (held) GAMES.testsolo = held;
    else delete GAMES.testsolo;
  }
});

test("a daily puzzle's board pays no prize", async () => {
  const { from, key } = lastFullWeek(Date.now());
  const at = new Date(Date.parse(from) + 3_600_000).toISOString();
  await db.update(users).set({ createdAt: OLD }).where(eq(users.id, acct.id));
  await db.insert(playScores).values({ id: randomBytes(6).toString("hex"), game: "dailyword", board: at.slice(0, 10), userId: acct.id, value: 2_000_000, matchId: "x", claimed: false, at });
  try {
    awardWeeklyPrizes();
    expect(ledgerOf(acct.id).filter((r) => r.reason.startsWith("play:prize"))).toEqual([]);
  } finally {
    await db.delete(playPrizes).where(eq(playPrizes.week, key));
    await db.update(users).set({ createdAt: new Date().toISOString() }).where(eq(users.id, acct.id));
  }
});

test("pots and prizes don't eat the daily earn cap, and the daily reward does", async () => {
  const match = await duel({ stake: 100 });
  await call("POST", `/api/play/${match.id}/leave`, secondToken);
  const room = await db.select().from(coinLedger).where(eq(coinLedger.userId, acct.id)).all();
  expect(room.some((r) => r.reason === "play:pay:connect4")).toBe(true);
  expect(await earnedToday(acct.id)).toBe(0);
  db.transaction((tx) => {
    ledgerWrite(tx, acct.id, 500, "play:prize:testsolo:w");
    ledgerWrite(tx, acct.id, 25, "play:daily");
  });
  expect(await earnedToday(acct.id)).toBe(25);
});

test("linked accounts can't play for coins and don't rank against each other", async () => {
  const spy = spyOn(userDevices, "findStrongAltLinks").mockImplementation(async (id) =>
    id === second.id ? [{ id: acct.id, strength: "strong", why: [], kinds: [] }] : [],
  );
  altLinks.clear();
  try {
    const staked = await newRoom(accountToken, { stake: 100 });
    const refused = await call("POST", "/api/play/join", secondToken, { code: staked.code });
    expect(refused.status).toBe(403);
    expect(coinsOf(second.id)).toBe(1000);
    await call("POST", `/api/play/${staked.id}/leave`, accountToken);
    const match = await duel();
    expect((match as unknown as { ranked: boolean }).ranked).toBe(false);
  } finally {
    spy.mockRestore();
    altLinks.clear();
  }
});

// ---------------------------------------------------------------- nearby

async function from(ip: string, method: "GET" | "POST", url: string, token: string, payload?: object) {
  const res = await app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}`, "x-real-ip": ip },
    ...(payload ? { payload } : {}),
  });
  return { status: res.statusCode, body: res.json() as { match: Match; matches: { id: string; open: number }[] }, text: res.body };
}

test("a nearby room is listed on its own network only, with no names or code, until it starts", async () => {
  const host = hostGuest;
  const made = await from("203.0.113.7", "POST", "/api/play/matches", host, { game: "connect4", visibility: "network", site: "cherri" });
  expect(made.status).toBe(200);
  const room = made.body.match;
  matchIds.push(room.id);

  const here = await from("203.0.113.7", "GET", "/api/play/nearby?site=cherri", joinGuest);
  expect(here.body.matches.map((m) => m.id)).toContain(room.id);
  expect(here.text).not.toContain(room.code!);
  expect(here.text).not.toContain(room.seats[0].name);

  // Not to the host, who is already in it.
  expect((await from("203.0.113.7", "GET", "/api/play/nearby?site=cherri", host)).body.matches.map((m) => m.id)).not.toContain(room.id);
  // Not from another address, or from the other site on this one.
  expect((await from("203.0.113.8", "GET", "/api/play/nearby?site=cherri", joinGuest)).body.matches).toEqual([]);
  expect((await from("203.0.113.7", "GET", "/api/play/nearby?site=fern", joinGuest)).body.matches).toEqual([]);
  // An id alone doesn't open it from elsewhere; from here it does.
  expect((await from("203.0.113.8", "POST", "/api/play/join", thirdGuest, { id: room.id, site: "cherri" })).status).toBe(404);
  expect((await from("203.0.113.7", "POST", "/api/play/join", joinGuest, { id: room.id, site: "cherri" })).status).toBe(200);

  await call("POST", `/api/play/${room.id}/start`, host);
  expect((await from("203.0.113.7", "GET", "/api/play/nearby?site=cherri", thirdGuest)).body.matches).toEqual([]);
});

test("a plain code room is never listed", async () => {
  const made = await from("203.0.113.9", "POST", "/api/play/matches", hostGuest, { game: "connect4", site: "cherri" });
  matchIds.push(made.body.match.id);
  expect((await from("203.0.113.9", "GET", "/api/play/nearby?site=cherri", joinGuest)).body.matches).toEqual([]);
});

const savedNetworkSeats = (id: string) =>
  db.select({ n: playMatches.sameNetworkSeats }).from(playMatches).where(eq(playMatches.id, id)).get()?.n;

async function startFrom(ips: string[]) {
  const tokens = [hostGuest, joinGuest, thirdGuest];
  const room = (await from(ips[0], "POST", "/api/play/matches", tokens[0], { game: "lastcard", site: "cherri" })).body.match;
  matchIds.push(room.id);
  for (let i = 1; i < ips.length; i++)
    expect((await from(ips[i], "POST", "/api/play/join", tokens[i], { code: room.code, site: "cherri" })).status).toBe(200);
  const started = await call("POST", `/api/play/${room.id}/start`, tokens[0]);
  expect(started.status).toBe(200);
  expect(JSON.stringify(started.body)).not.toContain("sameNetwork");
  return savedNetworkSeats(room.id);
}

test("a started room saves how many seats shared an address", async () => {
  expect(await startFrom(["203.0.113.20", "203.0.113.20"])).toBe(2);
});

test("seats on different addresses save 1", async () => {
  expect(await startFrom(["203.0.113.21", "203.0.113.22"])).toBe(1);
});

test("three seats save the most on any one address", async () => {
  expect(await startFrom(["203.0.113.23", "203.0.113.24", "203.0.113.23"])).toBe(2);
});

test("two addresses in one IPv6 /64 count as one network", async () => {
  expect(await startFrom(["2001:db8:1:2::a", "2001:db8:1:2::b"])).toBe(2);
});

test("a seat the server has no address for, or a game played alone, saves nothing", async () => {
  const room = (await from("203.0.113.25", "POST", "/api/play/matches", hostGuest, { game: "lastcard", site: "cherri" })).body.match;
  matchIds.push(room.id);
  await db.insert(playSeats).values({ matchId: room.id, seat: 1, guestId: "seated-before-a-restart", name: "Old Seat", joinedAt: new Date().toISOString() });
  expect((await call("POST", `/api/play/${room.id}/start`, hostGuest)).status).toBe(200);
  expect(savedNetworkSeats(room.id)).toBeNull();

  const solo = (await from("203.0.113.26", "POST", "/api/play/matches", joinGuest, { game: "minesweeper", site: "cherri" })).body.match;
  matchIds.push(solo.id);
  expect(solo.status).toBe("active");
  expect(savedNetworkSeats(solo.id)).toBeNull();
});

test("an aborted match gives stakes back and counts for nobody's rating or record", async () => {
  const held = GAMES.connect4;
  const abortEngine: Engine<Record<string, never>> = {
    seats: [2, 2],
    start: () => ({ state: {}, deadlineAt: null }),
    act: (s) => ({ state: s, deadlineAt: null, result: { places: [1, 1], aborted: true } }),
    tick: (s) => ({ state: s, deadlineAt: null, result: { places: [1, 1], aborted: true } }),
    drop: (s) => ({ state: s, deadlineAt: null, result: { places: [1, 2] } }),
    view: () => ({ legal: [] }),
  };
  GAMES.connect4 = { ...held, engine: abortEngine };
  try {
    await db.insert(playRatings).values({ userId: acct.id, game: "connect4", rating: 1400, updatedAt: new Date().toISOString() });
    const room = await newRoom(accountToken, { stake: 100 });
    await call("POST", "/api/play/join", secondToken, { code: room.code, stake: 100 });
    await call("POST", `/api/play/${room.id}/start`, accountToken);
    expect(coinsOf(second.id)).toBe(900);
    await call("POST", `/api/play/${room.id}/act`, accountToken, { input: 0 });
    expect(coinsOf(acct.id)).toBe(1000);
    expect(coinsOf(second.id)).toBe(1000);
    const rows = db.select().from(playRatings).where(inArray(playRatings.userId, [acct.id, second.id])).all();
    expect(rows.map((r) => [r.rating, r.draws])).toEqual([[1400, 0]]);
  } finally {
    GAMES.connect4 = held;
  }
});

test("staff can take someone off a board, with an audit entry; nobody else can", async () => {
  GAMES.testsolo = { engine: scoreEngine, boards: ["z"], solo: { lowerIsBetter: true } };
  const roleId = 900_000 + Math.floor(Math.random() * 90_000);
  try {
    await soloRun(secondToken, "testsolo", 123, "z");
    const body = { game: "testsolo", board: "z", userId: second.id };
    expect((await call("POST", "/api/mod/play/remove-score", accountToken, body)).status).toBe(403);
    expect(db.select().from(playScores).where(eq(playScores.userId, second.id)).all()).toHaveLength(1);

    const now = new Date().toISOString();
    await db.insert(roles).values({ id: roleId, name: `play-mod-${tag}`, permissions: PERMISSIONS.MANAGE_PROFILES, createdAt: now });
    await db.insert(userRoles).values({ userId: acct.id, roleId });
    invalidateAll();
    expect((await call("POST", "/api/mod/play/remove-score", accountToken, body)).status).toBe(200);
    expect(db.select().from(playScores).where(eq(playScores.userId, second.id)).all()).toEqual([]);
    const board = await call("GET", "/api/play/boards?game=testsolo&board=z", null);
    expect(JSON.stringify(board.body)).not.toContain(second.id);
  } finally {
    await db.delete(userRoles).where(eq(userRoles.roleId, roleId));
    await db.delete(roles).where(eq(roles.id, roleId));
    invalidateAll();
    delete GAMES.testsolo;
  }
});

test("deleting an account removes its scores and ratings and stops naming it", async () => {
  const id = `play-test-r-${tag}`;
  const username = `playr_${tag}`.slice(0, 20);
  const now = new Date().toISOString();
  await db.insert(users).values({ id, username, passwordHash: "x", display: "Goner", pfp: "p", badges: "[]", createdAt: now, updatedAt: now });
  await db.insert(playScores).values({ id: `s-${tag}`, game: "testsolo", board: "x", userId: id, value: 1, matchId: "m", at: now });
  await db.insert(playRatings).values({ userId: id, game: "connect4", updatedAt: now });
  await db.insert(playRatingLog).values([
    { matchId: `m-${tag}`, userId: id, oppId: second.id, game: "connect4", delta: 16, at: now },
    { matchId: `m-${tag}`, userId: second.id, oppId: id, game: "connect4", delta: -16, at: now },
  ]);
  await db.insert(chessReviews).values({ matchId: `m-${tag}`, seat: 0, userId: id, white: true, moves: "[]", at: now });
  await db.insert(playSeats).values({ matchId: `m-${tag}`, seat: 0, userId: id, name: "Goner", username, pfp: "p", joinedAt: now });
  try {
    await retireUserContent(id);
    expect(db.select().from(playScores).where(eq(playScores.userId, id)).all()).toEqual([]);
    expect(db.select().from(playRatings).where(eq(playRatings.userId, id)).all()).toEqual([]);
    // The other player's row stays: they may still be owed those points.
    expect(db.select().from(playRatingLog).where(eq(playRatingLog.matchId, `m-${tag}`)).all().map((l) => l.userId)).toEqual([second.id]);
    expect(db.select().from(chessReviews).where(eq(chessReviews.userId, id)).all()).toEqual([]);
    const seat = db.select().from(playSeats).where(eq(playSeats.matchId, `m-${tag}`)).get()!;
    expect([seat.userId, seat.username, seat.pfp, seat.name]).toEqual([null, null, null, "Deleted User"]);
  } finally {
    await db.delete(playSeats).where(eq(playSeats.matchId, `m-${tag}`));
    await db.delete(users).where(eq(users.id, id));
  }
});

// The planner only picks a partial index when the query repeats its WHERE as written, so the
// status list must reach SQLite as literals. (EXPLAIN is no use here: on a near-empty test
// table the planner scans whatever the query says.)
test("the sweeps keep the shape their partial indexes need", () => {
  const play = duePlay(Date.now()).toSQL();
  expect(play.sql).toContain(`"status" in ('lobby','active')`);
  expect(play.params).toHaveLength(2);
  expect(dueVoiceMutes(new Date()).toSQL().sql).toContain(`"voice_muted_until" is not null`);
  const index = sqlite.query("SELECT sql FROM sqlite_schema WHERE name = 'users_voice_muted_until_idx'").get() as { sql: string } | null;
  expect(index?.sql).toContain("WHERE voice_muted_until IS NOT NULL");
});
