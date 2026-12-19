import type { Rng } from "./casino";

export const MS_COLS = 9;
export const MS_ROWS = 9;
export const MS_CELLS = MS_COLS * MS_ROWS;
export const MS_MINES = 10;
export const MS_SAFE = MS_CELLS - MS_MINES;
/** Hard cap on a race, so two players flagging back and forth can't hold the pot forever. */
export const MS_MAX_MS = 10 * 60_000;
/** The most of the board the shared free opening may uncover. */
export const MS_MAX_OPENING = Math.floor(MS_SAFE / 2);

/** A board's shape. Every function below takes one, defaulting to the casino's 9x9, so
 * the games already stored as JSON read and play exactly as before. */
export type MsDims = { cols: number; rows: number; mines: number };
export const MS_DIMS: MsDims = { cols: MS_COLS, rows: MS_ROWS, mines: MS_MINES };
const cellsOf = (d: MsDims) => d.cols * d.rows;
export const msSafe = (d: MsDims = MS_DIMS) => cellsOf(d) - d.mines;

/** One player's copy of the shared board. `last` is their last move, for the idle clock. */
export type MsSeat = { open: number[]; flags: number[]; last: number };
export type MsEnd = "clear" | "boom" | "idle" | "time";
/** Secret: `mines` never leaves the server while the race is on. */
export type MsState = {
  mines: number[];
  start: number;
  startedAt: number;
  seats: [MsSeat, MsSeat];
  end?: MsEnd;
  boom?: { slot: 1 | 2; cell: number };
};

/** What a cell shows: 0-8 open, or one of these. */
export const MS_HIDDEN = -1;
export const MS_FLAG = -2;
export const MS_MINE = -3;

export function neighbors(i: number, dims: MsDims = MS_DIMS): number[] {
  const { cols, rows } = dims;
  const r = Math.floor(i / cols);
  const c = i % cols;
  const out: number[] = [];
  for (let dr = -1; dr <= 1; dr++)
    for (let dc = -1; dc <= 1; dc++) {
      const rr = r + dr;
      const cc = c + dc;
      if ((dr || dc) && rr >= 0 && rr < rows && cc >= 0 && cc < cols) out.push(rr * cols + cc);
    }
  return out;
}

export const adjacentMines = (mines: Set<number>, i: number, dims: MsDims = MS_DIMS) =>
  neighbors(i, dims).filter((n) => mines.has(n)).length;

/** Both players race on this one board. Instead of a per-player "first click is safe",
 * which would need a different board per player, the start cell and its neighbours are
 * kept clear, so the start is a zero and both seats open on the same flood. */
export function msStart(rng: Rng, now: number, dims: MsDims = MS_DIMS): MsState {
  const total = cellsOf(dims);
  const maxOpening = Math.floor(msSafe(dims) / 2);
  let start = 0;
  let mines: number[] = [];
  let open: number[] = [];
  // A free opening that uncovers most of the board leaves nothing to race over, so it
  // is dealt again. Bounded so a freak run of draws can't spin here.
  for (let tries = 0; tries < 20; tries++) {
    start = rng(total);
    const keepClear = new Set([start, ...neighbors(start, dims)]);
    const pool = Array.from({ length: total }, (_, i) => i).filter((i) => !keepClear.has(i));
    for (let i = 0; i < dims.mines; i++) {
      const j = i + rng(pool.length - i);
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    mines = pool.slice(0, dims.mines).sort((a, b) => a - b);
    open = flood(new Set(mines), new Set(), new Set(), [start], dims);
    if (open.length <= maxOpening) break;
  }
  const seat = (): MsSeat => ({ open: [...open], flags: [], last: now });
  return { mines, start, startedAt: now, seats: [seat(), seat()] };
}

/** Opens `from` and spreads through zeros. Flags stop the spread, as in every
 * minesweeper: a player who flagged a safe cell has to take the flag off themselves. */
function flood(mines: Set<number>, open: Set<number>, flags: Set<number>, from: number[], dims: MsDims): number[] {
  const added: number[] = [];
  const stack = [...from];
  while (stack.length) {
    const i = stack.pop()!;
    if (open.has(i) || mines.has(i) || flags.has(i)) continue;
    open.add(i);
    added.push(i);
    if (adjacentMines(mines, i, dims) === 0) stack.push(...neighbors(i, dims));
  }
  return added;
}

export type MsReveal = { seat: MsSeat; outcome: "ok" | "clear" } | { seat: MsSeat; outcome: "boom"; cell: number };

/** Reveal a hidden cell, or chord an open number whose flags are all placed. */
export function msReveal(s: Pick<MsState, "mines">, seat: MsSeat, cell: number, dims: MsDims = MS_DIMS): MsReveal | string {
  const mines = new Set(s.mines);
  const open = new Set(seat.open);
  const flags = new Set(seat.flags);
  if (flags.has(cell)) return "Take the flag off first";
  let targets = [cell];
  if (open.has(cell)) {
    const n = adjacentMines(mines, cell, dims);
    const around = neighbors(cell, dims);
    if (!n || around.filter((x) => flags.has(x)).length !== n) return "Flag every mine around that number first";
    targets = around.filter((x) => !open.has(x) && !flags.has(x));
    if (!targets.length) return "Nothing left to open there";
  }
  const hit = targets.find((x) => mines.has(x));
  if (hit !== undefined) return { seat, outcome: "boom", cell: hit };
  const added = flood(mines, open, flags, targets, dims);
  const next = { ...seat, open: [...seat.open, ...added] };
  return { seat: next, outcome: next.open.length === msSafe(dims) ? "clear" : "ok" };
}

export function msFlag(seat: MsSeat, cell: number): MsSeat | string {
  if (seat.open.includes(cell)) return "That cell is already open";
  const flags = seat.flags.includes(cell) ? seat.flags.filter((x) => x !== cell) : [...seat.flags, cell];
  return { ...seat, flags };
}

/** One seat's board as the cells it shows. Mines appear only when `withMines`, which
 * callers pass only once the race is over. */
export function msCells(s: Pick<MsState, "mines">, seat: MsSeat, withMines: boolean, dims: MsDims = MS_DIMS): number[] {
  const mines = new Set(s.mines);
  const cells = Array<number>(cellsOf(dims)).fill(MS_HIDDEN);
  for (const i of seat.flags) cells[i] = MS_FLAG;
  if (withMines) for (const i of s.mines) if (cells[i] !== MS_FLAG) cells[i] = MS_MINE;
  for (const i of seat.open) cells[i] = adjacentMines(mines, i, dims);
  return cells;
}
