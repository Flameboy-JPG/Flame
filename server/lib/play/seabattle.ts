import { DEFAULT_TURN_MS } from "./types";
import type { Engine, Result, Rng, Step } from "./types";

const SIZE = 10;
const CELLS = SIZE * SIZE;
/** The order a layout lists its ships in: ships[i] is LENGTHS[i] squares long. */
const LENGTHS = [5, 4, 3, 3, 2] as const;
const PLACE_MS = 90_000;
/** One missed turn is auto-played; a second in a row forfeits. */
const MAX_MISSES = 2;

export type Ship = { cell: number; across: boolean };

export type SeaBattleState = {
  /** null until that seat is ready. A layout stays in here: no view carries one until
   * the game is over. */
  fleets: (Ship[] | null)[];
  /** shots[seat]: the squares that seat has fired at, in order. */
  shots: number[][];
  battle: boolean;
  placeBy: number;
  turn: number;
  misses: [number, number];
  lastBy: number | null;
  winner?: number;
  /** Missing from games saved before the host could pick it. */
  turnMs?: number;
};

const turnEnd = (s: SeaBattleState, now: number) => now + (s.turnMs ?? DEFAULT_TURN_MS);

const cellsOf = (len: number, ship: Ship): number[] =>
  Array.from({ length: len }, (_, i) => ship.cell + (ship.across ? i : i * SIZE));

const onGrid = (len: number, { cell, across }: Ship) =>
  cell >= 0 && cell < CELLS && (across ? (cell % SIZE) + len <= SIZE : Math.floor(cell / SIZE) + len <= SIZE);

/** A seat's ships as one list of squares each. */
export const fleetCells = (fleet: Ship[]) => fleet.map((ship, i) => cellsOf(LENGTHS[i], ship));

function layout(input: unknown): Ship[] | string {
  const list = (input as { ships?: unknown }).ships;
  if (!Array.isArray(list) || list.length !== LENGTHS.length) return `Place all ${LENGTHS.length} ships`;
  const taken = new Set<number>();
  const fleet: Ship[] = [];
  for (const [i, raw] of list.entries()) {
    const { cell, across } = (raw ?? {}) as Partial<Ship>;
    if (typeof cell !== "number" || !Number.isInteger(cell) || typeof across !== "boolean")
      return `Ship ${i + 1} isn't a square and a direction`;
    const ship = { cell, across };
    if (!onGrid(LENGTHS[i], ship)) return `The ${LENGTHS[i]}-long ship doesn't fit on the grid`;
    for (const c of cellsOf(LENGTHS[i], ship)) {
      if (taken.has(c)) return "Ships can't overlap";
      taken.add(c);
    }
    fleet.push(ship);
  }
  return fleet;
}

/** Every ship goes where it fits, so this can't run out of room: five ships leave over
 * a hundred spots for the last one. */
function randomFleet(rng: Rng): Ship[] {
  const taken = new Set<number>();
  return LENGTHS.map((len) => {
    const options: Ship[] = [];
    for (const across of [true, false])
      for (let cell = 0; cell < CELLS; cell++) {
        const ship = { cell, across };
        if (onGrid(len, ship) && cellsOf(len, ship).every((c) => !taken.has(c))) options.push(ship);
      }
    const ship = options[rng(options.length)];
    for (const c of cellsOf(len, ship)) taken.add(c);
    return ship;
  });
}

const placesFor = (winner: number): Result["places"] => (winner === 0 ? [1, 2] : [2, 1]);

function end(s: SeaBattleState, winner: number): Step<SeaBattleState> {
  return { state: { ...s, winner }, deadlineAt: null, result: { places: placesFor(winner) } };
}

function begin(s: SeaBattleState, rng: Rng, now: number): Step<SeaBattleState> {
  return { state: { ...s, battle: true, turn: rng(2), misses: [0, 0] }, deadlineAt: turnEnd(s, now) };
}

function fire(s: SeaBattleState, seat: number, cell: number, now: number): Step<SeaBattleState> {
  const foe = 1 - seat;
  const shots = s.shots.map((list, i) => (i === seat ? [...list, cell] : list));
  const misses: [number, number] = [...s.misses];
  misses[seat] = 0;
  const next = { ...s, shots, misses, lastBy: seat };
  const shot = new Set(shots[seat]);
  if (fleetCells(s.fleets[foe]!).every((ship) => ship.every((c) => shot.has(c)))) return end(next, seat);
  return { state: { ...next, turn: foe }, deadlineAt: turnEnd(s, now) };
}

function drop(s: SeaBattleState, seat: number): Step<SeaBattleState> {
  return end(s, s.winner ?? (seat === 0 ? 1 : 0));
}

function placed(s: SeaBattleState, seat: number, fleet: Ship[], rng: Rng, now: number): Step<SeaBattleState> {
  const fleets = s.fleets.map((f, i) => (i === seat ? fleet : f));
  const next = { ...s, fleets };
  return fleets.every(Boolean) ? begin(next, rng, now) : { state: next, deadlineAt: s.placeBy };
}

/** What happened on the last shot, from what the board already shows: a hit, and the
 * length of the ship it sank. */
function lastShot(s: SeaBattleState) {
  if (s.lastBy === null) return null;
  const by = s.lastBy;
  const cell = s.shots[by][s.shots[by].length - 1];
  const shot = new Set(s.shots[by]);
  const ships = fleetCells(s.fleets[1 - by]!);
  const at = ships.findIndex((list) => list.includes(cell));
  return { by, cell, hit: at >= 0, sunk: at >= 0 && ships[at].every((c) => shot.has(c)) ? LENGTHS[at] : null };
}

export const seabattle: Engine<SeaBattleState> = {
  seats: [2, 2],

  start(_n, _rng, now, opts) {
    const state: SeaBattleState = { fleets: [null, null], shots: [[], []], battle: false, placeBy: now + PLACE_MS, turn: 0, misses: [0, 0], lastBy: null, turnMs: opts.turnMs ?? DEFAULT_TURN_MS };
    return { state, deadlineAt: state.placeBy };
  },

  act(s, seat, input, rng, now) {
    if (s.winner !== undefined) return "This game is over";
    if (seat !== 0 && seat !== 1) return "You're not in this game";
    const move = typeof input === "object" && input !== null ? (input as { t?: unknown; cell?: unknown }) : {};

    if (!s.battle) {
      if (s.fleets[seat]) return "Your fleet is placed. Waiting for your opponent";
      if (move.t === "auto") return placed(s, seat, randomFleet(rng), rng, now);
      if (move.t !== "place") return "Place your ships first";
      const fleet = layout(input);
      return typeof fleet === "string" ? fleet : placed(s, seat, fleet, rng, now);
    }

    if (seat !== s.turn) return "It's not your turn";
    const { cell } = move;
    if (move.t !== "shot" || typeof cell !== "number" || !Number.isInteger(cell) || cell < 0 || cell >= CELLS)
      return "Pick a square to fire at";
    if (s.shots[seat].includes(cell)) return "You already fired there";
    return fire(s, seat, cell, now);
  },

  tick(s, rng, now) {
    if (s.winner !== undefined) return end(s, s.winner);
    if (!s.battle) return begin({ ...s, fleets: s.fleets.map((f) => f ?? randomFleet(rng)) }, rng, now);
    const misses = s.misses[s.turn] + 1;
    if (misses >= MAX_MISSES) return drop(s, s.turn);
    const shot = new Set(s.shots[s.turn]);
    const open = Array.from({ length: CELLS }, (_, c) => c).filter((c) => !shot.has(c));
    const played = fire(s, s.turn, open[rng(open.length)], now);
    const after: [number, number] = [...played.state.misses];
    after[s.turn] = misses;
    return { ...played, state: { ...played.state, misses: after } };
  },

  drop,

  view(s, seat) {
    const you = seat === 0 || seat === 1 ? seat : null;
    const over = s.winner !== undefined;
    // waters[o] is seat o's side of the sea: the other seat's shots at it, and the
    // ships among them that are sunk. Its ships are only here for its own seat, or once
    // the game is over, so no other field may be built from them.
    const waters = [0, 1].map((o) => {
      const incoming = s.shots[1 - o];
      const shot = new Set(incoming);
      const ships = s.fleets[o] ? fleetCells(s.fleets[o]) : null;
      const owned = new Set(ships?.flat());
      return {
        hits: incoming.filter((c) => owned.has(c)),
        misses: incoming.filter((c) => !owned.has(c)),
        sunk: (ships ?? []).filter((list) => list.every((c) => shot.has(c))),
        ships: over || o === you ? ships : null,
        last: incoming[incoming.length - 1] ?? null,
      };
    });
    let legal: unknown[] = [];
    if (!over && you !== null) {
      if (!s.battle) legal = s.fleets[you] ? [] : [{ t: "auto" }];
      else if (you === s.turn) {
        const shot = new Set(s.shots[you]);
        for (let cell = 0; cell < CELLS; cell++) if (!shot.has(cell)) legal.push({ t: "shot", cell });
      }
    }
    return {
      phase: s.battle ? "battle" : "place",
      turn: s.battle && !over ? s.turn : null,
      ready: s.fleets.map(Boolean),
      size: SIZE,
      lengths: [...LENGTHS],
      waters,
      last: s.battle ? lastShot(s) : null,
      legal,
    };
  },
};
