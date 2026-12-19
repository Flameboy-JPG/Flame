import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { randomBytes } from "crypto";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../../data/db";
import { chessReviews, riskEvents, users } from "../../data/schema";
import { runMigrations } from "../../db/migrate";
import * as userDevices from "../userDevices";
import { GAME_CAP, SUSPECT_SCORE, type SideNumbers } from "./review";
import { REVIEW_KEEP_MS, failReview, nextReviewJob, pruneChessReviews, runChessVerdicts, saveReview, verdictTime } from "./reviewRunner";

const tag = randomBytes(5).toString("hex");
const cheat = `review-a-${tag}`;
const alt = `review-b-${tag}`;
const honest = `review-c-${tag}`;
const ids = [cheat, alt, honest];
let game = 0;

/** Nearly every move as good as the best, and well past what one game may count for. */
const engineLike: SideNumbers = { counted: 30, near: 30, slips: 0, t1: 30, t3: 30, acpl: 2, hardSeen: 8, hardHit: 8, blunders: 0 };
const humanLike: SideNumbers = { counted: 10, near: 5, slips: 2, t1: 5, t3: 8, acpl: 60, hardSeen: 3, hardHit: 1, blunders: 1 };
/** How many engine-like games it takes to be over the line. */
const OVER = Math.ceil(SUSPECT_SCORE / GAME_CAP);

function addGame(userId: string, numbers: SideNumbers | null, at = new Date().toISOString()) {
  const matchId = `review-${tag}-${game++}`;
  db.insert(chessReviews)
    .values({ matchId, seat: 0, userId, white: true, moves: "[]", at, status: numbers ? "done" : "queued", ...numbers })
    .run();
  return matchId;
}

const flagsOf = (userId: string) => db.select().from(riskEvents).where(and(eq(riskEvents.userId, userId), eq(riskEvents.event, "chess_flag"))).all();

beforeAll(async () => {
  await runMigrations();
  const now = new Date().toISOString();
  for (const id of ids)
    db.insert(users)
      .values({ id, username: id.slice(0, 20), passwordHash: "x", display: id, pfp: "", badges: "[]", createdAt: now, updatedAt: now })
      .run();
});

afterEach(() => {
  db.delete(chessReviews).where(inArray(chessReviews.userId, ids)).run();
  db.delete(riskEvents).where(inArray(riskEvents.userId, ids)).run();
});

afterAll(() => {
  db.delete(users).where(inArray(users.id, ids)).run();
});

test("the queue hands out the oldest game first, and only one still waiting", () => {
  const older = addGame(honest, null, "2000-01-01T00:00:00.000Z");
  addGame(honest, null, "2000-01-02T00:00:00.000Z");
  addGame(honest, engineLike, "1999-01-01T00:00:00.000Z");
  expect(nextReviewJob()?.matchId).toBe(older);
});

test("a saved review goes to each colour's own row and takes it off the queue", () => {
  const at = "2000-01-01T00:00:00.000Z";
  const matchId = `review-${tag}-both`;
  for (const [seat, userId, white] of [[0, cheat, false], [1, honest, true]] as const)
    db.insert(chessReviews).values({ matchId, seat, userId, white, moves: "[]", at }).run();
  saveReview({
    matchId,
    ok: true,
    engine: "Stockfish 17, 300000 nodes",
    white: { ...humanLike, plies: [{ r: 1, l: 0, b: 0, g: 10, h: false }] },
    black: { ...engineLike, plies: [] },
  });
  const rows = db.select().from(chessReviews).where(eq(chessReviews.matchId, matchId)).all();
  const black = rows.find((r) => !r.white)!;
  const white = rows.find((r) => r.white)!;
  expect([black.userId, black.t1, black.status, black.engine]).toEqual([cheat, 30, "done", "Stockfish 17, 300000 nodes"]);
  expect([white.userId, white.t1, JSON.parse(white.plies!)]).toEqual([honest, 5, [{ r: 1, l: 0, b: 0, g: 10, h: false }]]);
  expect(nextReviewJob()?.matchId).not.toBe(matchId);
});

test("a failed game comes off the queue and isn't tried again", () => {
  const matchId = addGame(honest, null, "2000-01-01T00:00:00.000Z");
  failReview(matchId);
  expect(nextReviewJob()?.matchId).not.toBe(matchId);
});

test("someone over the line is flagged, logged only, with the numbers for staff", async () => {
  const links = spyOn(userDevices, "findStrongAltLinks").mockResolvedValue([]);
  try {
    for (let i = 0; i < OVER; i++) addGame(cheat, engineLike);
    await runChessVerdicts();
    const [flag, ...more] = flagsOf(cheat);
    expect(more).toEqual([]);
    expect(flag.enforced).toBe(false);
    expect(flag.action).toBe("log");
    expect(JSON.parse(flag.detail!)).toMatchObject({ score: OVER * GAME_CAP, games: OVER, counted: 30 * OVER, hardHit: 8 * OVER, linkedUserIds: [] });
  } finally {
    links.mockRestore();
  }
});

test("flagging changes nothing about the account", async () => {
  const links = spyOn(userDevices, "findStrongAltLinks").mockResolvedValue([]);
  try {
    const row = () => db.select().from(users).where(eq(users.id, cheat)).get();
    const before = row();
    for (let i = 0; i < OVER; i++) addGame(cheat, engineLike);
    await runChessVerdicts();
    expect(row()).toEqual(before);
  } finally {
    links.mockRestore();
  }
});

test("running again adds nothing until the numbers move", async () => {
  const links = spyOn(userDevices, "findStrongAltLinks").mockResolvedValue([]);
  try {
    for (let i = 0; i < OVER; i++) addGame(cheat, engineLike);
    await runChessVerdicts();
    await runChessVerdicts();
    expect(flagsOf(cheat).length).toBe(1);
    addGame(cheat, engineLike);
    await runChessVerdicts();
    expect(flagsOf(cheat).length).toBe(2);
  } finally {
    links.mockRestore();
  }
});

test("someone whose games look human is left alone, and their devices aren't walked", async () => {
  const links = spyOn(userDevices, "findStrongAltLinks").mockResolvedValue([]);
  try {
    for (let i = 0; i < 20; i++) addGame(honest, humanLike);
    await runChessVerdicts();
    expect(flagsOf(honest)).toEqual([]);
    expect(links).not.toHaveBeenCalledWith(honest);
  } finally {
    links.mockRestore();
  }
});

test("games split across two accounts on one machine count as one person's", async () => {
  // One game each: neither is over the line alone.
  expect(GAME_CAP).toBeLessThan(SUSPECT_SCORE);
  const link = (id: string, kinds: string[]) => ({ id, strength: "strong", kinds }) as unknown as userDevices.AltLink;
  const links = spyOn(userDevices, "findStrongAltLinks").mockImplementation(async (id) => (id === cheat ? [link(alt, ["did"])] : [link(cheat, ["did"])]));
  try {
    addGame(cheat, engineLike, "2030-01-01T00:00:00.000Z");
    addGame(alt, engineLike, "2030-01-01T00:01:00.000Z");
    await runChessVerdicts(Date.parse("2030-01-02T00:00:00.000Z"));
    const [flag] = flagsOf(cheat);
    expect(JSON.parse(flag.detail!)).toMatchObject({ score: 2 * GAME_CAP, linkedUserIds: [alt] });
    expect(flagsOf(alt).length).toBe(1);
  } finally {
    links.mockRestore();
  }
});

test("a link that isn't the same machine doesn't pool: it could be anyone on that network", async () => {
  const link = (id: string) => ({ id, strength: "strong", kinds: ["ip"] }) as unknown as userDevices.AltLink;
  const links = spyOn(userDevices, "findStrongAltLinks").mockImplementation(async (id) => (id === cheat ? [link(alt)] : [link(cheat)]));
  try {
    addGame(cheat, engineLike);
    addGame(alt, engineLike);
    await runChessVerdicts();
    expect(flagsOf(cheat)).toEqual([]);
    expect(flagsOf(alt)).toEqual([]);
  } finally {
    links.mockRestore();
  }
});

test("clean games bring a score back under the line", async () => {
  const links = spyOn(userDevices, "findStrongAltLinks").mockResolvedValue([]);
  try {
    const start = Date.now() - 86_400_000;
    for (let i = 0; i < OVER; i++) addGame(cheat, engineLike, new Date(start + i).toISOString());
    for (let i = 0; i < 3; i++) addGame(cheat, humanLike, new Date(start + 1000 + i).toISOString());
    await runChessVerdicts();
    expect(flagsOf(cheat)).toEqual([]);
  } finally {
    links.mockRestore();
  }
});

test("someone with nothing recent isn't added up at all", async () => {
  const links = spyOn(userDevices, "findStrongAltLinks").mockResolvedValue([]);
  try {
    for (let i = 0; i < OVER; i++) addGame(cheat, engineLike, "2000-01-01T00:00:00.000Z");
    await runChessVerdicts();
    expect(flagsOf(cheat)).toEqual([]);
  } finally {
    links.mockRestore();
  }
});

test("old reviews are pruned, recent ones kept", () => {
  const now = Date.parse("2030-06-01T00:00:00.000Z");
  const old = addGame(honest, humanLike, new Date(now - REVIEW_KEEP_MS - 1000).toISOString());
  const recent = addGame(honest, humanLike, new Date(now - 1000).toISOString());
  pruneChessReviews(now);
  const left = db.select({ id: chessReviews.matchId }).from(chessReviews).where(inArray(chessReviews.matchId, [old, recent])).all();
  expect(left.map((r) => r.id)).toEqual([recent]);
});

test("the verdicts run at a set time each day: inside it, the same after a restart, not the same every day", () => {
  const day = Date.parse("2026-11-02T00:00:00.000Z");
  const at = verdictTime(day + 5000);
  expect(at).toBeGreaterThanOrEqual(day);
  expect(at).toBeLessThan(day + 86_400_000);
  expect(verdictTime(day + 80_000_000)).toBe(at);
  const offsets = new Set(Array.from({ length: 10 }, (_, i) => verdictTime(day + i * 86_400_000) - (day + i * 86_400_000)));
  expect(offsets.size).toBeGreaterThan(1);
});
