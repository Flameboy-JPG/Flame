import { DEFAULT_TURN_MS } from "./types";
import type { Engine, Rng, Step } from "./types";

/** Long enough to see a card land and shout; short enough that nobody can be caught
 * from last turn. */
const CATCH_MS = 5_000;
const MAX_MISSES = 2;
const HAND = 7;
const LOG = 5;
/** Drawing is allowed with a playable card in hand, so a table can circle for ever (random
 * players do). Past this many turns the fewest cards wins, which no real game reaches. */
const MAX_TURNS = 400;

export const COLORS: readonly string[] = ["a", "b", "c", "d"];

// A face is one int, so a hand is a short list of numbers. Colour * 13 + rank for the
// four colours (rank 0-9 is the number), then the two wilds.
const SKIP = 10;
const REVERSE = 11;
const DRAW2 = 12;
const WILD = 52;
const WILD4 = 53;
const colorOf = (face: number) => (face < WILD ? Math.floor(face / 13) : -1);
const rankOf = (face: number) => (face < WILD ? face % 13 : face);

/** 108 cards: per colour one 0, two each of 1-9, Skip, Reverse and Draw 2; four of each wild. */
export function fullDeck(): number[] {
  const deck: number[] = [];
  for (let c = 0; c < 4; c++) for (let r = 0; r < 13; r++) for (let k = 0; k < (r === 0 ? 1 : 2); k++) deck.push(c * 13 + r);
  for (let k = 0; k < 4; k++) deck.push(WILD, WILD4);
  return deck;
}

export type LCEvent = {
  seat: number;
  kind: "play" | "draw" | "pass" | "call" | "catch" | "drop";
  face?: number;
  color?: number;
  target?: number;
  count?: number;
};

export type LCState = {
  hands: number[][];
  /** The next draw is the last entry. */
  deck: number[];
  /** Discards; the top card is the last entry. */
  pile: number[];
  /** What the next card must match, which a wild on top has chosen. */
  color: number;
  turn: number;
  dir: 1 | -1;
  /** Index in the mover's hand of the card they just drew, or -1. Only that card may be played. */
  drawn: number;
  misses: number[];
  gone: boolean[];
  /** When a seat on one card stops being catchable. */
  until: number[];
  called: boolean[];
  due: number;
  turns: number;
  log: LCEvent[];
  places?: number[];
  /** Missing from games saved before the host could pick it. */
  turnMs?: number;
};

const turnEnd = (s: LCState, now: number) => now + (s.turnMs ?? DEFAULT_TURN_MS);

function shuffle(cards: number[], rng: Rng): number[] {
  const out = [...cards];
  for (let i = out.length - 1; i > 0; i--) {
    const j = rng(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const copy = (s: LCState): LCState => ({
  ...s,
  hands: s.hands.map((h) => [...h]),
  deck: [...s.deck],
  pile: [...s.pile],
  misses: [...s.misses],
  gone: [...s.gone],
  until: [...s.until],
  called: [...s.called],
  log: [...s.log],
});

const liveSeats = (s: LCState) => s.hands.map((_, i) => i).filter((i) => !s.gone[i]);

function nextSeat(s: LCState, from: number): number {
  const n = s.hands.length;
  let at = from;
  do at = (at + s.dir + n) % n;
  while (s.gone[at]);
  return at;
}

const canDraw = (s: LCState) => s.deck.length > 0 || s.pile.length > 1;

const fits = (s: LCState, face: number) =>
  face >= WILD || colorOf(face) === s.color || rankOf(face) === rankOf(s.pile[s.pile.length - 1]);

function note(s: LCState, ev: LCEvent) {
  s.log.push(ev);
  if (s.log.length > LOG) s.log.shift();
}

/** Mutates `s`, which must be a copy. When the deck is empty the discards under the top
 * card are shuffled back in; if there is still nothing, the draw is short. */
function draw(s: LCState, seat: number, count: number, rng: Rng): number {
  let got = 0;
  while (got < count) {
    if (!s.deck.length) {
      if (s.pile.length < 2) break;
      const top = s.pile.pop()!;
      s.deck = shuffle(s.pile, rng);
      s.pile = [top];
    }
    s.hands[seat].push(s.deck.pop()!);
    got++;
  }
  return got;
}

function end(s: LCState): Step<LCState> {
  const live = liveSeats(s);
  const places = s.hands.map((hand, i) =>
    s.gone[i] ? live.length + 1 : 1 + live.filter((j) => s.hands[j].length < hand.length).length,
  );
  return { state: { ...s, places }, deadlineAt: null, result: { places } };
}

function over(s: LCState): Step<LCState> {
  return { state: s, deadlineAt: null, result: { places: s.places! } };
}

/** The turn moves to `to`, with a fresh clock. */
function handOver(s: LCState, to: number, now: number): Step<LCState> {
  if (++s.turns >= MAX_TURNS) return end(s);
  s.turn = to;
  s.drawn = -1;
  s.due = turnEnd(s, now);
  return { state: s, deadlineAt: s.due };
}

function dropSeat(s: LCState, seat: number, rng: Rng, now: number): Step<LCState> {
  if (s.places) return over(s);
  if (!Number.isInteger(seat) || seat < 0 || seat >= s.hands.length || s.gone[seat]) return { state: s, deadlineAt: s.due };
  const n = copy(s);
  n.gone[seat] = true;
  n.deck = shuffle([...n.deck, ...n.hands[seat]], rng);
  n.hands[seat] = [];
  n.until[seat] = 0;
  n.called[seat] = false;
  note(n, { seat, kind: "drop" });
  const live = liveSeats(n);
  if (live.length === 1) return end(n);
  if (seat !== n.turn) return { state: n, deadlineAt: n.due };
  return handOver(n, nextSeat(n, seat), now);
}

function play(s: LCState, seat: number, input: Record<string, unknown>, rng: Rng, now: number): Step<LCState> | string {
  if (seat !== s.turn) return "It's not your turn";
  const hand = s.hands[seat];
  const at = input.card;
  if (typeof at !== "number" || !Number.isInteger(at) || at < 0 || at >= hand.length) return "Pick a card from your hand";
  if (s.drawn >= 0 && at !== s.drawn) return "You can only play the card you just drew";
  const face = hand[at];
  if (!fits(s, face)) return "That card doesn't match the colour or number";
  let color = colorOf(face);
  if (face >= WILD) {
    color = typeof input.color === "string" ? COLORS.indexOf(input.color) : -1;
    if (color < 0) return "Pick a colour";
  }

  const n = copy(s);
  n.hands[seat].splice(at, 1);
  n.pile.push(face);
  n.color = color;
  n.misses[seat] = 0;
  note(n, { seat, kind: "play", face, color });

  let to = nextSeat(n, seat);
  const rank = rankOf(face);
  if (rank === REVERSE && liveSeats(n).length > 2) {
    n.dir = n.dir === 1 ? -1 : 1;
    to = nextSeat(n, seat);
  } else if (rank === SKIP || rank === REVERSE) {
    to = nextSeat(n, to);
  } else if (rank === DRAW2 || rank === WILD4) {
    const got = draw(n, to, rank === WILD4 ? 4 : 2, rng);
    if (got) note(n, { seat: to, kind: "draw", count: got });
    to = nextSeat(n, to);
  }

  // The penalty above still lands on a winning play, so it counts toward the others' places.
  if (!n.hands[seat].length) return end(n);
  if (n.hands[seat].length === 1) {
    n.until[seat] = now + CATCH_MS;
    n.called[seat] = false;
  }
  return handOver(n, to, now);
}

function catchable(s: LCState, seat: number, now: number) {
  return !s.gone[seat] && s.hands[seat].length === 1 && !s.called[seat] && s.until[seat] > now;
}

export const lastcard: Engine<LCState> = {
  seats: [2, 8],

  start(n, rng, now, opts) {
    const deck = shuffle(fullDeck(), rng);
    const hands = Array.from({ length: n }, () => deck.splice(-HAND));
    // A wild can't open the pile (it would have no colour), so the first other card does.
    const top = deck.splice(deck.findLastIndex((f) => f < WILD), 1)[0];
    const turn = rng(n);
    const turnMs = opts.turnMs ?? DEFAULT_TURN_MS;
    return {
      state: {
        hands,
        deck,
        pile: [top],
        color: colorOf(top),
        turn,
        dir: 1,
        drawn: -1,
        misses: Array(n).fill(0),
        gone: Array(n).fill(false),
        until: Array(n).fill(0),
        called: Array(n).fill(false),
        due: now + turnMs,
        turns: 0,
        log: [],
        turnMs,
      },
      deadlineAt: now + turnMs,
    };
  },

  act(s, seat, input, rng, now) {
    if (s.places) return "This game is over";
    if (!Number.isInteger(seat) || seat < 0 || seat >= s.hands.length || s.gone[seat]) return "You're not in this game";
    if (typeof input !== "object" || input === null || Array.isArray(input)) return "Pick a move";
    const move = input as Record<string, unknown>;

    switch (move.t) {
      case "play":
        return play(s, seat, move, rng, now);

      case "draw": {
        if (seat !== s.turn) return "It's not your turn";
        if (s.drawn >= 0) return "You already drew. Play that card or pass";
        if (!canDraw(s)) return "There's nothing left to draw. Pass instead";
        const n = copy(s);
        draw(n, seat, 1, rng);
        n.drawn = n.hands[seat].length - 1;
        n.due = turnEnd(s, now);
        note(n, { seat, kind: "draw", count: 1 });
        return { state: n, deadlineAt: n.due };
      }

      case "pass": {
        if (seat !== s.turn) return "It's not your turn";
        if (s.drawn < 0 && canDraw(s)) return "Draw a card first";
        const n = copy(s);
        n.misses[seat] = 0;
        note(n, { seat, kind: "pass" });
        return handOver(n, nextSeat(n, seat), now);
      }

      case "call": {
        if (s.hands[seat].length !== 1) return "You can only call with one card left";
        if (s.called[seat]) return "You already called it";
        const n = copy(s);
        n.called[seat] = true;
        note(n, { seat, kind: "call" });
        return { state: n, deadlineAt: n.due };
      }

      case "catch": {
        const target = move.seat;
        if (typeof target !== "number" || !Number.isInteger(target) || target < 0 || target >= s.hands.length) return "Pick a player";
        if (target === seat) return "You can't catch yourself";
        if (!catchable(s, target, now)) return "Too late. They're safe";
        const n = copy(s);
        const got = draw(n, target, 2, rng);
        n.until[target] = 0;
        note(n, { seat, kind: "catch", target, count: got });
        return { state: n, deadlineAt: n.due };
      }

      default:
        return "Pick a move";
    }
  },

  tick(s, rng, now) {
    if (s.places) return over(s);
    const seat = s.turn;
    const misses = s.misses[seat] + 1;
    if (misses >= MAX_MISSES) return dropSeat(s, seat, rng, now);
    const n = copy(s);
    n.misses[seat] = misses;
    if (n.drawn < 0 && canDraw(n)) {
      draw(n, seat, 1, rng);
      note(n, { seat, kind: "draw", count: 1 });
    }
    note(n, { seat, kind: "pass" });
    return handOver(n, nextSeat(n, seat), now);
  },

  drop: dropSeat,

  view(s, seat, now) {
    const done = s.places !== undefined;
    const me = seat !== null && Number.isInteger(seat) && seat >= 0 && seat < s.hands.length && !s.gone[seat] ? seat : null;
    const legal: unknown[] = [];
    if (!done && me !== null) {
      if (me === s.turn) {
        s.hands[me].forEach((face, card) => {
          if ((s.drawn >= 0 && card !== s.drawn) || !fits(s, face)) return;
          if (face < WILD) legal.push({ t: "play", card });
          else for (const color of COLORS) legal.push({ t: "play", card, color });
        });
        if (s.drawn < 0 && canDraw(s)) legal.push({ t: "draw" });
        if (s.drawn >= 0 || !canDraw(s)) legal.push({ t: "pass" });
      }
      if (s.hands[me].length === 1 && !s.called[me]) legal.push({ t: "call" });
      s.hands.forEach((_, other) => {
        if (other !== me && catchable(s, other, now)) legal.push({ t: "catch", seat: other });
      });
    }
    return {
      hand: me === null ? [] : s.hands[me],
      hands: done ? s.hands : null,
      counts: s.hands.map((h) => h.length),
      top: s.pile[s.pile.length - 1],
      pile: s.pile.length,
      color: s.color,
      turn: s.turn,
      dir: s.dir,
      deck: s.deck.length + s.pile.length - 1,
      drawn: s.drawn >= 0,
      called: s.called,
      gone: s.gone,
      // Remaining time rather than a clock time: the browser's clock is not ours.
      catchMs: s.hands.map((_, other) => (!done && catchable(s, other, now) ? s.until[other] - now : 0)),
      catchId: s.until,
      log: s.log,
      legal,
    };
  },
};
