import { DEFAULT_TURN_MS } from "./types";
import type { Engine, Result, Step } from "./types";

const SIZE = 8;
const CELLS = SIZE * SIZE;
/** One missed turn is auto-played; a second in a row forfeits. */
const MAX_MISSES = 2;
const DIRECTIONS = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];

export type ReversiState = {
  /** 0 is empty; otherwise seat + 1. Row 0 is the top, so a cell is row * 8 + column. */
  board: number[];
  turn: number;
  misses: [number, number];
  /** The cell played last, so both players can see where the board just changed. */
  last: number | null;
  /** The discs that move turned over, so the board can animate just those. */
  flipped: number[];
  /** The seat that had no legal move and was skipped, until the player who went again moves. */
  passed: number | null;
  /** Set once the game is over, so a late tick or drop can answer with the same result. */
  places?: number[];
  /** Missing from games saved before the host could pick it. */
  turnMs?: number;
};

/** The discs a seat would flip by playing `at`. Empty means the move is not allowed. */
function flipsAt(board: number[], at: number, seat: number): number[] {
  if (board[at]) return [];
  const mine = seat + 1;
  const theirs = 3 - mine;
  const flips: number[] = [];
  for (const [dr, dc] of DIRECTIONS) {
    const run: number[] = [];
    let r = Math.floor(at / SIZE) + dr;
    let c = (at % SIZE) + dc;
    while (r >= 0 && r < SIZE && c >= 0 && c < SIZE && board[r * SIZE + c] === theirs) {
      run.push(r * SIZE + c);
      r += dr;
      c += dc;
    }
    // A run only flips when one of the mover's own discs closes it off; the board's edge doesn't.
    if (run.length && r >= 0 && r < SIZE && c >= 0 && c < SIZE && board[r * SIZE + c] === mine) flips.push(...run);
  }
  return flips;
}

const movesFor = (board: number[], seat: number) =>
  Array.from({ length: CELLS }, (_, i) => i).filter((i) => flipsAt(board, i, seat).length);

const count = (board: number[], seat: number) => board.filter((v) => v === seat + 1).length;

function end(s: ReversiState, places: Result["places"]): Step<ReversiState> {
  return { state: { ...s, places }, deadlineAt: null, result: { places } };
}

function forfeit(s: ReversiState, seat: number): Step<ReversiState> {
  return end(s, seat === 0 ? [2, 1] : [1, 2]);
}

function finished(s: ReversiState): Step<ReversiState> {
  return { state: s, deadlineAt: null, result: { places: s.places! } };
}

function place(s: ReversiState, seat: number, at: number, now: number): Step<ReversiState> {
  const board = [...s.board];
  const flipped = flipsAt(board, at, seat);
  for (const i of flipped) board[i] = seat + 1;
  board[at] = seat + 1;
  const misses: [number, number] = [...s.misses];
  misses[seat] = 0;
  const base = { ...s, board, misses, last: at, flipped };

  const other = seat === 0 ? 1 : 0;
  const deadlineAt = now + (s.turnMs ?? DEFAULT_TURN_MS);
  if (movesFor(board, other).length) return { state: { ...base, turn: other, passed: null }, deadlineAt };
  // The other side is stuck: the mover goes again, and the view says who was skipped.
  if (movesFor(board, seat).length) return { state: { ...base, turn: seat, passed: other }, deadlineAt };

  const mine = count(board, seat);
  const theirs = count(board, other);
  const winner = mine > theirs ? seat : other;
  const places = mine === theirs ? [1, 1] : winner === 0 ? [1, 2] : [2, 1];
  return end({ ...base, passed: null }, places);
}

export const reversi: Engine<ReversiState> = {
  seats: [2, 2],

  start(_n, rng, now, opts) {
    const turnMs = opts.turnMs ?? DEFAULT_TURN_MS;
    const board: number[] = Array(CELLS).fill(0);
    // Seat 0 is the one on the diagonal that gives the standard opening.
    board[3 * SIZE + 4] = board[4 * SIZE + 3] = 1;
    board[3 * SIZE + 3] = board[4 * SIZE + 4] = 2;
    return { state: { board, turn: rng(2), misses: [0, 0], last: null, flipped: [], passed: null, turnMs }, deadlineAt: now + turnMs };
  },

  act(s, seat, input, _rng, now) {
    if (s.places) return "This game is over";
    if (seat !== s.turn) return "It's not your turn";
    if (typeof input !== "number" || !Number.isInteger(input) || input < 0 || input >= CELLS) return "Pick a square";
    if (s.board[input]) return "That square is taken";
    if (!flipsAt(s.board, input, seat).length) return "A move has to flip at least one of their discs";
    return place(s, seat, input, now);
  },

  tick(s, rng, now) {
    if (s.places) return finished(s);
    const misses = s.misses[s.turn] + 1;
    if (misses >= MAX_MISSES) return forfeit(s, s.turn);
    const open = movesFor(s.board, s.turn);
    const played = place(s, s.turn, open[rng(open.length)], now);
    const after: [number, number] = [...played.state.misses];
    after[s.turn] = misses;
    return { ...played, state: { ...played.state, misses: after } };
  },

  drop(s, seat) {
    return s.places ? finished(s) : forfeit(s, seat);
  },

  view(s, seat) {
    return {
      board: s.board,
      turn: s.turn,
      last: s.last,
      flipped: s.flipped,
      passed: s.passed,
      counts: [count(s.board, 0), count(s.board, 1)],
      legal: !s.places && seat === s.turn ? movesFor(s.board, seat) : [],
    };
  },
};
