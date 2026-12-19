import { RTP, pay } from "../casino";

// The money and rating sums of Playables, with no database, so a test can walk them.

/** A first solo finish each UTC day, under the ordinary daily earn cap. */
export const DAILY_REWARD = 25;
/** Top three on each solo board each week. A fixed number of prizes, so the coins this
 * can create are capped however many alts exist. */
export const WEEKLY_PRIZES = [500, 250, 100] as const;
export const PRIZE_MIN_ACCOUNT_AGE_MS = 14 * 86_400_000;
export const RATED_PER_PAIR_PER_DAY = 3;
export const START_RATING = 1000;
export const RATING_FLOOR = 100;
export const RATING_K = 32;
/** A rating means little before this many games, so it stays off the board. */
export const BOARD_MIN_GAMES = 10;

/** Each seat's share of a pot of `stake` each. Winners split it less the 10% burned, as
 * in casino versus games, so playing for coins can only ever remove coins overall. If
 * everyone tied nothing was won or lost, so everyone just gets their stake back. */
export function settle(stake: number, places: readonly number[]): number[] {
  if (stake <= 0) return places.map(() => 0);
  const winners = places.filter((p) => p === 1).length;
  if (winners === places.length) return places.map(() => stake);
  const each = pay(stake, (places.length * RTP) / Math.max(winners, 1));
  return places.map((p) => (p === 1 ? each : 0));
}

/** The first seat's rating change; the second seat's is its negative. `score` is 1 for a
 * win, 0 for a loss and 0.5 for a draw. */
export function eloChange(a: number, b: number, score: number): number {
  const expected = 1 / (1 + 10 ** ((b - a) / 400));
  return Math.round(RATING_K * (score - expected));
}

export function utcDayStart(now: number): string {
  const d = new Date(now);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())).toISOString();
}

/** Today's date as a board name, for a puzzle everyone gets once a UTC day. */
export const utcDayBoard = (now: number) => utcDayStart(now).slice(0, 10);

/** The last full Monday-to-Monday UTC week before `now`. `key` names it. */
export function lastFullWeek(now: number): { from: string; to: string; key: string } {
  const d = new Date(now);
  const sinceMonday = (d.getUTCDay() + 6) % 7;
  const monday = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - sinceMonday);
  const start = new Date(monday - 7 * 86_400_000).toISOString();
  return { from: start, to: new Date(monday).toISOString(), key: start.slice(0, 10) };
}

/** An order-free name for two accounts, for counting their games together. */
export const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
