// The boards GET /api/leaderboard answers, in the order the page lists them,
// and how each one's value reads. Ids and periods match BOARDS in
// server/lib/leaderboard.ts; the server refuses anything else with a 400.

export type LeaderboardPeriod = "all" | "week";

export const LEADERBOARD_BOARDS = [
  { id: "coins", label: "Coins", unit: "coins", periods: ["all"] },
  { id: "casino_net", label: "Casino net", unit: "net", periods: ["all", "week"] },
  { id: "casino_big_win", label: "Biggest win", unit: "won", periods: ["all", "week"] },
  { id: "versus_wins", label: "1v1 wins", unit: "wins", periods: ["all", "week"] },
  { id: "achievements", label: "Achievements", unit: "unlocked", periods: ["all", "week"] },
] as const satisfies readonly {
  id: string;
  label: string;
  unit: string;
  periods: readonly LeaderboardPeriod[];
}[];

export type LeaderboardBoard = (typeof LEADERBOARD_BOARDS)[number]["id"];

export interface LeaderboardRow {
  rank: number;
  user: { id: string; username: string; display: string; pfp: string };
  value: number;
}

export interface LeaderboardResponse {
  board: LeaderboardBoard;
  period: LeaderboardPeriod;
  periods: LeaderboardPeriod[];
  updatedAt: string;
  rows: LeaderboardRow[];
  me: { rank: number; value: number } | null;
}

export function boardInfo(id: string) {
  return LEADERBOARD_BOARDS.find((b) => b.id === id) ?? LEADERBOARD_BOARDS[0];
}

/** A board's value as the page shows it. Net winnings carry their sign, since
 * a loss is a value there too; everything else is a plain count. */
export function formatLeaderboardValue(board: LeaderboardBoard, value: number): string {
  const n = Math.round(value);
  const digits = Math.abs(n).toLocaleString("en-US");
  if (board === "casino_net") return n > 0 ? `+${digits}` : n < 0 ? `−${digits}` : "0";
  return n < 0 ? `−${digits}` : digits;
}

/** Fixed to en-US like the values, so a rank reads the same as the number
 * beside it whatever the browser's locale groups digits with. */
export function rankLabel(rank: number): string {
  return `#${rank.toLocaleString("en-US")}`;
}
