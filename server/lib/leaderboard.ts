// Pure pieces of the leaderboards (routes/leaderboard.ts): which boards and
// periods exist, reading a request's query, and turning a sorted list of
// values into ranks. No database here, so the test needs none.

export const BOARDS = {
  coins: { periods: ["all"] },
  casino_net: { periods: ["all", "week"] },
  casino_big_win: { periods: ["all", "week"] },
  versus_wins: { periods: ["all", "week"] },
  achievements: { periods: ["all", "week"] },
} as const satisfies Record<string, { periods: readonly Period[] }>;

export type BoardId = keyof typeof BOARDS;
export type Period = "all" | "week";

export const BOARD_IDS = Object.keys(BOARDS) as BoardId[];
export const LEADERBOARD_SIZE = 50;
export const WEEK_MS = 7 * 24 * 60 * 60_000;

export function isBoardId(id: string): id is BoardId {
  return Object.prototype.hasOwnProperty.call(BOARDS, id);
}

/** The board and period a query asks for, or the 400 to send. The period
 * defaults to the board's first; one the board does not keep (a week of coin
 * balances means nothing) is refused rather than quietly answered all-time. */
export function parseLeaderboardQuery(
  query: unknown,
): { board: BoardId; period: Period } | { error: string } {
  const q = (query ?? {}) as Record<string, unknown>;
  const board = String(q.board ?? "").trim();
  if (!isBoardId(board)) return { error: `board must be one of ${BOARD_IDS.join(", ")}` };
  const periods: readonly Period[] = BOARDS[board].periods;
  const period = String(q.period ?? periods[0]).trim();
  if (!periods.includes(period as Period))
    return { error: `period must be one of ${periods.join(", ")} for this board` };
  return { board, period: period as Period };
}

/** Standard competition ranks ("1, 2, 2, 4") for values already sorted from
 * highest to lowest: a tie shares the better rank, and the next value skips
 * the places the tie took. */
export function competitionRanks(sortedDesc: readonly number[]): number[] {
  const ranks: number[] = [];
  for (let i = 0; i < sortedDesc.length; i++)
    ranks.push(i > 0 && sortedDesc[i] === sortedDesc[i - 1] ? ranks[i - 1] : i + 1);
  return ranks;
}

/** ISO cutoff for a period, or null for all time. */
export function periodCutoff(period: Period, now: number): string | null {
  return period === "week" ? new Date(now - WEEK_MS).toISOString() : null;
}
