import { DEFAULT_TURN_MS } from "./types";
import type { Engine, Result, Step } from "./types";

/** One missed turn is auto-played; a second in a row forfeits. */
const MAX_MISSES = 2;
/** Turns in a row with no capture and no man moved before the game is drawn. */
const QUIET_LIMIT = 40;

export type Move = { from: number; to: number };

export type CheckersState = {
  /** 64 squares, row 0 at the top, dark squares are where (row + col) is odd.
   * 0 empty; 1 and 2 are seat 0's and seat 1's men; 3 and 4 their kings.
   * Seat 0 starts at the bottom and moves up, seat 1 the other way. */
  board: number[];
  turn: number;
  /** The square of a piece that is part way through a multi-jump. */
  chain: number | null;
  quiet: number;
  misses: [number, number];
  last: [number, number] | null;
  over?: boolean;
  places?: number[];
  /** Missing from games saved before the host could pick it. */
  turnMs?: number;
};

const turnEnd = (s: CheckersState, now: number) => now + (s.turnMs ?? DEFAULT_TURN_MS);
const owner = (p: number) => (p - 1) % 2;
const isKing = (p: number) => p > 2;
const isJump = (m: Move) => Math.abs(m.to - m.from) > 9;

function startBoard() {
  const board = Array<number>(64).fill(0);
  for (let i = 0; i < 64; i++) {
    if (((i >> 3) + (i & 7)) % 2 !== 1) continue;
    if (i >> 3 < 3) board[i] = 2;
    else if (i >> 3 > 4) board[i] = 1;
  }
  return board;
}

function movesFrom(board: number[], from: number) {
  const p = board[from];
  const seat = owner(p);
  const r = from >> 3;
  const c = from & 7;
  const steps: Move[] = [];
  const jumps: Move[] = [];
  for (const dr of isKing(p) ? [-1, 1] : [seat === 0 ? -1 : 1])
    for (const dc of [-1, 1]) {
      const r1 = r + dr;
      const c1 = c + dc;
      if (r1 < 0 || r1 > 7 || c1 < 0 || c1 > 7) continue;
      const near = board[r1 * 8 + c1];
      if (!near) steps.push({ from, to: r1 * 8 + c1 });
      else if (owner(near) !== seat) {
        const r2 = r1 + dr;
        const c2 = c1 + dc;
        if (r2 >= 0 && r2 <= 7 && c2 >= 0 && c2 <= 7 && !board[r2 * 8 + c2]) jumps.push({ from, to: r2 * 8 + c2 });
      }
    }
  return { steps, jumps };
}

/** Captures are forced, and a multi-jump stays with its piece. */
function legalMoves(s: CheckersState): Move[] {
  if (s.chain !== null) return movesFrom(s.board, s.chain).jumps;
  const steps: Move[] = [];
  const jumps: Move[] = [];
  for (let i = 0; i < 64; i++) {
    if (!s.board[i] || owner(s.board[i]) !== s.turn) continue;
    const m = movesFrom(s.board, i);
    steps.push(...m.steps);
    jumps.push(...m.jumps);
  }
  return jumps.length ? jumps : steps;
}

function end(s: CheckersState, places: Result["places"]): Step<CheckersState> {
  return { state: { ...s, over: true, places }, deadlineAt: null, result: { places } };
}

function apply(s: CheckersState, m: Move, now: number): Step<CheckersState> {
  const seat = s.turn;
  const piece = s.board[m.from];
  const board = [...s.board];
  board[m.from] = 0;
  if (isJump(m)) board[(m.from + m.to) / 2] = 0;
  const crowned = !isKing(piece) && m.to >> 3 === (seat === 0 ? 0 : 7);
  board[m.to] = crowned ? piece + 2 : piece;
  const state: CheckersState = { ...s, board, last: [m.from, m.to] };

  // A man that crowns stops there, even with another jump open to its new king.
  if (isJump(m) && !crowned && movesFrom(board, m.to).jumps.length)
    return { state: { ...state, chain: m.to, quiet: 0 }, deadlineAt: turnEnd(s, now) };

  const quiet = isJump(m) || !isKing(piece) ? 0 : s.quiet + 1;
  const next = { ...state, chain: null, turn: 1 - seat, quiet };
  if (!legalMoves(next).length) return end(next, seat === 0 ? [1, 2] : [2, 1]);
  if (quiet >= QUIET_LIMIT) return end(next, [1, 1]);
  return { state: next, deadlineAt: turnEnd(s, now) };
}

function withMisses(step: Step<CheckersState>, seat: number, n: number): Step<CheckersState> {
  const misses: [number, number] = [...step.state.misses];
  misses[seat] = n;
  return { ...step, state: { ...step.state, misses } };
}

function forfeit(s: CheckersState, seat: number, now: number): Step<CheckersState> {
  // The places are kept so a later drop cannot turn a finished game around.
  if (s.over) return { state: s, deadlineAt: null, result: { places: s.places ?? [1, 1] } };
  if (seat !== 0 && seat !== 1) return { state: s, deadlineAt: turnEnd(s, now) };
  return end(s, seat === 0 ? [2, 1] : [1, 2]);
}

function square(input: unknown, key: string): number | null {
  if (typeof input !== "object" || input === null) return null;
  const v = (input as Record<string, unknown>)[key];
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v < 64 ? v : null;
}

export const checkers: Engine<CheckersState> = {
  seats: [2, 2],

  start(_n, rng, now, opts) {
    const turnMs = opts.turnMs ?? DEFAULT_TURN_MS;
    return {
      state: { board: startBoard(), turn: rng(2), chain: null, quiet: 0, misses: [0, 0], last: null, turnMs },
      deadlineAt: now + turnMs,
    };
  },

  act(s, seat, input, _rng, now) {
    if (s.over) return "This game is over";
    if (seat !== s.turn) return "It's not your turn";
    const from = square(input, "from");
    const to = square(input, "to");
    if (from === null || to === null) return "Pick a piece, then where it goes";
    const moves = legalMoves(s);
    const move = moves.find((m) => m.from === from && m.to === to);
    if (move) return withMisses(apply(s, move, now), seat, 0);
    if (s.chain !== null) return "Finish the jump with the same piece";
    if (!s.board[from] || owner(s.board[from]) !== seat) return "Pick one of your own pieces";
    if (moves.length && isJump(moves[0])) return "You have to capture";
    return "That piece can't go there";
  },

  tick(s, rng, now) {
    const seat = s.turn;
    const misses = s.misses[seat] + 1;
    if (misses >= MAX_MISSES) return forfeit(s, seat, now);
    let step: Step<CheckersState> = { state: s, deadlineAt: now };
    // The whole turn, so a multi-jump left to the clock does not count as a second miss.
    do {
      const moves = legalMoves(step.state);
      if (!moves.length) return forfeit(step.state, seat, now);
      step = apply(step.state, moves[rng(moves.length)], now);
    } while (!step.result && step.state.turn === seat);
    return withMisses(step, seat, misses);
  },

  drop(s, seat, _rng, now) {
    return forfeit(s, seat, now);
  },

  view(s, seat) {
    const legal = !s.over && seat === s.turn ? legalMoves(s) : [];
    return {
      board: s.board,
      turn: s.turn,
      chain: s.chain,
      last: s.last,
      drawIn: QUIET_LIMIT - s.quiet,
      mustCapture: legal.length > 0 && isJump(legal[0]),
      legal,
    };
  },
};
