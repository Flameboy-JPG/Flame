import type { FastifyInstance } from "fastify";
import { sqlite } from "../data/db";
import { getUserFromAccessToken } from "../lib/auth";
import { CHERRIBOT_ID } from "../lib/cherribot";
import {
  BOARDS,
  LEADERBOARD_SIZE,
  competitionRanks,
  parseLeaderboardQuery,
  periodCutoff,
  type BoardId,
  type Period,
} from "../lib/leaderboard";
import { DELETED_USER_ID } from "../lib/retireUser";
import { LruCache } from "../lib/userCache";

export const LEADERBOARD_TTL_MS = 60_000;

type Entry = { userId: string; value: number };
export type LeaderboardRow = {
  rank: number;
  user: { id: string; username: string; display: string; pfp: string };
  value: number;
};
type Built = {
  at: number;
  rows: LeaderboardRow[];
  /** Everyone on the board, for the caller's own place: their index into
   * `values` and `ranks`. */
  index: Map<string, number>;
  values: number[];
  ranks: number[];
};

// casino_games has no foreign key to users, and the dev database already holds
// achievements whose account is gone (foreign keys are not enforced on every
// connection), so a board would rank people nobody can open. The join drops
// them: one primary-key probe per player, not per row. CROSS JOIN keeps the
// grouped rows on the outside; left to itself the planner walked every user.
const existing = (grouped: string) =>
  `SELECT g.userId, g.value FROM (${grouped}) g CROSS JOIN users u ON u.id = g.userId ORDER BY g.value DESC, g.userId`;

// Each board is one aggregate, run at most once a minute per board and period
// however many people have the page open. bun:sqlite is synchronous, so the
// build blocks the process while it runs: every query below reads a partial or
// covering index added for it in db/migrate.ts (users_coins_idx,
// coin_ledger_casino_idx, casino_games_big_win_idx, casino_games_winner_idx,
// achievements_unlocked_idx) rather than the tables. Chat messages and music
// listening are not boards for that reason: both are a walk over millions of
// rows with no cheap way round it.
//
// Versus wins and the biggest win are read off casino_games generically, by
// winner_id and opponent_id, never by a list of game names, so a new versus
// game is counted the day it ships.
function aggregate(board: BoardId, since: string | null): Entry[] {
  const after = since ? " AND created_at >= ?1" : "";
  const settledAfter = since ? " AND settled_at >= ?1" : "";
  const args = since ? [since] : [];
  switch (board) {
    case "coins":
      return sqlite
        .query("SELECT id AS userId, coins AS value FROM users WHERE coins > 0 ORDER BY coins DESC, id")
        .all() as Entry[];
    case "casino_net":
      // Bets are negative ledger rows, payouts and refunds positive, so the sum
      // is what the casino has given or taken. The range on reason is the
      // partial index's own condition, which is what lets SQLite use it.
      return sqlite
        .query(
          existing(`SELECT user_id AS userId, SUM(delta) AS value FROM coin_ledger
           WHERE reason >= 'casino:' AND reason < 'casino;'${after}
           GROUP BY user_id HAVING value != 0`),
        )
        .all(...args) as Entry[];
    case "casino_big_win":
      // Profit on one settled game: a solo game paid back more than its stake,
      // or a versus game someone won. A versus draw also pays out more than one
      // stake in total (two refunds), so it is kept out by winner_id.
      return sqlite
        .query(
          existing(`SELECT COALESCE(winner_id, user_id) AS userId, MAX(payout - stake) AS value
           FROM casino_games
           WHERE status = 'settled' AND payout > stake AND (opponent_id IS NULL OR winner_id IS NOT NULL)${settledAfter}
           GROUP BY COALESCE(winner_id, user_id)`),
        )
        .all(...args) as Entry[];
    case "versus_wins":
      return sqlite
        .query(
          existing(`SELECT winner_id AS userId, COUNT(*) AS value FROM casino_games
           WHERE winner_id IS NOT NULL${settledAfter}
           GROUP BY winner_id`),
        )
        .all(...args) as Entry[];
    case "achievements":
      return sqlite
        .query(
          existing(`SELECT user_id AS userId, COUNT(*) AS value FROM achievements
           ${since ? "WHERE unlocked_at >= ?1 " : ""}GROUP BY user_id`),
        )
        .all(...args) as Entry[];
  }
}

/** Accounts that never appear: banned, waiting to be deleted, and the
 * placeholder and bot accounts. A handful of rows, read through the partial
 * ban index. */
export function excludedIds(now: number): Set<string> {
  const rows = sqlite
    .query(
      `SELECT id FROM users WHERE chat_banned_until IS NOT NULL AND chat_banned_until > ?1
       UNION SELECT user_id AS id FROM account_deletions WHERE status IN ('pending', 'approved')`,
    )
    .all(new Date(now).toISOString()) as { id: string }[];
  const out = new Set(rows.map((r) => r.id));
  out.add(DELETED_USER_ID);
  out.add(CHERRIBOT_ID);
  return out;
}

export function profiles(ids: string[]): Map<string, LeaderboardRow["user"]> {
  if (!ids.length) return new Map();
  const rows = sqlite
    .query(`SELECT id, username, display, pfp FROM users WHERE id IN (${ids.map(() => "?").join(",")})`)
    .all(...ids) as LeaderboardRow["user"][];
  return new Map(rows.map((r) => [r.id, r]));
}

export function buildLeaderboard(board: BoardId, period: Period, now = Date.now()): Built {
  const excluded = excludedIds(now);
  const kept = aggregate(board, periodCutoff(period, now)).filter((e) => !excluded.has(e.userId));
  const values = kept.map((e) => Number(e.value));
  const ranks = competitionRanks(values);
  const top = kept.slice(0, LEADERBOARD_SIZE);
  const known = profiles(top.map((e) => e.userId));
  const rows = top.flatMap((e, i) => {
    const user = known.get(e.userId);
    return user ? [{ rank: ranks[i], user, value: values[i] }] : [];
  });
  return { at: now, rows, index: new Map(kept.map((e, i) => [e.userId, i])), values, ranks };
}

// Not about a user (fifth argument), so a profile edit elsewhere does not
// throw every board away; a renamed account shows within the minute.
const boards = new LruCache<Built>("leaderboards", 32, LEADERBOARD_TTL_MS, Date.now, false);

export async function leaderboardRoutes(fastify: FastifyInstance) {
  fastify.get(
    "/api/leaderboard",
    { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const parsed = parseLeaderboardQuery(req.query);
      if ("error" in parsed) return reply.status(400).send({ error: parsed.error });
      const { board, period } = parsed;
      const key = `${board}:${period}`;
      let built = boards.get(key);
      if (!built) {
        built = buildLeaderboard(board, period);
        boards.set(key, built);
      }
      // Signing in is optional: a guest sees the board without a place on it.
      const me = await getUserFromAccessToken(req).catch(() => null);
      const at = me ? built.index.get(me.id) : undefined;
      return reply.send({
        board,
        period,
        periods: BOARDS[board].periods,
        updatedAt: new Date(built.at).toISOString(),
        rows: built.rows,
        me: at === undefined ? null : { rank: built.ranks[at], value: built.values[at] },
      });
    },
  );
}
