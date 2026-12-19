import { expect, test } from "bun:test";
import { fuzzEngine, seeded } from "./harness";
import { fleetCells, seabattle, type SeaBattleState, type Ship } from "./seabattle";
import { DEFAULT_TURN_MS } from "./types";
import type { Rng, Step } from "./types";

// Seat 0 lies along rows 0 to 4; seat 1 down columns 5 to 9. Neither touches rows 6 and up.
const A: Ship[] = [0, 10, 20, 30, 40].map((cell) => ({ cell, across: true }));
const B: Ship[] = [9, 8, 7, 6, 5].map((cell) => ({ cell, across: false }));
const B_CELLS = fleetCells(B);

/** rng() is the coin toss: the seat that shoots first. */
const coin = (first: number) => () => first;

function go(step: Step<SeaBattleState>, seat: number, input: unknown, now = 1, rng: Rng = coin(0)) {
  const next = seabattle.act(step.state, seat, input, rng, now);
  if (typeof next === "string") throw new Error(next);
  return next;
}

function battle(first = 0, opts: { turnMs?: number } = {}) {
  const start = seabattle.start(2, coin(first), 0, opts);
  return go(go(start, 0, { t: "place", ships: A }), 1, { t: "place", ships: B }, 1, coin(first));
}

const view = (step: Step<SeaBattleState>, seat: number | null) => seabattle.view(step.state, seat, 0);
type Waters = { hits: number[]; misses: number[]; sunk: number[][]; ships: number[][] | null; last: number | null };
const waters = (step: Step<SeaBattleState>, seat: number | null, owner: number) => (view(step, seat).waters as Waters[])[owner];

/** `shooter` fires at each target, and the other seat answers on open water below row 4,
 * which neither layout uses. It must be `shooter`'s turn. */
function volley(step: Step<SeaBattleState>, targets: number[], shooter = 0) {
  let at = step;
  for (const cell of targets) {
    at = go(at, shooter, { t: "shot", cell });
    if (!at.result) at = go(at, 1 - shooter, { t: "shot", cell: 50 + at.state.shots[1 - shooter].length });
  }
  return at;
}

function valid(fleet: Ship[]) {
  const lengths = [5, 4, 3, 3, 2];
  const cells = fleetCells(fleet);
  expect(cells.map((c) => c.length)).toEqual(lengths);
  expect(new Set(cells.flat()).size).toBe(17);
  fleet.forEach((ship, i) => {
    expect(Number.isInteger(ship.cell)).toBe(true);
    expect(ship.cell).toBeGreaterThanOrEqual(0);
    if (ship.across) expect((ship.cell % 10) + lengths[i]).toBeLessThanOrEqual(10);
    else expect(Math.floor(ship.cell / 10) + lengths[i]).toBeLessThanOrEqual(10);
  });
}

test("placement is open to both seats at once, and a ready seat has nothing left to do", () => {
  const start = seabattle.start(2, coin(0), 1000, {});
  expect(start.deadlineAt).toBe(91_000);
  expect(view(start, 0).legal).toEqual([{ t: "auto" }]);
  expect(view(start, 1).legal).toEqual([{ t: "auto" }]);
  expect(view(start, null).legal).toEqual([]);
  expect(view(start, 0).turn).toBeNull();

  const one = go(start, 1, { t: "place", ships: B });
  expect(one.deadlineAt).toBe(91_000);
  expect(view(one, 1).legal).toEqual([]);
  expect(view(one, 0).legal).toEqual([{ t: "auto" }]);
  expect(view(one, null).ready).toEqual([false, true]);
});

test("auto lays a legal fleet, whatever the dice say", () => {
  for (let seed = 1; seed <= 200; seed++) {
    const step = go(seabattle.start(2, seeded(seed), 0, {}), 0, { t: "auto" });
    valid(step.state.fleets[0]!);
  }
  valid(go(seabattle.start(2, () => 0, 0, {}), 1, { t: "auto" }).state.fleets[1]!);
  valid(go(seabattle.start(2, (n) => n - 1, 0, {}), 1, { t: "auto" }).state.fleets[1]!);
});

test("a chosen layout is kept as it was sent, and the second seat ready starts the battle", () => {
  const step = battle(1);
  expect(step.state.fleets).toEqual([A, B]);
  expect(step.state.battle).toBe(true);
  expect(step.state.turn).toBe(1);
  expect(step.deadlineAt).toBe(1 + DEFAULT_TURN_MS);
  expect(view(step, 1).legal).toHaveLength(100);
  expect(view(step, 0).legal).toEqual([]);
});

test("a layout that does not fit is refused, with the reason", () => {
  const start = seabattle.start(2, coin(0), 0, {});
  const put = (ships: unknown) => seabattle.act(start.state, 0, { t: "place", ships }, coin(0), 1);
  const with0 = (ship: unknown) => [ship, ...A.slice(1)];

  expect(put(with0({ cell: 6, across: true }))).toBe("The 5-long ship doesn't fit on the grid");
  expect(put(with0({ cell: 60, across: false }))).toBe("The 5-long ship doesn't fit on the grid");
  expect(put(with0({ cell: 100, across: true }))).toBe("The 5-long ship doesn't fit on the grid");
  expect(put(with0({ cell: -1, across: true }))).toBe("The 5-long ship doesn't fit on the grid");
  expect(put([A[0], { cell: 4, across: false }, ...A.slice(2)])).toBe("Ships can't overlap");
  expect(put(A.slice(1))).toBe("Place all 5 ships");
  expect(put([...A, A[0]])).toBe("Place all 5 ships");
  expect(put(with0({ cell: 1.5, across: true }))).toContain("isn't a square");
  expect(put(with0({ cell: "3", across: true }))).toContain("isn't a square");
  expect(put(with0({ cell: 3, across: "yes" }))).toContain("isn't a square");
  for (const junk of [null, undefined, 5, "A", [], {}, [null, 1, "x", [], {}]]) expect(typeof put(junk)).toBe("string");
  expect(start.state.fleets).toEqual([null, null]);
});

test("the ships go in the order the lengths are listed in", () => {
  const start = seabattle.start(2, coin(0), 0, {});
  // Columns 6 to 9: room for the 4-long ship, not for the 5-long one.
  const put = (ships: unknown[]) => seabattle.act(start.state, 0, { t: "place", ships }, coin(0), 1);
  expect(typeof put([A[0], { cell: 16, across: true }, ...A.slice(2)])).toBe("object");
  expect(put([{ cell: 16, across: true }, ...A.slice(1)])).toBe("The 5-long ship doesn't fit on the grid");
});

test("placement refuses shots, a second layout and strangers; battle refuses layouts", () => {
  const start = seabattle.start(2, coin(0), 0, {});
  expect(seabattle.act(start.state, 0, { t: "shot", cell: 3 }, coin(0), 1)).toBe("Place your ships first");
  expect(seabattle.act(start.state, 0, null, coin(0), 1)).toBe("Place your ships first");
  expect(seabattle.act(start.state, 2, { t: "auto" }, coin(0), 1)).toBe("You're not in this game");
  const one = go(start, 0, { t: "auto" });
  expect(seabattle.act(one.state, 0, { t: "auto" }, coin(0), 2)).toBe("Your fleet is placed. Waiting for your opponent");
  expect(seabattle.act(one.state, 0, { t: "place", ships: A }, coin(0), 2)).toBe("Your fleet is placed. Waiting for your opponent");

  const fight = battle();
  expect(seabattle.act(fight.state, 0, { t: "auto" }, coin(0), 2)).toBe("Pick a square to fire at");
  expect(seabattle.act(fight.state, 0, { t: "place", ships: A }, coin(0), 2)).toBe("Pick a square to fire at");
});

test("shots are refused when it is not your turn, off the grid, or repeated", () => {
  const fight = battle(0);
  expect(seabattle.act(fight.state, 1, { t: "shot", cell: 5 }, coin(0), 2)).toBe("It's not your turn");
  for (const cell of [-1, 100, 1.5, "5", null, undefined, NaN, [5]])
    expect(seabattle.act(fight.state, 0, { t: "shot", cell }, coin(0), 2)).toBe("Pick a square to fire at");
  expect(seabattle.act(fight.state, 0, { t: "fire", cell: 5 }, coin(0), 2)).toBe("Pick a square to fire at");
  expect(seabattle.act(fight.state, 0, 5, coin(0), 2)).toBe("Pick a square to fire at");

  const after = go(go(fight, 0, { t: "shot", cell: 50 }), 1, { t: "shot", cell: 90 });
  expect(seabattle.act(after.state, 0, { t: "shot", cell: 50 }, coin(0), 3)).toBe("You already fired there");
  expect(seabattle.act(after.state, 1, { t: "shot", cell: 50 }, coin(0), 3)).toBe("It's not your turn");
});

test("a hit does not earn another shot, and the shot is told as a hit or a miss", () => {
  const fight = battle(0);
  const hit = go(fight, 0, { t: "shot", cell: 9 });
  expect(hit.state.turn).toBe(1);
  expect(hit.deadlineAt).toBe(1 + DEFAULT_TURN_MS);
  expect(view(hit, 0).last).toEqual({ by: 0, cell: 9, hit: true, sunk: null });
  expect(waters(hit, 0, 1).hits).toEqual([9]);

  const miss = go(hit, 1, { t: "shot", cell: 90 });
  expect(view(miss, null).last).toEqual({ by: 1, cell: 90, hit: false, sunk: null });
  expect(waters(miss, null, 0).misses).toEqual([90]);
  expect(miss.state.turn).toBe(0);
});

test("a sunk ship is announced by its length, and its squares are shown", () => {
  const first = go(battle(0), 0, { t: "shot", cell: 5 });
  expect(view(first, 0).last).toEqual({ by: 0, cell: 5, hit: true, sunk: null });
  expect(waters(first, 0, 1).sunk).toEqual([]);

  const sunk = go(go(first, 1, { t: "shot", cell: 90 }), 0, { t: "shot", cell: 15 });
  expect(view(sunk, 0).last).toEqual({ by: 0, cell: 15, hit: true, sunk: 2 });
  expect(waters(sunk, null, 1).sunk).toEqual([[5, 15]]);
  expect(waters(sunk, 0, 1).hits).toEqual([5, 15]);

  const four = volley(go(sunk, 1, { t: "shot", cell: 91 }), [9, 19, 29, 39]);
  const five = go(four, 0, { t: "shot", cell: 49 });
  expect(view(five, 1).last).toEqual({ by: 0, cell: 49, hit: true, sunk: 5 });
  expect(waters(five, 1, 1).sunk).toEqual([B_CELLS[0], [5, 15]]);
});

test("sinking the whole fleet wins, and the loser is last", () => {
  const all = volley(battle(0), B_CELLS.flat());
  expect(all.result).toEqual({ places: [1, 2] });
  expect(all.deadlineAt).toBeNull();
  expect(waters(all, null, 1).sunk).toHaveLength(5);
  expect(view(all, 0).turn).toBeNull();
  expect(view(all, 0).legal).toEqual([]);
  expect(view(all, 0).last).toMatchObject({ by: 0, sunk: expect.any(Number) });
  expect(seabattle.act(all.state, 1, { t: "shot", cell: 0 }, coin(0), 2)).toBe("This game is over");

  const second = volley(battle(1), fleetCells(A).flat(), 1);
  expect(second.result).toEqual({ places: [2, 1] });
});

test("fewer than every ship down is not a win", () => {
  const almost = volley(battle(0), B_CELLS.flat().slice(0, 16));
  expect(almost.result).toBeUndefined();
  expect(almost.state.turn).toBe(0);
});

test("nothing of an unsunk fleet reaches the other seat or a spectator", () => {
  // Seat 0 has hit the 5 and the 4 once each and sunk the 2, so the rest of B is known to B alone.
  const step = volley(battle(0), [9, 8, 5, 15, 50]);
  const unrevealed = B_CELLS.flat().filter((c) => !waters(step, 0, 1).hits.includes(c));
  expect(unrevealed).toHaveLength(13);

  for (const seat of [0, null]) {
    const v = view(step, seat);
    expect(Object.keys(v).sort()).toEqual(["last", "legal", "lengths", "phase", "ready", "size", "turn", "waters"]);
    const theirs = waters(step, seat, 1);
    expect(Object.keys(theirs).sort()).toEqual(["hits", "last", "misses", "ships", "sunk"]);
    expect(theirs.ships).toBeNull();
    const shown = [...theirs.hits, ...theirs.misses, ...theirs.sunk.flat(), theirs.last];
    for (const c of unrevealed) expect(shown).not.toContain(c);
    expect(JSON.stringify(v)).not.toContain(JSON.stringify(B_CELLS));
  }
  expect(waters(step, null, 0).ships).toBeNull();
  expect(waters(step, 1, 1).ships).toEqual(B_CELLS);
  expect(waters(step, 1, 0).ships).toBeNull();
});

test("what the other seat and a spectator see does not depend on a hidden layout", () => {
  // The same shots, all misses, against many different hidden fleets: if any view were
  // built from a ship (a count per row, a first square), two of them would differ.
  for (const hidden of [0, 1]) {
    const watcher = 1 - hidden;
    const views = new Set<string>();
    for (let seed = 1; seed <= 60; seed++) {
      const known = go(seabattle.start(2, coin(0), 0, {}), watcher, { t: "place", ships: watcher === 0 ? A : B });
      const set = go(known, hidden, { t: "auto" }, 1, seeded(seed));
      let at: Step<SeaBattleState> = { ...set, state: { ...set.state, turn: watcher } };
      for (const cell of [90, 91, 92]) at = go(go(at, watcher, { t: "shot", cell }), hidden, { t: "shot", cell });
      if (waters(at, null, hidden).hits.length) continue;
      views.add(JSON.stringify([view(at, watcher), view(at, null)]));
    }
    expect(views.size).toBe(1);
  }
});

test("once the game is over both fleets are shown", () => {
  const all = volley(battle(0), B_CELLS.flat());
  for (const seat of [0, 1, null]) {
    expect(waters(all, seat, 0).ships).toEqual(fleetCells(A));
    expect(waters(all, seat, 1).ships).toEqual(B_CELLS);
  }
});

test("a seat that walks out during placement leaves the other the winner, with nothing to show for them", () => {
  const start = go(seabattle.start(2, coin(0), 0, {}), 1, { t: "place", ships: B });
  const out = seabattle.drop(start.state, 0, coin(0), 1);
  expect(out.result).toEqual({ places: [2, 1] });
  expect(waters(out, null, 0).ships).toBeNull();
  expect(waters(out, null, 1).ships).toEqual(B_CELLS);
});

test("a seat that is dropped loses, and dropping again changes nothing", () => {
  const fight = battle(0);
  const out = seabattle.drop(fight.state, 1, coin(0), 1);
  expect(out.result).toEqual({ places: [1, 2] });
  expect(out.deadlineAt).toBeNull();
  expect(seabattle.drop(out.state, 1, coin(0), 2).result).toEqual({ places: [1, 2] });
  expect(seabattle.drop(out.state, 0, coin(0), 2).result).toEqual({ places: [1, 2] });
  expect(seabattle.tick(out.state, coin(0), 3).result).toEqual({ places: [1, 2] });
});

test("when the placement clock runs out, whoever is not ready gets a random fleet", () => {
  const start = go(seabattle.start(2, coin(0), 0, {}), 0, { t: "place", ships: A });
  const timed = seabattle.tick(start.state, coin(1), 90_000);
  expect(timed.result).toBeUndefined();
  expect(timed.state.battle).toBe(true);
  expect(timed.state.fleets[0]).toEqual(A);
  valid(timed.state.fleets[1]!);
  expect(timed.state.turn).toBe(1);
  expect(timed.deadlineAt).toBe(90_000 + DEFAULT_TURN_MS);

  const neither = seabattle.tick(seabattle.start(2, seeded(5), 0, {}).state, seeded(6), 90_000);
  valid(neither.state.fleets[0]!);
  valid(neither.state.fleets[1]!);
  expect(neither.state.misses).toEqual([0, 0]);
});

test("one missed turn is fired for you at a square you have not tried, and the second in a row forfeits", () => {
  const first = seabattle.tick(battle(0).state, coin(0), 1 + DEFAULT_TURN_MS);
  expect(first.result).toBeUndefined();
  expect(first.state.shots[0]).toEqual([0]);
  expect(first.state.misses[0]).toBe(1);
  expect(first.state.turn).toBe(1);
  expect(first.deadlineAt).toBe(1 + DEFAULT_TURN_MS * 2);

  const replied = go(first, 1, { t: "shot", cell: 90 });
  expect(seabattle.tick(replied.state, coin(0), 1 + DEFAULT_TURN_MS * 2).result).toEqual({ places: [2, 1] });
});

test("an automatic shot skips squares already fired at", () => {
  const fight = go(go(battle(0), 0, { t: "shot", cell: 0 }), 1, { t: "shot", cell: 90 });
  const auto = seabattle.tick(fight.state, coin(0), 99_999);
  expect(auto.state.shots[0]).toEqual([0, 1]);
});

test("the host's time per turn sets the deadline from the battle on, and leaves placement's clock alone", () => {
  const start = seabattle.start(2, coin(0), 100, { turnMs: 5_000 });
  expect(start.deadlineAt).toBe(100 + 90_000);
  expect(seabattle.tick(start.state, coin(0), 200).deadlineAt).toBe(5_200);
  const fight = battle(0, { turnMs: 5_000 });
  expect(fight.deadlineAt).toBe(5_001);
  expect(go(fight, 0, { t: "shot", cell: 50 }, 300).deadlineAt).toBe(5_300);
  expect(seabattle.tick(fight.state, coin(0), 400).deadlineAt).toBe(5_400);
});

test("with no time chosen the clock is the default", () => {
  const fight = battle(0);
  expect(fight.state.turnMs).toBe(DEFAULT_TURN_MS);
  expect(fight.deadlineAt).toBe(1 + DEFAULT_TURN_MS);
});

test("a game saved with no turnMs plays on with the default, in placement or in battle", () => {
  const placing = { ...seabattle.start(2, coin(0), 0, { turnMs: 5_000 }).state };
  delete placing.turnMs;
  expect(seabattle.tick(placing, coin(0), 100).deadlineAt).toBe(100 + DEFAULT_TURN_MS);
  const fighting = { ...battle(0, { turnMs: 5_000 }).state };
  delete fighting.turnMs;
  expect(go({ state: fighting, deadlineAt: null }, 0, { t: "shot", cell: 50 }, 200).deadlineAt).toBe(200 + DEFAULT_TURN_MS);
});

test("moving yourself clears the missed turn", () => {
  const first = seabattle.tick(battle(0).state, coin(0), 1 + DEFAULT_TURN_MS);
  const reply = go(first, 1, { t: "shot", cell: 90 });
  const mine = go(reply, 0, { t: "shot", cell: 50 });
  expect(mine.state.misses[0]).toBe(0);
});

test("an automatic shot can sink the last ship", () => {
  const down = volley(battle(0), B_CELLS.flat().filter((c) => c !== 15));
  const open = Array.from({ length: 100 }, (_, c) => c).filter((c) => !down.state.shots[0].includes(c));
  const done = seabattle.tick(down.state, () => open.indexOf(15), 99_999);
  expect(done.result).toEqual({ places: [1, 2] });
  expect(view(done, null).last).toMatchObject({ by: 0, cell: 15, sunk: 2 });
});

test("legal moves go to the seat to move and only list squares not yet fired at", () => {
  const fight = battle(0);
  expect(view(fight, 1).legal).toEqual([]);
  expect(view(fight, null).legal).toEqual([]);
  const next = go(fight, 0, { t: "shot", cell: 33 });
  const legal = view(go(next, 1, { t: "shot", cell: 90 }), 0).legal as { t: string; cell: number }[];
  expect(legal).toHaveLength(99);
  expect(legal.some((m) => m.cell === 33)).toBe(false);
  expect(legal.every((m) => m.t === "shot")).toBe(true);
});

test("random games always end, with idle players and walkouts, and keep every fleet to its owner", () => {
  fuzzEngine(seabattle, {
    games: 100,
    secrets: (s: SeaBattleState, seat) => (s.fleets[seat] ? [JSON.stringify(fleetCells(s.fleets[seat]))] : []),
  });
}, 60_000);
