import { DEFAULT_TURN_MS } from "./types";
import type { Engine, Rng, Step } from "./types";

const DICE = 5;
const REVEAL_MS = 8_000;
/** One missed turn is auto-played; a second in a row drops the seat. */
const MAX_MISSES = 2;

export type Bid = { qty: number; face: number; by: number };

export type LDState = {
  /** Dice each seat has left. 0 is out, beaten or dropped. */
  counts: number[];
  /** This round's roll. It stays through the reveal, when `counts` has already moved on. */
  dice: number[][];
  turn: number;
  bid: Bid | null;
  /** Set between a call and the next roll. `turn` is already the seat that starts the next round. */
  reveal: { caller: number; loser: number; total: number } | null;
  /** Who has read the reveal. It ends when everyone still in has, or on the timer. */
  nexted: number[];
  misses: number[];
  /** Seats in the order they went out. */
  out: number[];
  round: number;
  at: number;
  over?: boolean;
  /** Missing from games saved before the host could pick it. */
  turnMs?: number;
};

const turnEnd = (s: LDState, now: number) => now + (s.turnMs ?? DEFAULT_TURN_MS);

type Move = { t: "bid"; qty: number; face: number } | { t: "liar" } | { t: "next" };

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const liveCount = (counts: number[]) => counts.filter(Boolean).length;

/** The next seat with dice after `from`. */
function after(counts: number[], from: number): number {
  for (let i = 1; i <= counts.length; i++) {
    const seat = (from + i) % counts.length;
    if (counts[seat] > 0) return seat;
  }
  return from;
}

const roll = (counts: number[], rng: Rng) => counts.map((c) => Array.from({ length: c }, () => 1 + rng(6)));

/** Ones are wild, so they count toward any face. */
export const matches = (die: number, face: number) => die === face || die === 1;

const beats = (prev: Bid | null, qty: number, face: number) =>
  !prev || qty > prev.qty || (qty === prev.qty && face > prev.face);

const go = (state: LDState, at: number): Step<LDState> => ({ state: { ...state, at }, deadlineAt: at });

function finish(s: LDState): Step<LDState> {
  const n = s.counts.length;
  const places = Array<number>(n).fill(1);
  s.out.forEach((seat, i) => (places[seat] = n - i));
  return { state: { ...s, over: true }, deadlineAt: null, result: { places } };
}

/** A few bids that read sensibly: per face the lowest one that beats the bid, and the next two up. */
function bids(s: LDState): Move[] {
  const total = sum(s.counts);
  const out: Move[] = [];
  for (let face = 2; face <= 6; face++) {
    const low = !s.bid ? 1 : face > s.bid.face ? s.bid.qty : s.bid.qty + 1;
    for (let qty = low; qty <= Math.min(low + 2, total); qty++) out.push({ t: "bid", qty, face });
  }
  return out;
}

function smallestRaise(s: LDState): { qty: number; face: number } | null {
  const b = s.bid;
  const next = !b ? { qty: 1, face: 2 } : b.face < 6 ? { qty: b.qty, face: b.face + 1 } : { qty: b.qty + 1, face: 2 };
  return next.qty <= sum(s.counts) ? next : null;
}

function raise(s: LDState, seat: number, qty: number, face: number, now: number): Step<LDState> {
  return go({ ...s, bid: { qty, face, by: seat }, turn: after(s.counts, seat) }, turnEnd(s, now));
}

function call(s: LDState, caller: number, now: number): Step<LDState> {
  const bid = s.bid!;
  const total = sum(s.dice.map((d) => d.filter((x) => matches(x, bid.face)).length));
  const loser = total >= bid.qty ? caller : bid.by;
  const counts = [...s.counts];
  counts[loser]--;
  const next: LDState = {
    ...s,
    counts,
    out: counts[loser] ? s.out : [...s.out, loser],
    reveal: { caller, loser, total },
    nexted: [],
    turn: counts[loser] ? loser : after(counts, loser),
  };
  return liveCount(counts) === 1 ? finish(next) : go(next, now + REVEAL_MS);
}

function nextRound(s: LDState, rng: Rng, now: number): Step<LDState> {
  return go({ ...s, dice: roll(s.counts, rng), bid: null, reveal: null, nexted: [], round: s.round + 1 }, turnEnd(s, now));
}

function dropSeat(s: LDState, seat: number, now: number): Step<LDState> {
  if (s.over) return finish(s);
  if (!Number.isInteger(seat) || seat < 0 || seat >= s.counts.length || !s.counts[seat]) return { state: s, deadlineAt: s.at };
  const counts = [...s.counts];
  counts[seat] = 0;
  const next: LDState = {
    ...s,
    counts,
    // The reveal is still showing the dice that were on the table.
    dice: s.reveal ? s.dice : s.dice.map((d, i) => (i === seat ? [] : d)),
    out: [...s.out, seat],
  };
  if (liveCount(counts) === 1) return finish(next);
  // A bid from someone who left can't be called on them.
  if (!s.reveal && s.bid?.by === seat) next.bid = null;
  if (s.turn === seat) next.turn = after(counts, seat);
  return go(next, s.reveal ? s.at : turnEnd(s, now));
}

function withMisses(step: Step<LDState>, seat: number, misses: number): Step<LDState> {
  const m = [...step.state.misses];
  m[seat] = misses;
  return { ...step, state: { ...step.state, misses: m } };
}

export const liarsdice: Engine<LDState> = {
  seats: [2, 6],

  start(n, rng, now, opts) {
    const counts = Array<number>(n).fill(DICE);
    const turnMs = opts.turnMs ?? DEFAULT_TURN_MS;
    return {
      state: { counts, dice: roll(counts, rng), turn: rng(n), bid: null, reveal: null, nexted: [], misses: Array<number>(n).fill(0), out: [], round: 1, at: now + turnMs, turnMs },
      deadlineAt: now + turnMs,
    };
  },

  act(s, seat, input, rng, now) {
    if (s.over) return "This game is over";
    if (!Number.isInteger(seat) || seat < 0 || seat >= s.counts.length || !s.counts[seat]) return "You're out of this game";
    const move = typeof input === "object" && input !== null ? (input as { t?: unknown; qty?: unknown; face?: unknown }) : {};
    if (s.reveal) {
      if (move.t !== "next") return "Wait for the next round";
      if (s.nexted.includes(seat)) return "Waiting for the others";
      // One quick player used to skip it for the whole table, before anyone had read the dice.
      const nexted = [...s.nexted, seat];
      return s.counts.every((c, i) => !c || nexted.includes(i)) ? nextRound(s, rng, now) : { state: { ...s, nexted }, deadlineAt: s.at };
    }
    if (move.t === "next") return "There's no wait to skip";
    if (seat !== s.turn) return "It's not your turn";
    if (move.t === "liar") {
      if (!s.bid) return "There's no bid to call yet";
      return withMisses(call(s, seat, now), seat, 0);
    }
    if (move.t !== "bid") return "Bid, or call liar";
    const { qty, face } = move;
    if (typeof qty !== "number" || !Number.isInteger(qty) || qty < 1) return "Pick how many dice to bid on";
    if (face === 1) return "Ones are wild, so you can't bid on them";
    if (typeof face !== "number" || !Number.isInteger(face) || face < 2 || face > 6) return "Pick a face from 2 to 6";
    const total = sum(s.counts);
    if (qty > total) return `There are only ${total} dice on the table`;
    if (!beats(s.bid, qty, face)) return "Raise the bid: more dice, or the same number of a higher face";
    return withMisses(raise(s, seat, qty, face, now), seat, 0);
  },

  tick(s, rng, now) {
    if (s.over) return finish(s);
    if (s.reveal) return nextRound(s, rng, now);
    const seat = s.turn;
    const misses = s.misses[seat] + 1;
    if (misses >= MAX_MISSES) return dropSeat(s, seat, now);
    const low = smallestRaise(s);
    return withMisses(low ? raise(s, seat, low.qty, low.face, now) : call(s, seat, now), seat, misses);
  },

  drop(s, seat, _rng, now) {
    return dropSeat(s, seat, now);
  },

  view(s, seat) {
    const me = seat !== null && seat >= 0 && seat < s.counts.length ? seat : null;
    const live = !s.over && me !== null && s.counts[me] > 0;
    let legal: Move[] = [];
    if (live && s.reveal) legal = s.nexted.includes(me) ? [] : [{ t: "next" }];
    else if (live && me === s.turn) legal = s.bid ? [...bids(s), { t: "liar" }] : bids(s);
    return {
      counts: s.counts,
      round: s.round,
      turn: s.over || s.reveal ? null : s.turn,
      bid: s.bid,
      mine: me === null ? null : s.dice[me],
      // Nobody sees another seat's dice until a call puts them all on the table.
      reveal: s.reveal ? { ...s.reveal, dice: s.dice, next: s.over ? null : s.turn } : null,
      legal,
    };
  },
};
