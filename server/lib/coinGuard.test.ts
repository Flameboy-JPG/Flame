import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { randomBytes } from "crypto";
import { and, eq, inArray, like } from "drizzle-orm";
import { db } from "../data/db";
import { channels, coinLedger, messages, riskEvents, users } from "../data/schema";
import {
  FAN_IN_SENDERS,
  MOVE_MIN_AGE_DAYS,
  NEW_ACCOUNT_MAX_BET,
  YOUNG_ACCOUNT_DAYS,
  YOUNG_DAILY_GIFT,
  coinMoveRefused,
  isCoinLink,
  movedOut,
  newAccountBetRefused,
  refusalFor,
  type MoveFacts,
} from "./coinGuard";
import { getRiskMode, setRiskMode } from "./intelligence";
import { TRUST_UNVERIFIED, invalidateTrust } from "./trust";
import * as userDevices from "./userDevices";

const fine: MoveFacts = {
  move: "gift_coins",
  amount: 100,
  banned: false,
  vouched: false,
  watched: false,
  linked: false,
  ageDays: YOUNG_ACCOUNT_DAYS + 1,
  trusted: true,
  movable: 0,
  giftedToday: 0,
  otherYoungSenders: 0,
};

describe("refusalFor", () => {
  test("an old account with nothing against it goes through", () => {
    expect(refusalFor(fine)).toBeNull();
  });

  test("a new alt reads as linked, not merely as new", () => {
    expect(refusalFor({ ...fine, linked: true, ageDays: 0 })).toBe("linked");
  });

  test("the age line is exact", () => {
    expect(refusalFor({ ...fine, ageDays: MOVE_MIN_AGE_DAYS - 0.01 })).toBe("too_new");
    expect(refusalFor({ ...fine, ageDays: MOVE_MIN_AGE_DAYS })).toBeNull();
  });

  test("stakes take the age, link and watch checks", () => {
    expect(refusalFor({ ...fine, move: "versus", ageDays: 1 })).toBe("too_new");
    expect(refusalFor({ ...fine, move: "stake", linked: true })).toBe("linked");
    expect(refusalFor({ ...fine, move: "versus", watched: true })).toBe("watched");
  });

  test("a young account has a daily limit, an old one doesn't", () => {
    const young = { ...fine, ageDays: YOUNG_ACCOUNT_DAYS - 1 };
    expect(refusalFor({ ...young, amount: YOUNG_DAILY_GIFT })).toBeNull();
    expect(refusalFor({ ...young, amount: YOUNG_DAILY_GIFT + 1 })).toBe("daily_limit");
    expect(refusalFor({ ...young, amount: 1, giftedToday: YOUNG_DAILY_GIFT })).toBe("daily_limit");
    expect(refusalFor({ ...fine, amount: YOUNG_DAILY_GIFT * 10 })).toBeNull();
  });

  test("fan-in stops young senders once enough others have reached the recipient", () => {
    const young = { ...fine, ageDays: YOUNG_ACCOUNT_DAYS - 1 };
    expect(refusalFor({ ...young, otherYoungSenders: FAN_IN_SENDERS - 1 })).toBeNull();
    expect(refusalFor({ ...young, otherYoungSenders: FAN_IN_SENDERS })).toBe("fan_in");
    expect(refusalFor({ ...fine, otherYoungSenders: FAN_IN_SENDERS })).toBeNull();
  });

  test("below trust an account moves what it chatted for, however old it is", () => {
    const untrusted = { ...fine, trusted: false, movable: 150 };
    expect(refusalFor({ ...untrusted, amount: 150 })).toBeNull();
    expect(refusalFor({ ...untrusted, amount: 151 })).toBe("unearned");
    expect(refusalFor({ ...untrusted, amount: 151, move: "stake" })).toBe("unearned");
    expect(refusalFor({ ...fine, trusted: false, amount: 1, ageDays: 400 })).toBe("unearned");
  });

  test("a brand new account still reads as new, not as short of messages", () => {
    expect(refusalFor({ ...fine, trusted: false, ageDays: 1 })).toBe("too_new");
  });

  test("vouched-for accounts skip everything but a ban and a link", () => {
    expect(refusalFor({ ...fine, vouched: true, trusted: false, watched: true, ageDays: 0 })).toBeNull();
    expect(refusalFor({ ...fine, vouched: true, banned: true })).toBe("banned");
    expect(refusalFor({ ...fine, vouched: true, linked: true })).toBe("linked");
  });
});

describe("movedOut", () => {
  test("counts gifts of both kinds, less a refunded one", () => {
    expect(movedOut([
      { delta: -100, reason: "gift_coins:someone" },
      { delta: -40, reason: "gift:tag_x" },
      { delta: 40, reason: "refund:gift:tag_x" },
    ])).toBe(100);
  });

  test("coins that came in or stayed in the house don't count", () => {
    expect(movedOut([
      { delta: 500, reason: "gift_coins_from:someone" },
      { delta: -50, reason: "buy:tag_x" },
      { delta: -50, reason: "casino:bet:mines" },
      { delta: 900, reason: "casino:pay:mines" },
      { delta: 25, reason: "play:daily" },
      { delta: 500, reason: "play:prize:minesweeper:hard" },
    ])).toBe(0);
  });

  test("stakes count as a net loss, a bet still riding included", () => {
    expect(movedOut([{ delta: -100, reason: "casino:bet:duel" }])).toBe(100);
    expect(movedOut([
      { delta: -100, reason: "play:bet:rentday" },
      { delta: 60, reason: "play:pay:rentday" },
      { delta: -10, reason: "casino:bet:c4" },
      { delta: 10, reason: "casino:refund:c4" },
    ])).toBe(40);
  });

  test("winning at stakes makes no room", () => {
    expect(movedOut([
      { delta: -100, reason: "casino:bet:duel" },
      { delta: 190, reason: "casino:pay:duel" },
      { delta: -30, reason: "gift_coins:someone" },
    ])).toBe(30);
  });
});

describe("isCoinLink", () => {
  test("a busy browser counts even though it is only a medium link elsewhere", () => {
    expect(isCoinLink({ strength: "medium", kinds: ["did"] })).toBe(true);
    expect(isCoinLink({ strength: "medium", kinds: ["net"] })).toBe(true);
    expect(isCoinLink({ strength: "definitive", kinds: ["did"] })).toBe(true);
  });

  test("a shared provider alone does not", () => {
    expect(isCoinLink({ strength: "medium", kinds: ["hw_asn"] })).toBe(false);
  });

  test("the browser check's possible matches do not, a strong profile match does", () => {
    // A class on the same managed laptops shares a fingerprint, and often a profile.
    expect(isCoinLink({ strength: "medium", kinds: ["tm"] })).toBe(false);
    expect(isCoinLink({ strength: "medium", kinds: ["ext", "tm"] })).toBe(false);
    expect(isCoinLink({ strength: "strong", kinds: ["ext"] })).toBe(true);
    expect(isCoinLink({ strength: "medium", kinds: ["tm", "net"] })).toBe(true);
  });
});

describe("the live gate", () => {
  const tag = randomBytes(6).toString("hex");
  const person = (name: string) => ({ id: `coin-${name}-${tag}`, username: `coin_${name}_${tag}` });
  const main = person("main");
  const alt = person("alt");
  const stranger = person("stranger");
  const old = person("old");
  const hub = person("hub");
  const idle = person("idle");
  const fresh = Array.from({ length: FAN_IN_SENDERS }, (_, i) => person(`fresh${i}`));
  const everyone = [main, alt, stranger, old, hub, idle, ...fresh];
  const room = `coin-test-${tag}`;
  const say = async (p: { id: string; username: string }, n: number) => {
    await db.insert(messages).values(
      Array.from({ length: n }, () => ({
        fromUserId: p.id,
        username: p.username,
        avatarUrl: "",
        content: "x",
        badges: "[]",
        sentAt: new Date().toISOString(),
        room,
      })),
    );
    invalidateTrust(p.id);
  };
  const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
  const watched = async (id: string) =>
    (await db.select({ until: users.watchedUntil }).from(users).where(eq(users.id, id)))[0]?.until ?? null;
  let mode: Awaited<ReturnType<typeof getRiskMode>>;

  beforeAll(async () => {
    mode = await getRiskMode();
    await setRiskMode("enforce", "test");
    const row = (p: { id: string; username: string }, age: number) => ({
      id: p.id,
      username: p.username,
      passwordHash: "x",
      display: p.username,
      pfp: "",
      badges: "[]",
      createdAt: daysAgo(age),
      updatedAt: daysAgo(age),
    });
    await db.insert(users).values([
      row(main, 60),
      row(alt, 0),
      row(stranger, 60),
      row(old, 20),
      row(hub, 60),
      row(idle, 400),
      ...fresh.map((p) => row(p, 1)),
    ]);
    await db.insert(channels).values({ name: room, createdBy: main.id, createdAt: daysAgo(0) });
  });

  afterAll(async () => {
    await setRiskMode(mode, "test");
    const ids = everyone.map((p) => p.id);
    await db.delete(messages).where(eq(messages.room, room));
    await db.delete(channels).where(eq(channels.name, room));
    await db.delete(riskEvents).where(inArray(riskEvents.userId, ids));
    await db.delete(coinLedger).where(inArray(coinLedger.userId, ids));
    await db.delete(users).where(inArray(users.id, ids));
  });

  test("an alt on a busy browser is refused, logged, and both accounts are watched", async () => {
    const spy = spyOn(userDevices, "findStrongAltLinks").mockImplementation(async (id) =>
      id === alt.id ? [{ id: main.id, strength: "medium", why: [], kinds: ["did"] }] : [],
    );
    try {
      expect(await coinMoveRefused(alt.id, [main.id], "gift_coins", 150)).toContain("linked to yours");
    } finally {
      spy.mockRestore();
    }
    const [event] = await db.select().from(riskEvents).where(and(eq(riskEvents.userId, alt.id), eq(riskEvents.event, "coin_block")));
    expect(event.action).toBe("block");
    expect(event.enforced).toBe(true);
    expect(JSON.parse(event.signals)).toEqual(["coin_linked", "coin_linked_did"]);
    expect(JSON.parse(event.detail!)).toEqual({ code: "linked", move: "gift_coins", amount: 150, toIds: [main.id] });
    expect(await watched(alt.id)).not.toBeNull();
    expect(await watched(main.id)).not.toBeNull();
  });

  test("a shared home network refuses without watching anyone", async () => {
    const spy = spyOn(userDevices, "findStrongAltLinks").mockImplementation(async () => [
      { id: stranger.id, strength: "medium", why: [], kinds: ["net"] },
    ]);
    try {
      expect(await coinMoveRefused(old.id, [stranger.id], "gift_coins", 10)).toContain("linked to yours");
    } finally {
      spy.mockRestore();
    }
    expect(await watched(old.id)).toBeNull();
    expect(await watched(stranger.id)).toBeNull();
  });

  test("new accounts all aiming at one recipient get that recipient watched, with no ledger rows at all", async () => {
    for (const p of fresh.slice(0, -1)) expect(await coinMoveRefused(p.id, [hub.id], "gift_coins", 50)).toContain("first 7 days");
    expect(await watched(hub.id)).toBeNull();
    expect(await coinMoveRefused(fresh[fresh.length - 1].id, [hub.id], "gift_coins", 50)).toContain("first 7 days");
    expect(await watched(hub.id)).not.toBeNull();
  });

  test("the daily limit counts coins and items already gifted today", async () => {
    await say(old, TRUST_UNVERIFIED.messages);
    await db.insert(coinLedger).values({
      id: `coin-test-${tag}`,
      userId: old.id,
      delta: -YOUNG_DAILY_GIFT,
      reason: `gift:item_${tag}`,
      createdAt: new Date().toISOString(),
    });
    expect(await coinMoveRefused(old.id, [stranger.id], "gift_coins", 1)).toContain("a day");
    const rows = await db.select().from(coinLedger).where(like(coinLedger.id, `coin-test-${tag}`));
    expect(rows).toHaveLength(1);
  });

  test("an idle old account can't move a coin, and every channel message lets one more go", async () => {
    await db.insert(coinLedger).values({
      id: `coin-idle-in-${tag}`,
      userId: idle.id,
      delta: 500,
      reason: "gift_coins_from:someone",
      createdAt: new Date().toISOString(),
    });
    expect(await coinMoveRefused(idle.id, [stranger.id], "gift_coins", 1)).toContain("can't gift coins yet");
    expect(await coinMoveRefused(idle.id, [], "versus", 1)).toContain("can't stake coins yet");

    await say(idle, 3);
    expect(await coinMoveRefused(idle.id, [stranger.id], "gift_coins", 4)).toContain("up to 3 coins");
    expect(await coinMoveRefused(idle.id, [stranger.id], "gift_coins", 3)).toBeNull();

    await db.insert(coinLedger).values({
      id: `coin-idle-out-${tag}`,
      userId: idle.id,
      delta: -2,
      reason: `gift_coins:${stranger.username}`,
      createdAt: new Date().toISOString(),
    });
    expect(await coinMoveRefused(idle.id, [stranger.id], "gift_coins", 2)).toContain("up to 1 coin right");
    const [event] = await db.select({ signals: riskEvents.signals }).from(riskEvents).where(eq(riskEvents.userId, idle.id)).limit(1);
    expect(JSON.parse(event.signals)).toEqual(["coin_unearned"]);
  });

  test("a trust grant moves coins freely, but not to an account on its own browser", async () => {
    await db.update(users).set({ trustOverride: "granted" }).where(eq(users.id, hub.id));
    expect(await coinMoveRefused(hub.id, [stranger.id], "gift_coins", 5_000)).toBeNull();
    const spy = spyOn(userDevices, "findStrongAltLinks").mockImplementation(async () => [
      { id: stranger.id, strength: "definitive", why: [], kinds: ["did"] },
    ]);
    const watchedBefore = await watched(stranger.id);
    try {
      expect(await coinMoveRefused(hub.id, [stranger.id], "gift_coins", 5)).toContain("linked to yours");
    } finally {
      spy.mockRestore();
    }
    expect(await watched(stranger.id)).toBe(watchedBefore);
  });

  test("a new account's bets are capped, an old account's aren't", async () => {
    expect(await newAccountBetRefused(alt.id, NEW_ACCOUNT_MAX_BET)).toBeNull();
    expect(await newAccountBetRefused(alt.id, NEW_ACCOUNT_MAX_BET + 1)).toContain("first 7 days");
    expect(await newAccountBetRefused(stranger.id, NEW_ACCOUNT_MAX_BET + 1)).toBeNull();
  });

  test("log mode writes the event and lets the move through", async () => {
    await setRiskMode("log", "test");
    try {
      expect(await coinMoveRefused(fresh[0].id, [], "versus", 50)).toBeNull();
      expect(await newAccountBetRefused(alt.id, 500)).toBeNull();
    } finally {
      await setRiskMode("enforce", "test");
    }
    const rows = await db.select({ enforced: riskEvents.enforced, detail: riskEvents.detail }).from(riskEvents).where(eq(riskEvents.userId, fresh[0].id));
    expect(rows.some((r) => !r.enforced && JSON.parse(r.detail!).move === "versus")).toBe(true);
  });
});
