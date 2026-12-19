import {
  MS_HIDDEN,
  MS_MAX_MS,
  MS_MINE,
  msCells,
  msFlag,
  msReveal,
  msStart,
  type MsDims,
  type MsSeat,
} from "../minesweeper";
import type { Engine, Result, Step } from "./types";

export const MS_BOARDS: Record<string, MsDims> = {
  easy: { cols: 9, rows: 9, mines: 10 },
  medium: { cols: 16, rows: 16, mines: 40 },
  hard: { cols: 30, rows: 16, mines: 99 },
};

/** A solo run's idle limit, from the last move. */
const SOLO_IDLE_MS = 10 * 60_000;
/** A racer who stops moving this long is out. */
const RACE_IDLE_MS = 60_000;

/** `out` is when this seat stopped (a mine, the idle clock, or leaving); `boom` is the
 * mine it stepped on. A dropped seat ranks below every seat that stayed. */
export type MsPlayer = MsSeat & { out: number | null; boom?: number; dropped?: true; cleared?: true };

export type MsGame = {
  board: string;
  /** Secret while the game runs: every seat races on these. */
  mines: number[];
  seats: MsPlayer[];
  /** When the match began, for the race's hard cap. */
  begun: number;
  /** The first accepted input: a solo run is timed from here, not from the deal. */
  startedAt: number | null;
  endedAt?: number;
  over?: boolean;
};

const dimsOf = (s: Pick<MsGame, "board">): MsDims => MS_BOARDS[s.board];
const cellCount = (d: MsDims) => d.cols * d.rows;
const solo = (s: MsGame) => s.seats.length === 1;
const alive = (s: MsGame) => s.seats.filter((x) => x.out === null);

/** The soonest of every clock that is running. */
function deadline(s: MsGame): number | null {
  if (s.over) return null;
  if (solo(s)) return s.seats[0].last + SOLO_IDLE_MS;
  return Math.min(...alive(s).map((x) => x.last + RACE_IDLE_MS), s.begun + MS_MAX_MS);
}

/** Best first: cleared, then still playing by cells open, then out by who lasted
 * longest, then anyone who left. */
const standing = (x: MsPlayer): [number, number] =>
  x.cleared ? [3, 0] : x.dropped ? [0, 0] : x.out !== null ? [1, x.out] : [2, x.open.length];
const beats = (a: [number, number], b: [number, number]) => a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]);

function places(seats: MsPlayer[]): number[] {
  const ranks = seats.map(standing);
  return ranks.map((r) => 1 + ranks.filter((o) => beats(o, r)).length);
}

function finish(s: MsGame, seats: MsPlayer[], now: number, result: Result): Step<MsGame> {
  return { state: { ...s, seats, over: true, endedAt: now }, deadlineAt: null, result };
}

/** A race ends when one seat is left standing, or at the cap. */
function settleRace(s: MsGame, seats: MsPlayer[], now: number): Step<MsGame> {
  const next = { ...s, seats };
  if (alive(next).length > 1 && now < s.begun + MS_MAX_MS) return { state: next, deadlineAt: deadline(next) };
  return finish(s, seats, now, { places: places(seats) });
}

const cellOf = (x: unknown, d: MsDims): number | null =>
  typeof x === "number" && Number.isInteger(x) && x >= 0 && x < cellCount(d) ? x : null;

export const minesweeper: Engine<MsGame> = {
  seats: [1, 8],

  start(n, rng, now, opts) {
    const board = opts.board && Object.hasOwn(MS_BOARDS, opts.board) ? opts.board : "easy";
    const base = msStart(rng, now, MS_BOARDS[board]);
    const seats: MsPlayer[] = Array.from({ length: n }, () => ({ open: [...base.seats[0].open], flags: [], last: now, out: null }));
    const state: MsGame = { board, mines: base.mines, seats, begun: now, startedAt: null };
    return { state, deadlineAt: deadline(state) };
  },

  act(s, seat, input, _rng, now) {
    if (s.over) return "This game is over";
    const me = Number.isInteger(seat) ? s.seats[seat] : undefined;
    if (!me) return "You're not in this game";
    if (me.out !== null) return "You're out of this round";
    const d = dimsOf(s);

    const isFlag = typeof input === "object" && input !== null && !Array.isArray(input) && Object.hasOwn(input, "flag");
    const cell = cellOf(isFlag ? (input as { flag: unknown }).flag : input, d);
    if (cell === null) return "Pick a cell on the board";

    const put = (next: MsPlayer): MsGame => ({
      ...s,
      seats: s.seats.map((x, i) => (i === seat ? { ...next, last: now } : x)),
      startedAt: s.startedAt ?? now,
    });
    const live = (state: MsGame): Step<MsGame> => ({ state, deadlineAt: deadline(state) });

    if (isFlag) {
      const flagged = msFlag(me, cell);
      return typeof flagged === "string" ? flagged : live(put({ ...me, ...flagged }));
    }

    const res = msReveal(s, me, cell, d);
    if (typeof res === "string") return res;
    if (res.outcome === "boom") {
      const state = put({ ...me, ...res.seat, out: now, boom: res.cell });
      if (solo(s)) return finish(state, state.seats, now, { places: [1] });
      return settleRace(state, state.seats, now);
    }
    if (res.outcome === "clear") {
      const state = put({ ...me, ...res.seat, cleared: true });
      // Floored so a one-click finish still counts as a time.
      if (solo(s)) return finish(state, state.seats, now, { places: [1], score: Math.max(1, now - state.startedAt!) });
      return finish(state, state.seats, now, { places: places(state.seats) });
    }
    return live(put({ ...me, ...res.seat }));
  },

  tick(s, _rng, now) {
    // Never earlier than the deadline, so something is always due.
    const at = Math.max(now, deadline(s) ?? now);
    if (solo(s)) return finish(s, s.seats, at, { places: [1] });
    const seats = s.seats.map((x) => (x.out === null && x.last + RACE_IDLE_MS <= at ? { ...x, out: x.last + RACE_IDLE_MS } : x));
    return settleRace(s, seats, at);
  },

  drop(s, seat, _rng, now) {
    const me = s.seats[seat];
    if (s.over || !me || me.out !== null) return { state: s, deadlineAt: deadline(s) };
    if (solo(s)) return finish(s, s.seats, now, { places: [1] });
    return settleRace(
      s,
      s.seats.map((x, i) => (i === seat ? { ...x, out: now, dropped: true as const } : x)),
      now,
    );
  },

  view(s, seat, now) {
    const d = dimsOf(s);
    const me = seat === null ? undefined : s.seats[seat];
    const over = !!s.over;
    // A spectator sees a board only once it is over, and then the winner's.
    const shown = me ?? (over ? s.seats[places(s.seats).indexOf(1)] : undefined);
    const cells = shown ? msCells(s, shown, over, d) : null;
    // The mine it stepped on is the one thing an out seat learns while the others race on.
    if (cells && !over && me?.boom !== undefined) cells[me.boom] = MS_MINE;
    const playing = !over && me !== undefined && me.out === null;
    return {
      cols: d.cols,
      rows: d.rows,
      mineCount: d.mines,
      safe: cellCount(d) - d.mines,
      cells,
      flags: me ? d.mines - me.flags.length : null,
      open: me ? me.open.length : null,
      startedAt: s.startedAt,
      elapsed: over && s.startedAt !== null ? (s.endedAt ?? s.startedAt) - s.startedAt : null,
      at: now,
      others: s.seats.flatMap((x, i) => (i === seat ? [] : [{ seat: i, open: x.open.length, out: x.out !== null }])),
      out: !!me && me.out !== null,
      boom: me?.boom ?? null,
      legal: playing && cells ? cells.flatMap((c, i) => (c === MS_HIDDEN ? [i] : [])) : [],
    };
  },
};
