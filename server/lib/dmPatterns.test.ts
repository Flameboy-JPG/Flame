import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { randomBytes, randomUUID } from "crypto";
import { eq, inArray } from "drizzle-orm";
import { db } from "../data/db";
import { conversationMembers, conversations, dmFlags, dmSafetyNotices, friends, messages, users } from "../data/schema";
import {
  PATTERN_AGE_THRESHOLD,
  PATTERN_REQUEST_THRESHOLD,
  THREAD_REVIEW_EVERY,
  asksAgeOrSchool,
  loadSafetyNotices,
  maybeReviewThread,
  resetThreadReviews,
  reviewDue,
  runAccountPatterns,
  sendSafetyNotices,
} from "./dmPatterns";
import type { DmVerdict } from "./contentFilterAi";
import * as modActions from "./modActions";

const tag = randomBytes(6).toString("hex");
const me = { id: `pat-me-${tag}`, username: `patme_${tag}` };
const pal = { id: `pat-pal-${tag}`, username: `patpal_${tag}` };
const strangers = Array.from({ length: 10 }, (_, i) => ({ id: `pat-s${i}-${tag}`, username: `pats${i}_${tag}` }));
const everyone = [me, pal, ...strangers];
const convIds: string[] = [];
let frames: { to: string; payload: Record<string, unknown> }[] = [];
let notifySpy: ReturnType<typeof spyOn>;
const HOUR = 3_600_000;

beforeAll(async () => {
  const now = new Date().toISOString();
  await db.insert(users).values(
    everyone.map((p) => ({ ...p, passwordHash: "x", display: p.username, pfp: "", badges: "[]", createdAt: now, updatedAt: now })),
  );
  await db.insert(friends).values({ userOneId: me.id, userTwoId: pal.id, status: "accepted", createdAt: now });
  notifySpy = spyOn(modActions, "notifyUser").mockImplementation((to: string, payload: Record<string, unknown>) => {
    frames.push({ to, payload });
  });
});

beforeEach(() => {
  frames = [];
  resetThreadReviews();
});

afterAll(async () => {
  notifySpy.mockRestore();
  if (convIds.length) {
    await db.delete(dmSafetyNotices).where(inArray(dmSafetyNotices.conversationId, convIds));
    await db.delete(dmFlags).where(inArray(dmFlags.conversationId, convIds));
    await db.delete(messages).where(inArray(messages.room, convIds));
    await db.delete(conversationMembers).where(inArray(conversationMembers.conversationId, convIds));
    await db.delete(conversations).where(inArray(conversations.id, convIds));
  }
  await db.delete(friends).where(eq(friends.userOneId, me.id));
  await db.delete(users).where(inArray(users.id, everyone.map((p) => p.id)));
});

/** A 1:1 between `me` and `other` with the given messages from `me` (and optional replies). */
function seed(other: { id: string }, texts: string[], opts: { ageMs?: number; others?: string[]; kind?: string } = {}) {
  const id = randomUUID();
  convIds.push(id);
  const at = new Date(Date.now() - (opts.ageMs ?? HOUR)).toISOString();
  db.insert(conversations).values({ id, kind: opts.kind ?? "dm", createdAt: at, lastMessageAt: at }).run();
  db.insert(conversationMembers)
    .values([
      { conversationId: id, userId: me.id, joinedAt: at, accepted: true },
      { conversationId: id, userId: other.id, joinedAt: at, accepted: true },
    ])
    .run();
  texts.forEach((t, i) =>
    db
      .insert(messages)
      .values({
        fromUserId: me.id,
        username: me.username,
        avatarUrl: "",
        content: t,
        badges: "[]",
        sentAt: new Date(Date.parse(at) + i * 1000).toISOString(),
        room: id,
      })
      .run(),
  );
  return id;
}

function clearMine() {
  db.delete(dmFlags).where(eq(dmFlags.senderId, me.id)).run();
  for (const c of convIds.splice(0)) {
    db.delete(dmSafetyNotices).where(eq(dmSafetyNotices.conversationId, c)).run();
    db.delete(messages).where(eq(messages.room, c)).run();
    db.delete(conversationMembers).where(eq(conversationMembers.conversationId, c)).run();
    db.delete(conversations).where(eq(conversations.id, c)).run();
  }
}

const patternFlags = () => db.select().from(dmFlags).where(eq(dmFlags.senderId, me.id)).all().filter((f) => f.source === "pattern");

test("age and school questions are recognised, ordinary words are not", () => {
  for (const t of ["how old are you", "asl?", "what grade r u in", "what school do you go to", "u in school?", "your age?"])
    expect(asksAgeOrSchool(t)).toBe(true);
  for (const t of ["the old school bus", "grade my essay", "that was a slow week"]) expect(asksAgeOrSchool(t)).toBe(false);
});

test("asking age in 3 non-friend conversations raises one pattern flag; 2 do not", async () => {
  clearMine();
  seed(strangers[0], ["hey how old are you"]);
  seed(strangers[1], ["asl?"]);
  expect((await runAccountPatterns(me.id)).flagged).toBe(false);
  const last = seed(strangers[2], ["what grade are you in"]);
  const res = await runAccountPatterns(me.id);
  expect(res.flagged).toBe(true);
  expect(res.counts.age).toBe(PATTERN_AGE_THRESHOLD);
  const [flag] = patternFlags();
  expect(flag.excerpt).toBe("Asked age in 3 conversations with non-friends in 7 days");
  expect(flag.conversationId).toBe(last);
  expect(JSON.parse(flag.contextJson)).toHaveLength(3);
  expect(JSON.parse(flag.labels)).toContain("grooming");
  // The recipient of the latest conversation hears about it, the sender does not.
  expect(frames.map((f) => f.to)).toEqual([strangers[2].id]);
  expect(frames[0].payload).toMatchObject({ type: "dm_safety_notice", conversationId: last, kind: "grooming" });
});

test("a second scan inside 24h with the flag open adds nothing; after 24h it may", async () => {
  expect((await runAccountPatterns(me.id)).flagged).toBe(false);
  expect(patternFlags()).toHaveLength(1);
  const later = await runAccountPatterns(me.id, { now: Date.now() + 25 * HOUR });
  expect(later.flagged).toBe(true);
  expect(patternFlags()).toHaveLength(2);
});

test("friends do not count toward a pattern", async () => {
  clearMine();
  seed(pal, ["how old are you", "asl"]);
  seed(strangers[0], ["how old are you"]);
  seed(strangers[1], ["how old are you"]);
  expect((await runAccountPatterns(me.id)).counts.age).toBe(2);
  expect(patternFlags()).toHaveLength(0);
});

test("contact handles in 3 conversations flag as off_platform", async () => {
  clearMine();
  for (let i = 0; i < 3; i++) seed(strangers[i], ["add me on snap: cutie123"]);
  const res = await runAccountPatterns(me.id);
  expect(res.counts.contact).toBe(3);
  expect(JSON.parse(patternFlags()[0].labels)).toContain("off_platform");
});

test("old messages fall outside the 7 day window", async () => {
  clearMine();
  for (let i = 0; i < 3; i++) seed(strangers[i], ["how old are you"], { ageMs: 9 * 24 * HOUR });
  expect((await runAccountPatterns(me.id)).counts.age).toBe(0);
});

test("starting 8 requests flags; 7 do not", async () => {
  clearMine();
  for (let i = 0; i < PATTERN_REQUEST_THRESHOLD - 1; i++) seed(strangers[i], ["hello there"]);
  expect((await runAccountPatterns(me.id)).flagged).toBe(false);
  seed(strangers[PATTERN_REQUEST_THRESHOLD - 1], ["hello there"]);
  const res = await runAccountPatterns(me.id);
  expect(res.flagged).toBe(true);
  expect(patternFlags()[0].excerpt).toContain("Started 8 new requests");
});

test("review trigger math: every 20th message, or a message after a 24h gap", () => {
  const at = Date.now();
  const base = { total: 50, priorLastMessageAt: new Date(at - HOUR).toISOString(), at };
  expect(reviewDue({ ...base, sinceLastReview: THREAD_REVIEW_EVERY - 1 })).toBe(false);
  expect(reviewDue({ ...base, sinceLastReview: THREAD_REVIEW_EVERY })).toBe(true);
  expect(reviewDue({ ...base, sinceLastReview: 3, priorLastMessageAt: new Date(at - 25 * HOUR).toISOString() })).toBe(true);
  expect(reviewDue({ ...base, sinceLastReview: 1, total: 2, priorLastMessageAt: new Date(at - 25 * HOUR).toISOString() })).toBe(false);
  expect(reviewDue({ ...base, sinceLastReview: 3, priorLastMessageAt: null })).toBe(false);
});

const flagVerdict: DmVerdict = { action: "flag", kinds: ["grooming"], confidence: 0.8, reason: "probing and isolating" };

test("the 20th message starts a whole-thread review that stores a thread flag and notifies the recipient", async () => {
  clearMine();
  const texts = Array.from({ length: 18 }, (_, i) => `message ${i}`);
  const conv = seed(strangers[0], texts);
  const calls: string[] = [];
  const classify = async (input: string) => {
    calls.push(input);
    return flagVerdict;
  };
  const row = (n: number) =>
    db.insert(messages).values({ fromUserId: me.id, username: me.username, avatarUrl: "", content: `m${n}`, badges: "[]", sentAt: new Date().toISOString(), room: conv }).returning({ id: messages.id }).get()!.id;
  const id19 = row(19);
  expect(maybeReviewThread({ conversationId: conv, kind: "dm", senderId: me.id, messageId: id19, priorLastMessageAt: null }, { classify: async (i) => (calls.push(i), flagVerdict), aiEnabled: true }).started).toBe(false);
  const id20 = row(20);
  const r = maybeReviewThread({ conversationId: conv, kind: "dm", senderId: me.id, messageId: id20, priorLastMessageAt: null }, { classify, aiEnabled: true });
  expect(r.started).toBe(true);
  await r.done;
  expect(calls).toHaveLength(1);
  expect(calls[0].startsWith("WHOLE-THREAD REVIEW")).toBe(true);
  const flags = db.select().from(dmFlags).where(eq(dmFlags.conversationId, conv)).all();
  expect(flags).toHaveLength(1);
  expect(flags[0]).toMatchObject({ source: "thread", senderId: me.id });
  expect(frames.map((f) => f.to)).toEqual([strangers[0].id]);
  // The next message does not review again.
  expect(maybeReviewThread({ conversationId: conv, kind: "dm", senderId: me.id, messageId: row(21), priorLastMessageAt: null }, { classify, aiEnabled: true }).started).toBe(false);
});

test("a message after a 24h gap triggers a review; friends' threads and a disabled classifier do not", async () => {
  clearMine();
  const conv = seed(strangers[0], ["a", "b", "c", "d", "e"]);
  const mid = db.select({ id: messages.id }).from(messages).where(eq(messages.room, conv)).get()!.id;
  const prior = new Date(Date.now() - 30 * HOUR).toISOString();
  const classify = async () => "allow" as unknown as DmVerdict;
  const allow = async (): Promise<DmVerdict> => ({ action: "allow", kinds: [], confidence: 0.9, reason: "" });
  void classify;
  expect(maybeReviewThread({ conversationId: conv, kind: "dm", senderId: me.id, messageId: mid, priorLastMessageAt: prior }, { classify: allow, aiEnabled: false }).started).toBe(false);
  expect(maybeReviewThread({ conversationId: conv, kind: "dm", senderId: me.id, messageId: mid, priorLastMessageAt: prior }, { classify: allow, aiEnabled: true }).started).toBe(true);
  const friendConv = seed(pal, ["a", "b", "c", "d", "e"]);
  expect(maybeReviewThread({ conversationId: friendConv, kind: "dm", senderId: me.id, messageId: mid, priorLastMessageAt: prior }, { classify: allow, aiEnabled: true }).started).toBe(false);
});

test("an unavailable verdict retries once after the delay and then drops silently", async () => {
  clearMine();
  const conv = seed(strangers[0], ["a", "b", "c", "d", "e"]);
  const mid = db.select({ id: messages.id }).from(messages).where(eq(messages.room, conv)).get()!.id;
  let calls = 0;
  const pending: { fn: () => void; ms: number }[] = [];
  const r = maybeReviewThread(
    { conversationId: conv, kind: "dm", senderId: me.id, messageId: mid, priorLastMessageAt: new Date(Date.now() - 30 * HOUR).toISOString() },
    { classify: async () => (calls++, "unavailable" as const), aiEnabled: true, schedule: (fn, ms) => void pending.push({ fn, ms }) },
  );
  await r.done;
  expect(pending).toHaveLength(1);
  expect(pending[0].ms).toBe(60_000);
  pending[0].fn();
  await new Promise((res) => setTimeout(res, 20));
  expect(calls).toBe(2);
  expect(pending).toHaveLength(1);
  expect(db.select().from(dmFlags).where(eq(dmFlags.conversationId, conv)).all()).toHaveLength(0);
});

test("safety notices go to the recipient only, not between friends, and at most once a day per kind", () => {
  clearMine();
  const conv = seed(strangers[0], ["hi"]);
  expect(sendSafetyNotices(conv, me.id, ["harassment"])).toEqual([]);
  expect(sendSafetyNotices(conv, me.id, ["off_platform", "grooming"])).toEqual([strangers[0].id]);
  expect(frames.map((f) => [f.to, f.payload.kind])).toEqual([
    [strangers[0].id, "grooming"],
    [strangers[0].id, "off_platform"],
  ]);
  frames = [];
  expect(sendSafetyNotices(conv, me.id, ["grooming"])).toEqual([]);
  expect(frames).toHaveLength(0);
  // A different kind is not held back by the first; after 24h the same kind is allowed again.
  expect(sendSafetyNotices(conv, me.id, ["sextortion"])).toEqual([strangers[0].id]);
  expect(sendSafetyNotices(conv, me.id, ["grooming"], Date.now() + 25 * HOUR)).toEqual([strangers[0].id]);

  const notice = loadSafetyNotices(strangers[0].id, [conv]).get(conv);
  expect(notice?.kind).toBeDefined();
  expect(loadSafetyNotices(me.id, [conv]).size).toBe(0);

  const friendConv = seed(pal, ["hi"]);
  frames = [];
  expect(sendSafetyNotices(friendConv, me.id, ["grooming"])).toEqual([]);
  expect(frames).toHaveLength(0);
});
