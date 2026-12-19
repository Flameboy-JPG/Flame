/** One settled game from one player's side: what the ledger moved for them on it. */
export type StatRow = { game: string; net: number };
export type GameStats = { games: number; wins: number; net: number };
export type CasinoStats = GameStats & { biggestWin: number; byGame: Record<string, GameStats> };

/** Per-user casino totals. `net` comes from the ledger rows of each game (bets, the
 * accept escrow, doubles, payouts and refunds), so a doubled blackjack hand or a 1v1
 * draw refund counts at what it really cost. A win is a game that paid back more than
 * went in; a cashed-out mines game below 1x is a loss, as it is to the wallet. */
export function summarizeStats(rows: StatRow[]): CasinoStats {
  const out: CasinoStats = { games: 0, wins: 0, net: 0, biggestWin: 0, byGame: {} };
  for (const { game, net } of rows) {
    const g = (out.byGame[game] ??= { games: 0, wins: 0, net: 0 });
    for (const t of [out, g]) {
      t.games++;
      t.net += net;
      if (net > 0) t.wins++;
    }
    if (net > out.biggestWin) out.biggestWin = net;
  }
  return out;
}
