import { expect, test } from "bun:test";
import { MS_DIMS, MS_FLAG, MS_HIDDEN, MS_MAX_MS, MS_MINE, msStart, neighbors } from "../minesweeper";
import { fuzzEngine, seeded } from "./harness";
import { MS_BOARDS, minesweeper, type MsGame } from "./minesweeper";
import type { Engine, Step } from "./types";

const rng = seeded(7);
const MIN = 60_000;

const begin = (n: number, board = "easy", at = 0, seed = 1) => minesweeper.start(n, seeded(seed), at, { board });
const size = (s: MsGame) => MS_BOARDS[s.board].cols * MS_BOARDS[s.board].rows;

function go(step: Step<MsGame>, seat: number, input: unknown, now: number): Step<MsGame> {
  const out = minesweeper.act(step.state, seat, input, rng, now);
  if (typeof out === "string") throw new Error(out);
  return out;
}

const refused = (step: Step<MsGame>, seat: number, input: unknown, now = 1) => {
  const out = minesweeper.act(step.state, seat, input, rng, now);
  if (typeof out !== "string") throw new Error("expected a refusal");
  return out;
};

const hiddenSafe = (s: MsGame, seat: number) => {
  const open = new Set(s.seats[seat].open);
  const mines = new Set(s.mines);
  return [...Array(size(s)).keys()].filter((i) => !open.has(i) && !mines.has(i));
};

/** Reveals every safe cell for `seat`, one move each `per` ms apart, until it ends. */
function clear(step: Step<MsGame>, seat: number, from: number, per: number) {
  let t = from;
  while (!step.result) {
    t += per;
    step = go(step, seat, hiddenSafe(step.state, seat)[0], t);
  }
  return { step, t };
}

const view = (step: Step<MsGame>, seat: number | null, now = 1) => minesweeper.view(step.state, seat, now);
const cellsOf = (step: Step<MsGame>, seat: number | null) => view(step, seat).cells as number[] | null;

test("every seat gets the same mines and the same free opening, on each board", () => {
  for (const [name, d] of Object.entries(MS_BOARDS))
    for (let seed = 1; seed <= 20; seed++) {
      const { state } = begin(8, name, 0, seed);
      expect(state.seats).toHaveLength(8);
      expect(state.mines).toHaveLength(d.mines);
      expect(new Set(state.mines).size).toBe(d.mines);
      const total = d.cols * d.rows;
      const first = state.seats[0].open;
      expect(first.length).toBeGreaterThan(0);
      expect(first.length).toBeLessThanOrEqual(Math.floor((total - d.mines) / 2));
      expect(first.some((i) => state.mines.includes(i))).toBe(false);
      for (const seat of state.seats) expect(seat.open).toEqual(first);
    }
  expect(MS_BOARDS).toEqual({
    easy: { cols: 9, rows: 9, mines: 10 },
    medium: { cols: 16, rows: 16, mines: 40 },
    hard: { cols: 30, rows: 16, mines: 99 },
  });
});

test("an unknown board falls back to easy", () => {
  expect(minesweeper.start(1, rng, 0, { board: "nightmare" }).state.board).toBe("easy");
  expect(minesweeper.start(1, rng, 0, {}).state.board).toBe("easy");
});

test("the casino's board is unchanged when no dimensions are given", () => {
  for (let seed = 1; seed <= 30; seed++) {
    const a = msStart(seeded(seed), 0);
    const b = msStart(seeded(seed), 0, MS_DIMS);
    expect(b).toEqual(a);
    expect(neighbors(0)).toEqual(neighbors(0, MS_DIMS));
  }
  expect(neighbors(0, MS_BOARDS.hard)).toEqual([1, 30, 31]);
});

test("a solo run is timed from the first move, not from the deal", () => {
  const first = begin(1);
  expect(view(first, 0).startedAt).toBeNull();
  const cell = hiddenSafe(first.state, 0)[0];
  const flagged = go(first, 0, { flag: cell }, 5000);
  expect(view(flagged, 0, 5000).startedAt).toBe(5000);
  const { step, t } = clear(go(flagged, 0, { flag: cell }, 5050), 0, 5050, 100);
  expect(step.result).toEqual({ places: [1], score: t - 5000 });
  expect(step.deadlineAt).toBeNull();
  expect(view(step, 0).elapsed).toBe(t - 5000);
});

test("clearing the board in one click still scores a time", () => {
  const { state } = begin(1);
  const hidden = hiddenSafe(state, 0);
  const left = hidden[0];
  const nearly = { ...state, seats: [{ ...state.seats[0], open: [...state.seats[0].open, ...hidden.slice(1)] }] };
  const done = go({ state: nearly, deadlineAt: null }, 0, left, 9);
  expect(done.result).toEqual({ places: [1], score: 1 });
});

test("a mine ends a solo run with no score", () => {
  const step = go(begin(1), 0, begin(1).state.mines[0], 3000);
  expect(step.result).toEqual({ places: [1] });
  expect(step.result).not.toHaveProperty("score");
  const v = view(step, 0);
  expect(v.out).toBe(true);
  expect((v.cells as number[]).filter((c) => c === MS_MINE)).toHaveLength(MS_BOARDS.easy.mines);
});

test("a solo run idles out ten minutes after its last move", () => {
  const first = begin(1, "easy", 0);
  expect(first.deadlineAt).toBe(10 * MIN);
  const moved = go(first, 0, { flag: hiddenSafe(first.state, 0)[0] }, 4 * MIN);
  expect(moved.deadlineAt).toBe(14 * MIN);
  const timedOut = minesweeper.tick(moved.state, rng, 14 * MIN);
  expect(timedOut.result).toEqual({ places: [1] });
  expect(timedOut.result).not.toHaveProperty("score");
});

test("leaving ends a solo run with no score, and leaving twice is harmless", () => {
  const first = begin(1);
  const gone = minesweeper.drop(first.state, 0, rng, 5);
  expect(gone.result).toEqual({ places: [1] });
  expect(minesweeper.drop(gone.state, 0, rng, 6).state.over).toBe(true);
  expect(refused({ ...gone }, 0, 0)).toBe("This game is over");
});

test("the first to clear wins, and the rest rank by how far they got", () => {
  let step = begin(3);
  step = go(step, 0, hiddenSafe(step.state, 0)[0], 1000);
  step = go(step, 2, step.state.mines[0], 2000);
  const { step: done } = clear(step, 1, 3000, 10);
  expect(done.result).toEqual({ places: [2, 1, 3] });
});

test("a mine puts a racer out, the last one standing wins, and out seats rank by who lasted", () => {
  let step = begin(4);
  const mine = (i: number) => step.state.mines[i];
  step = go(step, 3, mine(0), 1000);
  expect(step.result).toBeUndefined();
  expect(view(step, 3).out).toBe(true);
  expect(view(step, 3).legal).toEqual([]);
  expect(refused(step, 3, hiddenSafe(step.state, 3)[0])).toBe("You're out of this round");
  step = go(step, 1, mine(1), 2000);
  expect(step.result).toBeUndefined();
  step = go(step, 0, mine(2), 3000);
  expect(step.result).toEqual({ places: [2, 3, 1, 4] });
});

test("racers who go out at the same moment share a place", () => {
  let step = begin(3);
  step = go(step, 1, step.state.mines[0], 1000);
  step = go(step, 2, step.state.mines[1], 1000);
  expect(step.result).toEqual({ places: [1, 2, 2] });
});

test("an idle racer is out after a minute, and the rest play on", () => {
  let step = begin(3, "easy", 0);
  expect(step.deadlineAt).toBe(MIN);
  step = go(step, 0, { flag: hiddenSafe(step.state, 0)[0] }, 50_000);
  step = go(step, 1, { flag: hiddenSafe(step.state, 1)[0] }, 55_000);
  expect(step.deadlineAt).toBe(MIN);
  step = minesweeper.tick(step.state, rng, MIN);
  expect(step.result).toBeUndefined();
  expect(view(step, 2).out).toBe(true);
  expect(view(step, 0).others).toEqual([
    { seat: 1, open: step.state.seats[1].open.length, out: false },
    { seat: 2, open: step.state.seats[2].open.length, out: true },
  ]);
  expect(step.deadlineAt).toBe(50_000 + MIN);
});

test("when every other racer idles out the last one wins", () => {
  let step = begin(3, "easy", 0);
  step = go(step, 0, { flag: hiddenSafe(step.state, 0)[0] }, 30_000);
  step = minesweeper.tick(step.state, rng, MIN);
  expect(step.result).toEqual({ places: [1, 2, 2] });
});

test("at the ten minute cap the most cells open wins and ties share", () => {
  const first = begin(3);
  const seats = first.state.seats.map((x) => ({ ...x, last: MS_MAX_MS - 1000 }));
  let step: Step<MsGame> = { ...first, state: { ...first.state, seats } };
  step = go(step, 0, hiddenSafe(step.state, 0)[0], MS_MAX_MS - 500);
  expect(step.deadlineAt).toBe(MS_MAX_MS);
  const capped = minesweeper.tick(step.state, rng, MS_MAX_MS);
  expect(capped.result).toEqual({ places: [1, 2, 2] });
  expect(capped.result).not.toHaveProperty("score");

  const level = minesweeper.tick({ ...first.state, seats }, rng, MS_MAX_MS);
  expect(level.result).toEqual({ places: [1, 1, 1] });
});

test("a racer who has already hit a mine ranks below one still playing at the cap", () => {
  let step = begin(3);
  step = go(step, 2, step.state.mines[0], 1000);
  const seats = step.state.seats.map((x) => ({ ...x, last: MS_MAX_MS - 10 }));
  const capped = minesweeper.tick({ ...step.state, seats }, rng, MS_MAX_MS);
  expect(capped.result).toEqual({ places: [1, 1, 3] });
});

test("a seat that leaves ranks last, the rest play on, and leaving again changes nothing", () => {
  let step = begin(3);
  step = minesweeper.drop(step.state, 1, rng, 100);
  expect(step.result).toBeUndefined();
  expect(minesweeper.drop(step.state, 1, rng, 200).state).toEqual(step.state);
  step = go(step, 2, step.state.mines[0], 300);
  expect(step.result).toEqual({ places: [1, 3, 2] });
});

test("leaving a two player race hands it to the other seat", () => {
  const step = minesweeper.drop(begin(2).state, 0, rng, 100);
  expect(step.result).toEqual({ places: [2, 1] });
});

test("someone who already hit a mine keeps that place when they leave", () => {
  let step = begin(3);
  step = go(step, 0, step.state.mines[0], 100);
  step = minesweeper.drop(step.state, 0, rng, 200);
  expect(step.result).toBeUndefined();
  step = go(step, 1, step.state.mines[1], 300);
  expect(step.result).toEqual({ places: [3, 2, 1] });
});

test("every refusal a player could hit", () => {
  const step = begin(2);
  const [cell] = hiddenSafe(step.state, 0);
  const opened = step.state.seats[0].open[0];
  for (const bad of [-1, size(step.state), 1.5, NaN, "3", null, undefined, {}, [], [3], { flag: -1 }, { flag: "3" }, { flag: 1.5 }, { flag: null }, true])
    expect(refused(step, 0, bad)).toBe("Pick a cell on the board");
  expect(refused(step, 2, cell)).toBe("You're not in this game");
  expect(refused(step, -1, cell)).toBe("You're not in this game");
  expect(refused(step, 0.5, cell)).toBe("You're not in this game");
  expect(refused(step, 0, { flag: opened })).toBe("That cell is already open");

  const flagged = go(step, 0, { flag: cell }, 10);
  expect(refused(flagged, 0, cell)).toBe("Take the flag off first");
  const off = go(flagged, 0, { flag: cell }, 11);
  expect(off.state.seats[0].flags).toEqual([]);

  expect(refused(step, 0, opened)).toBe("Flag every mine around that number first");
});

test("flags are counted down, do not open anything, and are yours alone", () => {
  let step = begin(2);
  const [a, b] = hiddenSafe(step.state, 0);
  step = go(step, 0, { flag: a }, 10);
  step = go(step, 0, { flag: b }, 11);
  expect(view(step, 0).flags).toBe(MS_BOARDS.easy.mines - 2);
  expect(view(step, 1).flags).toBe(MS_BOARDS.easy.mines);
  expect(cellsOf(step, 0)![a]).toBe(MS_FLAG);
  expect(cellsOf(step, 1)![a]).toBe(MS_HIDDEN);
  expect(view(step, 0).legal).not.toContain(a);
  expect(view(step, 0).legal).toHaveLength(size(step.state) - step.state.seats[0].open.length - 2);
});

/** A start where some open number touches a hidden safe cell and at least one mine. */
function chordable() {
  for (let seed = 1; seed < 200; seed++) {
    const step = begin(2, "easy", 0, seed);
    const mines = new Set(step.state.mines);
    const open = new Set(step.state.seats[0].open);
    const at = step.state.seats[0].open.find((i) => {
      const around = neighbors(i);
      return around.some((x) => mines.has(x)) && around.some((x) => !open.has(x) && !mines.has(x));
    });
    if (at !== undefined) return { step, at, mines, open };
  }
  throw new Error("no chord found");
}

test("a number with its flags placed opens everything else around it", () => {
  const { step, at, mines, open } = chordable();
  let s = step;
  for (const x of neighbors(at)) if (mines.has(x)) s = go(s, 0, { flag: x }, 10);
  const before = s.state.seats[0].open.length;
  s = go(s, 0, at, 20);
  expect(s.state.seats[0].open.length).toBeGreaterThan(before);
  for (const x of neighbors(at)) if (!mines.has(x)) expect(s.state.seats[0].open).toContain(x);
  expect(open.size).toBe(before);
  expect(s.state.seats[1].open).toEqual(step.state.seats[1].open);
});

test("a chord with a flag on the wrong cell steps on the mine", () => {
  const { step, at, mines, open } = chordable();
  const wrong = neighbors(at).find((x) => !mines.has(x) && !open.has(x))!;
  const n = neighbors(at).filter((x) => mines.has(x)).length;
  let s = go(step, 0, { flag: wrong }, 10);
  for (const x of neighbors(at).filter((m) => mines.has(m)).slice(0, n - 1)) s = go(s, 0, { flag: x }, 11);
  s = go(s, 0, at, 20);
  expect(view(s, 0).out).toBe(true);
  expect(view(s, 0).boom).not.toBeNull();
});

test("legal lists exactly the hidden unflagged cells, and every one is accepted", () => {
  for (const board of Object.keys(MS_BOARDS)) {
    const step = begin(2, board);
    const legal = view(step, 0).legal as number[];
    expect(legal).toEqual(hiddenSafe(step.state, 0).concat(step.state.mines).sort((a, b) => a - b));
    expect(legal.length).toBeLessThanOrEqual(480);
    for (const cell of legal) expect(typeof minesweeper.act(step.state, 0, cell, rng, 1)).toBe("object");
    expect(view(step, null).legal).toEqual([]);
  }
});

test("no mine reaches a view while the game runs, and the view does not depend on where hidden ones are", () => {
  const step = begin(4, "hard", 0, 3);
  const s = step.state;
  const open = new Set(s.seats[0].open);
  const lonely = (i: number) => !open.has(i) && neighbors(i, MS_BOARDS.hard).every((x) => !open.has(x));
  const mine = s.mines.find(lonely)!;
  const safe = [...Array(size(s)).keys()].find((i) => lonely(i) && !s.mines.includes(i))!;
  const moved: MsGame = { ...s, mines: s.mines.map((m) => (m === mine ? safe : m)).sort((a, b) => a - b) };

  for (const seat of [null, 0, 1, 2, 3]) {
    const here = JSON.stringify(minesweeper.view(s, seat, 5));
    expect(here).toBe(JSON.stringify(minesweeper.view(moved, seat, 5)));
    expect(here).not.toContain(JSON.stringify(s.mines));
    expect(here).not.toContain('"mines"');
    const cells = minesweeper.view(s, seat, 5).cells as number[] | null;
    if (seat === null) expect(cells).toBeNull();
    else for (const [i, c] of cells!.entries()) if (!s.seats[seat].open.includes(i)) expect([MS_HIDDEN, MS_FLAG]).toContain(c);
  }

  // A flag on a mine and a flag on a safe cell look the same.
  const a = go(step, 0, { flag: mine }, 1);
  const b = go(step, 0, { flag: safe }, 1);
  expect((cellsOf(a, 0)![mine])).toBe(MS_FLAG);
  expect((cellsOf(b, 0)![safe])).toBe(MS_FLAG);
});

test("a racer sees only the others' progress, never their board", () => {
  let step = begin(3);
  step = go(step, 1, hiddenSafe(step.state, 1)[0], 10);
  const v = view(step, 0);
  expect(v.others).toEqual([
    { seat: 1, open: step.state.seats[1].open.length, out: false },
    { seat: 2, open: step.state.seats[2].open.length, out: false },
  ]);
  expect((v.others as { open: number }[])[0].open).toBeGreaterThan(step.state.seats[0].open.length);
  expect(JSON.stringify(v)).not.toContain(JSON.stringify(step.state.seats[1].open));
  const watcher = view(step, null);
  expect(watcher.cells).toBeNull();
  expect(watcher.others).toHaveLength(3);
});

test("an out racer learns only the mine they stepped on until the game ends", () => {
  let step = begin(3);
  const mine = step.state.mines[0];
  step = go(step, 2, mine, 10);
  const cells = cellsOf(step, 2)!;
  expect(cells.filter((c) => c === MS_MINE)).toEqual([MS_MINE]);
  expect(cells[mine]).toBe(MS_MINE);
  expect(view(step, 2).boom).toBe(mine);
  expect(view(step, 0).boom).toBeNull();


  const over = go(begin(2), 0, begin(2).state.mines[0], 5);
  expect(over.result).toBeDefined();
  expect(cellsOf(over, 1)!.filter((c) => c === MS_MINE)).toHaveLength(MS_BOARDS.easy.mines);
  expect(cellsOf(over, null)!.filter((c) => c === MS_MINE)).toHaveLength(MS_BOARDS.easy.mines);
});

test("junk input never throws", () => {
  const step = begin(2);
  const loop: Record<string, unknown> = {};
  loop.self = loop;
  const proto = Object.create(null) as Record<string, unknown>;
  proto.flag = 3;
  for (const junk of [loop, proto, { flag: loop }, { flag: [3] }, { flag: { flag: 3 } }, Symbol.iterator, 1n, () => 3, new Date(), [[3]], "flag"])
    expect(() => minesweeper.act(step.state, 0, junk, rng, 1)).not.toThrow();
});

test("random games always end, with idle racers and walkouts, and keep the mines to themselves", () => {
  fuzzEngine(minesweeper as Engine<unknown>, {
    boards: Object.keys(MS_BOARDS),
    games: 15,
    secrets: (state) => [JSON.stringify((state as MsGame).mines)],
  });
}, 120_000);
