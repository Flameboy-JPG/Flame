import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { inArray } from "drizzle-orm";
import Fastify from "fastify";
import { db } from "../data/db";
import { casinoGames, coinLedger, users } from "../data/schema";
import { createAccessToken } from "../lib/auth";
import { invalidateUser } from "../lib/userCache";
import { buildLeaderboard, leaderboardRoutes } from "./leaderboard";

const app = Fastify();
const tag = randomBytes(6).toString("hex");
const people = ["a", "b", "c", "banned"].map((n) => ({ id: `lb-test-${n}-${tag}`, username: `lb${n}_${tag}`.slice(0, 20) }));
const [a, b, c, banned] = people;
const ids = people.map((p) => p.id);
const gameIds: string[] = [];
const ledgerIds: string[] = [];

// Far above anything a real dev account holds, so the test rows are the top.
const RICH = 2_000_000_000;

beforeAll(async () => {
  await app.register(leaderboardRoutes);
  await app.ready();
  const now = new Date().toISOString();
  const coins = { [a.id]: RICH + 3, [b.id]: RICH + 1, [c.id]: RICH + 1, [banned.id]: RICH + 9 };
  for (const p of people)
    await db.insert(users).values({
      id: p.id,
      username: p.username,
      passwordHash: "x",
      display: p.username,
      pfp: "",
      badges: "[]",
      coins: coins[p.id],
      chatBannedUntil: p === banned ? new Date(Date.now() + 86_400_000).toISOString() : null,
      createdAt: now,
      updatedAt: now,
    });
  // Versus wins under a game name no list knows: new versus games count on
  // their own. One older than a week, which only the all-time board sees.
  const old = new Date(Date.now() - 10 * 86_400_000).toISOString();
  const game = (winner: string, loser: string, settledAt: string, stake = 100, payout = 180) => {
    const id = `lb-game-${gameIds.length}-${tag}`;
    gameIds.push(id);
    return {
      id,
      game: `zz${tag}`,
      room: "casino",
      messageId: 0,
      userId: loser,
      opponentId: winner,
      stake,
      status: "settled",
      payout,
      winnerId: winner,
      createdAt: settledAt,
      settledAt,
    };
  };
  await db.insert(casinoGames).values([
    game(b.id, a.id, now),
    game(b.id, c.id, now),
    game(b.id, a.id, old),
    game(c.id, a.id, now, 1_000_000_000, 1_800_000_000),
    game(banned.id, a.id, now),
    game(banned.id, a.id, now),
    game(banned.id, a.id, now),
  ]);
  const ledger = (userId: string, delta: number) => {
    const id = `lb-ledger-${ledgerIds.length}-${tag}`;
    ledgerIds.push(id);
    return { id, userId, delta, reason: delta < 0 ? "casino:bet:dice" : "casino:pay:dice", createdAt: now };
  };
  await db.insert(coinLedger).values([
    ledger(a.id, -RICH),
    ledger(c.id, -10),
    ledger(c.id, RICH + 10),
    // Not casino: never counted.
    { id: `lb-ledger-x-${tag}`, userId: b.id, delta: RICH * 2, reason: "daily", createdAt: now },
  ]);
  ledgerIds.push(`lb-ledger-x-${tag}`);
});

afterAll(async () => {
  await db.delete(casinoGames).where(inArray(casinoGames.id, gameIds));
  await db.delete(coinLedger).where(inArray(coinLedger.id, ledgerIds));
  await db.delete(users).where(inArray(users.id, ids));
  for (const id of ids) invalidateUser(id);
  await app.close();
});

const mine = <T extends { user: { id: string } }>(rows: T[]) => rows.filter((r) => ids.includes(r.user.id));

test("coins rank the richest first, share a rank on a tie, and leave out the banned", () => {
  const board = buildLeaderboard("coins", "all");
  expect(mine(board.rows).map((r) => [r.user.id, r.rank, r.value])).toEqual([
    [a.id, 1, RICH + 3],
    [b.id, 2, RICH + 1],
    [c.id, 2, RICH + 1],
  ]);
  expect(board.index.has(banned.id)).toBe(false);
});

test("versus wins count every game kind, and a week leaves out older games", () => {
  const all = buildLeaderboard("versus_wins", "all");
  const week = buildLeaderboard("versus_wins", "week");
  const value = (bd: typeof all, id: string) => bd.values[bd.index.get(id) ?? -1];
  expect(value(all, b.id)).toBe(3);
  expect(value(week, b.id)).toBe(2);
  expect(value(all, c.id)).toBe(1);
  expect(all.index.has(banned.id)).toBe(false);
  expect(all.index.has(a.id)).toBe(false);
});

test("the biggest win is the profit on one game, and net counts only casino rows", () => {
  const big = buildLeaderboard("casino_big_win", "all");
  expect(big.values[big.index.get(c.id)!]).toBe(800_000_000);
  expect(big.values[big.index.get(b.id)!]).toBe(80);

  const net = buildLeaderboard("casino_net", "all");
  expect(net.values[net.index.get(c.id)!]).toBe(RICH);
  expect(net.values[net.index.get(a.id)!]).toBe(-RICH);
  expect(net.index.has(b.id)).toBe(false);
});

test("the route checks its query and gives a signed-in caller their place", async () => {
  const bad = await app.inject({ method: "GET", url: "/api/leaderboard?board=nope" });
  expect(bad.statusCode).toBe(400);
  expect(JSON.parse(bad.body)).toHaveProperty("error");
  const badPeriod = await app.inject({ method: "GET", url: "/api/leaderboard?board=coins&period=week" });
  expect(badPeriod.statusCode).toBe(400);

  const guest = await app.inject({ method: "GET", url: "/api/leaderboard?board=coins" });
  expect(guest.statusCode).toBe(200);
  expect(JSON.parse(guest.body)).toMatchObject({ board: "coins", period: "all", periods: ["all"], me: null });

  const res = await app.inject({
    method: "GET",
    url: "/api/leaderboard?board=coins",
    headers: { authorization: `Bearer ${createAccessToken(b.id, b.username)}` },
  });
  const body = JSON.parse(res.body);
  expect(body.me).toEqual({ rank: 2, value: RICH + 1 });
  expect(body.rows[0]).toMatchObject({ rank: 1, user: { id: a.id, username: a.username } });
  expect(Object.keys(body.rows[0].user).sort()).toEqual(["display", "id", "pfp", "username"]);
});
