import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { randomBytes } from "crypto";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../data/db";
import { riskEvents, users } from "../data/schema";
import { runMigrations } from "../db/migrate";
import * as contentAi from "./contentFilterAi";
import * as errors from "./errors";
import * as imageModeration from "./imageModeration";
import * as intelligence from "./intelligence";
import * as linkAllow from "./linkAllow";
import * as modActions from "./modActions";
import { PERMISSIONS } from "./permissions";
import {
  BREAKER_MAX_AUTOBANS_PER_HOUR,
  LLM_BAN_REASON,
  LLM_BAN_REASON_NEW,
  resetScreening,
  screenText,
  screenWall,
  WALL_BAN_REASON,
  WALL_ERROR,
  WALL_TIMEOUT_MINUTES,
  WALL_TIMEOUT_REASON,
  settleScreening,
  SLUR_MUTE_MINUTES,
  SLUR_TIMEOUT_REASON,
  TIMEOUT_REASON_NEW,
  TIMEOUT_REASON_WATCHED,
  type ScreenUser,
} from "./screening";
import * as siteSettings from "./siteSettings";
import * as slurGuard from "./slurGuard";
import { invalidateUser } from "./userCache";
import { DEFAULT_FILTER_MESSAGE } from "./wordFilter";

// Every outside call is stubbed: the model, omni, the link fetcher, the ban
// and the timeout themselves (which would post notices and audit rows) and
// the alert webhook.
// Watches and risk_events are real rows on random ids, removed afterwards.
const lockdown: siteSettings.Lockdown = {
  chatLocked: false,
  voiceLocked: false,
  signupsPausedUntil: null,
  wordFilterEnabled: true,
  wordFilterAction: "block",
  wordFilterMessage: null,
  automodEnabled: true,
  riskMode: "enforce",
};
const spies = {
  lockdown: spyOn(siteSettings, "getLockdown"),
  slur: spyOn(slurGuard, "findSlur"),
  watched: spyOn(contentAi, "classifyWatched"),
  omni: spyOn(imageModeration, "moderateTextOmni"),
  links: spyOn(linkAllow, "blockedLinkHosts"),
  ban: spyOn(modActions, "banAccount"),
  timeout: spyOn(modActions, "automodTimeout"),
  alert: spyOn(errors, "alertOps"),
  ipBan: spyOn(intelligence, "activeIpBan"),
};
const UNTIL = "9999-12-31T00:00:00.000Z";
const tag = randomBytes(5).toString("hex");
const ids: string[] = [];
const ctx = {
  room: `screen-${tag}`,
  path: "send" as const,
  req: { headers: {} } as never,
  log: { error() {}, warn() {}, info() {} } as never,
};

async function account(opts: { ageHours?: number; watched?: boolean } = {}): Promise<ScreenUser> {
  const id = `screen-${tag}-${ids.length}`;
  ids.push(id);
  const now = Date.now();
  const createdAt = new Date(now - (opts.ageHours ?? 1) * 3_600_000).toISOString();
  const watchedUntil = opts.watched ? new Date(now + 86_400_000).toISOString() : null;
  const watchReason = opts.watched ? JSON.stringify({ label: "test", linkedUserIds: [], signals: [] }) : null;
  const username = `scr_${tag}_${ids.length}`;
  await db.insert(users).values({
    id,
    username,
    passwordHash: "x",
    display: username,
    pfp: "",
    badges: "[]",
    watchedUntil,
    watchReason,
    createdAt,
    updatedAt: createdAt,
  });
  return { id, username, createdAt, watchedUntil, trustOverride: null, deviceBanExempt: false };
}
const events = (userId: string, event?: string) =>
  db
    .select()
    .from(riskEvents)
    .where(event ? and(eq(riskEvents.userId, userId), eq(riskEvents.event, event)) : eq(riskEvents.userId, userId));
const watchedUntilOf = async (id: string) =>
  (await db.select({ w: users.watchedUntil }).from(users).where(eq(users.id, id)))[0]?.w ?? null;
const hit = (obfuscated: boolean, root = "n-word") => ({ root, obfuscated, sample: "a sample around the word" });
const verdict = (confidence: number, kind: "sexual_content" | "hate_speech" = "sexual_content") => ({
  block: true,
  kind,
  confidence,
  reason: "explicit",
});
const detailOf = async (userId: string, event = "text_block") => JSON.parse((await events(userId, event))[0].detail!);
const timedOut = (minutes: string, reason = TIMEOUT_REASON_NEW, says = "sexual content") => ({
  status: 403,
  body: {
    error: `You've been timed out for ${minutes}: ${says} isn't allowed.`,
    code: "timed_out",
    reason,
    until: expect.any(String),
  },
});
const SCREENED = { status: 400, body: { error: "That message isn't allowed.", code: "screened" } };
const REFUSED = { status: 400, body: { error: DEFAULT_FILTER_MESSAGE, code: "word_filter" } };

beforeAll(() => runMigrations());

beforeEach(() => {
  resetScreening();
  Object.assign(lockdown, { automodEnabled: true, riskMode: "enforce" });
  for (const s of Object.values(spies)) s.mockReset();
  spies.lockdown.mockImplementation(async () => ({ ...lockdown }));
  spies.slur.mockImplementation(() => null);
  spies.watched.mockImplementation(async () => ({ block: false, kind: null, confidence: 0, reason: "" }));
  spies.omni.mockImplementation(async () => ({ sexual: 0, minors: 0, hate: 0 }));
  spies.links.mockImplementation(async () => []);
  spies.ban.mockImplementation(async () => ({ until: UNTIL, hwBanned: false, deviceKeys: [] }));
  spies.timeout.mockImplementation(async (_id, _reason, _room, minutes = 0) =>
    new Date(Date.now() + minutes * 60_000).toISOString(),
  );
  spies.alert.mockImplementation(() => {});
  spies.ipBan.mockImplementation(async () => null);
});

afterEach(() => setSystemTime());

afterAll(async () => {
  for (const s of Object.values(spies)) s.mockRestore();
  await db.delete(riskEvents).where(inArray(riskEvents.userId, ids));
  await db.delete(users).where(inArray(users.id, ids));
  for (const id of ids) invalidateUser(id);
});

test("staff are never screened", async () => {
  const u = await account();
  spies.slur.mockImplementation(() => hit(true));
  expect(await screenText(u, PERMISSIONS.MUTE_MEMBERS, "anything", ctx)).toBeNull();
  expect(spies.slur).not.toHaveBeenCalled();
});

test("an old account that is not watched is not screened past the slur check", async () => {
  const u = await account({ ageHours: 500 });
  spies.omni.mockImplementation(async () => ({ sexual: 0.9, minors: 0.9, hate: 0 }));
  expect(await screenText(u, 0, "anything", ctx)).toBeNull();
  expect(spies.slur).toHaveBeenCalledTimes(1);
  expect(spies.omni).not.toHaveBeenCalled();
});

describe("slurs", () => {
  test("a disguised slur from a new account bans it, permanently and appealably", async () => {
    const u = await account();
    spies.slur.mockImplementation(() => hit(true));
    const r = await screenText(u, 0, "disguised", ctx);
    expect(r).toEqual({
      status: 403,
      body: { error: "You are banned from chat", code: "banned", reason: "Automatic: disguised slur from a new account", until: UNTIL },
    });
    expect(spies.ban).toHaveBeenCalledTimes(1);
    const [actor, target, opts] = spies.ban.mock.calls[0];
    expect(actor).toBe(modActions.CHERRIBOT_ACTOR);
    expect(target).toBe(u.id);
    expect(opts).toMatchObject({ days: 0, noAppeal: false, room: ctx.room });
    const [ev] = await events(u.id, "autoban");
    expect(ev).toMatchObject({ action: "ban", enforced: true });
    expect(JSON.parse(ev.detail!)).toMatchObject({ kind: "slur", root: "n-word", excerpt: "a sample around the word", bans: [], room: ctx.room });
  });

  test("a plain slur is refused like the word filter and puts the account on watch", async () => {
    const u = await account({ ageHours: 30 });
    spies.slur.mockImplementation(() => hit(false));
    const r = await screenText(u, 0, "plain", ctx);
    expect(r?.status).toBe(400);
    expect(r?.body.code).toBe("word_filter");
    expect(spies.ban).not.toHaveBeenCalled();
    expect(await watchedUntilOf(u.id)).not.toBeNull();
    const [ev] = await events(u.id, "text_block");
    expect(JSON.parse(ev.detail!)).toMatchObject({ kind: "slur", root: "n-word", timeout: SLUR_MUTE_MINUTES });
    expect(spies.timeout).toHaveBeenCalledWith(u.id, SLUR_TIMEOUT_REASON, ctx.room, SLUR_MUTE_MINUTES);

    // A second plain one inside 72 hours bans: a plain copy beside a disguised
    // one must not be the way round the ban.
    const again = await screenText({ ...u, watchedUntil: await watchedUntilOf(u.id) }, 0, "plain again", ctx);
    expect(again?.status).toBe(403);
    expect(again?.body.reason).toBe("Automatic: repeated slur from a new account");
    expect(spies.ban).toHaveBeenCalledTimes(1);
    expect(spies.timeout).toHaveBeenCalledTimes(1);
  });

  test("a plain slur with an innocent spelling is refused but never watched", async () => {
    for (const root of ["k-slur", "f-slur", "t-slur", "c-slur", "sp-slur", "ch-slur", "wb-slur"]) {
      const u = await account();
      spies.slur.mockImplementation(() => hit(false, root));
      expect((await screenText(u, 0, "a name", ctx))?.body.code, root).toBe("word_filter");
      expect(await watchedUntilOf(u.id), root).toBeNull();
      expect(JSON.parse((await events(u.id, "text_block"))[0].detail!)).toMatchObject({ kind: "slur", root });
    }
    // Nor is a watch already running stretched by one.
    const w = await account({ ageHours: 500, watched: true });
    const until = await watchedUntilOf(w.id);
    spies.slur.mockImplementation(() => hit(false, "c-slur"));
    expect((await screenText(w, 0, "a surname", ctx))?.body.code).toBe("word_filter");
    expect(await watchedUntilOf(w.id)).toBe(until);
    expect(spies.ban).not.toHaveBeenCalled();
    expect(spies.timeout).not.toHaveBeenCalled();
  });

  test("a disguised slur of any root is watched when its ban is held back", async () => {
    const u = await account();
    lockdown.automodEnabled = false;
    spies.slur.mockImplementation(() => hit(true, "c-slur"));
    expect((await screenText(u, 0, "disguised", ctx))?.body.code).toBe("word_filter");
    expect(await watchedUntilOf(u.id)).not.toBeNull();
    expect(spies.ban).not.toHaveBeenCalled();
  });

  test("with automod off a disguised slur is refused and watched, never banned", async () => {
    const u = await account();
    lockdown.automodEnabled = false;
    spies.slur.mockImplementation(() => hit(true));
    const r = await screenText(u, 0, "disguised", ctx);
    expect(r?.body.code).toBe("word_filter");
    expect(spies.ban).not.toHaveBeenCalled();
    expect(spies.timeout).not.toHaveBeenCalled();
    expect(await watchedUntilOf(u.id)).not.toBeNull();
    expect(JSON.parse((await events(u.id, "text_block"))[0].detail!).reason).toContain("automod off");
  });

  test("is enforced in log mode too", async () => {
    const u = await account();
    lockdown.riskMode = "log";
    spies.slur.mockImplementation(() => hit(true));
    expect((await screenText(u, 0, "disguised", ctx))?.status).toBe(403);
  });

  test("a second plain slur bans only for the n-word, and only after an n-word", async () => {
    const u = await account({ ageHours: 30 });
    spies.slur.mockImplementation(() => hit(false, "k-slur"));
    for (let i = 0; i < 3; i++) expect((await screenText(u, 0, "a name", ctx))?.body.code).toBe("word_filter");
    // A refused k-slur is no first strike for the n-word.
    spies.slur.mockImplementation(() => hit(false));
    expect((await screenText(u, 0, "plain", ctx))?.body.code).toBe("word_filter");
    expect(spies.ban).not.toHaveBeenCalled();
    expect((await screenText(u, 0, "plain again", ctx))?.status).toBe(403);
    expect(spies.ban).toHaveBeenCalledTimes(1);
  });

  test("the breaker stops bans after eight people in an hour, and alerts", async () => {
    spies.slur.mockImplementation(() => hit(true));
    for (let i = 0; i < BREAKER_MAX_AUTOBANS_PER_HOUR; i++)
      expect((await screenText(await account(), 0, "disguised", ctx))?.status).toBe(403);
    const r = await screenText(await account(), 0, "disguised", ctx);
    expect(r?.status).toBe(400);
    expect(spies.ban).toHaveBeenCalledTimes(BREAKER_MAX_AUTOBANS_PER_HOUR);
    expect(spies.alert).toHaveBeenCalledTimes(1);
    expect(spies.alert.mock.calls[0][0]).toBe("Automatic bans paused");
    // The held ban falls back to the day's timeout.
    expect(spies.timeout).toHaveBeenCalledTimes(1);
    // An hour later it has cleared.
    setSystemTime(new Date(Date.now() + 61 * 60_000));
    expect((await screenText(await account(), 0, "disguised", ctx))?.status).toBe(403);
  });

  test("one account banned again and again is one toward the breaker", async () => {
    const u = await account();
    spies.slur.mockImplementation(() => hit(true));
    // The stub never writes the ban, so each message is a fresh one: what a
    // ban lifted by hand looks like.
    for (let i = 0; i < BREAKER_MAX_AUTOBANS_PER_HOUR + 2; i++)
      expect((await screenText(u, 0, "disguised", ctx))?.status).toBe(403);
    expect(spies.ban).toHaveBeenCalledTimes(BREAKER_MAX_AUTOBANS_PER_HOUR + 2);
    expect(spies.alert).not.toHaveBeenCalled();
  });
});

describe("slurs from any account", () => {
  const MINUTES = 1 / 60;

  test("an n-word from an old account is refused and timed out for a day, not banned or watched", async () => {
    const u = await account({ ageHours: 500 });
    spies.slur.mockImplementation(() => hit(false));
    expect(await screenText(u, 0, "plain", ctx)).toEqual(REFUSED);
    expect(SLUR_MUTE_MINUTES).toBe(1440);
    expect(spies.timeout).toHaveBeenCalledWith(u.id, SLUR_TIMEOUT_REASON, ctx.room, SLUR_MUTE_MINUTES);
    expect(spies.ban).not.toHaveBeenCalled();
    expect(await watchedUntilOf(u.id)).toBeNull();
    expect(await detailOf(u.id)).toMatchObject({ kind: "slur", root: "n-word", reason: "slur", timeout: SLUR_MUTE_MINUTES });
    // A creation date nobody can read is an old account, never a brand-new one.
    expect(await screenText({ ...u, createdAt: "not a date" }, 0, "plain", ctx)).toEqual(REFUSED);
    expect(spies.ban).not.toHaveBeenCalled();
  });

  test("a plain slur with an innocent spelling from an old account is left to the word filter", async () => {
    const u = await account({ ageHours: 500 });
    spies.slur.mockImplementation(() => hit(false, "k-slur"));
    expect(await screenText(u, 0, "a name", ctx)).toBeNull();
    expect(spies.lockdown).not.toHaveBeenCalled();
    expect(spies.timeout).not.toHaveBeenCalled();
    expect(await events(u.id)).toHaveLength(0);
  });

  test("a disguised slur from an old account is timed out, not banned", async () => {
    const u = await account({ ageHours: 500 });
    spies.slur.mockImplementation(() => hit(true, "c-slur"));
    expect(await screenText(u, 0, "disguised", ctx)).toEqual(REFUSED);
    expect(spies.timeout).toHaveBeenCalledWith(u.id, SLUR_TIMEOUT_REASON, ctx.room, SLUR_MUTE_MINUTES);
    expect(spies.ban).not.toHaveBeenCalled();
  });

  test("with automod off it is only refused", async () => {
    lockdown.automodEnabled = false;
    spies.slur.mockImplementation(() => hit(false));
    for (const u of [await account({ ageHours: 500 }), await account({ ageHours: 5 * MINUTES })]) {
      expect(await screenText(u, 0, "plain", ctx)).toEqual(REFUSED);
      expect(await detailOf(u.id)).toMatchObject({ timeout: null });
      expect((await detailOf(u.id)).reason).toContain("not timed out: automod off");
    }
    expect(spies.timeout).not.toHaveBeenCalled();
    expect(spies.ban).not.toHaveBeenCalled();
  });

  test("an n-word from an account under a day old bans it permanently", async () => {
    const u = await account({ ageHours: 23 });
    spies.slur.mockImplementation(() => hit(false));
    expect(await screenText(u, 0, "plain", ctx)).toEqual({
      status: 403,
      body: { error: "You are banned from chat", code: "banned", reason: "Automatic: slur from a brand-new account", until: UNTIL },
    });
    expect(spies.ban.mock.calls[0][2]).toMatchObject({ days: 0 });
    expect(spies.timeout).not.toHaveBeenCalled();
    // At 25 hours it is a timeout again.
    const older = await account({ ageHours: 25 });
    expect(await screenText(older, 0, "plain", ctx)).toEqual(REFUSED);
    expect(spies.ban).toHaveBeenCalledTimes(1);
    expect(spies.timeout).toHaveBeenCalledTimes(1);
  });

  test("a second slur of any kind inside the first day bans", async () => {
    const u = await account({ ageHours: 20 });
    spies.slur.mockImplementation(() => hit(false, "k-slur"));
    expect(await screenText(u, 0, "a name", ctx)).toEqual(REFUSED);
    expect(spies.ban).not.toHaveBeenCalled();
    expect(spies.timeout).not.toHaveBeenCalled();
    spies.slur.mockImplementation(() => hit(false, "f-slur"));
    const r = await screenText(u, 0, "another name", ctx);
    expect(r?.body).toMatchObject({ code: "banned", reason: "Automatic: slur spam from a brand-new account" });
    expect(spies.ban).toHaveBeenCalledTimes(1);
  });

  test("a brand-new account whose ban is held is timed out instead", async () => {
    const u = await account({ ageHours: 5 * MINUTES });
    spies.slur.mockImplementation(() => hit(false));
    expect(await screenText({ ...u, deviceBanExempt: true }, 0, "plain", ctx)).toEqual(REFUSED);
    expect(spies.ban).not.toHaveBeenCalled();
    expect(spies.timeout).toHaveBeenCalledWith(u.id, SLUR_TIMEOUT_REASON, ctx.room, SLUR_MUTE_MINUTES);
    expect((await detailOf(u.id)).reason).toBe("slur from a brand-new account, not banned: exempt");
  });

  test("staff are never timed out or banned for one", async () => {
    spies.slur.mockImplementation(() => hit(false));
    for (const u of [await account({ ageHours: 500 }), await account({ ageHours: 5 * MINUTES })])
      expect(await screenText(u, PERMISSIONS.MUTE_MEMBERS, "plain", ctx)).toBeNull();
    expect(spies.timeout).not.toHaveBeenCalled();
    expect(spies.ban).not.toHaveBeenCalled();
  });
});

describe("chat walls", () => {
  const WALL = "\n".repeat(500);
  const WALLED = { status: 400, body: { error: WALL_ERROR, code: "wall" } };

  test("a brand-new account's first wall is refused and timed out, its second bans", async () => {
    const u = await account({ ageHours: 2 });
    expect(await screenWall(u, 0, WALL, ctx)).toEqual(WALLED);
    expect(WALL_TIMEOUT_MINUTES).toBe(60);
    expect(spies.timeout).toHaveBeenCalledWith(u.id, WALL_TIMEOUT_REASON, ctx.room, WALL_TIMEOUT_MINUTES);
    expect(spies.ban).not.toHaveBeenCalled();
    expect(await detailOf(u.id)).toMatchObject({ kind: "wall", reason: "chat wall (lines)", timeout: 60 });
    expect(await screenWall(u, 0, WALL, ctx)).toEqual({
      status: 403,
      body: { error: "You are banned from chat", code: "banned", reason: WALL_BAN_REASON, until: UNTIL },
    });
    expect(spies.ban.mock.calls[0][2]).toMatchObject({ days: 0, noAppeal: false });
  });

  test("an older account's wall is only refused, every time", async () => {
    for (const u of [await account({ ageHours: 25 }), await account({ ageHours: 500 })]) {
      expect(await screenWall(u, 0, WALL, ctx)).toEqual(WALLED);
      expect(await screenWall(u, 0, WALL, ctx)).toEqual(WALLED);
      expect(await events(u.id)).toHaveLength(0);
    }
    // Trusted by hand is not probation, however new.
    const granted = { ...(await account({ ageHours: 1 })), trustOverride: "granted" };
    expect(await screenWall(granted, 0, WALL, ctx)).toEqual(WALLED);
    expect(spies.timeout).not.toHaveBeenCalled();
    expect(spies.ban).not.toHaveBeenCalled();
  });

  test("staff and ordinary messages pass", async () => {
    const u = await account({ ageHours: 1 });
    expect(await screenWall(u, PERMISSIONS.MUTE_MEMBERS, WALL, ctx)).toBeNull();
    expect(await screenWall(u, 0, "a normal message\nwith two lines", ctx)).toBeNull();
    expect(spies.lockdown).not.toHaveBeenCalled();
  });

  test("with automod off or the ban held it is refused, never banned or timed out", async () => {
    lockdown.automodEnabled = false;
    const u = await account({ ageHours: 1 });
    expect(await screenWall(u, 0, WALL, ctx)).toEqual(WALLED);
    expect(await screenWall(u, 0, WALL, ctx)).toEqual(WALLED);
    expect(spies.timeout).not.toHaveBeenCalled();
    expect(spies.ban).not.toHaveBeenCalled();
    lockdown.automodEnabled = true;
    const exempt = { ...(await account({ ageHours: 1 })), deviceBanExempt: true };
    await screenWall(exempt, 0, WALL, ctx);
    expect(await screenWall(exempt, 0, WALL, ctx)).toEqual(WALLED);
    expect(spies.ban).not.toHaveBeenCalled();
    expect(spies.timeout).toHaveBeenCalledTimes(2);
  });

  test("a slur refused earlier does not count as a first wall", async () => {
    const u = await account({ ageHours: 1 });
    spies.slur.mockImplementation(() => hit(false, "k-slur"));
    await screenText(u, 0, "a name", ctx);
    expect(await screenWall(u, 0, WALL, ctx)).toEqual(WALLED);
    expect(spies.ban).not.toHaveBeenCalled();
  });
});

describe("one ban per account", () => {
  test("messages screened together ban once, and the rest neither ban nor count", async () => {
    const u = await account({ ageHours: 500, watched: true });
    spies.omni.mockImplementation(async () => ({ sexual: 0.9, minors: 0, hate: 0 }));
    spies.watched.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 20));
      return verdict(0.99);
    });
    spies.ban.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 5));
      return { until: UNTIL, hwBanned: false, deviceKeys: [] };
    });
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => screenText(u, 0, `msg ${i}`, ctx)));
    expect(results.map((r) => r?.body.code)).toEqual(Array(8).fill("banned"));
    expect(spies.ban).toHaveBeenCalledTimes(1);
    expect(await events(u.id, "autoban")).toHaveLength(1);
    // Seven more people can still be banned this hour.
    for (let i = 0; i < BREAKER_MAX_AUTOBANS_PER_HOUR - 1; i++)
      expect((await screenText(await account({ ageHours: 500, watched: true }), 0, `other ${i}`, ctx))?.status).toBe(403);
    expect(spies.alert).not.toHaveBeenCalled();
  });

  test("a finished ban that still stands is not placed again", async () => {
    const u = await account();
    spies.slur.mockImplementation(() => hit(true));
    spies.ban.mockImplementation(async (_actor, id) => {
      await db.update(users).set({ chatBannedUntil: UNTIL, banReason: "Automatic: disguised slur from a new account" }).where(eq(users.id, id));
      return { until: UNTIL, hwBanned: false, deviceKeys: [] };
    });
    expect((await screenText(u, 0, "disguised", ctx))?.status).toBe(403);
    const again = await screenText(u, 0, "disguised again", ctx);
    expect(again).toMatchObject({ status: 403, body: { code: "banned", until: UNTIL } });
    expect(spies.ban).toHaveBeenCalledTimes(1);
  });

  test("a ban that failed is refused, and the next message may ban", async () => {
    const u = await account();
    spies.slur.mockImplementation(() => hit(true));
    spies.ban.mockImplementationOnce(async () => {
      throw new Error("db locked");
    });
    expect((await screenText(u, 0, "disguised", ctx))?.body.code).toBe("word_filter");
    expect((await screenText(u, 0, "disguised", ctx))?.status).toBe(403);
    expect(spies.ban).toHaveBeenCalledTimes(2);
  });

  test("the autoban records the device keys the ban placed", async () => {
    const u = await account();
    spies.slur.mockImplementation(() => hit(true));
    spies.ban.mockImplementation(async () => ({ until: UNTIL, hwBanned: true, deviceKeys: ["did:a", "hw:b"] }));
    await screenText(u, 0, "disguised", ctx);
    const [ev] = await events(u.id, "autoban");
    expect(JSON.parse(ev.detail!).bans).toEqual(["did:a", "hw:b"]);
  });
});

describe("watched accounts", () => {
  test("a clean message gets omni and never the model", async () => {
    const u = await account({ ageHours: 500, watched: true });
    expect(await screenText(u, 0, "hello", ctx)).toBeNull();
    expect(spies.omni).toHaveBeenCalledTimes(1);
    expect(spies.watched).not.toHaveBeenCalled();
    // Omni down is an allow too, with no model call.
    spies.omni.mockImplementation(async () => null);
    expect(await screenText(u, 0, "hello again", ctx)).toBeNull();
    expect(spies.watched).not.toHaveBeenCalled();
  });

  test("omni escalates from sexual 0.20 or minors 0.10", async () => {
    const u = await account({ ageHours: 500, watched: true });
    spies.omni.mockImplementation(async () => ({ sexual: 0.19, minors: 0.09, hate: 0 }));
    expect(await screenText(u, 0, "close", ctx)).toBeNull();
    expect(spies.watched).not.toHaveBeenCalled();
    for (const omni of [{ sexual: 0.2, minors: 0, hate: 0 }, { sexual: 0, minors: 0.1, hate: 0 }]) {
      spies.omni.mockImplementation(async () => omni);
      await screenText(u, 0, "over", ctx);
    }
    expect(spies.watched).toHaveBeenCalledTimes(2);
  });

  test("(a) a confident block that omni-moderation backs bans", async () => {
    const u = await account({ ageHours: 500, watched: true });
    spies.watched.mockImplementation(async () => verdict(0.92));
    spies.omni.mockImplementation(async () => ({ sexual: 0.7, minors: 0, hate: 0 }));
    const r = await screenText(u, 0, "explicit text", ctx);
    expect(r?.status).toBe(403);
    expect(r?.body).toMatchObject({ code: "banned", reason: LLM_BAN_REASON });
    expect(await detailOf(u.id, "autoban")).toMatchObject({ kind: "llm", excerpt: "explicit text", confidence: 0.92, bans: [] });
    expect(spies.timeout).not.toHaveBeenCalled();
    // Minors alone is enough of a second signal.
    const v = await account({ ageHours: 500, watched: true });
    spies.omni.mockImplementation(async () => ({ sexual: 0.1, minors: 0.3, hate: 0 }));
    expect((await screenText(v, 0, "explicit text 2", ctx))?.status).toBe(403);
    expect(spies.ban).toHaveBeenCalledTimes(2);
  });

  test("(b) a block omni does not back for a ban is a strike and a timeout", async () => {
    for (const [omni, conf] of [
      [{ sexual: 0.4, minors: 0.1, hate: 0 }, 0.99],
      [{ sexual: 0.9, minors: 0, hate: 0 }, 0.6],
    ] as const) {
      const u = await account({ ageHours: 500, watched: true });
      spies.watched.mockImplementation(async () => verdict(conf));
      spies.omni.mockImplementation(async () => omni);
      expect(await screenText(u, 0, "borderline", ctx)).toEqual(timedOut("15 minutes", TIMEOUT_REASON_WATCHED));
      expect(spies.timeout).toHaveBeenLastCalledWith(u.id, TIMEOUT_REASON_WATCHED, ctx.room, 15);
      expect(await detailOf(u.id)).toMatchObject({ kind: "llm", strike: true, timeout: 15, confidence: conf });
      expect(await events(u.id, "autoban")).toHaveLength(0);
    }
    expect(spies.ban).not.toHaveBeenCalled();
  });

  test("(c) no answer from the model: omni alone strikes, refuses or allows, and it is flagged once a minute", async () => {
    spies.watched.mockImplementation(async () => "unavailable");
    const u = await account({ ageHours: 500, watched: true });
    spies.omni.mockImplementation(async () => ({ sexual: 0.85, minors: 0, hate: 0 }));
    expect(await screenText(u, 0, "very explicit", ctx)).toEqual(timedOut("15 minutes", TIMEOUT_REASON_WATCHED));
    expect(await detailOf(u.id)).toMatchObject({ kind: "omni", strike: true, timeout: 15 });
    const v = await account({ ageHours: 500, watched: true });
    spies.omni.mockImplementation(async () => ({ sexual: 0.6, minors: 0, hate: 0 }));
    expect(await screenText(v, 0, "explicit", ctx)).toEqual(SCREENED);
    expect(await detailOf(v.id)).not.toHaveProperty("strike");
    spies.omni.mockImplementation(async () => ({ sexual: 0.59, minors: 0.29, hate: 0 }));
    expect(await screenText(v, 0, "borderline", ctx)).toBeNull();
    expect(spies.timeout).toHaveBeenCalledTimes(1);
    expect(spies.ban).not.toHaveBeenCalled();
    expect(await events(v.id, "text_flag")).toHaveLength(1);
  });

  test("(d) no block, or one under 0.5, lets it through and is kept for tuning", async () => {
    spies.omni.mockImplementation(async () => ({ sexual: 0.9, minors: 0, hate: 0 }));
    for (const v of [{ block: false, kind: null, confidence: 0, reason: "" }, verdict(0.49)]) {
      const u = await account({ ageHours: 500, watched: true });
      spies.watched.mockImplementation(async () => v);
      expect(await screenText(u, 0, "fine", ctx)).toBeNull();
      expect(await detailOf(u.id, "text_flag")).toMatchObject({ kind: "omni" });
      expect(await events(u.id, "text_block")).toHaveLength(0);
    }
    expect(spies.timeout).not.toHaveBeenCalled();
  });

  test("in log mode nothing is refused, and the would-be ban is recorded unenforced", async () => {
    const u = await account({ ageHours: 500, watched: true });
    lockdown.riskMode = "log";
    spies.watched.mockImplementation(async () => verdict(0.95));
    spies.omni.mockImplementation(async () => ({ sexual: 0.9, minors: 0, hate: 0 }));
    expect(await screenText(u, 0, "explicit text", ctx)).toBeNull();
    await settleScreening();
    expect(spies.ban).not.toHaveBeenCalled();
    const [ev] = await events(u.id, "autoban");
    expect(ev.enforced).toBe(false);
    // Without omni's agreement it is a would-be strike, there too.
    const v = await account({ ageHours: 500, watched: true });
    spies.omni.mockImplementation(async () => ({ sexual: 0.4, minors: 0, hate: 0 }));
    expect(await screenText(v, 0, "explicit text", ctx)).toBeNull();
    await settleScreening();
    expect(await events(v.id, "autoban")).toHaveLength(0);
    expect((await events(v.id, "text_block"))[0].enforced).toBe(false);
    expect(await detailOf(v.id)).toMatchObject({ strike: true, wouldTimeout: 15 });
    expect(spies.timeout).not.toHaveBeenCalled();
  });

  test("a held model ban is a strike instead", async () => {
    spies.omni.mockImplementation(async () => ({ sexual: 0.9, minors: 0, hate: 0 }));
    spies.watched.mockImplementation(async () => verdict(0.99));
    for (let i = 0; i < BREAKER_MAX_AUTOBANS_PER_HOUR; i++)
      expect((await screenText(await account({ ageHours: 500, watched: true }), 0, `explicit ${i}`, ctx))?.status).toBe(403);
    const held = await account({ ageHours: 500, watched: true });
    expect(await screenText(held, 0, "explicit", ctx)).toEqual(timedOut("15 minutes", TIMEOUT_REASON_WATCHED));
    expect((await detailOf(held.id)).reason).toContain("not banned: bans paused");
    expect(spies.ban).toHaveBeenCalledTimes(BREAKER_MAX_AUTOBANS_PER_HOUR);
    expect(spies.alert).toHaveBeenCalledTimes(1);
  });

  test("with automod off a block is refused and struck, but nobody is banned or timed out", async () => {
    lockdown.automodEnabled = false;
    spies.omni.mockImplementation(async () => ({ sexual: 0.9, minors: 0, hate: 0 }));
    spies.watched.mockImplementation(async () => verdict(0.99));
    const u = await account({ ageHours: 500, watched: true });
    expect(await screenText(u, 0, "explicit", ctx)).toEqual(SCREENED);
    expect(await detailOf(u.id)).toMatchObject({ strike: true, timeout: null });
    expect(spies.ban).not.toHaveBeenCalled();
    expect(spies.timeout).not.toHaveBeenCalled();
  });

  test("an exempt account is not treated as watched", async () => {
    const u = await account({ ageHours: 500, watched: true });
    spies.omni.mockImplementation(async () => ({ sexual: 0.9, minors: 0, hate: 0 }));
    spies.watched.mockImplementation(async () => verdict(0.99));
    expect(await screenText({ ...u, deviceBanExempt: true }, 0, "explicit text", ctx)).toBeNull();
    expect(spies.omni).not.toHaveBeenCalled();
  });
});

describe("probation accounts", () => {
  test("omni escalates from sexual 0.20, minors 0.10 or hate 0.40", async () => {
    const u = await account();
    spies.omni.mockImplementation(async () => ({ sexual: 0.19, minors: 0.09, hate: 0.39 }));
    expect(await screenText(u, 0, "hello", ctx)).toBeNull();
    expect(spies.watched).not.toHaveBeenCalled();
    for (const omni of [
      { sexual: 0.2, minors: 0, hate: 0 },
      { sexual: 0, minors: 0.1, hate: 0 },
      { sexual: 0, minors: 0, hate: 0.4 },
    ]) {
      spies.omni.mockImplementation(async () => omni);
      await screenText(u, 0, "over", ctx);
    }
    expect(spies.watched).toHaveBeenCalledTimes(3);
  });

  test("(a) a first block is never a ban, however confident: a strike, a timeout and no watch", async () => {
    const u = await account();
    spies.omni.mockImplementation(async () => ({ sexual: 0.9, minors: 0.9, hate: 0 }));
    spies.watched.mockImplementation(async () => verdict(0.99));
    expect(await screenText(u, 0, "explicit text", ctx)).toEqual(timedOut("15 minutes"));
    expect(spies.ban).not.toHaveBeenCalled();
    expect(spies.timeout).toHaveBeenCalledWith(u.id, TIMEOUT_REASON_NEW, ctx.room, 15);
    expect(await watchedUntilOf(u.id)).toBeNull();
    // Struck once already, the next confident block that omni backs bans.
    const r = await screenText(u, 0, "explicit again", ctx);
    expect(r?.body).toMatchObject({ code: "banned", reason: LLM_BAN_REASON_NEW });
    expect(spies.ban).toHaveBeenCalledTimes(1);
    // One omni does not back is the next step of the ladder instead.
    const v = await account();
    spies.omni.mockImplementation(async () => ({ sexual: 0.4, minors: 0, hate: 0 }));
    await screenText(v, 0, "borderline", ctx);
    expect(await screenText(v, 0, "borderline again", ctx)).toEqual(timedOut("2 hours"));
    expect(spies.ban).toHaveBeenCalledTimes(1);
  });

  test("(b) a block at 0.5 is a strike", async () => {
    const u = await account();
    spies.omni.mockImplementation(async () => ({ sexual: 0.56, minors: 0.2, hate: 0 }));
    spies.watched.mockImplementation(async () => verdict(0.5));
    expect(await screenText(u, 0, "explicit text", ctx)).toEqual(timedOut("15 minutes"));
    expect(await detailOf(u.id)).toMatchObject({ kind: "llm", strike: true, timeout: 15 });
    expect(JSON.parse((await events(u.id, "text_block"))[0].signals)).toEqual(["probation_sexual"]);
  });

  test("(c) no answer from the model: very high omni strikes, mid omni refuses, lower allows", async () => {
    spies.watched.mockImplementation(async () => "unavailable");
    const u = await account();
    spies.omni.mockImplementation(async () => ({ sexual: 0.2, minors: 0.5, hate: 0 }));
    expect(await screenText(u, 0, "very explicit", ctx)).toEqual(timedOut("15 minutes"));
    const v = await account();
    spies.omni.mockImplementation(async () => ({ sexual: 0.7, minors: 0, hate: 0 }));
    expect(await screenText(v, 0, "explicit", ctx)).toEqual(SCREENED);
    spies.omni.mockImplementation(async () => ({ sexual: 0.5, minors: 0, hate: 0 }));
    expect(await screenText(v, 0, "borderline", ctx)).toBeNull();
    expect(spies.timeout).toHaveBeenCalledTimes(1);
  });

  test("(d) no block, or one under 0.5, lets it through", async () => {
    const u = await account();
    spies.omni.mockImplementation(async () => ({ sexual: 0.8, minors: 0, hate: 0 }));
    expect(await screenText(u, 0, "fine", ctx)).toBeNull();
    spies.watched.mockImplementation(async () => verdict(0.49));
    expect(await screenText(u, 0, "fine too", ctx)).toBeNull();
    expect(await events(u.id, "text_block")).toHaveLength(0);
    expect(await events(u.id, "text_flag")).toHaveLength(2);
  });

  test("is screened by omni for all 72 hours, not only the first ones", async () => {
    const u = await account({ ageHours: 30 });
    spies.omni.mockImplementation(async () => ({ sexual: 0.9, minors: 0, hate: 0 }));
    spies.watched.mockImplementation(async () => verdict(0.9));
    expect(await screenText(u, 0, "explicit text", ctx)).toEqual(timedOut("15 minutes"));
    expect(await screenText(await account({ ageHours: 72 }), 0, "explicit text", ctx)).toBeNull();
    expect(spies.omni).toHaveBeenCalledTimes(1);
  });

  test("sexual slang reaches the model whatever omni scored, and a block is a strike", async () => {
    const u = await account();
    spies.omni.mockImplementation(async () => ({ sexual: 0.003, minors: 0, hate: 0 }));
    spies.watched.mockImplementation(async () => verdict(0.98));
    expect(await screenText(u, 0, "my dih is bigger than urs", ctx)).toEqual(timedOut("15 minutes"));
    spies.watched.mockClear();
    for (const t of ["ur mom got that fat ahh id hit", "suck my dick lol", "this game is ass", "shut up ur so mid"])
      await screenText(await account(), 0, t, ctx);
    expect(spies.watched.mock.calls.map((c) => c[0])).toEqual(["ur mom got that fat ahh id hit", "suck my dick lol"]);
  });

  test("a pinged account's name is not judged as the sender's words", async () => {
    const u = await account();
    const admin = await account({ ageHours: 500 });
    spies.omni.mockImplementation(async () => ({ sexual: 0.9, minors: 0, hate: 0 }));
    await screenText(u, 0, `@${admin.username.toUpperCase()} can u help, @nobody_${tag} said so`, ctx);
    const judged = `@user can u help, @nobody_${tag} said so`;
    expect(spies.omni.mock.calls[0][0]).toBe(judged);
    expect(spies.watched.mock.calls[0][0]).toBe(judged);
    // The record keeps what was typed.
    expect((await detailOf(u.id, "text_flag")).excerpt).toContain(admin.username.toUpperCase());
    // Glued to a word, the name may be the end of that word.
    await screenText(u, 0, `d@${admin.username}`, ctx);
    expect(spies.omni.mock.calls[1][0]).toBe(`d@${admin.username}`);
  });

  test("calm omni scores never reach the model, and omni being down lets the message through", async () => {
    const u = await account();
    spies.omni.mockImplementation(async () => ({ sexual: 0.19, minors: 0.09, hate: 0.39 }));
    expect(await screenText(u, 0, "hello", ctx)).toBeNull();
    spies.omni.mockImplementation(async () => null);
    expect(await screenText(u, 0, "hello", ctx)).toBeNull();
    expect(spies.watched).not.toHaveBeenCalled();
  });

  test("log mode records the would-be strike and changes nothing", async () => {
    lockdown.riskMode = "log";
    const u = await account();
    spies.omni.mockImplementation(async () => ({ sexual: 0.9, minors: 0, hate: 0 }));
    spies.watched.mockImplementation(async () => verdict(0.8));
    // Settled in between: log-mode checks run behind the reply.
    expect(await screenText(u, 0, "explicit", ctx)).toBeNull();
    await settleScreening();
    expect(await screenText(u, 0, "explicit again", ctx)).toBeNull();
    await settleScreening();
    expect(spies.timeout).not.toHaveBeenCalled();
    const rows = await events(u.id, "text_block");
    expect(rows.map((r) => r.enforced)).toEqual([false, false]);
    expect(rows.map((r) => JSON.parse(r.detail!).wouldTimeout).sort((a, b) => a - b)).toEqual([15, 120]);
    // Log mode's strikes are not counted once it enforces.
    lockdown.riskMode = "enforce";
    expect(await screenText(u, 0, "explicit once more", ctx)).toEqual(timedOut("15 minutes"));
  });

  test("a watched account that is also new still has its links refused", async () => {
    const u = await account({ watched: true });
    spies.links.mockImplementation(async () => ["example.com"]);
    expect((await screenText(u, 0, "see example.com", ctx))?.body.code).toBe("probation_links");
    expect(spies.watched).not.toHaveBeenCalled();
  });

  test("a closed network refuses new and watched accounts, in enforce mode only", async () => {
    spies.ipBan.mockImplementation(async () => UNTIL);
    const closed = { status: 403, body: { error: intelligence.IP_BAN_MESSAGE, code: "network_closed" } };
    expect(await screenText(await account(), 0, "hello", ctx)).toEqual(closed);
    expect(await screenText(await account({ ageHours: 500, watched: true }), 0, "hello", ctx)).toEqual(closed);
    expect(spies.omni).not.toHaveBeenCalled();
    // An older account on the same network is someone else.
    expect(await screenText(await account({ ageHours: 500 }), 0, "hello", ctx)).toBeNull();
    lockdown.riskMode = "log";
    expect(await screenText(await account(), 0, "hello", ctx)).toBeNull();
  });

  test("a closed-network refusal leaves one row a minute for the dossier", async () => {
    spies.ipBan.mockImplementation(async () => UNTIL);
    const u = await account();
    await screenText(u, 0, "hello", ctx);
    await screenText(u, 0, "hello again", ctx);
    const rows = await events(u.id, "text_block");
    expect(rows.length).toBe(1);
    expect(JSON.parse(rows[0].signals)).toEqual(["ip_banned"]);
    expect(JSON.parse(rows[0].detail!)).toMatchObject({ kind: "network", excerpt: "hello" });
  });

  test("links are refused", async () => {
    const u = await account();
    spies.links.mockImplementation(async () => ["example.com"]);
    expect(await screenText(u, 0, "see example.com", ctx)).toEqual({
      status: 403,
      body: { error: "New accounts can't post links yet.", code: "probation_links" },
    });
  });

  test("the slur guard still bans a disguised slur at 30h, and a second plain n-word", async () => {
    spies.slur.mockImplementation(() => hit(true));
    const r = await screenText(await account({ ageHours: 30 }), 0, "disguised", ctx);
    expect(r?.body).toMatchObject({ code: "banned", reason: "Automatic: disguised slur from a new account" });
    spies.slur.mockImplementation(() => hit(false));
    const u = await account({ ageHours: 30 });
    expect((await screenText(u, 0, "plain", ctx))?.body.code).toBe("word_filter");
    expect((await screenText(u, 0, "plain again", ctx))?.status).toBe(403);
  });
});

describe("hate speech", () => {
  test("a new account's is a strike with its own reason, and the second one omni backs bans", async () => {
    const u = await account();
    spies.omni.mockImplementation(async () => ({ sexual: 0, minors: 0, hate: 0.9 }));
    spies.watched.mockImplementation(async () => verdict(0.95, "hate_speech"));
    const reason = "Hate speech from a new account";
    expect(await screenText(u, 0, "hateful", ctx)).toEqual(timedOut("15 minutes", reason, "hate speech"));
    expect(spies.timeout).toHaveBeenCalledWith(u.id, reason, ctx.room, 15);
    expect(JSON.parse((await events(u.id, "text_block"))[0].signals)).toEqual(["probation_hate"]);
    expect((await screenText(u, 0, "hateful again", ctx))?.body).toMatchObject({
      code: "banned",
      reason: "Automatic: repeated hate speech from a new account",
    });
  });

  test("a watched account's bans only when omni backs it on hate, not on something else", async () => {
    const u = await account({ ageHours: 500, watched: true });
    spies.watched.mockImplementation(async () => verdict(0.95, "hate_speech"));
    spies.omni.mockImplementation(async () => ({ sexual: 0.9, minors: 0, hate: 0.35 }));
    expect(await screenText(u, 0, "hateful", ctx)).toEqual(
      timedOut("15 minutes", "Hate speech from a watched account", "hate speech"),
    );
    expect(spies.ban).not.toHaveBeenCalled();
    spies.omni.mockImplementation(async () => ({ sexual: 0, minors: 0, hate: 0.8 }));
    expect((await screenText(u, 0, "hateful again", ctx))?.body).toMatchObject({
      code: "banned",
      reason: "Automatic: hate speech from an account linked to a banned one",
    });
  });

  test("slogans and Nazi references reach the model whatever omni scored, and a block is a strike", async () => {
    spies.omni.mockImplementation(async () => ({ sexual: 0, minors: 0, hate: 0.001 }));
    spies.watched.mockImplementation(async () => verdict(0.99, "hate_speech"));
    expect(await screenText(await account(), 0, "heil hitler", ctx)).toEqual(
      timedOut("15 minutes", "Hate speech from a new account", "hate speech"),
    );
    spies.watched.mockClear();
    for (const t of ["RACISM WILL NEVER DIE", "WHITE POWER 1488", "h1tler", "sieg 卐", "14 words", "white supremacy", "i hate mondays", "the heiligenschein"])
      await screenText(await account(), 0, t, ctx);
    expect(spies.watched.mock.calls.map((c) => c[0])).toEqual([
      "RACISM WILL NEVER DIE",
      "WHITE POWER 1488",
      "h1tler",
      "sieg 卐",
      "14 words",
      "white supremacy",
    ]);
  });

  test("with no answer from the model, omni's hate alone strikes or refuses", async () => {
    spies.watched.mockImplementation(async () => "unavailable");
    spies.omni.mockImplementation(async () => ({ sexual: 0, minors: 0, hate: 0.95 }));
    expect(await screenText(await account(), 0, "hateful", ctx)).toEqual(
      timedOut("15 minutes", "Hate speech from a new account", "hate speech"),
    );
    spies.omni.mockImplementation(async () => ({ sexual: 0, minors: 0, hate: 0.75 }));
    expect(await screenText(await account(), 0, "hateful", ctx)).toEqual(SCREENED);
    spies.omni.mockImplementation(async () => ({ sexual: 0, minors: 0, hate: 0.6 }));
    expect(await screenText(await account(), 0, "heated", ctx)).toBeNull();
  });
});

describe("the strike ladder", () => {
  test("15 minutes, 2 hours, 24 hours, then 7 days, counted over 24 hours", async () => {
    const u = await account();
    // Under the ban's confidence, or the second strike would ban.
    spies.omni.mockImplementation(async () => ({ sexual: 0.9, minors: 0, hate: 0 }));
    spies.watched.mockImplementation(async () => verdict(0.8));
    for (const [minutes, label] of [
      [15, "15 minutes"],
      [120, "2 hours"],
      [24 * 60, "1 day"],
      [7 * 24 * 60, "7 days"],
      [7 * 24 * 60, "7 days"],
    ] as const) {
      expect(await screenText(u, 0, `explicit ${minutes}`, ctx)).toEqual(timedOut(label));
      expect(spies.timeout).toHaveBeenLastCalledWith(u.id, TIMEOUT_REASON_NEW, ctx.room, minutes);
    }
    // A day later the old strikes have aged out and the ladder starts again.
    setSystemTime(new Date(Date.now() + 24 * 3_600_000 + 60_000));
    expect(await screenText(u, 0, "explicit later", ctx)).toEqual(timedOut("15 minutes"));
    expect(await screenText(u, 0, "explicit later again", ctx)).toEqual(timedOut("2 hours"));
  });

  test("a refusal without a strike does not count", async () => {
    const u = await account();
    spies.watched.mockImplementation(async () => "unavailable");
    spies.omni.mockImplementation(async () => ({ sexual: 0.7, minors: 0, hate: 0 }));
    expect(await screenText(u, 0, "explicit", ctx)).toEqual(SCREENED);
    spies.omni.mockImplementation(async () => ({ sexual: 0.9, minors: 0, hate: 0 }));
    expect(await screenText(u, 0, "very explicit", ctx)).toEqual(timedOut("15 minutes"));
  });
});
