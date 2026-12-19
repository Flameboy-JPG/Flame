import { createHmac, randomBytes } from "crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { db } from "../data/db";
import { channels, coinLedger, messages, playMatches, playPrizes, playRatingLog, playRatings, playScores, playSeats, users } from "../data/schema";
import { writeAuditEvent } from "../lib/auditLog";
import { isBlockedEither } from "../lib/blocks";
import { MAX_BET, MIN_BET, secureRng } from "../lib/casino";
import { CHERRIBOT_ID, cherribotMessage, ensureCherribot, postAsCherribot } from "../lib/cherribot";
import { areFriends } from "../lib/dmGate";
import { coinMoveRefused, isCoinLink } from "../lib/coinGuard";
import { announceDelta, announceEarn, debitWrite, earnWrite, ledgerWrite, playGameTitle, unlock, type EarnOutcome } from "../lib/economy";
import { LEADERBOARD_SIZE, competitionRanks, periodCutoff } from "../lib/leaderboard";
import { deleteRoomMessages } from "../lib/messageBatches";
import { MODERATOR_PERMISSIONS, PERMISSIONS, can, getEffectivePermissions } from "../lib/permissions";
import {
  CARDS_PER_WINDOW,
  CARD_WINDOW_MS,
  JOINS_PER_ADDRESS_PER_MINUTE,
  overWindow,
  releaseSocket,
  takeSocket,
} from "../lib/play/limits";
import { GAMES, TURN_CHOICES, gameInfo } from "../lib/play/registry";
import {
  BOARD_MIN_GAMES,
  DAILY_REWARD,
  PRIZE_MIN_ACCOUNT_AGE_MS,
  RATED_PER_PAIR_PER_DAY,
  RATING_FLOOR,
  START_RATING,
  WEEKLY_PRIZES,
  eloChange,
  lastFullWeek,
  pairKey,
  settle,
  utcDayBoard,
  utcDayStart,
} from "../lib/play/settle";
import { pruneChessReviews, queueChessReview, startChessReviews } from "../lib/play/reviewRunner";
import { PLAYABLES_CHANNEL, threadName } from "../lib/play/thread";
import type { Step } from "../lib/play/types";
import { guestName, newCode, normalizeCode, parseRoll } from "../lib/play/words";
import { playActor, playOpenTo, playRateKey, type PlayActor } from "../lib/playActor";
import { attachSocket, broadcast } from "../lib/realtime";
import { requireActor } from "../lib/requireActor";
import { ipNetKey, realClientIp } from "../lib/request-ip";
import { LruCache } from "../lib/userCache";
import { findStrongAltLinks } from "../lib/userDevices";
import { chatPostGate, queueChannelActivity } from "./chat";
import { excludedIds, profiles } from "./leaderboard";

// Every change is ONE synchronous db.transaction: read, engine step, write. Bun's SQLite
// runs them one at a time, so a double click is just refused by the engine on its second
// run, and nothing here needs the casino's compare-and-set. Never `await` inside one, and
// broadcast only after it commits.

export const LOBBY_MS = 5 * 60_000;
/** Long enough that no real table goes this quiet: a turn is a minute at most. */
export const IDLE_MS = 10 * 60_000;
export const MAX_INPUT_BYTES = 4_000;
/** Client-side list of phrases and emoji; anything past this can't be one. */
export const QUICK_CHAT_MAX = 32;
const RETENTION_MS = 7 * 86_400_000;
/** How far back a banned player's opponents can be paid back. */
export const RATING_LOG_MS = 180 * 86_400_000;
const SWEEP_MS = 5_000;
const PRUNE_MS = 60 * 60_000;
// A deploy takes a few seconds and clients reconnect over a few more. Nobody should
// forfeit a turn because the server was restarting.
const BOOT_GRACE_MS = 30_000;
const LIVE_LIST_MAX = 30;
const LIVE_LIST_TTL_MS = 3_000;
const CLAIM_WINDOW_MS = 86_400_000;
const CLAIM_MAX = 50;

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type MatchRow = typeof playMatches.$inferSelect;
type SeatRow = typeof playSeats.$inferSelect;
/** What a change owes the outside world once it has committed. */
type After = {
  money: { userId: string; delta: number; reason: string }[];
  earns: EarnOutcome[];
  unlocks: { userId: string; code: string }[];
};
type Changed = { row: MatchRow; seats: SeatRow[]; after?: After };
type MessageRow = typeof messages.$inferSelect;

// Takes the write lock up front. A deferred transaction that reads and then writes fails
// at once with SQLITE_BUSY_SNAPSHOT if another process committed in between, and
// busy_timeout doesn't help with that one. A lost move or a half-paid pot isn't worth it.
const inTx = <T,>(fn: (tx: DbTx) => T): T => db.transaction(fn, { behavior: "immediate" });

class PlayError extends Error {
  constructor(readonly status: number, message: string, readonly extra: Record<string, unknown> = {}) {
    super(message);
  }
}

function fail(reply: FastifyReply, err: unknown) {
  if (err instanceof PlayError) return reply.status(err.status).send({ error: err.message, ...err.extra });
  throw err;
}

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
const isLive = (status: string) => status === "lobby" || status === "active";
// Written out, not inArray(): bound parameters (status IN (?, ?)) cannot be matched to the
// partial indexes' WHERE status IN ('lobby','active'), so every query fell back to a scan.
const LIVE = sql`${playMatches.status} in ('lobby','active')`;
const rate = (max: number) => ({
  config: { rateLimit: { max, timeWindow: "1 minute", keyGenerator: playRateKey } },
});

const identityOf = (a: PlayActor) => (a.kind === "user" ? `u:${a.id}` : `g:${a.id}`);
const seatIdentity = (s: SeatRow) => (s.userId ? `u:${s.userId}` : `g:${s.guestId}`);
const seatKey = (id: string, s: SeatRow) => `match:${id}:${seatIdentity(s)}`;
const specKey = (id: string) => `match:${id}:spec`;

/** A guest who signs up mid-match keeps the seat: the session token carries the browser
 * id the seat was taken under. */
function seatOf(seats: SeatRow[], actor: PlayActor): SeatRow | undefined {
  return seats.find(
    (s) =>
      !s.leftAt &&
      (actor.kind === "user"
        ? s.userId === actor.id || (!!actor.did && s.guestId === actor.did)
        : s.guestId === actor.id),
  );
}

const readMatch = (tx: DbTx | typeof db, id: string) =>
  tx.select().from(playMatches).where(eq(playMatches.id, id)).get();
const readSeats = (tx: DbTx | typeof db, id: string) =>
  tx.select().from(playSeats).where(eq(playSeats.matchId, id)).orderBy(asc(playSeats.seat)).all();

/** One reader's picture of a match. `state` is passed in so a frame to every seat parses
 * it once. */
function shape(row: MatchRow, seats: SeatRow[], seat: number | null, state: unknown, now: number) {
  const info = gameInfo(row.game);
  return {
    id: row.id,
    game: row.game,
    status: row.status,
    visibility: row.visibility,
    board: row.board,
    stake: row.stake,
    turnSeconds: row.turnSeconds,
    version: row.version,
    // Holding it is what lets someone sit down, so a watcher of a code room who came in
    // by some other route isn't handed it.
    code: seat !== null || row.visibility === "public" ? row.code : null,
    seats: seats.map((s) => ({
      seat: s.seat,
      name: s.name,
      username: s.username,
      pfp: s.pfp,
      guest: !s.userId,
      left: !!s.leftAt,
      place: s.place,
      ratingDelta: s.ratingDelta,
    })),
    you: seat,
    thread: row.thread,
    ranked: row.ranked,
    limits: info?.engine.seats ?? null,
    view: !info ? null : state !== null ? info.engine.view(state, seat, now) : row.status === "lobby" ? (info.engine.preview?.(seats.length) ?? null) : null,
    deadlineAt: row.deadlineAt ? Date.parse(row.deadlineAt) : null,
    result: row.result ? JSON.parse(row.result) : null,
    // What this seat took from the pot, for the result screen.
    winnings: seat !== null && row.result && row.stake > 0 ? (settle(row.stake, JSON.parse(row.result).places)[seat] ?? 0) : 0,
  };
}

const parsedState = (row: MatchRow): unknown => (row.startedAt ? JSON.parse(row.state) : null);

function publicMatch(row: MatchRow, seats: SeatRow[], seat: number | null, now = Date.now()) {
  return shape(row, seats, seat, parsedState(row), now);
}

/** What a card in #playables shows. Names and status only: no code, and nothing about
 * the game's state, so most moves leave it alone. */
function cardJson(row: MatchRow, seats: SeatRow[]): string {
  const places = row.result ? (JSON.parse(row.result) as { places: number[] }).places : null;
  return JSON.stringify({
    matchId: row.id,
    game: row.game,
    status: row.status,
    public: row.visibility === "public",
    stake: row.stake,
    thread: row.thread,
    seats: seats.filter((s) => !s.leftAt).map((s) => s.name),
    max: gameInfo(row.game)?.engine.seats[1] ?? 0,
    winners: places ? seats.filter((s) => places[s.seat] === 1).map((s) => s.name) : [],
    draw: !!places && seats.length > 1 && seats.every((s) => places[s.seat] === 1),
  });
}

function syncCard({ row, seats }: Changed) {
  if (!row.cardMessageId) return;
  const playJson = cardJson(row, seats);
  const held = db.select({ playJson: messages.playJson }).from(messages).where(eq(messages.id, row.cardMessageId)).get();
  // Staff may have deleted it, and most moves change nothing a card shows.
  if (!held || held.playJson === playJson) return;
  db.update(messages).set({ playJson }).where(eq(messages.id, row.cardMessageId)).run();
  broadcast(PLAYABLES_CHANNEL, { type: "play", messageId: row.cardMessageId, playJson });
}

function announceCard(card: MessageRow) {
  broadcast(PLAYABLES_CHANNEL, card);
  queueChannelActivity(PLAYABLES_CHANNEL);
}

/** Opens the match's public thread: a hidden channel row, so the send route's moderation,
 * reports and staff deletes all work with no new code, and its card in #playables. */
function openThread(tx: DbTx, row: MatchRow, seats: SeatRow[], now: number): { row: MatchRow; card: MessageRow } {
  const name = threadName(row.id);
  const parent = tx.select({ slowmode: channels.slowmode }).from(channels).where(eq(channels.name, PLAYABLES_CHANNEL)).get();
  tx.insert(channels)
    .values({ name, private: true, kind: "match", allowMedia: false, slowmode: parent?.slowmode ?? 0, createdBy: CHERRIBOT_ID, createdAt: iso(now)! })
    .onConflictDoNothing()
    .run();
  // The text only shows on a build from before cards, and it does end up in search.
  const card = tx
    .insert(messages)
    .values({ ...cherribotMessage(PLAYABLES_CHANNEL, "A game is on in Playables."), playJson: cardJson({ ...row, thread: name }, seats) })
    .returning()
    .get();
  const next = tx
    .update(playMatches)
    .set({ thread: name, cardMessageId: card.id, version: row.version + 1 })
    .where(eq(playMatches.id, row.id))
    .returning()
    .get();
  return { row: next, card };
}

/** Readable for the week it is kept, but the match it was about is over. */
function lockThread(tx: DbTx, row: MatchRow) {
  if (row.thread) tx.update(channels).set({ locked: true }).where(eq(channels.name, row.thread)).run();
}

function publish({ row, seats, after }: Changed) {
  syncCard({ row, seats });
  // Only a room still filling is listed.
  if (row.status !== "lobby") {
    forgetNearby(row.id);
    seatNets.delete(row.id);
  }
  if (after) {
    for (const d of after.money) announceDelta(d.userId, d.delta, d.reason);
    for (const e of after.earns) announceEarn(e);
    for (const u of after.unlocks) void unlock(u.userId, u.code).catch(() => {});
  }
  const now = Date.now();
  const state = parsedState(row);
  for (const s of seats)
    if (!s.leftAt) broadcast(seatKey(row.id, s), { type: "play_view", match: shape(row, seats, s.seat, state, now) });
  broadcast(specKey(row.id), { type: "play_view", match: shape(row, seats, null, state, now) });
}

function refundSeat(tx: DbTx, row: MatchRow, seat: SeatRow, after: After) {
  if (row.stake <= 0 || !seat.userId) return;
  const reason = `play:refund:${row.game}`;
  ledgerWrite(tx, seat.userId, row.stake, reason, row.id);
  after.money.push({ userId: seat.userId, delta: row.stake, reason });
}

function recordRanked(tx: DbTx, row: MatchRow, seats: SeatRow[], places: number[], now: number, after: After): SeatRow[] {
  const info = gameInfo(row.game);
  const accounts = seats.filter((s) => s.userId);
  const held = new Map(
    accounts.map((s) => {
      const r = tx.select().from(playRatings).where(and(eq(playRatings.userId, s.userId!), eq(playRatings.game, row.game))).get();
      return [s.seat, r] as const;
    }),
  );
  const rating = (s: SeatRow) => held.get(s.seat)?.rating ?? START_RATING;
  const deltas = new Map<number, number>();
  if (info?.rated && accounts.length === 2) {
    const [a, b] = accounts;
    const score = places[a.seat] === places[b.seat] ? 0.5 : places[a.seat] < places[b.seat] ? 1 : 0;
    const change = eloChange(rating(a), rating(b), score);
    deltas.set(a.seat, change);
    deltas.set(b.seat, -change);
  }
  const best = Math.min(...places);
  const everyoneTied = places.every((p) => p === best);
  return seats.map((s) => {
    if (!s.userId) return s;
    const won = !everyoneTied && places[s.seat] === 1;
    const drew = everyoneTied;
    const prev = held.get(s.seat);
    const change = deltas.get(s.seat);
    const next = Math.max(RATING_FLOOR, rating(s) + (change ?? 0));
    const fields = {
      rating: next,
      wins: (prev?.wins ?? 0) + (won ? 1 : 0),
      losses: (prev?.losses ?? 0) + (!won && !drew ? 1 : 0),
      draws: (prev?.draws ?? 0) + (drew ? 1 : 0),
      updatedAt: iso(now)!,
    };
    tx.insert(playRatings)
      .values({ userId: s.userId, game: row.game, ...fields })
      .onConflictDoUpdate({ target: [playRatings.userId, playRatings.game], set: fields })
      .run();
    if (won) {
      after.unlocks.push({ userId: s.userId, code: "play_first_win" });
      if (fields.wins >= 10) after.unlocks.push({ userId: s.userId, code: "play_ten_wins" });
    }
    if (change === undefined) return s;
    tx.update(playSeats).set({ ratingDelta: change }).where(and(eq(playSeats.matchId, row.id), eq(playSeats.seat, s.seat))).run();
    const opponent = accounts.find((o) => o.seat !== s.seat)!;
    tx.insert(playRatingLog)
      .values({ matchId: row.id, userId: s.userId, oppId: opponent.userId!, game: row.game, delta: next - rating(s), at: iso(now)! })
      .onConflictDoNothing()
      .run();
    return { ...s, ratingDelta: change };
  });
}

function recordSolo(tx: DbTx, row: MatchRow, seat: SeatRow, score: number | undefined, now: number, after: After) {
  const userId = seat.userId;
  if (score !== undefined && Number.isFinite(score)) {
    tx.insert(playScores)
      .values({
        id: randomBytes(8).toString("hex"),
        game: row.game,
        board: row.board ?? "",
        userId,
        guestId: seat.guestId,
        value: Math.round(score),
        matchId: row.id,
        at: iso(now)!,
      })
      .onConflictDoNothing()
      .run();
    if (userId) after.unlocks.push({ userId, code: "play_on_board" });
  }
  if (!userId) return;
  // A first solo finish each UTC day. Won or lost, so the reward doesn't favour solvers.
  const had = tx
    .select({ id: coinLedger.id })
    .from(coinLedger)
    .where(and(eq(coinLedger.userId, userId), eq(coinLedger.reason, "play:daily"), gte(coinLedger.createdAt, utcDayStart(now))))
    .limit(1)
    .get();
  if (!had) after.earns.push(earnWrite(tx, userId, DAILY_REWARD, "play:daily", row.id));
}

/** Everything a finished match owes: the pot, ratings and records, a solo score. In the
 * same transaction as the move that ended it, so a game can't end without paying. */
function finishMatch(tx: DbTx, row: MatchRow, seats: SeatRow[], places: number[], score: number | undefined, aborted: boolean, now: number): { seats: SeatRow[]; after: After } {
  const after: After = { money: [], earns: [], unlocks: [] };
  const paid = settle(row.stake, places);
  for (const s of seats) {
    if (!paid[s.seat] || !s.userId) continue;
    // A full refund when everyone tied reads as one on the ledger, not as winnings.
    const everyoneTied = places.every((p) => p === 1);
    const reason = `play:${everyoneTied ? "refund" : "pay"}:${row.game}`;
    ledgerWrite(tx, s.userId, paid[s.seat], reason, row.id);
    after.money.push({ userId: s.userId, delta: paid[s.seat], reason });
  }
  let out = seats;
  if (row.ranked && !aborted) {
    out = recordRanked(tx, row, seats, places, now, after);
    if (row.game === "chess") queueChessReview(tx, row, out, now);
  }
  if (gameInfo(row.game)?.solo && seats.length === 1) recordSolo(tx, row, seats[0], score, now, after);
  return { seats: out, after };
}

function applyStep(tx: DbTx, row: MatchRow, seats: SeatRow[], step: Step<unknown>, now: number): Changed {
  const next = tx
    .update(playMatches)
    .set({
      state: JSON.stringify(step.state),
      deadlineAt: step.result ? null : iso(step.deadlineAt),
      version: row.version + 1,
      ...(step.result ? { status: "done", result: JSON.stringify(step.result), endedAt: iso(now) } : {}),
    })
    .where(eq(playMatches.id, row.id))
    .returning()
    .get();
  if (!step.result) return { row: next, seats };
  lockThread(tx, next);
  const { places, score, aborted } = step.result;
  for (const s of seats)
    tx.update(playSeats)
      .set({ place: places[s.seat] ?? null })
      .where(and(eq(playSeats.matchId, row.id), eq(playSeats.seat, s.seat)))
      .run();
  const finished = finishMatch(tx, next, seats.map((s) => ({ ...s, place: places[s.seat] ?? null })), places, score, !!aborted, now);
  return { row: next, ...finished };
}

function abandon(tx: DbTx, row: MatchRow, seats: SeatRow[], now: number): Changed {
  const next = tx
    .update(playMatches)
    .set({ status: "abandoned", deadlineAt: null, endedAt: iso(now), version: row.version + 1 })
    .where(eq(playMatches.id, row.id))
    .returning()
    .get();
  lockThread(tx, next);
  // Nobody won, so nobody lost: everyone still in the row gets their stake back.
  const after: After = { money: [], earns: [], unlocks: [] };
  for (const s of seats) refundSeat(tx, row, s, after);
  return { row: next, seats, after };
}

/** Who a match counts for. Decided once, here, and stored: a guest at the table, two
 * linked accounts, or a pair's fourth rated game of the day all play on unranked, which
 * makes throwing games to an alt pointless without getting in anyone's way. */
function rankingFor(tx: DbTx, row: MatchRow, seats: SeatRow[], linked: boolean, now: number): { ranked: boolean; pairKey: string | null } {
  const info = gameInfo(row.game);
  const accounts = seats.filter((s) => s.userId);
  if (info?.solo || info?.unranked || linked) return { ranked: false, pairKey: null };
  if (!info?.rated) return { ranked: accounts.length >= 3, pairKey: null };
  if (seats.length !== 2 || accounts.length !== 2) return { ranked: false, pairKey: null };
  const key = pairKey(accounts[0].userId!, accounts[1].userId!);
  const today = tx
    .select({ n: sql<number>`count(*)` })
    .from(playMatches)
    .where(and(eq(playMatches.pairKey, key), gte(playMatches.startedAt, utcDayStart(now)), eq(playMatches.ranked, true)))
    .get();
  return { ranked: (today?.n ?? 0) < RATED_PER_PAIR_PER_DAY, pairKey: key };
}

function begin(tx: DbTx, row: MatchRow, seats: SeatRow[], now: number, linked = false): Changed {
  const info = gameInfo(row.game);
  if (!info) throw new PlayError(409, "That game isn't available right now");
  const step = info.engine.start(seats.length, secureRng, now, {
    ...(row.board ? { board: row.board } : {}),
    ...(row.turnSeconds ? { turnMs: row.turnSeconds * 1000 } : {}),
  });
  const ranking = rankingFor(tx, row, seats, linked, now);
  const started = { ...row, ...ranking, status: "active", startedAt: iso(now), sameNetworkSeats: mostSeatsOnOneNetwork(row.id, seats) };
  tx.update(playMatches)
    .set({ status: "active", startedAt: started.startedAt, sameNetworkSeats: started.sameNetworkSeats, ...ranking })
    .where(eq(playMatches.id, row.id))
    .run();
  return applyStep(tx, started, seats, step, now);
}

/** One game at a time. A daily puzzle doesn't count either way: it stays open until midnight, and
 * half a puzzle shouldn't lock anyone out of playing for the rest of the day. */
function refuseSecondGame(tx: DbTx, actor: PlayActor, game: string) {
  if (gameInfo(game)?.solo?.daily) return;
  const column = actor.kind === "user" ? playSeats.userId : playSeats.guestId;
  const held = tx
    .select({ id: playMatches.id, game: playMatches.game })
    .from(playSeats)
    .innerJoin(playMatches, eq(playMatches.id, playSeats.matchId))
    .where(and(eq(column, actor.id), isNull(playSeats.leftAt), LIVE))
    .all()
    .find((m) => !gameInfo(m.game)?.solo?.daily);
  if (held) throw new PlayError(409, "You're already in a game. Finish or leave it first.", { inGame: held.id });
}

/** Inserts the actor at `seat`. Guests get a generated name, moved along if someone at
 * the table already has it. */
function seatActor(tx: DbTx, matchId: string, seat: number, actor: PlayActor, roll: number, taken: SeatRow[], now: number): SeatRow {
  let name: string;
  if (actor.kind === "user") name = actor.user.display || actor.user.username;
  else {
    let n = roll;
    do name = guestName(actor.id, n++);
    while (taken.some((s) => s.name === name));
  }
  return tx
    .insert(playSeats)
    .values({
      matchId,
      seat,
      userId: actor.kind === "user" ? actor.id : null,
      guestId: actor.kind === "guest" ? actor.id : null,
      name,
      username: actor.kind === "user" ? actor.user.username : null,
      pfp: actor.kind === "user" ? actor.user.pfp : null,
      joinedAt: iso(now)!,
    })
    .returning()
    .get();
}

/** A debit that came up short rolls the whole transaction back. */
function takeStake(tx: DbTx, userId: string, row: { id: string; game: string; stake: number }, after: After) {
  if (row.stake <= 0) return;
  const reason = `play:bet:${row.game}`;
  if (!debitWrite(tx, userId, row.stake, reason, row.id)) throw new PlayError(402, "You don't have enough coins for that");
  after.money.push({ userId, delta: -row.stake, reason });
}

function createMatch(actor: PlayActor, game: string, visibility: string, board: string | null, stake: number, turnSeconds: number | null, roll: number, startNow: boolean): Changed & { seat: number; card: MessageRow | null } {
  const now = Date.now();
  const id = randomBytes(8).toString("hex");
  const out = inTx((tx) => {
    // A once-a-day puzzle has one go on it per person, whichever way they came in: a
    // second start just reopens the first, so a peek at the word can't be played again.
    if (gameInfo(game)?.solo?.daily) {
      const mine = actor.kind === "user" ? or(eq(playSeats.userId, actor.id), actor.did ? eq(playSeats.guestId, actor.did) : undefined) : eq(playSeats.guestId, actor.id);
      const held = tx
        .select({ id: playMatches.id })
        .from(playSeats)
        .innerJoin(playMatches, eq(playMatches.id, playSeats.matchId))
        .where(and(mine, eq(playMatches.game, game), eq(playMatches.board, board ?? "")))
        .get();
      if (held) {
        const row = readMatch(tx, held.id)!;
        return { row, seats: readSeats(tx, held.id), card: null };
      }
    }
    refuseSecondGame(tx, actor, game);
    let code = newCode(secureRng);
    // Five characters of 28 is 17 million codes and only live matches hold one, so a
    // few draws always find a free one.
    for (let i = 0; i < 8 && tx.select({ id: playMatches.id }).from(playMatches).where(and(eq(playMatches.code, code), LIVE)).get(); i++)
      code = newCode(secureRng);
    const row = tx
      .insert(playMatches)
      .values({ id, code, game, status: "lobby", visibility, board, stake, turnSeconds, deadlineAt: iso(now + LOBBY_MS), createdAt: iso(now)! })
      .returning()
      .get();
    const seat = seatActor(tx, id, 0, actor, roll, [], now);
    const after: After = { money: [], earns: [], unlocks: [] };
    if (actor.kind === "user") takeStake(tx, actor.id, row, after);
    if (visibility === "public") {
      const opened = openThread(tx, row, [seat], now);
      return { row: opened.row, seats: [seat], card: opened.card, after };
    }
    return { ...(startNow ? begin(tx, row, [seat], now) : { row, seats: [seat] }), card: null, ...(after.money.length ? { after } : {}) };
  });
  return { ...out, seat: 0 };
}

/** Nobody else can sit down, so joining only gets them in to watch, which has no limit. */
function noSeatLeft(row: MatchRow, seats: SeatRow[]): boolean {
  const max = gameInfo(row.game)?.engine.seats[1];
  return row.status !== "lobby" || (max !== undefined && seats.length >= max);
}

function joinMatch(id: string, actor: PlayActor, roll: number, agreed: unknown): Changed & { seat: number | null } {
  const now = Date.now();
  return inTx((tx) => {
    const row = readMatch(tx, id);
    if (!row || !isLive(row.status)) throw new PlayError(404, "That game has ended");
    const seats = readSeats(tx, id);
    const mine = seatOf(seats, actor);
    if (mine) return { row, seats, seat: mine.seat };
    if (noSeatLeft(row, seats)) return { row, seats, seat: null };
    if (row.visibility === "public" && actor.kind === "guest")
      throw new PlayError(403, "Sign up to join this match. It only takes a moment.", { signup: true });
    if (row.stake > 0 && actor.kind === "guest")
      throw new PlayError(403, "This one's played for coins. Sign up to join.", { signup: true });
    const kicked = JSON.parse(row.kicked) as string[];
    if (kicked.includes(identityOf(actor)) || (actor.kind === "user" && actor.did && kicked.includes(`g:${actor.did}`)))
      throw new PlayError(403, "The host removed you from this room");
    const info = gameInfo(row.game);
    if (!info) throw new PlayError(409, "That game isn't available right now");
    refuseSecondGame(tx, actor, row.game);
    // A shared link joins the moment it's opened, so a link dropped in chat mustn't be able to take anyone's coins.
    if (row.stake > 0 && agreed !== row.stake) throw new PlayError(409, `This game is played for ${row.stake} coins each`, { stake: row.stake });
    const after: After = { money: [], earns: [], unlocks: [] };
    if (actor.kind === "user") takeStake(tx, actor.id, row, after);
    const seat = seatActor(tx, id, seats.length, actor, roll, seats, now);
    const next = tx
      .update(playMatches)
      .set({ version: row.version + 1, deadlineAt: iso(now + LOBBY_MS) })
      .where(eq(playMatches.id, id))
      .returning()
      .get();
    return { row: next, seats: [...seats, seat], seat: seat.seat, after };
  });
}

/** Closes the gap a seat leaves in a lobby, so seat 0 is always the host. */
function removeFromLobby(tx: DbTx, row: MatchRow, seats: SeatRow[], gone: SeatRow, now: number, extra: Partial<MatchRow> = {}): Changed {
  const after: After = { money: [], earns: [], unlocks: [] };
  refundSeat(tx, row, gone, after);
  tx.delete(playSeats).where(and(eq(playSeats.matchId, row.id), eq(playSeats.seat, gone.seat))).run();
  const rest: SeatRow[] = [];
  for (const s of seats) {
    if (s.seat === gone.seat) continue;
    if (s.seat < gone.seat) {
      rest.push(s);
      continue;
    }
    tx.update(playSeats).set({ seat: s.seat - 1 }).where(and(eq(playSeats.matchId, row.id), eq(playSeats.seat, s.seat))).run();
    rest.push({ ...s, seat: s.seat - 1 });
  }
  if (!rest.length) return { ...abandon(tx, { ...row, ...extra }, [], now), after };
  const next = tx
    .update(playMatches)
    .set({ ...extra, version: row.version + 1, deadlineAt: iso(now + LOBBY_MS) })
    .where(eq(playMatches.id, row.id))
    .returning()
    .get();
  return { row: next, seats: rest, after };
}

function leaveMatch(id: string, actor: PlayActor): Changed {
  const now = Date.now();
  return inTx((tx) => {
    const row = readMatch(tx, id);
    if (!row) throw new PlayError(404, "Game not found");
    const seats = readSeats(tx, id);
    const mine = seatOf(seats, actor);
    if (!mine || !isLive(row.status)) return { row, seats };
    if (row.status === "lobby") return removeFromLobby(tx, row, seats, mine, now);
    const info = gameInfo(row.game);
    tx.update(playSeats).set({ leftAt: iso(now) }).where(and(eq(playSeats.matchId, id), eq(playSeats.seat, mine.seat))).run();
    const after = seats.map((s) => (s.seat === mine.seat ? { ...s, leftAt: iso(now) } : s));
    if (!info || after.every((s) => s.leftAt)) return abandon(tx, row, after, now);
    return applyStep(tx, row, after, info.engine.drop(JSON.parse(row.state), mine.seat, secureRng, now), now);
  });
}

/** The sweeper's way into a match whose deadline passed. Re-checked under the
 * transaction: a player's move may have got there first. */
function advance(id: string, now: number): Changed | null {
  return inTx((tx) => {
    const row = readMatch(tx, id);
    if (!row || !isLive(row.status) || !row.deadlineAt || Date.parse(row.deadlineAt) > now) return null;
    const seats = readSeats(tx, id);
    if (row.status === "lobby") return abandon(tx, row, seats, now);
    const info = gameInfo(row.game);
    // A game taken out of the registry with matches still live.
    if (!info) return abandon(tx, row, seats, now);
    // Turn clocks play for whoever's away, so a full table of nobody can run for half an hour.
    // Only these: chess's own clock running out is a real result, and a puzzle waits until midnight.
    if (info.turnClock && Date.parse(row.actedAt ?? row.startedAt!) <= now - IDLE_MS) return abandon(tx, row, seats, now);
    return applyStep(tx, row, seats, info.engine.tick(JSON.parse(row.state), secureRng, now), now);
  });
}

/** One sweeper pass. Exported for the test, which can't wait for the interval. */
export const duePlay = (now: number) =>
  db
    .select({ id: playMatches.id })
    .from(playMatches)
    .where(and(LIVE, lte(playMatches.deadlineAt, iso(now)!)))
    .limit(200);

export function sweepPlay(now = Date.now()) {
  const due = duePlay(now).all();
  for (const { id } of due) {
    try {
      const out = advance(id, now);
      if (out) publish(out);
    } catch (err) {
      console.error("[play] tick failed", id, err);
    }
  }
}

/** Removes finished matches past the week they stay readable, and their threads. The
 * card stays as the record that the game happened, with nothing left to open. */
export async function prunePlay(now = Date.now()) {
  db.delete(playRatingLog).where(lte(playRatingLog.at, iso(now - RATING_LOG_MS)!)).run();
  pruneChessReviews(now);
  const old = db
    .select({ id: playMatches.id, thread: playMatches.thread, cardMessageId: playMatches.cardMessageId })
    .from(playMatches)
    .where(lte(playMatches.endedAt, iso(now - RETENTION_MS)!))
    .limit(200)
    .all();
  if (!old.length) return;
  for (const o of old) {
    if (o.thread) {
      await deleteRoomMessages(o.thread);
      await db.delete(channels).where(eq(channels.name, o.thread));
    }
    if (o.cardMessageId) {
      const held = db.select({ playJson: messages.playJson }).from(messages).where(eq(messages.id, o.cardMessageId)).get();
      if (held?.playJson)
        db.update(messages)
          .set({ playJson: JSON.stringify({ ...JSON.parse(held.playJson), thread: null, gone: true }) })
          .where(eq(messages.id, o.cardMessageId))
          .run();
    }
  }
  const ids = old.map((o) => o.id);
  inTx((tx) => {
    tx.delete(playSeats).where(inArray(playSeats.matchId, ids)).run();
    tx.delete(playMatches).where(inArray(playMatches.id, ids)).run();
  });
}

/** The week's top three on one solo board. A daily game ranks by points summed over the
 * week, anything else by best run. Claimed guest scores and new accounts never win. */
function weekLeaders(game: string, board: string, from: string, to: string, now: number) {
  const lower = gameInfo(game)?.solo?.lowerIsBetter;
  const rows = db
    .select({ userId: playScores.userId, value: playScores.value, at: playScores.at })
    .from(playScores)
    .where(and(eq(playScores.game, game), eq(playScores.board, board), isNotNull(playScores.userId), eq(playScores.claimed, false), gte(playScores.at, from), lt(playScores.at, to)))
    .all();
  const excluded = excludedIds(now);
  const tally = new Map<string, { value: number; at: string }>();
  for (const r of rows) {
    if (!r.userId || excluded.has(r.userId)) continue;
    const prev = tally.get(r.userId);
    if (!prev || (lower ? r.value < prev.value : r.value > prev.value) || (r.value === prev.value && r.at < prev.at))
      tally.set(r.userId, { value: r.value, at: r.at });
  }
  const sorted = [...tally.entries()].sort(([, a], [, b]) => (lower ? a.value - b.value : b.value - a.value) || a.at.localeCompare(b.at));
  if (!sorted.length) return [];
  const ids = sorted.map(([id]) => id);
  const created = new Map(
    db.select({ id: users.id, createdAt: users.createdAt }).from(users).where(inArray(users.id, ids)).all().map((u) => [u.id, u.createdAt]),
  );
  return sorted
    .filter(([id]) => {
      const at = created.get(id);
      return !!at && now - Date.parse(at) >= PRIZE_MIN_ACCOUNT_AGE_MS;
    })
    .slice(0, WEEKLY_PRIZES.length)
    .map(([id]) => id);
}

/** Pays any finished week not paid yet. The primary key on play_prizes is what makes this
 * safe to run every hour and after every restart. */
export function awardWeeklyPrizes(now = Date.now()) {
  const { from, to, key } = lastFullWeek(now);
  const lines: string[] = [];
  const after: After = { money: [], earns: [], unlocks: [] };
  for (const [game, info] of Object.entries(GAMES)) {
    // A chatbot or a solver gets a daily word in a few guesses, so its board is for bragging only.
    if (!info.solo || info.solo.daily) continue;
    for (const name of info.boards ?? []) {
      if (db.select({ rank: playPrizes.rank }).from(playPrizes).where(and(eq(playPrizes.week, key), eq(playPrizes.game, game), eq(playPrizes.board, name))).get()) continue;
      const leaders = weekLeaders(game, name, from, to, now);
      if (!leaders.length) continue;
      inTx((tx) => {
        leaders.forEach((userId, i) => {
          const amount = WEEKLY_PRIZES[i];
          const inserted = tx.insert(playPrizes).values({ week: key, game, board: name, rank: i + 1, userId, amount, at: iso(now)! }).onConflictDoNothing().returning({ rank: playPrizes.rank }).get();
          if (!inserted) return;
          const reason = `play:prize:${game}:${name}`;
          ledgerWrite(tx, userId, amount, reason, key);
          after.money.push({ userId, delta: amount, reason });
        });
      });
      const known = profiles(leaders);
      lines.push(`**${game} (${name})**: ${leaders.map((id, i) => `${i + 1}. @${known.get(id)?.username ?? "someone"} +${WEEKLY_PRIZES[i]}`).join("  ")}`);
    }
  }
  for (const d of after.money) announceDelta(d.userId, d.delta, d.reason);
  if (lines.length) void postAsCherribot(PLAYABLES_CHANNEL, `This week's Playables prizes:\n${lines.join("\n")}`).catch(() => {});
}

let sweeper: ReturnType<typeof setInterval> | null = null;

/** Staff turn it off by locking it or setting view roles, not by deleting it: this puts
 * it straight back on the next boot. */
export async function seedPlayables() {
  await ensureCherribot();
  const [{ next }] = await db
    .select({ next: sql<number>`coalesce(max(${channels.position}), -1) + 1` })
    .from(channels);
  await db
    .insert(channels)
    .values({ name: PLAYABLES_CHANNEL, private: false, kind: "text", position: next, createdBy: CHERRIBOT_ID, createdAt: iso(Date.now())! })
    .onConflictDoNothing();
}

/** Chat process only (never ROLE=media). State lives in the database, so a restart loses
 * nothing; it only owes the clocks that ran out while nothing was watching them. */
export async function startPlay() {
  if (sweeper) return;
  await seedPlayables();
  const now = Date.now();
  // ponytail: this holds the sweeper off, but a game's own clocks (chess) run from a stored
  // time, so a restart still comes off the mover. A deploy only costs seconds; pause them
  // here if that ever decides a game.
  db.update(playMatches)
    .set({ deadlineAt: iso(now + BOOT_GRACE_MS) })
    .where(and(LIVE, lte(playMatches.deadlineAt, iso(now + BOOT_GRACE_MS)!)))
    .run();
  let lastPrune = 0;
  sweeper = setInterval(() => {
    try {
      const at = Date.now();
      sweepPlay(at);
      if (at - lastPrune >= PRUNE_MS) {
        lastPrune = at;
        void prunePlay(at).catch((err) => console.error("[play] prune failed", err));
        awardWeeklyPrizes(at);
      }
    } catch (err) {
      console.error("[play] sweep failed", err);
    }
  }, SWEEP_MS);
  sweeper.unref?.();
  startChessReviews();
}

// ---------------------------------------------------------------- routes

/** The caller, or the reply already sent. */
async function gate(req: FastifyRequest, reply: FastifyReply): Promise<PlayActor | null> {
  const who = await playActor(req);
  if ("error" in who) {
    await reply.status(who.status).send({ error: who.error });
    return null;
  }
  if (!(await playOpenTo(who.actor))) {
    await reply.status(403).send({ error: "Playables isn't open yet" });
    return null;
  }
  return who.actor;
}

/** Counted per address too: hello mints a new device id per call, so a guest's own
 * bucket alone never runs out. */
function addressLimited(req: FastifyRequest, reply: FastifyReply): boolean {
  if (!overWindow(`join:${ipNetKey(realClientIp(req))}`, JOINS_PER_ADDRESS_PER_MINUTE, 60_000)) return false;
  void reply.status(429).send({ error: "Too many games started from this network. Try again in a minute." });
  return true;
}

/** A card is CherriBot posting in #playables on someone's word, so it asks what a message
 * of theirs there would: no chat ban, no timeout, a channel they may post in. Without this
 * a timed-out account kept posting by starting public matches, a locked channel still
 * filled with cards, and starting and leaving was a flood no spam rule counted. False
 * once the reply is sent. Staff are exempt from the count, like the rest of automod. */
async function mayPostCard(actor: Extract<PlayActor, { kind: "user" }>, req: FastifyRequest, reply: FastifyReply): Promise<boolean> {
  const gate = await chatPostGate(actor.user, req, PLAYABLES_CHANNEL);
  if ("error" in gate) {
    await reply.status(gate.error.status).send(gate.error.body);
    return false;
  }
  // ponytail: counts the try, not the card, so a start refused further down still costs one.
  if (!can(gate.perms, MODERATOR_PERMISSIONS) && overWindow(`card:${actor.id}`, CARDS_PER_WINDOW, CARD_WINDOW_MS)) {
    await reply.status(429).send({ error: "You're starting public games too fast. Try again in a few minutes." });
    return false;
  }
  return true;
}

/** A seat, a public match, the room's code, or a nearby room still filling. A match id
 * alone isn't enough, because a public thread's name carries it. */
function canWatch(row: MatchRow, seats: SeatRow[], actor: PlayActor | null, code: unknown, staff: boolean): boolean {
  if (staff || (actor && seatOf(seats, actor))) return true;
  if (row.visibility === "public") return true;
  if (row.visibility === "network" && row.status === "lobby") return true;
  return normalizeCode(code) === row.code;
}

/** A report's Jump opens the match its thread belongs to, code room or not. */
async function isStaff(actor: PlayActor): Promise<boolean> {
  return actor.kind === "user" && can(await getEffectivePermissions(actor.user), MODERATOR_PERMISSIONS);
}

// findStrongAltLinks walks a person's device history, so it isn't run per join. Not about
// anything a profile edit changes, so the cache isn't keyed by user. It fails open: this
// is a filter on casual farming, not a guarantee.
export const altLinks = new LruCache<Set<string>>("play_alts", 5000, 10 * 60_000, Date.now, false);

async function linkedTo(userId: string): Promise<Set<string>> {
  const held = altLinks.get(userId);
  if (held) return held;
  const links = await findStrongAltLinks(userId);
  const set = new Set(links.filter(isCoinLink).map((l) => l.id));
  altLinks.set(userId, set);
  return set;
}

// The word is the same for everyone all day, so an alt that plays first hands its main the
// answer. Only the first of someone's accounts to guess stays on the day's boards; the rest
// still play and still earn the daily reward. Not through linkedTo's cache, because an alt signs
// up and plays within minutes, but this only runs once per finished run. Opening the puzzle
// shows nothing, so only a guess counts. Fails open, like linkedTo.
async function withoutTippedOffScore(row: MatchRow, seats: SeatRow[]): Promise<MatchRow> {
  const userId = seats[0]?.userId;
  if (!userId || !row.result || !row.board || !gameInfo(row.game)?.solo?.daily) return row;
  const result = JSON.parse(row.result) as { score?: number };
  if (result.score === undefined) return row;
  const linked = (await findStrongAltLinks(userId)).filter(isCoinLink).map((l) => l.id);
  if (!linked.length) return row;
  const tipped = db
    .select({ id: playMatches.id })
    .from(playSeats)
    .innerJoin(playMatches, eq(playMatches.id, playSeats.matchId))
    .where(and(inArray(playSeats.userId, linked), eq(playMatches.game, row.game), eq(playMatches.board, row.board), isNotNull(playMatches.actedAt)))
    .get();
  if (!tipped) return row;
  db.delete(playScores).where(and(eq(playScores.game, row.game), eq(playScores.board, row.board), eq(playScores.userId, userId))).run();
  return db.update(playMatches).set({ result: JSON.stringify({ ...result, offBoard: true }) }).where(eq(playMatches.id, row.id)).returning().get();
}

/** Whether any two accounts at the table are the same person, as far as we can tell. */
async function anyLinked(seats: SeatRow[]): Promise<boolean> {
  const ids = seats.flatMap((s) => (s.userId ? [s.userId] : []));
  if (ids.length < 2) return false;
  for (const id of ids) {
    const links = await linkedTo(id);
    if (ids.some((other) => other !== id && links.has(other))) return true;
  }
  return false;
}

/** The checks that need awaiting, so can't sit in the join transaction. A person who
 * blocked you can't be sat down with, and nobody plays for coins against themselves. */
async function joinDenied(id: string, actor: PlayActor): Promise<string | null> {
  if (actor.kind !== "user") return null;
  const row = readMatch(db, id);
  if (!row) return null;
  const seats = readSeats(db, id);
  if (noSeatLeft(row, seats) || seatOf(seats, actor)) return null;
  const others = seats.flatMap((s) => (s.userId ? [s.userId] : []));
  for (const other of others)
    if (await isBlockedEither(actor.id, other)) return "You can't join this game";
  if (row.stake > 0) {
    const mine = await linkedTo(actor.id);
    if (others.some((o) => mine.has(o))) return "You can't play for coins with an account linked to yours";
    const refused = await coinMoveRefused(actor.id, others, "stake", row.stake);
    if (refused) return refused;
  }
  return null;
}

// Nearby rooms. Which network a room was opened on is only ever held here: an HMAC with a
// key that dies with the process, of the address the server already sees, so it can be
// compared and never read back, and nothing about it reaches the database. Rooms outlive
// a restart, but the listing doesn't, and they still work by code.
//
// An address is a blunt tool, and this is opt-in for that reason. One school can be
// hundreds of unrelated people behind one address, and friends side by side can be on
// different ones. So it shows the game and open seats, never who is playing.
const NEARBY_MAX = 10;
const nearbySecret = randomBytes(32);
const nearbyByNet = new Map<string, Set<string>>();
const nearbyNetOf = new Map<string, string>();

/** One backend serves both sites, and someone on Cherri shouldn't be listed on Fern. */
function nearbyKey(req: FastifyRequest, site: unknown): string {
  return createHmac("sha256", nearbySecret)
    .update(`${site === "fern" ? "fern" : "cherri"}|${ipNetKey(realClientIp(req))}`)
    .digest("base64url");
}

function rememberNearby(id: string, key: string) {
  nearbyNetOf.set(id, key);
  const held = nearbyByNet.get(key) ?? new Set<string>();
  held.add(id);
  nearbyByNet.set(key, held);
}

function forgetNearby(id: string) {
  const key = nearbyNetOf.get(id);
  if (key === undefined) return;
  nearbyNetOf.delete(id);
  const held = nearbyByNet.get(key);
  held?.delete(id);
  if (held?.size === 0) nearbyByNet.delete(key);
}

// The same kind of key per seat while a room fills, for the one number that outlives it:
// same_network_seats. Not split by site, since both sites can share a room. A restart loses
// these, so a lobby that spans one saves nothing rather than a guess.
const seatNets = new Map<string, Map<string, string>>();

function rememberSeatNet(req: FastifyRequest, matchId: string, actor: PlayActor) {
  const held = seatNets.get(matchId) ?? new Map<string, string>();
  held.set(identityOf(actor), createHmac("sha256", nearbySecret).update(ipNetKey(realClientIp(req))).digest("base64url"));
  seatNets.set(matchId, held);
}

function mostSeatsOnOneNetwork(matchId: string, seats: SeatRow[]): number | null {
  const held = seatNets.get(matchId);
  const counts = new Map<string, number>();
  for (const s of seats) {
    const net = held?.get(seatIdentity(s));
    if (net === undefined) return null;
    counts.set(net, (counts.get(net) ?? 0) + 1);
  }
  return Math.max(...counts.values());
}

let liveList: { at: number; body: unknown } | null = null;

function readLiveList() {
  const rows = db
    .select()
    .from(playMatches)
    .where(and(eq(playMatches.visibility, "public"), LIVE))
    .orderBy(desc(playMatches.createdAt))
    .limit(LIVE_LIST_MAX)
    .all();
  const seats = rows.length
    ? db.select().from(playSeats).where(inArray(playSeats.matchId, rows.map((r) => r.id))).orderBy(asc(playSeats.seat)).all()
    : [];
  return rows.map((r) => ({
    id: r.id,
    game: r.game,
    status: r.status,
    board: r.board,
    stake: r.stake,
    seats: seats.filter((s) => s.matchId === r.id && !s.leftAt).map((s) => ({ name: s.name, username: s.username, pfp: s.pfp })),
    max: gameInfo(r.game)?.engine.seats[1] ?? 0,
  }));
}

type BoardEntry = { userId: string; value: number };
type BuiltBoard = {
  rows: { rank: number; user: { id: string; username: string; display: string; pfp: string }; value: number }[];
  index: Map<string, number>;
  values: number[];
  ranks: number[];
};

// Every read below is on an index added for it in db/migrate.ts, because a build blocks
// the process, and each board builds at most once a minute however many are watching.
const boardCache = new LruCache<BuiltBoard>("play_boards", 128, 60_000, Date.now, false);

/** A board's standings, best first, or null when the game has no such board. */
function boardEntries(game: string, board: string, period: "all" | "week", now: number): BoardEntry[] | null {
  const info = gameInfo(game);
  if (!info) return null;
  if (info.rated) {
    if (board !== "rating") return null;
    return db
      .select({ userId: playRatings.userId, value: playRatings.rating })
      .from(playRatings)
      .where(and(eq(playRatings.game, game), sql`${playRatings.wins} + ${playRatings.losses} + ${playRatings.draws} >= ${BOARD_MIN_GAMES}`))
      .orderBy(desc(playRatings.rating), asc(playRatings.userId))
      .all();
  }
  if (!info.solo) {
    // Finished matches stay a week, so this is the board's whole span.
    if (board !== "wins") return null;
    const since = iso(now - RETENTION_MS)!;
    return db
      .select({ userId: sql<string>`${playSeats.userId}`, value: sql<number>`count(*)` })
      .from(playMatches)
      .innerJoin(playSeats, and(eq(playSeats.matchId, playMatches.id), eq(playSeats.place, 1)))
      .where(and(eq(playMatches.game, game), eq(playMatches.ranked, true), gte(playMatches.endedAt, since), isNotNull(playSeats.userId)))
      .groupBy(playSeats.userId)
      .orderBy(desc(sql`count(*)`), asc(playSeats.userId))
      .all();
  }
  const cutoff = periodCutoff(period, now);
  const after = cutoff ? gte(playScores.at, cutoff) : undefined;
  if (info.solo.daily) {
    if (board === "today")
      return db
        .select({ userId: sql<string>`${playScores.userId}`, value: playScores.value })
        .from(playScores)
        .where(and(eq(playScores.game, game), eq(playScores.board, utcDayBoard(now)), isNotNull(playScores.userId)))
        .orderBy(asc(playScores.value), asc(playScores.at))
        .all();
    if (board !== "week" || !info.solo.weekPoints) return null;
    const rows = db
      .select({ userId: sql<string>`${playScores.userId}`, value: playScores.value })
      .from(playScores)
      .where(and(eq(playScores.game, game), gte(playScores.at, iso(now - RETENTION_MS)!), isNotNull(playScores.userId)))
      .all();
    const sums = new Map<string, number>();
    for (const r of rows) sums.set(r.userId, (sums.get(r.userId) ?? 0) + info.solo.weekPoints(r.value));
    return [...sums].map(([userId, value]) => ({ userId, value })).sort((a, b) => b.value - a.value || a.userId.localeCompare(b.userId));
  }
  if (!info.boards?.includes(board)) return null;
  const pick = info.solo.lowerIsBetter ? sql<number>`min(${playScores.value})` : sql<number>`max(${playScores.value})`;
  return db
    .select({ userId: sql<string>`${playScores.userId}`, value: pick })
    .from(playScores)
    .where(and(eq(playScores.game, game), eq(playScores.board, board), isNotNull(playScores.userId), after))
    .groupBy(playScores.userId)
    .orderBy(info.solo.lowerIsBetter ? asc(pick) : desc(pick), asc(playScores.userId))
    .all();
}

function buildBoard(entries: BoardEntry[], now = Date.now()): BuiltBoard {
  const excluded = excludedIds(now);
  const kept = entries.filter((e) => !excluded.has(e.userId));
  const known = profiles(kept.slice(0, LEADERBOARD_SIZE * 2).map((e) => e.userId));
  // A row for an account that no longer exists would rank someone nobody can open.
  const live = kept.filter((e, i) => i >= LEADERBOARD_SIZE * 2 || known.has(e.userId));
  const values = live.map((e) => Number(e.value));
  const ranks = competitionRanks(values);
  const rows = live.slice(0, LEADERBOARD_SIZE).map((e, i) => ({ rank: ranks[i], user: known.get(e.userId)!, value: values[i] }));
  return { rows, index: new Map(live.map((e, i) => [e.userId, i])), values, ranks };
}

export async function playRoutes(fastify: FastifyInstance) {
  // Who the page is talking to and whether it should draw anything. No sign-in needed:
  // a first-time visitor with a shared link hasn't got a device id yet.
  fastify.get("/api/play/me", rate(60), async (req, reply) => {
    const who = await playActor(req);
    const actor = "error" in who ? null : who.actor;
    const open = await playOpenTo(actor);
    if (!actor) return reply.send({ open, kind: "none", name: null, id: null });
    const roll = parseRoll((req.query as { roll?: unknown }).roll);
    return reply.send({
      open,
      kind: actor.kind,
      // Never a guest's: their id is their browser's, which other code treats as a secret.
      id: actor.kind === "user" ? actor.id : null,
      name: actor.kind === "user" ? actor.user.display || actor.user.username : guestName(actor.id, roll),
    });
  });

  fastify.get("/api/play/live", rate(60), async (req, reply) => {
    if (!(await gate(req, reply))) return;
    // One query per few seconds however many people have the page open.
    if (!liveList || Date.now() - liveList.at > LIVE_LIST_TTL_MS)
      liveList = { at: Date.now(), body: { matches: readLiveList() } };
    return reply.send(liveList.body);
  });

  fastify.get("/api/play/boards", rate(60), async (req, reply) => {
    const who = await playActor(req);
    const actor = "error" in who ? null : who.actor;
    if (!(await playOpenTo(actor))) return reply.status(403).send({ error: "Playables isn't open yet" });
    const q = req.query as { game?: unknown; board?: unknown; period?: unknown };
    const game = String(q.game ?? "");
    const board = String(q.board ?? "");
    const period = q.period === "week" ? "week" : "all";
    const info = gameInfo(game);
    if (!info) return reply.status(400).send({ error: "Unknown game" });
    const key = `${game}:${board}:${period}`;
    let built = boardCache.get(key);
    if (!built) {
      const entries = boardEntries(game, board, period, Date.now());
      if (!entries) return reply.status(400).send({ error: "Unknown board" });
      built = buildBoard(entries);
      boardCache.set(key, built);
    }
    const at = actor?.kind === "user" ? built.index.get(actor.id) : undefined;
    return reply.send({
      game,
      board,
      period,
      rows: built.rows,
      me: at === undefined ? null : { rank: built.ranks[at], value: built.values[at] },
    });
  });

  // Boards attract cheating, and this is the cheap answer to it: staff take the run or
  // the rating off. The person can play again; banning them is a separate decision.
  fastify.post("/api/mod/play/remove-score", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_PROFILES });
    if (!me) return;
    const body = (req.body ?? {}) as { game?: unknown; board?: unknown; userId?: unknown };
    const game = String(body.game ?? "").trim();
    const board = String(body.board ?? "").trim();
    const userId = String(body.userId ?? "").trim();
    const info = gameInfo(game);
    if (!info || !userId) return reply.status(400).send({ error: "Pick a game and a player" });
    if (info.rated) {
      if (board !== "rating") return reply.status(400).send({ error: "Unknown board" });
      db.delete(playRatings).where(and(eq(playRatings.userId, userId), eq(playRatings.game, game))).run();
    } else if (info.solo) {
      const now = Date.now();
      const which = !info.solo.daily
        ? eq(playScores.board, board)
        : board === "today"
          ? eq(playScores.board, utcDayBoard(now))
          : gte(playScores.at, iso(now - RETENTION_MS)!);
      db.delete(playScores).where(and(eq(playScores.userId, userId), eq(playScores.game, game), which)).run();
    } else {
      return reply.status(400).send({ error: "This board only counts the last week of wins, so it clears itself" });
    }
    boardCache.clear();
    await writeAuditEvent({
      type: "play.score_removed",
      actor: { id: me.id, username: me.username },
      target: { label: `${userId} on ${game} ${board}` },
      at: new Date().toISOString(),
    });
    return reply.send({ ok: true });
  });

  // A person's record for their profile. Public, like the rest of a profile.
  fastify.get("/api/play/stats/:username", rate(60), async (req, reply) => {
    const { username } = req.params as { username: string };
    const [u] = await db.select({ id: users.id }).from(users).where(eq(users.username, username.replace(/^@/, ""))).limit(1);
    if (!u) return reply.status(404).send({ error: "User not found" });
    const rows = db
      .select({ game: playRatings.game, rating: playRatings.rating, wins: playRatings.wins, losses: playRatings.losses, draws: playRatings.draws })
      .from(playRatings)
      .where(eq(playRatings.userId, u.id))
      .all();
    return reply.send({ games: rows.map((r) => ({ ...r, rated: !!gameInfo(r.game)?.rated })) });
  });

  // A guest who just signed up keeps what they did in the last day. Their session token
  // carries the browser's id, which is the only proof needed: it was signed by us.
  fastify.post("/api/play/claim", rate(10), async (req, reply) => {
    const who = await playActor(req);
    if ("error" in who) return reply.status(who.status).send({ error: who.error });
    const actor = who.actor;
    if (actor.kind !== "user" || !actor.did) return reply.send({ scores: 0, wins: 0 });
    const did = actor.did;
    const now = Date.now();
    const since = iso(now - CLAIM_WINDOW_MS)!;
    const out = inTx((tx) => {
      const scores = tx
        .select({ id: playScores.id })
        .from(playScores)
        .where(and(eq(playScores.guestId, did), gte(playScores.at, since)))
        .limit(CLAIM_MAX)
        .all();
      let claimed = 0;
      for (const { id } of scores) {
        // Someone who already played today's once-a-day puzzle keeps that attempt.
        try {
          tx.update(playScores).set({ userId: actor.id, guestId: null, claimed: true }).where(eq(playScores.id, id)).run();
          claimed++;
        } catch (err) {
          if (!String(err).includes("UNIQUE")) throw err;
          tx.delete(playScores).where(eq(playScores.id, id)).run();
        }
      }
      const seats = tx
        .select({ matchId: playSeats.matchId, seat: playSeats.seat, place: playSeats.place, game: playMatches.game })
        .from(playSeats)
        .innerJoin(playMatches, eq(playMatches.id, playSeats.matchId))
        .where(and(eq(playSeats.guestId, did), eq(playMatches.status, "done"), gte(playSeats.joinedAt, since)))
        .limit(CLAIM_MAX)
        .all();
      let wins = 0;
      for (const s of seats) {
        tx.update(playSeats).set({ userId: actor.id, username: actor.user.username, guestId: null }).where(and(eq(playSeats.matchId, s.matchId), eq(playSeats.seat, s.seat))).run();
        if (s.place !== 1) continue;
        wins++;
        tx.insert(playRatings)
          .values({ userId: actor.id, game: s.game, wins: 1, updatedAt: iso(now)! })
          .onConflictDoUpdate({ target: [playRatings.userId, playRatings.game], set: { wins: sql`wins + 1`, updatedAt: iso(now)! } })
          .run();
      }
      return { scores: claimed, wins };
    });
    return reply.send(out);
  });

  // Rooms on this network whose host asked for them to be found. The game and the open
  // seats, on purpose: never a name, a code or anyone's account.
  fastify.get("/api/play/nearby", rate(60), async (req, reply) => {
    const actor = await gate(req, reply);
    if (!actor) return;
    const ids = nearbyByNet.get(nearbyKey(req, (req.query as { site?: unknown }).site));
    if (!ids?.size) return reply.send({ matches: [] });
    const rows = db
      .select()
      .from(playMatches)
      .where(and(inArray(playMatches.id, [...ids]), eq(playMatches.status, "lobby")))
      .orderBy(desc(playMatches.createdAt))
      .limit(NEARBY_MAX)
      .all();
    const now = Date.now();
    const matches = rows.flatMap((r) => {
      const seats = readSeats(db, r.id);
      if (seatOf(seats, actor)) return [];
      const max = gameInfo(r.game)?.engine.seats[1] ?? 0;
      return [{ id: r.id, game: r.game, board: r.board, stake: r.stake, open: Math.max(0, max - seats.length), ageMs: now - Date.parse(r.createdAt) }];
    });
    return reply.send({ matches });
  });

  // Puts someone back in their game after a reload, with no code to remember.
  fastify.get("/api/play/mine", rate(60), async (req, reply) => {
    const actor = await gate(req, reply);
    if (!actor) return;
    const column = actor.kind === "user" ? playSeats.userId : playSeats.guestId;
    const rows = db
      .select({ id: playMatches.id, game: playMatches.game, status: playMatches.status })
      .from(playSeats)
      .innerJoin(playMatches, eq(playMatches.id, playSeats.matchId))
      .where(and(eq(column, actor.id), isNull(playSeats.leftAt), LIVE))
      .orderBy(desc(playMatches.createdAt))
      .all();
    return reply.send({ matches: rows });
  });

  fastify.post("/api/play/matches", rate(20), async (req, reply) => {
    const actor = await gate(req, reply);
    if (!actor || addressLimited(req, reply)) return;
    const body = (req.body ?? {}) as { game?: unknown; visibility?: unknown; board?: unknown; stake?: unknown; turn?: unknown; roll?: unknown; site?: unknown };
    const game = String(body.game ?? "").trim();
    const info = gameInfo(game);
    if (!info) return reply.status(400).send({ error: "Unknown game" });
    // A guest in a private window links to nobody, so their run would be a free look at the
    // answer that withoutTippedOffScore can't see.
    if (info.solo?.daily && actor.kind === "guest")
      return reply.status(403).send({ error: "Sign up to play today's word. It only takes a moment.", signup: true });
    const visibility = String(body.visibility ?? "private").trim();
    if (visibility !== "private" && visibility !== "network" && visibility !== "public")
      return reply.status(400).send({ error: "visibility must be private, network or public" });
    if (visibility === "public" && actor.kind === "guest")
      return reply.status(403).send({ error: "Sign up to start a public match. It only takes a moment.", signup: true });
    const wanted = body.board === undefined || body.board === null ? null : String(body.board);
    if (wanted !== null && !info.boards?.includes(wanted)) return reply.status(400).send({ error: "Unknown board" });
    const board = info.solo?.daily ? utcDayBoard(Date.now()) : (wanted ?? info.boards?.[0] ?? null);
    const turnSeconds = body.turn === undefined || body.turn === null ? null : Number(body.turn);
    if (turnSeconds !== null && (!info.turnClock || !(TURN_CHOICES as readonly number[]).includes(turnSeconds)))
      return reply.status(400).send({ error: "Pick a time per turn from the list" });
    const stake = body.stake === undefined || body.stake === null ? 0 : Number(body.stake);
    if (stake !== 0) {
      if (!info.stakes) return reply.status(400).send({ error: "This game isn't played for coins" });
      if (actor.kind === "guest") return reply.status(403).send({ error: "Sign up to play for coins", signup: true });
      if (!Number.isInteger(stake) || stake < MIN_BET || stake > MAX_BET)
        return reply.status(400).send({ error: `Stakes are ${MIN_BET} to ${MAX_BET} coins` });
      if (actor.kind === "user") {
        const refused = await coinMoveRefused(actor.id, [], "stake", stake);
        if (refused) return reply.status(403).send({ error: refused });
      }
    }
    if (visibility === "public" && actor.kind === "user" && !(await mayPostCard(actor, req, reply))) return;
    try {
      // A game that can be played alone has nothing to wait for, unless it was opened as a room.
      const startNow = info.engine.seats[1] === 1 || (!!info.solo && body.visibility === undefined);
      const out = createMatch(actor, game, visibility, board, stake, turnSeconds, parseRoll(body.roll), startNow);
      if (out.after) publish(out);
      if (out.card) announceCard(out.card);
      if (visibility === "network") rememberNearby(out.row.id, nearbyKey(req, body.site));
      if (out.row.status === "lobby") rememberSeatNet(req, out.row.id, actor);
      return reply.send({ match: publicMatch(out.row, out.seats, out.seat) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // By code, or by id for a match anyone may find. A private room's id doesn't open it:
  // the thread of one is public, and its name carries the id.
  fastify.post("/api/play/join", rate(30), async (req, reply) => {
    const actor = await gate(req, reply);
    if (!actor || addressLimited(req, reply)) return;
    const body = (req.body ?? {}) as { code?: unknown; id?: unknown; roll?: unknown; site?: unknown; stake?: unknown };
    let row: { id: string; visibility: string } | undefined;
    if (body.code !== undefined) {
      const code = normalizeCode(body.code);
      if (!code) return reply.status(400).send({ error: "Codes are 5 letters and numbers" });
      row = db
        .select({ id: playMatches.id, visibility: playMatches.visibility })
        .from(playMatches)
        .where(and(eq(playMatches.code, code), LIVE))
        .get();
      if (!row) return reply.status(404).send({ error: "No game with that code. Check it with whoever shared it." });
    } else {
      row = db
        .select({ id: playMatches.id, visibility: playMatches.visibility })
        .from(playMatches)
        .where(eq(playMatches.id, String(body.id ?? "")))
        .get();
      if (!row || row.visibility === "private") return reply.status(404).send({ error: "That game has ended" });
      // A nearby room's id only opens it from the network it's listed on.
      if (row.visibility === "network" && nearbyNetOf.get(row.id) !== nearbyKey(req, body.site))
        return reply.status(404).send({ error: "That game has ended" });
    }
    const denied = await joinDenied(row.id, actor);
    if (denied) return reply.status(403).send({ error: denied });
    try {
      const out = joinMatch(row.id, actor, parseRoll(body.roll), body.stake);
      if (out.seat !== null) publish(out);
      if (out.seat !== null && out.row.status === "lobby") rememberSeatNet(req, out.row.id, actor);
      return reply.send({ match: publicMatch(out.row, out.seats, out.seat) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // The polling path for the networks that block websockets; with ?since= it answers
  // "nothing moved" without building a view.
  fastify.get("/api/play/:id", rate(120), async (req, reply) => {
    const actor = await gate(req, reply);
    if (!actor) return;
    const { id } = req.params as { id: string };
    const q = req.query as { since?: unknown; c?: unknown };
    const staff = await isStaff(actor);
    const row = readMatch(db, id);
    if (!row) return reply.status(404).send({ error: "That game has ended" });
    const seats = readSeats(db, id);
    if (!canWatch(row, seats, actor, q.c, staff)) return reply.status(404).send({ error: "That game has ended" });
    if (q.since !== undefined && Number(q.since) === row.version) return reply.send({ unchanged: true });
    return reply.send({ match: publicMatch(row, seats, seatOf(seats, actor)?.seat ?? null) });
  });

  fastify.post("/api/play/:id/start", rate(30), async (req, reply) => {
    const actor = await gate(req, reply);
    if (!actor) return;
    const { id } = req.params as { id: string };
    const linked = await anyLinked(readSeats(db, id));
    const now = Date.now();
    try {
      const out = inTx((tx) => {
        const row = readMatch(tx, id);
        if (!row) throw new PlayError(404, "That game has ended");
        const seats = readSeats(tx, id);
        const mine = seatOf(seats, actor);
        if (mine?.seat !== 0) throw new PlayError(403, "Only the host can start the game");
        if (row.status !== "lobby") throw new PlayError(409, "This game has already started");
        const info = gameInfo(row.game);
        if (info && seats.length < info.engine.seats[0])
          throw new PlayError(409, `This game needs at least ${info.engine.seats[0]} players`);
        return begin(tx, row, seats, now, linked);
      });
      publish(out);
      return reply.send({ match: publicMatch(out.row, out.seats, 0) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // 600 a minute: a hard minesweeper board is hundreds of clicks, and being throttled
  // mid-run would lose it.
  fastify.post("/api/play/:id/act", rate(600), async (req, reply) => {
    const actor = await gate(req, reply);
    if (!actor) return;
    const { id } = req.params as { id: string };
    const input = (req.body as { input?: unknown } | null)?.input;
    if (JSON.stringify(input ?? null).length > MAX_INPUT_BYTES) return reply.status(400).send({ error: "That move is too long" });
    const now = Date.now();
    try {
      const out = inTx((tx) => {
        const row = readMatch(tx, id);
        if (!row) throw new PlayError(404, "That game has ended");
        const seats = readSeats(tx, id);
        const mine = seatOf(seats, actor);
        if (!mine) throw new PlayError(403, "You're not in this game");
        if (row.status !== "active") throw new PlayError(409, "This game isn't being played right now");
        const info = gameInfo(row.game);
        if (!info) throw new PlayError(409, "That game isn't available right now");
        const state = JSON.parse(row.state);
        // A click that lands after the deadline settles the timeout the sweeper hasn't
        // got to yet, so a late move can never beat the clock.
        if (row.deadlineAt && Date.parse(row.deadlineAt) <= now)
          return { ...applyStep(tx, row, seats, info.engine.tick(state, secureRng, now), now), seat: mine.seat, late: true };
        const step = info.engine.act(state, mine.seat, input ?? null, secureRng, now);
        if (typeof step === "string") throw new PlayError(400, step);
        tx.update(playMatches).set({ actedAt: iso(now) }).where(eq(playMatches.id, id)).run();
        return { ...applyStep(tx, row, seats, step, now), seat: mine.seat, late: false };
      });
      const row = await withoutTippedOffScore(out.row, out.seats);
      publish({ ...out, row });
      const match = publicMatch(row, out.seats, out.seat);
      if (out.late) return reply.status(409).send({ error: "Time's up", match });
      return reply.send({ match });
    } catch (err) {
      return fail(reply, err);
    }
  });

  fastify.post("/api/play/:id/leave", rate(30), async (req, reply) => {
    const actor = await gate(req, reply);
    if (!actor) return;
    try {
      publish(leaveMatch((req.params as { id: string }).id, actor));
      return reply.send({ ok: true });
    } catch (err) {
      return fail(reply, err);
    }
  });

  fastify.post("/api/play/:id/kick", rate(30), async (req, reply) => {
    const actor = await gate(req, reply);
    if (!actor) return;
    const { id } = req.params as { id: string };
    const seat = Number((req.body as { seat?: unknown } | null)?.seat);
    const now = Date.now();
    try {
      const out = inTx((tx) => {
        const row = readMatch(tx, id);
        if (!row) throw new PlayError(404, "That game has ended");
        const seats = readSeats(tx, id);
        if (seatOf(seats, actor)?.seat !== 0) throw new PlayError(403, "Only the host can remove someone");
        if (row.status !== "lobby") throw new PlayError(409, "This game has already started");
        const gone = seats.find((s) => s.seat === seat && s.seat !== 0);
        if (!gone) throw new PlayError(400, "They've already gone");
        const kicked = [...(JSON.parse(row.kicked) as string[]), seatIdentity(gone)];
        return { ...removeFromLobby(tx, row, seats, gone, now, { kicked: JSON.stringify(kicked) }), gone };
      });
      broadcast(seatKey(id, out.gone), { type: "play_end", reason: "kicked" });
      publish(out);
      return reply.send({ match: publicMatch(out.row, out.seats, 0) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Opens a code room's public thread, the first time someone signed in wants to type.
  // A public match already has one. Nobody types anywhere that can't be read by everyone
  // in #playables, or a code room would be a way round the rules on direct messages.
  fastify.post("/api/play/:id/thread", rate(10), async (req, reply) => {
    const actor = await gate(req, reply);
    if (!actor) return;
    if (actor.kind === "guest")
      return reply.status(403).send({ error: "Sign up to type in match threads", signup: true });
    const { id } = req.params as { id: string };
    // Only the call that would post the card: reading an open thread's name is free.
    if (!readMatch(db, id)?.thread && !(await mayPostCard(actor, req, reply))) return;
    const now = Date.now();
    try {
      const out = inTx((tx) => {
        const row = readMatch(tx, id);
        if (!row || !isLive(row.status)) throw new PlayError(404, "That game has ended");
        const seats = readSeats(tx, id);
        if (!seatOf(seats, actor)) throw new PlayError(403, "You're not in this game");
        if (row.thread) return { row, seats, card: null };
        return { ...openThread(tx, row, seats, now), seats };
      });
      if (out.card) {
        announceCard(out.card);
        publish(out);
      }
      return reply.send({ thread: out.row.thread });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Friends only: a stranger can find a public match, and shouldn't be able to pull
  // someone into a private room. Vague on purpose, like friend requests.
  fastify.post("/api/play/:id/invite", rate(20), async (req, reply) => {
    const actor = await gate(req, reply);
    if (!actor) return;
    if (actor.kind === "guest") return reply.status(403).send({ error: "Sign up to invite friends", signup: true });
    const { id } = req.params as { id: string };
    const username = String((req.body as { username?: unknown } | null)?.username ?? "").trim().replace(/^@/, "");
    const row = readMatch(db, id);
    if (!row || row.status !== "lobby") return reply.status(409).send({ error: "This game has already started" });
    if (!seatOf(readSeats(db, id), actor)) return reply.status(403).send({ error: "You're not in this game" });
    const [target] = await db.select({ id: users.id }).from(users).where(eq(users.username, username)).limit(1);
    if (!target || !(await areFriends(actor.id, target.id)) || (await isBlockedEither(actor.id, target.id)))
      return reply.status(404).send({ error: "You can only invite your friends" });
    broadcast(`user:${target.id}`, {
      type: "play_invite",
      matchId: id,
      code: row.code,
      // The title rides along so the toast, which every visitor loads, needs no game table.
      title: playGameTitle(row.game),
      from: actor.user.username,
    });
    return reply.send({ ok: true });
  });

  // Preset phrases and emoji, by number: there is no free text here to moderate, and no
  // row either, since a quick reaction is only worth anything as it happens.
  fastify.post("/api/play/:id/say", rate(20), async (req, reply) => {
    const actor = await gate(req, reply);
    if (!actor) return;
    const { id } = req.params as { id: string };
    const phrase = Number((req.body as { phrase?: unknown } | null)?.phrase);
    if (!Number.isInteger(phrase) || phrase < 0 || phrase >= QUICK_CHAT_MAX)
      return reply.status(400).send({ error: "Pick a phrase" });
    const seats = readSeats(db, id);
    const mine = seatOf(seats, actor);
    if (!mine) return reply.status(403).send({ error: "You're not in this game" });
    const frame = { type: "play_say", seat: mine.seat, phrase };
    for (const s of seats) if (!s.leftAt) broadcast(seatKey(id, s), frame);
    broadcast(specKey(id), frame);
    return reply.send({ ok: true });
  });

  // Server to client only: moves go over HTTP, like the casino, so they share its rate
  // limits and ban checks. Every open sends the whole view, so a reconnect needs no gap
  // logic. A socket that must not retry gets play_end, not a close code, because
  // openLiveSocket retries after any close.
  fastify.get("/api/play/:id/stream", { websocket: true, ...rate(60) }, async (socket, req) => {
    const end = (reason: string) => {
      socket.send(JSON.stringify({ type: "play_end", reason }));
      socket.close(1000);
    };
    const who = await playActor(req);
    if ("error" in who) return end("unauthorized");
    if (!(await playOpenTo(who.actor))) return end("closed");
    const { id } = req.params as { id: string };
    const { c } = req.query as { c?: unknown };
    const staff = await isStaff(who.actor);
    // Read after the last await and attached in the same tick, so no frame falls between.
    const row = readMatch(db, id);
    if (!row) return end("gone");
    const seats = readSeats(db, id);
    if (!canWatch(row, seats, who.actor, c, staff)) return end("gone");
    const identity = identityOf(who.actor);
    const address = ipNetKey(realClientIp(req));
    // The page keeps polling, which is what a blocked network does anyway.
    if (!takeSocket(identity, address)) return end("busy");
    const mine = seatOf(seats, who.actor);
    attachSocket(socket, mine ? seatKey(id, mine) : specKey(id), { onClose: () => releaseSocket(identity, address) });
    socket.send(JSON.stringify({ type: "play_view", match: publicMatch(row, seats, mine?.seat ?? null) }));
  });
}
