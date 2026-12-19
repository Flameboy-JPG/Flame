/** What GET /api/casino/stats/:userId returns. */
export interface CasinoStats {
  userId: string;
  username: string;
  games: number;
  wins: number;
  net: number;
  biggestWin: number;
  byGame: Record<string, { games: number; wins: number; net: number }>;
}

const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toLocaleString("en-US")}`;

/** One line for a flash. The sign is a real minus so it can't read as a hyphen. */
export function casinoStatsLine(s: Pick<CasinoStats, "games" | "wins" | "net" | "biggestWin">): string {
  if (!s.games) return "No casino games yet";
  const games = `${s.games.toLocaleString("en-US")} ${s.games === 1 ? "game" : "games"}`;
  const wins = `${s.wins.toLocaleString("en-US")} ${s.wins === 1 ? "win" : "wins"}`;
  const best = s.biggestWin > 0 ? ` · biggest win ${signed(s.biggestWin)}` : "";
  return `${games} · ${wins} · net ${signed(s.net)}${best}`;
}

export const casinoNet = signed;
