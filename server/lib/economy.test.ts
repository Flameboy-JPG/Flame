import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import * as schema from "../data/schema";
import {
  DAILY_EARN_CAP,
  MESSAGE_MILESTONES,
  debitWrite,
  earnWrite,
  ledgerItemId,
  ledgerLabel,
  ledgerWrite,
  milestonesReached,
} from "./economy";

function harness(coins: number) {
  const sqlite = new Database(":memory:");
  sqlite.run("CREATE TABLE users (id TEXT PRIMARY KEY, coins INTEGER NOT NULL DEFAULT 0)");
  sqlite.run(`
    CREATE TABLE coin_ledger (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      delta INTEGER NOT NULL,
      reason TEXT NOT NULL,
      ref_id TEXT,
      created_at TEXT NOT NULL
    )
  `);
  sqlite.run("INSERT INTO users (id, coins) VALUES ('u', ?)", [coins]);
  const balance = () =>
    sqlite.query<{ coins: number }, []>("SELECT coins FROM users WHERE id = 'u'").get()!.coins;
  const ledger = () =>
    sqlite.query<{ delta: number; reason: string; ref_id: string | null }, []>(
      "SELECT delta, reason, ref_id FROM coin_ledger",
    ).all();
  return { db: drizzle(sqlite, { schema }), balance, ledger };
}

describe("debitWrite", () => {
  test("a second debit can't spend what the first already took", () => {
    const h = harness(100);
    expect(debitWrite(h.db, "u", 60, "casino:bet:dice", "g1")).toBe(true);
    expect(debitWrite(h.db, "u", 60, "casino:bet:dice", "g2")).toBe(false);
    expect(h.balance()).toBe(40);
    expect(h.ledger()).toEqual([{ delta: -60, reason: "casino:bet:dice", ref_id: "g1" }]);
  });
  test("spending the exact balance is allowed", () => {
    const h = harness(60);
    expect(debitWrite(h.db, "u", 60, "buy:x")).toBe(true);
    expect(h.balance()).toBe(0);
  });
  test("bad amounts and unknown users write nothing", () => {
    const h = harness(100);
    for (const n of [0, -5, NaN, Infinity]) expect(debitWrite(h.db, "u", n, "buy:x")).toBe(false);
    expect(debitWrite(h.db, "nobody", 10, "buy:x")).toBe(false);
    expect(h.balance()).toBe(100);
    expect(h.ledger()).toEqual([]);
  });
  test("rolls back with the caller's transaction", () => {
    const h = harness(100);
    expect(() =>
      h.db.transaction((tx) => {
        debitWrite(tx, "u", 30, "buy:x");
        throw new Error("later step failed");
      }),
    ).toThrow();
    expect(h.balance()).toBe(100);
    expect(h.ledger()).toEqual([]);
  });
});

describe("ledgerWrite", () => {
  test("moves the balance and records the row", () => {
    const h = harness(10);
    ledgerWrite(h.db, "u", 25, "casino:pay:mines", "g1");
    expect(h.balance()).toBe(35);
    expect(h.ledger()).toEqual([{ delta: 25, reason: "casino:pay:mines", ref_id: "g1" }]);
  });
});

describe("earnWrite", () => {
  test("credits what the cap leaves room for and says what landed", () => {
    const h = harness(0);
    expect(earnWrite(h.db, "u", 1, "message")).toEqual({
      userId: "u",
      reason: "message",
      granted: 1,
      meta: { earnedToday: 1, cap: DAILY_EARN_CAP, capped: false },
    });
    expect(h.balance()).toBe(1);
    // One coin short of the cap: a larger reward is trimmed to fit.
    ledgerWrite(h.db, "u", DAILY_EARN_CAP - 2, "achievement:x");
    const trimmed = earnWrite(h.db, "u", 50, "achievement:y");
    expect(trimmed.granted).toBe(1);
    expect(trimmed.meta).toEqual({ earnedToday: DAILY_EARN_CAP, cap: DAILY_EARN_CAP, capped: true });
  });
  test("writes nothing once the day's allowance is spent", () => {
    const h = harness(0);
    ledgerWrite(h.db, "u", DAILY_EARN_CAP, "achievement:x");
    expect(earnWrite(h.db, "u", 1, "message")).toEqual({ userId: "u", reason: "message", granted: 0, capped: true });
    expect(h.ledger()).toHaveLength(1);
    expect(h.balance()).toBe(DAILY_EARN_CAP);
  });
  test("staff grants and refunds do not count toward the cap", () => {
    const h = harness(0);
    ledgerWrite(h.db, "u", 10_000, "admin_grant");
    ledgerWrite(h.db, "u", 500, "refund:item");
    expect(earnWrite(h.db, "u", 1, "message").granted).toBe(1);
  });
  test("a gift someone received does not use up their day's allowance", () => {
    const { db } = harness(0);
    db.transaction((tx) => {
      ledgerWrite(tx, "u", DAILY_EARN_CAP * 2, "gift_coins_from:friend");
      expect(earnWrite(tx, "u", 5, "message").granted).toBe(5);
    });
  });

  test("a bad amount is not an earn", () => {
    const h = harness(0);
    expect(earnWrite(h.db, "u", 0, "message")).toEqual({ userId: "u", reason: "message", granted: 0 });
    expect(earnWrite(h.db, "u", Number.NaN, "message").granted).toBe(0);
    expect(h.ledger()).toHaveLength(0);
  });
});

describe("milestonesReached", () => {
  test("nothing before the first message", () => {
    expect(milestonesReached(0)).toEqual([]);
  });
  test("thresholds accumulate", () => {
    expect(milestonesReached(1)).toEqual(["first_message"]);
    expect(milestonesReached(99)).toEqual(["first_message"]);
    expect(milestonesReached(100)).toEqual(["first_message", "century_messages"]);
    expect(milestonesReached(5000)).toEqual(MESSAGE_MILESTONES.map(([, c]) => c));
  });
});

describe("ledgerLabel", () => {
  const items = new Map([["deco_fox", "Foxtail"]]);
  test("item reasons name the item", () => {
    expect(ledgerItemId("buy:deco_fox")).toBe("deco_fox");
    expect(ledgerItemId("refund:gift:deco_fox")).toBe("deco_fox");
    expect(ledgerItemId("gift_coins:sam")).toBeNull();
    expect(ledgerLabel("buy:deco_fox", items)).toBe("Bought Foxtail");
    expect(ledgerLabel("gift:deco_fox", items)).toBe("Gifted Foxtail");
    expect(ledgerLabel("refund:gift:deco_fox", items)).toBe("Refund for gifting Foxtail");
    expect(ledgerLabel("buy:gone", items)).toBe("Bought gone");
  });
  test("casino reasons name the game", () => {
    expect(ledgerLabel("casino:bet:blackjack", items)).toBe("Casino bet: Blackjack");
    expect(ledgerLabel("casino:pay:c4", items)).toBe("Casino payout: Connect 4");
    expect(ledgerLabel("casino:refund:rps", items)).toBe("Casino refund: Rock Paper Scissors");
    expect(ledgerLabel("casino:bet:duel", items)).toBe("Casino bet: Coinflip duel");
    expect(ledgerLabel("casino:pay:ttt", items)).toBe("Casino payout: Tic-tac-toe");
    expect(ledgerLabel("casino:bet:newgame", items)).toBe("Casino bet: newgame");
  });
  test("everything else reads as words", () => {
    expect(ledgerLabel("message", items)).toBe("Chat message");
    expect(ledgerLabel("achievement:first_message", items)).toBe("Achievement: Say hi");
    expect(ledgerLabel("gift_coins:sam", items)).toBe("Coins to @sam");
    expect(ledgerLabel("gift_coins_from:sam", items)).toBe("Coins from @sam");
    expect(ledgerLabel("admin_grant: event prize", items)).toBe("Staff grant: event prize");
    expect(ledgerLabel("admin_deduct", items)).toBe("Staff deduction");
    expect(ledgerLabel("something_new", items)).toBe("something_new");
  });
});
