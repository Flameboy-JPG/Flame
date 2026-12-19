import { randomInt } from "node:crypto";
import { USERNAME_REGEX } from "../config/constants";
import { BJ_WIN_PAY, bjAct, bjMult, bjStart, drawCard, handTotal, type BjState } from "./blackjack";
import {
  MS_CELLS,
  MS_COLS,
  MS_MAX_MS,
  MS_MINES,
  MS_SAFE,
  msCells,
  msFlag,
  msReveal,
  msStart,
  type MsEnd,
  type MsSeat,
  type MsState,
} from "./minesweeper";

export const RTP = 0.9;
export const MIN_BET = 10;
export const MAX_BET = 5_000;
export const MAX_PAYOUT = 5_000_000;
/** [from, kept]: the part of a multiplier above `from` pays at `kept`, up to the next band.
 * Banded like income tax so a higher multiplier never pays less than a lower one. */
export const TAX_BANDS: readonly (readonly [number, number])[] = [
  [10, 0.85],
  [100, 0.7],
];
export const SOLO_IDLE_MS = 10 * 60_000;
export const CHALLENGE_MS = 5 * 60_000;
export const TURN_MS = 60_000;
export const RPS_TURN_MS = 45_000;
export const MAX_LIVE_MATCHES = 3;
export const CRASH_BETTING_MS = 10_000;
/** Per ms: 2x at 11.6s, 10x at 38s, 1000x at 115s. */
export const CRASH_GROWTH = 0.00006;
export const CRASH_MAX = 1000;
export const MAX_COMMAND_LEN = 100;
export const KENO_NUMBERS = 40;
export const KENO_DRAWN = 10;
export const KENO_MAX_PICKS = 10;
/** Quick pick when /keno names no numbers. */
export const KENO_QUICK = 5;
/** Skips are free, so the chain needs an end or a hi-lo row could grow without bound. */
export const HILO_MAX_CARDS = 52;

/** Uniform integer in [0, n). Engines take one so tests can seed it; never Math.random. */
export type Rng = (n: number) => number;
export const secureRng: Rng = (n) => randomInt(n);
// randomInt refuses ranges of 2^48 or more, so the 48 bits come from two 24-bit draws.
export const unit = (rng: Rng = secureRng) => (rng(2 ** 24) * 2 ** 24 + rng(2 ** 24)) / 2 ** 48;

// The 1e-9 absorbs float noise (15 * 1.8 = 26.999999999999996) that would otherwise floor a
// coin away from the player. It can never round up a real fraction: stakes and multipliers
// are too coarse for one to sit within 1e-9 of an integer.
export const pay = (stake: number, mult: number) =>
  Math.min(MAX_PAYOUT, Math.floor(stake * taxedMult(mult) + 1e-9));

/** Returns `m` untouched up to the first band, so nothing at or below 10x changes. */
export function taxedMult(m: number) {
  let out = Math.min(m, TAX_BANDS[0][0]);
  TAX_BANDS.forEach(([from, kept], i) => {
    const to = TAX_BANDS[i + 1]?.[0] ?? Infinity;
    if (m > from) out += (Math.min(m, to) - from) * kept;
  });
  return out;
}

// Displayed multipliers round down so the card never promises more than the engine pays.
const r2 = (x: number) => Math.floor(x * 100 + 1e-6) / 100;
// A multiplier on a card is what it pays after tax, so `bet × mult` on the client is the payout.
const shownX = (x: number) => r2(taxedMult(x));

const choose = (n: number, k: number) => {
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
};

export type Game =
  | "blackjack" | "mines" | "crash" | "dice" | "limbo" | "plinko" | "roulette"
  | "hilo" | "keno"
  | "c4" | "ttt" | "rps" | "duel" | "ms";
type Versus = "c4" | "ttt" | "rps" | "duel" | "ms";
const VERSUS = new Set<Game>(["c4", "ttt", "rps", "duel", "ms"]);
export type Risk = "low" | "med" | "high";
export type Dir = "over" | "under";
export type Hand = "rock" | "paper" | "scissors";
export type HiloGuess = "hi" | "lo" | "skip";
export type User = { id: string; username: string };

export type CasinoCommand =
  | { game: "blackjack"; stake: number }
  | { game: "mines"; stake: number; mines: number }
  | { game: "crash"; stake: number; auto?: number }
  | { game: "dice"; stake: number; dir: Dir; target: number }
  | { game: "limbo"; stake: number; target: number }
  | { game: "plinko"; stake: number; risk: Risk }
  | { game: "roulette"; stake: number; pick: string }
  | { game: "hilo"; stake: number }
  | { game: "keno"; stake: number; picks?: number[] }
  | { game: Versus; stake: number; target?: string };

// ---------------------------------------------------------------- math

/** Dice: R = rng(10000), shown as R/100. "under N" wins on R < 100N, "over N" on R > 100N. */
export const diceWins = (dir: Dir, target: number) => {
  const t = Math.round(target * 100);
  return dir === "under" ? t : 9999 - t;
};

/** Limbo result / raw crash point. floor(100*RTP/(1-r)) is an integer, so X >= T exactly
 * when r >= 1 - RTP/T, which makes P(X >= T) = RTP/T and every target worth RTP. */
export const limboResult = (r: number) => Math.floor((100 * RTP) / (1 - r)) / 100;
export const crashPoint = (r: number) => Math.min(CRASH_MAX, Math.max(1, limboResult(r)));
export const crashMultAt = (ms: number) =>
  Math.floor(100 * Math.exp(CRASH_GROWTH * Math.max(0, ms))) / 100;
export const crashBustDelay = (cp: number) => Math.log(cp) / CRASH_GROWTH;

/** C(25,k)/C(25-m,k) is 1/P(k safe reveals), so every stopping point is worth RTP. */
export const minesMult = (m: number, k: number) => (RTP * choose(25, k)) / choose(25 - m, k);

const RED = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
const NAMED_PICKS = new Set(["red", "black", "odd", "even", "low", "high", "1-12", "13-24", "25-36", "col1", "col2", "col3"]);
export function rouletteCovers(pick: string, n: number): boolean {
  if (/^\d+$/.test(pick)) return n === Number(pick);
  if (n === 0) return false;
  switch (pick) {
    case "red": return RED.has(n);
    case "black": return !RED.has(n);
    case "odd": return n % 2 === 1;
    case "even": return n % 2 === 0;
    case "low": return n <= 18;
    case "high": return n >= 19;
    case "col1": return n % 3 === 1;
    case "col2": return n % 3 === 2;
    case "col3": return n % 3 === 0;
  }
  const [lo, hi] = pick.split("-").map(Number);
  return n >= lo && n <= hi;
}
export const rouletteMult = (pick: string) => {
  let covered = 0;
  for (let n = 0; n < 37; n++) if (rouletteCovers(pick, n)) covered++;
  return (RTP * 37) / covered;
};
const pocketColor = (n: number) => (n === 0 ? "green" : RED.has(n) ? "red" : "black");

// Stake's 12-row tables, rescaled at load so sum(P(slot) * mult) is exactly RTP. Payouts
// use these exact values; the card shows them rounded down.
const PLINKO_BASE: Record<Risk, number[]> = {
  low: [10, 3, 1.6, 1.4, 1.1, 1, 0.5, 1, 1.1, 1.4, 1.6, 3, 10],
  med: [33, 11, 4, 2, 1.1, 0.6, 0.3, 0.6, 1.1, 2, 4, 11, 33],
  high: [170, 24, 8.1, 2, 0.7, 0.2, 0.2, 0.2, 0.7, 2, 8.1, 24, 170],
};
export const PLINKO_ROWS = 12;
export const PLINKO_P = Array.from({ length: PLINKO_ROWS + 1 }, (_, i) => choose(PLINKO_ROWS, i) / 4096);
export const PLINKO = Object.fromEntries(
  Object.entries(PLINKO_BASE).map(([risk, base]) => {
    const ev = base.reduce((sum, m, i) => sum + m * PLINKO_P[i], 0);
    return [risk, base.map((m) => (m * RTP) / ev)];
  }),
) as Record<Risk, number[]>;

const popcount = (bits: number) => {
  let n = 0;
  for (let b = bits; b; b >>= 1) n += b & 1;
  return n;
};

// Hi-lo: an infinite deck, so every next rank is 1/13 whatever came before. "hi" wins on
// the same rank or higher, "lo" on the same or lower. Each won guess multiplies by exactly
// 1/P(win), which keeps the running value a fair martingale, and RTP is taken once on top,
// so every way of choosing guesses and when to cash out is worth RTP (like mines).
export const hiloRank = (card: string) => {
  const r = card.slice(0, -1);
  return r === "A" ? 1 : r === "J" ? 11 : r === "Q" ? 12 : r === "K" ? 13 : Number(r);
};
export const hiloChance = (rank: number, dir: "hi" | "lo") => (dir === "hi" ? 14 - rank : rank) / 13;
export const hiloWins = (from: number, to: number, dir: "hi" | "lo") => (dir === "hi" ? to >= from : to <= from);
/** Product of 1/P over the won guesses so far (skips count 1). */
export function hiloFair(cards: string[], guesses: HiloGuess[]): number {
  let m = 1;
  for (const [i, g] of guesses.entries()) if (g !== "skip") m /= hiloChance(hiloRank(cards[i]), g);
  return m;
}
const hiloBets = (guesses: HiloGuess[]) => guesses.filter((g) => g !== "skip").length;

// Keno: 40 numbers, 10 drawn. Stake's classic tables by pick count, rescaled at load so
// sum(P(hits) * mult) is exactly RTP, like plinko.
const KENO_BASE: number[][] = [
  [],
  [0, 3.96],
  [0, 1.9, 4.5],
  [0, 1, 3.1, 10.4],
  [0, 0.8, 1.8, 5, 22.5],
  [0, 0.25, 1.4, 4.1, 16.5, 36],
  [0, 0, 1, 3.68, 7, 16.5, 40],
  [0, 0, 0.47, 3, 4.5, 14, 31, 60],
  [0, 0, 0, 2.2, 4, 13, 22, 55, 70],
  [0, 0, 0, 1.55, 3, 8, 15, 44, 60, 85],
  [0, 0, 0, 1.4, 2.25, 4.5, 8, 17, 50, 80, 100],
];
/** P(h hits | k picks): hypergeometric over the 10 drawn of 40. */
export const kenoP = (k: number, h: number) =>
  (choose(k, h) * choose(KENO_NUMBERS - k, KENO_DRAWN - h)) / choose(KENO_NUMBERS, KENO_DRAWN);
export const KENO = KENO_BASE.map((base, k) => {
  const ev = base.reduce((sum, m, h) => sum + m * kenoP(k, h), 0);
  return ev ? base.map((m) => (m * RTP) / ev) : [];
});

// ---------------------------------------------------------------- parser

// [usage, min args, max args]; the 1v1 commands check their own arity.
const COMMANDS: Record<string, [string, number, number]> = {
  bj: ["/bj <bet>", 1, 1],
  mines: ["/mines <bet> [mines 1-24]", 1, 2],
  crash: ["/crash <bet> [auto cashout]", 1, 2],
  dice: ["/dice <bet> <over|under> <number>", 3, 3],
  limbo: ["/limbo <bet> <target>", 2, 2],
  plinko: ["/plinko <bet> [low|med|high]", 1, 2],
  roulette: ["/roulette <bet> <pick>", 2, 2],
  c4: ["/c4 [@user] <bet>", 1, 2],
  ttt: ["/ttt [@user] <bet>", 1, 2],
  rps: ["/rps [@user] <bet>", 1, 2],
  duel: ["/duel [@user] <bet>", 1, 2],
  ms: ["/ms [@user] <bet>", 1, 2],
  minesweeper: ["/minesweeper [@user] <bet>", 1, 2],
  hilo: ["/hilo <bet>", 1, 1],
  keno: ["/keno <bet> [up to 10 numbers 1-40]", 1, 1 + KENO_MAX_PICKS],
};

function parseStake(s: string): number | { error: string } {
  if (!/^\d+$/.test(s)) return { error: "Bets are whole numbers of coins" };
  const n = Number(s);
  if (n < MIN_BET) return { error: `The minimum bet is ${MIN_BET} coins` };
  if (n > MAX_BET) return { error: `The maximum bet is ${MAX_BET.toLocaleString("en-US")} coins` };
  return n;
}

const parseMult = (s: string) => {
  if (!/^\d+(\.\d{1,2})?x?$/i.test(s)) return null;
  const n = Number(s.replace(/x$/i, ""));
  return n >= 1.01 && n <= CRASH_MAX ? n : null;
};

export function parseCasinoCommand(text: string): CasinoCommand | { error: string } {
  const raw = String(text ?? "").trim();
  if (raw.length > MAX_COMMAND_LEN) return { error: "That command is too long" };
  const [head, ...args] = raw.split(/\s+/);
  const cmd = head.slice(1).toLowerCase();
  if (!head.startsWith("/") || !Object.hasOwn(COMMANDS, cmd)) return { error: "Unknown casino command" };
  const [help, min, max] = COMMANDS[cmd];
  const usage = { error: `Usage: ${help}` };

  if (cmd === "c4" || cmd === "ttt" || cmd === "rps" || cmd === "duel" || cmd === "ms" || cmd === "minesweeper") {
    const game = cmd === "minesweeper" ? "ms" : cmd;
    const at = args.filter((a) => a.startsWith("@"));
    const rest = args.filter((a) => !a.startsWith("@"));
    if (at.length > 1 || rest.length !== 1) return usage;
    const stake = parseStake(rest[0]);
    if (typeof stake !== "number") return stake;
    if (!at.length) return { game, stake };
    const target = at[0].slice(1);
    if (!USERNAME_REGEX.test(target)) return { error: "That isn't a valid username" };
    return { game, stake, target };
  }

  if (cmd === "keno") {
    // "3,7,12", "3 7 12" and "3, 7, 12" all read the same.
    const [bet, ...rest] = args;
    const nums = rest.join(",").split(",").filter(Boolean);
    if (bet === undefined || nums.length > KENO_MAX_PICKS) return usage;
    const stake = parseStake(bet);
    if (typeof stake !== "number") return stake;
    if (!nums.length) return { game: "keno", stake };
    if (nums.some((n) => !/^\d{1,2}$/.test(n) || Number(n) < 1 || Number(n) > KENO_NUMBERS))
      return { error: `Keno numbers are 1 to ${KENO_NUMBERS}` };
    const picks = [...new Set(nums.map(Number))];
    if (picks.length !== nums.length) return { error: "Pick each keno number once" };
    return { game: "keno", stake, picks: picks.sort((a, b) => a - b) };
  }

  if (args.length < min || args.length > max) return usage;
  const [bet, a, b] = args;
  const stake = parseStake(bet);
  if (typeof stake !== "number") return stake;

  switch (cmd) {
    case "bj":
      return { game: "blackjack", stake };
    case "hilo":
      return { game: "hilo", stake };
    case "mines": {
      const mines = a === undefined ? 3 : /^\d+$/.test(a) ? Number(a) : 0;
      if (mines < 1 || mines > 24) return { error: "Mines must be a whole number from 1 to 24" };
      return { game: "mines", stake, mines };
    }
    case "crash": {
      if (a === undefined) return { game: "crash", stake };
      const auto = parseMult(a);
      if (auto === null) return { error: "Auto cashout must be between 1.01 and 1000 (2 decimals max)" };
      return { game: "crash", stake, auto };
    }
    case "dice": {
      const dir = a.toLowerCase();
      if (dir !== "over" && dir !== "under") return usage;
      if (!/^\d{1,3}(\.\d{1,2})?$/.test(b)) return { error: "The dice number must look like 49.5 (2 decimals max)" };
      const target = Number(b);
      const wins = diceWins(dir, target);
      if (wins < 100 || wins > 9000) return { error: "Win chance must be between 1% and 90%" };
      return { game: "dice", stake, dir, target };
    }
    case "limbo": {
      const target = parseMult(a);
      if (target === null) return { error: "Limbo target must be between 1.01 and 1000 (2 decimals max)" };
      return { game: "limbo", stake, target };
    }
    case "plinko": {
      const r = (a ?? "med").toLowerCase();
      const risk = r === "medium" ? "med" : r;
      if (risk !== "low" && risk !== "med" && risk !== "high") return { error: "Plinko risk is low, med or high" };
      return { game: "plinko", stake, risk };
    }
    default: {
      const p = a.toLowerCase();
      const straight = /^\d{1,2}$/.test(p) && Number(p) <= 36;
      if (!straight && !NAMED_PICKS.has(p))
        return { error: "Pick 0-36, red, black, odd, even, low, high, 1-12, 13-24, 25-36 or col1-col3" };
      return { game: "roulette", stake, pick: straight ? String(Number(p)) : p };
    }
  }
}

// ---------------------------------------------------------------- state

type Base = { ownerName: string; at: number; payout?: number };
export type BjGameState = Base & BjState;
export type MinesState = Base & { mineCount: number; mines: number[]; revealed: number[]; hit?: number };
export type DiceState = Base & { dir: Dir; target: number; roll: number };
export type LimboState = Base & { target: number; result: number };
export type RouletteState = Base & { pick: string; pocket: number };
export type PlinkoState = Base & { risk: Risk; bits: number };
export type CrashBetState = Base & { auto?: number };
/** cards[i + 1] is the card drawn after guesses[i]. Nothing in it is secret: the next
 * card is drawn when the guess comes in. */
export type HiloState = Base & { cards: string[]; guesses: HiloGuess[]; lost?: boolean };
export type KenoState = Base & { picks: number[]; drawn: number[] };
/** Slot 1 is the challenger (row.userId), slot 2 the opponent (row.opponentId once accepted). */
export type VersusState = Base & {
  targetId?: string;
  oppName?: string;
  ended?: "declined" | "cancelled" | "expired";
  winner?: 0 | 1 | 2;
  board?: number[];
  turn?: 1 | 2;
  line?: number[];
  rounds?: number;
  score?: [number, number];
  picks?: [Hand | null, Hand | null];
  last?: { picks: [Hand, Hand]; winner: 0 | 1 | 2 };
  coin?: "heads" | "tails";
  ms?: MsState;
};
export type CasinoState =
  | BjGameState | MinesState | DiceState | LimboState | RouletteState | PlinkoState | CrashBetState | HiloState | KenoState
  | VersusState;

export type RowStatus = "open" | "active" | "settled" | "void";
export type CasinoRow = {
  game: Game;
  status: RowStatus;
  stake: number;
  userId: string;
  opponentId: string | null;
  state: CasinoState;
  deadlineAt?: number | null;
};
export type Payout = { userId: string; amount: number; kind: "pay" | "refund" };
export type Step = {
  status: RowStatus;
  state: CasinoState;
  deadlineAt: number | null;
  payouts: Payout[];
  /** Apply before payouts: the stake at start, the acceptor's escrow, a blackjack double. */
  debit?: { userId: string; amount: number };
  opponentId?: string;
  winnerId?: string | null;
};
export type StepResult = Step | { error: string };
export type ActInput = { action: string; index?: number; pick?: string };

function settleSolo(userId: string, wager: number, state: CasinoState, mult: number, kind: Payout["kind"] = "pay"): Step {
  const payout = pay(wager, mult);
  return {
    status: "settled",
    state: { ...state, payout },
    deadlineAt: null,
    payouts: payout ? [{ userId, amount: payout, kind }] : [],
  };
}

function finishVersus(stake: number, ids: [string, string], state: VersusState, winner: 0 | 1 | 2): Step {
  const payouts: Payout[] = winner
    ? [{ userId: ids[winner - 1], amount: pay(stake, 2 * RTP), kind: "pay" }]
    : ids.map((userId) => ({ userId, amount: pay(stake, RTP), kind: "refund" as const }));
  return {
    status: "settled",
    state: { ...state, winner, payout: payouts[0].amount },
    deadlineAt: null,
    payouts,
    winnerId: winner ? ids[winner - 1] : null,
  };
}

function bjStep(userId: string, stake: number, state: BjGameState, now: number): Step {
  if (!state.done) return { status: "active", state, deadlineAt: now + SOLO_IDLE_MS, payouts: [] };
  return settleSolo(userId, stake * (state.doubled ? 2 : 1), state, bjMult(state));
}

function shuffle(n: number, rng: Rng) {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = rng(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ---------------------------------------------------------------- steps

/** `target` is the @user already resolved by the route (it owns the db lookup). */
export function startStep(cmd: CasinoCommand, me: User, now: number, target: User | null = null, rng: Rng = secureRng): StepResult {
  const base = { ownerName: me.username, at: now };
  const debit = { userId: me.id, amount: cmd.stake };
  const instant = (state: CasinoState, won: boolean, mult: number): Step => ({
    ...settleSolo(me.id, cmd.stake, state, won ? mult : 0),
    debit,
  });

  switch (cmd.game) {
    case "blackjack":
      return { ...bjStep(me.id, cmd.stake, { ...base, ...bjStart(rng) }, now), debit };
    case "mines": {
      const mines = shuffle(25, rng).slice(0, cmd.mines).sort((x, y) => x - y);
      const state: MinesState = { ...base, mineCount: cmd.mines, mines, revealed: [] };
      return { status: "active", state, deadlineAt: now + SOLO_IDLE_MS, payouts: [], debit };
    }
    case "crash":
      // The round itself lives in the route's memory; the row only has to be refundable.
      return { status: "active", state: { ...base, ...(cmd.auto ? { auto: cmd.auto } : {}) }, deadlineAt: null, payouts: [], debit };
    case "dice": {
      const roll = rng(10000);
      const t = Math.round(cmd.target * 100);
      const won = cmd.dir === "under" ? roll < t : roll > t;
      return instant({ ...base, dir: cmd.dir, target: cmd.target, roll }, won, (RTP * 10000) / diceWins(cmd.dir, cmd.target));
    }
    case "limbo": {
      // Capped for display only: every target is at most 1000, so the outcome is unchanged.
      const result = Math.min(1e6, limboResult(unit(rng)));
      return instant({ ...base, target: cmd.target, result }, result >= cmd.target, cmd.target);
    }
    case "roulette": {
      const pocket = rng(37);
      return instant({ ...base, pick: cmd.pick, pocket }, rouletteCovers(cmd.pick, pocket), rouletteMult(cmd.pick));
    }
    case "plinko": {
      const bits = rng(4096);
      return instant({ ...base, risk: cmd.risk, bits }, true, PLINKO[cmd.risk][popcount(bits)]);
    }
    case "hilo": {
      const state: HiloState = { ...base, cards: [drawCard(rng)], guesses: [] };
      return { status: "active", state, deadlineAt: now + SOLO_IDLE_MS, payouts: [], debit };
    }
    case "keno": {
      const picks = cmd.picks ?? shuffle(KENO_NUMBERS, rng).slice(0, KENO_QUICK).map((n) => n + 1).sort((x, y) => x - y);
      const drawn = shuffle(KENO_NUMBERS, rng).slice(0, KENO_DRAWN).map((n) => n + 1).sort((x, y) => x - y);
      const hits = picks.filter((n) => drawn.includes(n)).length;
      return instant({ ...base, picks, drawn }, true, KENO[picks.length][hits]);
    }
    default: {
      if (cmd.target && !target) return { error: `Couldn't find @${cmd.target}` };
      if (target?.id === me.id) return { error: "You can't challenge yourself" };
      const state: VersusState = { ...base, ...(target ? { targetId: target.id, oppName: target.username } : {}) };
      return { status: "open", state, deadlineAt: now + CHALLENGE_MS, payouts: [], debit };
    }
  }
}

/** One step of a live game. `actor` is null only for "timeout", which the sweeper sends
 * when deadlineAt passes; a client can never send it. */
export function actStep(row: CasinoRow, actor: User | null, input: ActInput, now: number, rng: Rng = secureRng): StepResult {
  const { action } = input;
  if (row.status === "settled" || row.status === "void") return { error: "This game is already over" };
  const timeout = action === "timeout";
  if (timeout !== !actor) return { error: "Unknown action" };
  if (VERSUS.has(row.game)) return versusStep(row, actor, input, { ...(row.state as VersusState), at: now }, now, rng);
  if (actor && actor.id !== row.userId) return { error: "This isn't your game" };

  switch (row.game) {
    case "blackjack": {
      const s = { ...(row.state as BjGameState), at: now };
      const move = timeout ? "stand" : action;
      if (move !== "hit" && move !== "stand" && move !== "double") return { error: "Unknown action" };
      const next = bjAct(s, move, rng);
      if (typeof next === "string") return { error: next };
      const step = bjStep(row.userId, row.stake, { ...s, ...next }, now);
      return move === "double" ? { ...step, debit: { userId: row.userId, amount: row.stake } } : step;
    }
    case "mines": {
      const s = { ...(row.state as MinesState), at: now };
      const k = s.revealed.length;
      if (timeout || action === "cashout") {
        if (k > 0) return settleSolo(row.userId, row.stake, s, minesMult(s.mineCount, k));
        return timeout ? settleSolo(row.userId, row.stake, s, 1, "refund") : { error: "Reveal a tile before cashing out" };
      }
      if (action !== "reveal") return { error: "Unknown action" };
      const i = input.index;
      if (typeof i !== "number" || !Number.isInteger(i) || i < 0 || i > 24 || s.revealed.includes(i))
        return { error: "Pick a hidden tile" };
      if (s.mines.includes(i)) return settleSolo(row.userId, row.stake, { ...s, hit: i }, 0);
      const next = { ...s, revealed: [...s.revealed, i] };
      const mult = minesMult(s.mineCount, k + 1);
      if (k + 1 === 25 - s.mineCount || pay(row.stake, mult) >= MAX_PAYOUT)
        return settleSolo(row.userId, row.stake, next, mult);
      return { status: "active", state: next, deadlineAt: now + SOLO_IDLE_MS, payouts: [] };
    }
    case "hilo": {
      const s = { ...(row.state as HiloState), at: now };
      const bets = hiloBets(s.guesses);
      const value = (g: HiloState) => RTP * hiloFair(g.cards, g.guesses);
      if (timeout || action === "cashout") {
        if (bets > 0) return settleSolo(row.userId, row.stake, s, value(s));
        return timeout ? settleSolo(row.userId, row.stake, s, 1, "refund") : { error: "Make a guess before cashing out" };
      }
      const guess: HiloGuess | null = action === "higher" ? "hi" : action === "lower" ? "lo" : action === "skip" ? "skip" : null;
      if (!guess) return { error: "Unknown action" };
      const from = hiloRank(s.cards[s.cards.length - 1]);
      // A guess that can't lose pays 1x, so it would only cost the edge on cash out.
      if (guess !== "skip" && hiloChance(from, guess) === 1) return { error: "That guess can't lose, skip instead" };
      const card = drawCard(rng);
      const next: HiloState = { ...s, cards: [...s.cards, card], guesses: [...s.guesses, guess] };
      if (guess !== "skip" && !hiloWins(from, hiloRank(card), guess))
        return settleSolo(row.userId, row.stake, { ...next, lost: true }, 0);
      const won = hiloBets(next.guesses);
      if (pay(row.stake, value(next)) >= MAX_PAYOUT || next.cards.length >= HILO_MAX_CARDS)
        return won > 0 ? settleSolo(row.userId, row.stake, next, value(next)) : settleSolo(row.userId, row.stake, next, 1, "refund");
      return { status: "active", state: next, deadlineAt: now + SOLO_IDLE_MS, payouts: [] };
    }
    case "crash":
      // Live crash bets are settled by the route's round; a timeout only reaches a row
      // whose round was lost (restart), and that bet is owed back in full.
      if (timeout) return { ...settleSolo(row.userId, row.stake, { ...row.state, at: now }, 1, "refund"), status: "void" };
      return { error: "Unknown action" };
    default:
      return { error: "This game is already over" };
  }
}

const BEATS: Record<Hand, Hand> = { rock: "scissors", paper: "rock", scissors: "paper" };

/** Cells of a run of `need` through `at` (same owner), or null. One scan from the last
 * move covers every line it could have completed, for C4 and TTT alike. */
export function lineThrough(board: number[], at: number, cols: number, need: number): number[] | null {
  const rows = board.length / cols;
  const r0 = Math.floor(at / cols);
  const c0 = at % cols;
  for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
    const cells = [at];
    for (const dir of [1, -1]) {
      let r = r0 + dr * dir;
      let c = c0 + dc * dir;
      while (r >= 0 && r < rows && c >= 0 && c < cols && board[r * cols + c] === board[at]) {
        cells.push(r * cols + c);
        r += dr * dir;
        c += dc * dir;
      }
    }
    if (cells.length >= need) return cells.sort((x, y) => x - y);
  }
  return null;
}

function versusStep(row: CasinoRow, actor: User | null, input: ActInput, s: VersusState, now: number, rng: Rng): StepResult {
  const { action } = input;
  const challenger = row.userId;

  if (row.status === "open") {
    const refund = (ended: NonNullable<VersusState["ended"]>): Step => ({
      status: "void",
      state: { ...s, ended, payout: row.stake },
      deadlineAt: null,
      payouts: [{ userId: challenger, amount: row.stake, kind: "refund" }],
    });
    if (!actor) return refund("expired");
    if (action === "cancel") return actor.id === challenger ? refund("cancelled") : { error: "Only the challenger can cancel" };
    if (action === "decline") return s.targetId === actor.id ? refund("declined") : { error: "Only the challenged player can decline" };
    if (action !== "accept") return { error: "Waiting for someone to accept" };
    if (actor.id === challenger) return { error: "You can't accept your own challenge" };
    if (s.targetId && s.targetId !== actor.id) return { error: "This challenge is for someone else" };
    const accepted = { ...s, oppName: actor.username };
    const escrow = { debit: { userId: actor.id, amount: row.stake }, opponentId: actor.id };
    if (row.game === "duel") {
      const winner = rng(2) === 0 ? 1 : 2;
      const coin = winner === 1 ? "heads" : "tails";
      return { ...finishVersus(row.stake, [challenger, actor.id], { ...accepted, coin }, winner), ...escrow };
    }
    if (row.game === "ms") {
      const ms = msStart(rng, now);
      return { status: "active", state: { ...accepted, ms }, deadlineAt: msDeadline(ms), payouts: [], ...escrow };
    }
    const started: VersusState = row.game === "rps"
      ? { ...accepted, rounds: 0, score: [0, 0], picks: [null, null] }
      : { ...accepted, board: Array(row.game === "c4" ? 42 : 9).fill(0), turn: rng(2) === 0 ? 1 : 2 };
    return { status: "active", state: started, deadlineAt: now + (row.game === "rps" ? RPS_TURN_MS : TURN_MS), payouts: [], ...escrow };
  }

  const ids: [string, string] = [challenger, row.opponentId ?? ""];
  if (row.game === "ms") return msStep(row, actor, input, s, now, ids);
  if (!actor) {
    if (row.game !== "rps") return finishVersus(row.stake, ids, s, s.turn === 1 ? 2 : 1);
    const [a, b] = s.picks ?? [null, null];
    return finishVersus(row.stake, ids, s, a ? 1 : b ? 2 : 0);
  }
  const slot = ids.indexOf(actor.id) + 1;
  if (!slot) return { error: "You're not in this game" };

  if (row.game === "rps") {
    if (action !== "pick") return { error: "Unknown action" };
    const hand = input.pick as Hand;
    if (!Object.hasOwn(BEATS, hand)) return { error: "Pick rock, paper or scissors" };
    const picks = [...(s.picks ?? [null, null])] as [Hand | null, Hand | null];
    if (picks[slot - 1]) return { error: "You already picked this round" };
    picks[slot - 1] = hand;
    const [a, b] = picks;
    // The round clock keeps running after one pick, or a slow player gets a fresh 45s
    // every time the other one locks in.
    if (!a || !b) return { status: "active", state: { ...s, picks }, deadlineAt: row.deadlineAt ?? null, payouts: [] };
    const w = a === b ? 0 : BEATS[a] === b ? 1 : 2;
    const score: [number, number] = [...(s.score ?? [0, 0])];
    if (w) score[w - 1]++;
    const rounds = (s.rounds ?? 0) + 1;
    const next: VersusState = { ...s, picks: [null, null], score, rounds, last: { picks: [a, b], winner: w } };
    if (w && score[w - 1] === 2) return finishVersus(row.stake, ids, next, w);
    if (rounds >= 9) return finishVersus(row.stake, ids, next, 0);
    return { status: "active", state: next, deadlineAt: now + RPS_TURN_MS, payouts: [] };
  }

  const c4 = row.game === "c4";
  if (action !== (c4 ? "drop" : "move")) return { error: "Unknown action" };
  if (slot !== s.turn) return { error: "It's not your turn" };
  const board = [...(s.board ?? [])];
  const i = input.index;
  if (typeof i !== "number" || !Number.isInteger(i) || i < 0 || i >= (c4 ? 7 : 9)) return { error: "Pick a valid spot" };
  let at = i;
  if (c4) {
    at = -1;
    for (let r = 5; r >= 0 && at < 0; r--) if (!board[r * 7 + i]) at = r * 7 + i;
    if (at < 0) return { error: "That column is full" };
  } else if (board[at]) return { error: "That spot is taken" };
  board[at] = slot;
  const line = lineThrough(board, at, c4 ? 7 : 3, c4 ? 4 : 3);
  const next: VersusState = { ...s, board, ...(line ? { line } : {}) };
  if (line) return finishVersus(row.stake, ids, next, slot as 1 | 2);
  if (board.every(Boolean)) return finishVersus(row.stake, ids, next, 0);
  return { status: "active", state: { ...next, turn: slot === 1 ? 2 : 1 }, deadlineAt: now + TURN_MS, payouts: [] };
}

/** A race has no turns, so each seat has its own idle clock (TURN_MS from its last move)
 * and the row's deadline is whichever comes first, or the race's hard cap. */
export const msDeadline = (ms: MsState) =>
  Math.min(Math.min(ms.seats[0].last, ms.seats[1].last) + TURN_MS, ms.startedAt + MS_MAX_MS);

function msStep(row: CasinoRow, actor: User | null, input: ActInput, s: VersusState, now: number, ids: [string, string]): StepResult {
  const ms = s.ms;
  if (!ms) return { error: "This game is already over" };
  const end = (winner: 0 | 1 | 2, how: MsEnd, next: MsState = ms) =>
    finishVersus(row.stake, ids, { ...s, ms: { ...next, end: how } }, winner);

  if (!actor) {
    const capped = now >= ms.startedAt + MS_MAX_MS;
    const idle = ms.seats.map((seat) => seat.last + TURN_MS <= now);
    if (!capped && !idle[0] && !idle[1]) return { status: "active", state: s, deadlineAt: msDeadline(ms), payouts: [] };
    if (!capped && idle[0] !== idle[1]) return end(idle[0] ? 2 : 1, "idle");
    // Out of time, or both walked away: whoever has opened more of the board wins.
    const [a, b] = ms.seats.map((seat) => seat.open.length);
    return end(a === b ? 0 : a > b ? 1 : 2, capped ? "time" : "idle");
  }
  const slot = (ids.indexOf(actor.id) + 1) as 0 | 1 | 2;
  if (!slot) return { error: "You're not in this game" };
  const i = input.index;
  if (typeof i !== "number" || !Number.isInteger(i) || i < 0 || i >= MS_CELLS) return { error: "Pick a cell on the board" };
  const put = (seat: MsSeat): MsState => {
    const seats: [MsSeat, MsSeat] = [...ms.seats];
    seats[slot - 1] = { ...seat, last: now };
    return { ...ms, seats };
  };
  const live = (next: MsState): Step => ({ status: "active", state: { ...s, ms: next }, deadlineAt: msDeadline(next), payouts: [] });

  if (input.action === "flag") {
    const seat = msFlag(ms.seats[slot - 1], i);
    return typeof seat === "string" ? { error: seat } : live(put(seat));
  }
  if (input.action !== "reveal") return { error: "Unknown action" };
  const res = msReveal(ms, ms.seats[slot - 1], i);
  if (typeof res === "string") return { error: res };
  if (res.outcome === "boom") return end(slot === 1 ? 2 : 1, "boom", { ...put(res.seat), boom: { slot, cell: res.cell } });
  if (res.outcome === "clear") return end(slot, "clear", put(res.seat));
  return live(put(res.seat));
}

/** A player's own minesweeper board, for them alone: it is never broadcast, since the
 * opponent races on the same mines and could copy it. Mines appear once the race is over. */
export function playerView(row: CasinoRow, userId: string): Record<string, unknown> | null {
  const ms = row.game === "ms" ? (row.state as VersusState).ms : undefined;
  if (!ms) return null;
  const slot = [row.userId, row.opponentId].indexOf(userId) + 1;
  if (!slot) return null;
  const seat = ms.seats[slot - 1];
  const done = row.status === "settled" || row.status === "void";
  return { slot, cells: msCells(ms, seat, done), flags: seat.flags.length, ...(done ? {} : { idleAt: seat.last + TURN_MS }) };
}

// ---------------------------------------------------------------- public views

/** The public card (messages.casino_json). Must never carry mine positions, the hole
 * card, an unrevealed RPS pick or (crash) the crash point before the bust.
 * `payMult` is what a win pays, known from the start so the card can say so up front;
 * the outcome is `payout` against `bet`. Mines and plinko carry their own multipliers. */
export function cardJson(row: CasinoRow): Record<string, unknown> {
  const done = row.status === "settled" || row.status === "void";
  const s = row.state;
  const v: Record<string, unknown> = {
    game: row.game,
    status: done ? "done" : "playing",
    ownerId: row.userId,
    ownerName: s.ownerName,
    bet: row.stake,
    at: s.at,
  };
  if (!done && row.deadlineAt) v.deadlineAt = row.deadlineAt;
  if (done) v.payout = s.payout ?? 0;

  switch (row.game) {
    case "blackjack": {
      const bj = s as BjGameState;
      v.bet = row.stake * (bj.doubled ? 2 : 1);
      v.payMult = r2(1 + BJ_WIN_PAY);
      v.player = bj.player;
      v.pTotal = handTotal(bj.player).total;
      v.dealer = done ? bj.dealer : [bj.dealer[0], "?"];
      if (done) v.dTotal = handTotal(bj.dealer).total;
      else v.canDouble = bj.player.length === 2;
      break;
    }
    case "mines": {
      const m = s as MinesState;
      const k = m.revealed.length;
      Object.assign(v, {
        revealed: m.revealed,
        mineCount: m.mineCount,
        mult: shownX(minesMult(m.mineCount, k)),
        next: shownX(minesMult(m.mineCount, Math.min(k + 1, 25 - m.mineCount))),
      });
      if (done) {
        v.mines = m.mines;
        if (m.hit !== undefined) v.hit = m.hit;
        else if (k > 0) v.payMult = shownX(minesMult(m.mineCount, k));
      }
      break;
    }
    case "dice": {
      const d = s as DiceState;
      const wins = diceWins(d.dir, d.target);
      Object.assign(v, { dir: d.dir, target: d.target, roll: d.roll / 100, chance: wins / 100, payMult: shownX((RTP * 10000) / wins) });
      break;
    }
    case "limbo": {
      const l = s as LimboState;
      Object.assign(v, { target: l.target, result: l.result, chance: r2((RTP * 100) / l.target), payMult: shownX(l.target) });
      break;
    }
    case "roulette": {
      const r = s as RouletteState;
      Object.assign(v, { pick: r.pick, pocket: r.pocket, color: pocketColor(r.pocket), payMult: shownX(rouletteMult(r.pick)) });
      break;
    }
    case "plinko": {
      const p = s as PlinkoState;
      const slot = popcount(p.bits);
      Object.assign(v, {
        rows: PLINKO_ROWS,
        risk: p.risk,
        path: Array.from({ length: PLINKO_ROWS }, (_, i) => (p.bits >> i) & 1),
        slot,
        table: PLINKO[p.risk].map(shownX),
        mult: shownX(PLINKO[p.risk][slot]),
      });
      if (done && s.payout) v.payMult = shownX(PLINKO[p.risk][slot]);
      break;
    }
    case "hilo": {
      const h = s as HiloState;
      const fair = hiloFair(h.cards, h.guesses);
      const rank = hiloRank(h.cards[h.cards.length - 1]);
      const bets = hiloBets(h.guesses);
      Object.assign(v, { cards: h.cards, guesses: h.guesses, bets, mult: shownX(RTP * fair) });
      if (!done) {
        // A side that can't lose is left out: the engine refuses it.
        for (const dir of ["hi", "lo"] as const) {
          const p = hiloChance(rank, dir);
          if (p < 1) v[dir] = { mult: shownX((RTP * fair) / p), chance: r2(100 * p) };
        }
      } else if (h.lost) v.lost = true;
      else if (bets > 0) v.payMult = shownX(RTP * fair);
      break;
    }
    case "keno": {
      const k = s as KenoState;
      const hits = k.picks.filter((n) => k.drawn.includes(n)).length;
      Object.assign(v, { picks: k.picks, drawn: k.drawn, hits, table: KENO[k.picks.length].map(shownX), mult: shownX(KENO[k.picks.length][hits]) });
      if (s.payout) v.payMult = shownX(KENO[k.picks.length][hits]);
      break;
    }
    case "c4":
    case "ttt":
    case "rps":
    case "duel":
    case "ms": {
      const x = s as VersusState;
      v.status = row.status === "open" ? "challenge" : row.status === "active" ? "playing" : (x.ended ?? "done");
      const oppId = row.opponentId ?? x.targetId;
      v.players = [{ id: row.userId, name: x.ownerName }, oppId ? { id: oppId, name: x.oppName ?? "" } : null];
      v.pot = pay(row.stake, 2 * RTP);
      v.payMult = r2(2 * RTP);
      if (x.winner !== undefined) v.winner = x.winner;
      if (row.game === "c4" || row.game === "ttt") {
        v.board = x.board ?? Array(row.game === "c4" ? 42 : 9).fill(0);
        if (x.turn && row.status === "active") v.turn = x.turn;
        if (x.line) v.line = x.line;
      } else if (row.game === "rps") {
        v.round = (x.rounds ?? 0) + (done ? 0 : 1);
        v.score = x.score ?? [0, 0];
        v.locked = (x.picks ?? [null, null]).map(Boolean);
        if (x.last) v.last = x.last;
      } else if (row.game === "ms") {
        // Progress only: both seats race on the same mines, so a board here would let
        // each player copy the other's safe cells.
        Object.assign(v, { cols: MS_COLS, mineCount: MS_MINES, safe: MS_SAFE });
        const ms = x.ms;
        if (ms) {
          Object.assign(v, { start: ms.start, progress: ms.seats.map((seat) => seat.open.length), endsAt: ms.startedAt + MS_MAX_MS });
          if (done) {
            Object.assign(v, { mines: ms.mines, boards: ms.seats.map((seat) => msCells(ms, seat, true)) });
            if (ms.end) v.end = ms.end;
            if (ms.boom) v.boom = ms.boom;
          }
        }
      } else if (x.coin) v.coin = x.coin;
      break;
    }
  }
  return v;
}

export type CrashBettor = { id: string; name: string; bet: number; auto?: number; cash?: number; payout?: number };
export type CrashRound = {
  ownerId: string;
  ownerName: string;
  at: number;
  bettingEndsAt: number;
  crashPoint: number;
  bettors: CrashBettor[];
  void?: boolean;
};

export const crashBustAt = (r: Pick<CrashRound, "bettingEndsAt" | "crashPoint">) =>
  r.bettingEndsAt + crashBustDelay(r.crashPoint);

/** What a riding crash bet settles at `now`: a multiplier (0 = lost), or null while it
 * rides on. An auto target the curve has already passed wins at the target even when the
 * tick or click that notices it comes late; `manual` (the owner's click) cashes at the
 * live multiplier. A manual click after the bust is just a loss, never a late cashout. */
export function crashSettle(
  r: Pick<CrashRound, "bettingEndsAt" | "crashPoint">,
  auto: number | undefined,
  now: number,
  manual = false,
): number | null {
  if (now < r.bettingEndsAt) return null;
  if (now >= crashBustAt(r)) return auto !== undefined && auto <= r.crashPoint ? auto : 0;
  const m = crashMultAt(now - r.bettingEndsAt);
  if (auto !== undefined && auto <= m) return auto;
  return manual ? m : null;
}

/** Status is derived from `now`, so the card is right whenever it is built; the crash
 * point only appears once the bust time has passed. */
export function crashCardJson(round: CrashRound, now: number): Record<string, unknown> {
  const bustAt = crashBustAt(round);
  const status = round.void ? "void" : now < round.bettingEndsAt ? "betting" : now < bustAt ? "running" : "busted";
  return {
    game: "crash",
    status,
    ownerId: round.ownerId,
    ownerName: round.ownerName,
    bet: round.bettors.reduce((sum, b) => sum + b.bet, 0),
    at: round.at,
    bettingEndsAt: round.bettingEndsAt,
    startedAt: round.bettingEndsAt,
    growth: CRASH_GROWTH,
    tax: TAX_BANDS,
    bettors: round.bettors,
    ...(status === "busted" ? { crashAt: round.crashPoint } : {}),
  };
}
