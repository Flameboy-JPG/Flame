import { createHash } from "crypto";
import { and, asc, desc, eq, gte, inArray, lte } from "drizzle-orm";
import { db } from "../../data/db";
import { chessReviews, playRatings, riskEvents, users, type playMatches, type playSeats } from "../../data/schema";
import { isSameMachine } from "../coinGuard";
import { recordRiskEvent } from "../intelligence";
import { findStrongAltLinks } from "../userDevices";
import type { ChessState } from "./chess";
import { REVIEW_MIN_PLIES, SUSPECT_SCORE, riskScore, sumNumbers, type SideNumbers } from "./review";
import type { ReviewJob, ReviewResult, ReviewSide } from "./reviewWorker";

// The main thread's half of the fair play review: what to run next, writing what comes back,
// and once a day adding it up. Every statement here is on the chat thread, so each is short
// and the search itself stays in reviewWorker.ts. Nothing here touches a player: a flag is a
// risk event for staff to read, and no ban exists yet.

/** A score is built from this long, so how old a game can be and still count against someone. */
export const REVIEW_KEEP_MS = 180 * 86_400_000;
const POLL_MS = 30_000;
/** How long to leave it when there's no engine: a failed start each poll would only be noise. */
const DOWN_PAUSE_MS = 10 * 60_000;
const MAX_TRIES = 3;
const DAY_MS = 86_400_000;

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type NumberRow = Pick<typeof chessReviews.$inferSelect, "counted" | "near" | "slips" | "t1" | "t3" | "acpl" | "hardSeen" | "hardHit" | "blunders">;

const iso = (ms: number) => new Date(ms).toISOString();

/** In the transaction that ended the game, so a ranked game can't finish without being queued. */
export function queueChessReview(tx: DbTx, row: typeof playMatches.$inferSelect, seats: (typeof playSeats.$inferSelect)[], now: number) {
  const state = JSON.parse(row.state) as ChessState;
  if (state.moves.length < REVIEW_MIN_PLIES) return;
  const accounts = seats.filter((s) => s.userId);
  if (accounts.length !== 2) return;
  const before = (s: (typeof seats)[number]) => {
    const held = tx.select({ rating: playRatings.rating }).from(playRatings).where(and(eq(playRatings.userId, s.userId!), eq(playRatings.game, row.game))).get();
    return held ? held.rating - (s.ratingDelta ?? 0) : null;
  };
  const ratings = accounts.map(before);
  accounts.forEach((s, i) => {
    tx.insert(chessReviews)
      .values({
        matchId: row.id,
        seat: s.seat,
        userId: s.userId!,
        white: s.seat === state.white,
        moves: JSON.stringify(state.moves),
        spent: state.spent ? JSON.stringify(state.spent) : null,
        rating: ratings[i],
        oppRating: ratings[1 - i],
        place: s.place,
        at: iso(now),
      })
      .onConflictDoNothing()
      .run();
  });
}

/** The oldest game waiting, or null. */
export function nextReviewJob(): ReviewJob | null {
  const row = db.select({ matchId: chessReviews.matchId, moves: chessReviews.moves }).from(chessReviews).where(eq(chessReviews.status, "queued")).orderBy(asc(chessReviews.at)).limit(1).get();
  return row ? { matchId: row.matchId, moves: JSON.parse(row.moves) as string[] } : null;
}

const sideFields = (side: ReviewSide, engine: string) => {
  const { plies, ...numbers } = side;
  return { ...numbers, plies: JSON.stringify(plies), engine, status: "done" };
};

export function saveReview(result: Extract<ReviewResult, { ok: true }>) {
  db.transaction((tx) => {
    for (const [white, side] of [[true, result.white], [false, result.black]] as const)
      tx.update(chessReviews)
        .set(sideFields(side, result.engine))
        .where(and(eq(chessReviews.matchId, result.matchId), eq(chessReviews.white, white)))
        .run();
  });
}

export function failReview(matchId: string) {
  db.update(chessReviews).set({ status: "failed" }).where(eq(chessReviews.matchId, matchId)).run();
}

export const pruneChessReviews = (now: number) => db.delete(chessReviews).where(lte(chessReviews.at, iso(now - REVIEW_KEEP_MS))).run();

const numbersOf = (r: NumberRow): SideNumbers => ({
  counted: r.counted ?? 0,
  near: r.near ?? 0,
  slips: r.slips ?? 0,
  t1: r.t1 ?? 0,
  t3: r.t3 ?? 0,
  acpl: r.acpl ?? 0,
  hardSeen: r.hardSeen ?? 0,
  hardHit: r.hardHit ?? 0,
  blunders: r.blunders ?? 0,
});

const NUMBER_COLUMNS = {
  counted: chessReviews.counted,
  near: chessReviews.near,
  slips: chessReviews.slips,
  t1: chessReviews.t1,
  t3: chessReviews.t3,
  acpl: chessReviews.acpl,
  hardSeen: chessReviews.hardSeen,
  hardHit: chessReviews.hardHit,
  blunders: chessReviews.blunders,
};

/** Oldest first, which is the order a score is added up in. */
const gamesOf = (ids: string[]) =>
  db
    .select({ ...NUMBER_COLUMNS, matchId: chessReviews.matchId })
    .from(chessReviews)
    .where(and(inArray(chessReviews.userId, ids), eq(chessReviews.status, "done")))
    .orderBy(asc(chessReviews.at))
    .all();

/** Who to add up: anyone with a game this recent. Longer than the week a backfill reaches
 * back, and than a week of the engine being down, so neither leaves anyone out. */
const SCORE_WINDOW_MS = 8 * DAY_MS;

/** Adds up everyone with a recent game and flags whoever is over the line. Only when their
 * numbers have moved, so a restart that runs it again adds nothing, and nor does someone who
 * has stopped playing. */
export async function runChessVerdicts(now = Date.now()): Promise<number> {
  const recent = db
    .selectDistinct({ userId: chessReviews.userId })
    .from(chessReviews)
    .where(and(eq(chessReviews.status, "done"), gte(chessReviews.at, iso(now - SCORE_WINDOW_MS))))
    .all();
  let flagged = 0;
  for (const { userId } of recent) {
    // This runs on the chat thread and these reads don't yield by themselves.
    await new Promise((resolve) => setImmediate(resolve));
    const own = gamesOf([userId]);
    // Most people sit at zero, and only someone above it is worth a walk of their devices.
    if (riskScore(own.map(numbersOf)) <= 0) continue;
    const linked = (await findStrongAltLinks(userId)).filter(isSameMachine).map((l) => l.id);
    // Same machine, same person as far as a score goes, so splitting games across alts is no use.
    const games = linked.length ? gamesOf([userId, ...linked]) : own;
    const numbers = games.map(numbersOf);
    const score = riskScore(numbers);
    if (score < SUSPECT_SCORE) continue;
    const last = db
      .select({ detail: riskEvents.detail })
      .from(riskEvents)
      .where(and(eq(riskEvents.userId, userId), eq(riskEvents.event, "chess_flag")))
      .orderBy(desc(riskEvents.id))
      .limit(1)
      .get();
    const held = JSON.parse(last?.detail ?? "{}") as { score?: number; games?: number };
    if (held.score === score && held.games === numbers.length) continue;
    const who = db.select({ username: users.username }).from(users).where(eq(users.id, userId)).get();
    await recordRiskEvent({
      event: "chess_flag",
      action: "log",
      userId,
      username: who?.username ?? null,
      // Always, for now: nothing happens to anyone until the numbers have been calibrated.
      enforced: false,
      signals: [],
      // In the detail, because the event's own score column is a 0 to 100 sign-up score.
      detail: { score, ...sumNumbers(numbers), linkedUserIds: linked },
    });
    flagged++;
  }
  return flagged;
}

/** When in a UTC day the verdicts run. A different time each day, so nobody can tell which
 * game tripped it, and the same time after a restart, so restarting can't skip a day. */
export function verdictTime(now: number): number {
  const dayStart = now - (now % DAY_MS);
  const offset = createHash("sha256").update(iso(dayStart)).digest().readUInt32BE(0) % DAY_MS;
  return dayStart + offset;
}

let started = false;

export function startChessReviews() {
  if (started) return;
  started = true;
  let worker: Worker;
  try {
    worker = new Worker(new URL("./reviewWorker.ts", import.meta.url));
    // Bun's Worker has unref (the DOM type doesn't say so): it must not hold shutdown open.
    (worker as Worker & { unref?: () => void }).unref?.();
  } catch (err) {
    console.error("[review] worker failed to start", err);
    return;
  }

  let busy = false;
  let pausedUntil = 0;
  let saidDown = false;
  let verdictDay = 0;
  const tries = new Map<string, number>();

  const pump = () => {
    if (busy || Date.now() < pausedUntil) return;
    const job = nextReviewJob();
    if (!job) return;
    busy = true;
    worker.postMessage(job);
  };

  worker.onmessage = (event: MessageEvent<ReviewResult>) => {
    busy = false;
    const result = event.data;
    try {
      if (result.ok) {
        saidDown = false;
        tries.delete(result.matchId);
        saveReview(result);
      } else if (result.down) {
        // Stockfish isn't there. Games wait for it, and nobody playing notices.
        pausedUntil = Date.now() + DOWN_PAUSE_MS;
        if (!saidDown) console.error("[review] no engine, so chess games are waiting:", result.error);
        saidDown = true;
        return;
      } else {
        console.error("[review] game failed", result.matchId, result.error);
        const count = (tries.get(result.matchId) ?? 0) + 1;
        tries.set(result.matchId, count);
        if (!result.again || count >= MAX_TRIES) {
          tries.delete(result.matchId);
          failReview(result.matchId);
        }
      }
      pump();
    } catch (err) {
      console.error("[review] couldn't save a result", err);
    }
  };
  // ponytail: everything the worker does is caught inside it, so this is Bun itself failing, and
  // a worker that has died stays dead until the next restart. Games only wait. Start a new one
  // here if this log line ever shows up.
  worker.onerror = (event) => {
    busy = false;
    console.error("[review] worker error", event.message);
  };

  const timer = setInterval(() => {
    try {
      pump();
      const now = Date.now();
      const day = now - (now % DAY_MS);
      if (verdictDay !== day && now >= verdictTime(now)) {
        verdictDay = day;
        void runChessVerdicts(now).catch((err) => console.error("[review] verdicts failed", err));
      }
    } catch (err) {
      console.error("[review] poll failed", err);
    }
  }, POLL_MS);
  timer.unref?.();
}
