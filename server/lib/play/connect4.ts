import { lineThrough } from "../casino";
import { DEFAULT_TURN_MS } from "./types";
import type { Engine, Result, Step } from "./types";

const COLS = 7;
const ROWS = 6;
/** One missed turn is auto-played; a second in a row forfeits. */
const MAX_MISSES = 2;

export type C4State = {
  /** 0 is empty; otherwise seat + 1. Row 0 is the top. */
  board: number[];
  turn: number;
  misses: [number, number];
  line?: number[];
  over?: boolean;
  /** Missing from games saved before the host could pick it. */
  turnMs?: number;
};

const openColumns = (board: number[]) =>
  Array.from({ length: COLS }, (_, c) => c).filter((c) => !board[c]);

function place(s: C4State, seat: number, col: number, now: number): Step<C4State> {
  const board = [...s.board];
  let at = -1;
  for (let r = ROWS - 1; r >= 0 && at < 0; r--) if (!board[r * COLS + col]) at = r * COLS + col;
  board[at] = seat + 1;
  const line = lineThrough(board, at, COLS, 4);
  const misses: [number, number] = [...s.misses];
  misses[seat] = 0;
  if (line) return end({ ...s, board, misses, line }, seat === 0 ? [1, 2] : [2, 1]);
  if (board.every(Boolean)) return end({ ...s, board, misses }, [1, 1]);
  return { state: { ...s, board, misses, turn: seat === 0 ? 1 : 0 }, deadlineAt: now + (s.turnMs ?? DEFAULT_TURN_MS) };
}

function end(s: C4State, places: Result["places"]): Step<C4State> {
  return { state: { ...s, over: true }, deadlineAt: null, result: { places } };
}

export const connect4: Engine<C4State> = {
  seats: [2, 2],

  start(_n, rng, now, opts) {
    const turnMs = opts.turnMs ?? DEFAULT_TURN_MS;
    return {
      state: { board: Array(COLS * ROWS).fill(0), turn: rng(2), misses: [0, 0], turnMs },
      deadlineAt: now + turnMs,
    };
  },

  act(s, seat, input, _rng, now) {
    if (s.over) return "This game is over";
    if (seat !== s.turn) return "It's not your turn";
    if (typeof input !== "number" || !Number.isInteger(input) || input < 0 || input >= COLS)
      return "Pick a column";
    if (s.board[input]) return "That column is full";
    return place(s, seat, input, now);
  },

  tick(s, rng, now) {
    const misses = s.misses[s.turn] + 1;
    if (misses >= MAX_MISSES) return this.drop(s, s.turn, rng, now);
    const open = openColumns(s.board);
    const played = place(s, s.turn, open[rng(open.length)], now);
    const after: [number, number] = [...played.state.misses];
    after[s.turn] = misses;
    return { ...played, state: { ...played.state, misses: after } };
  },

  drop(s, seat) {
    return end(s, seat === 0 ? [2, 1] : [1, 2]);
  },

  view(s, seat) {
    return {
      board: s.board,
      turn: s.turn,
      line: s.line ?? null,
      legal: !s.over && seat === s.turn ? openColumns(s.board) : [],
    };
  },
};
