import { expect } from "bun:test";
import type { Engine, Rng, Step } from "./types";

// Plays an engine at random through its own legal moves. Every game gets this through
// fuzz.test.ts by being in the registry, and its own test can run it before it is.

const GAMES_PER_RUN = 300;
const MAX_STEPS = 20_000;

/** Seeded, so a failure replays. */
export function seeded(seed: number): Rng {
  let x = seed >>> 0 || 1;
  return (n) => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x % n;
  };
}

export type FuzzOptions = {
  boards?: readonly string[];
  games?: number;
  /** Strings that seat must never see from anyone else's view or a spectator's while
   * the game is running: its hand, its ships. Checked on every step. */
  secrets?: (state: never, seat: number) => string[];
  /** A game that keeps state over a whole run may need more than the default steps. */
  maxSteps?: number;
};

function checkResult(step: Step<unknown>, n: number) {
  const { places } = step.result!;
  expect(places).toHaveLength(n);
  for (const p of places) {
    expect(Number.isInteger(p)).toBe(true);
    expect(p).toBeGreaterThanOrEqual(1);
    expect(p).toBeLessThanOrEqual(n);
  }
  expect(Math.min(...places)).toBe(1);
}

function checkSecrets(engine: Engine<unknown>, state: unknown, n: number, now: number, secrets: FuzzOptions["secrets"]) {
  if (!secrets) return;
  const spectator = JSON.stringify(engine.view(state, null, now));
  for (let owner = 0; owner < n; owner++) {
    for (const secret of secrets(state as never, owner)) {
      expect(spectator).not.toContain(secret);
      for (let other = 0; other < n; other++)
        if (other !== owner) expect(JSON.stringify(engine.view(state, other, now))).not.toContain(secret);
    }
  }
}

/** One game. `idle` makes some turns time out; `leave` drops a seat part way. */
export function playOne(engine: Engine<unknown>, n: number, seed: number, opts: FuzzOptions, board: string | undefined, idle: boolean, leave: boolean) {
  const rng = seeded(seed);
  let now = 1_000_000;
  let step = engine.start(n, rng, now, board ? { board } : {});
  let dropped = false;
  const limit = opts.maxSteps ?? MAX_STEPS;
  for (let i = 0; i < limit; i++) {
    if (step.result) return checkResult(step, n);
    now += 1 + rng(500);

    if (leave && !dropped && i === 3 && n > 1) {
      step = engine.drop(step.state, rng(n), rng, now);
      dropped = true;
      continue;
    }

    const movers: number[] = [];
    for (let seat = 0; seat < n; seat++) if (engine.view(step.state, seat, now).legal.length) movers.push(seat);
    // Spectators see no moves, whatever the game.
    expect(engine.view(step.state, null, now).legal).toEqual([]);
    checkSecrets(engine, step.state, n, now, opts.secrets);

    if (!movers.length || (idle && rng(4) === 0)) {
      // Nobody can move and nothing has ended, so only the clock can help; or an idle
      // turn. Either way the sweeper would call this, and it has to make progress.
      const before = JSON.stringify(step.state);
      const after = engine.tick(step.state, rng, step.deadlineAt ?? now);
      expect(after.result !== undefined || JSON.stringify(after.state) !== before).toBe(true);
      step = after;
      continue;
    }

    const seat = movers[rng(movers.length)];
    const legal = engine.view(step.state, seat, now).legal;
    const next = engine.act(step.state, seat, legal[rng(legal.length)], rng, now);
    if (typeof next === "string") throw new Error(`refused a legal move: ${next}`);
    step = next;
  }
  throw new Error("game did not end");
}

/** Random games at the smallest, middle and largest table, with idle players and walkouts,
 * then junk input. Throws on the first thing wrong. */
export function fuzzEngine(engine: Engine<unknown>, opts: FuzzOptions = {}) {
  const [min, max] = engine.seats;
  const counts = [...new Set([min, Math.ceil((min + max) / 2), max])];
  const boards = opts.boards?.length ? [...opts.boards] : [undefined];
  const games = opts.games ?? GAMES_PER_RUN;
  for (const n of counts)
    for (const board of boards)
      for (let seed = 1; seed <= games; seed++) {
        playOne(engine, n, seed * 7919, opts, board, false, false);
        playOne(engine, n, seed * 104_729, opts, board, true, false);
        playOne(engine, n, seed * 15_485_863, opts, board, false, true);
      }
  const rng = seeded(42);
  const step = engine.start(max, rng, 1000, boards[0] ? { board: boards[0] } : {});
  for (const junk of [null, undefined, "", "x", -1, 1e9, 1.5, {}, [], { a: 1 }, [[]], true])
    for (let seat = 0; seat < max; seat++) {
      // Junk is refused, or it happened to be a valid move: either is fine. Throwing isn't.
      const out = engine.act(step.state, seat, junk, rng, 1001);
      expect(typeof out === "string" || typeof out === "object").toBe(true);
    }
}
