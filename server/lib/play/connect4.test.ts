import { expect, test } from "bun:test";
import { connect4, type C4State } from "./connect4";
import { DEFAULT_TURN_MS } from "./types";
import type { Step } from "./types";

const rng = () => 0;

function play(moves: number[]) {
  let step: Step<C4State> = connect4.start(2, rng, 0, {});
  for (const col of moves) {
    const next = connect4.act(step.state, step.state.turn, col, rng, 1);
    if (typeof next === "string") throw new Error(next);
    step = next;
  }
  return step;
}

test("four in a column wins for whoever made it", () => {
  const step = play([0, 1, 0, 1, 0, 1, 0]);
  expect(step.result).toEqual({ places: [1, 2] });
  expect(step.state.line).toHaveLength(4);
  expect(step.deadlineAt).toBeNull();
});

test("a diagonal counts", () => {
  const step = play([0, 1, 1, 2, 2, 3, 2, 3, 3, 6, 3]);
  expect(step.result).toEqual({ places: [1, 2] });
});

test("a full column and someone else's turn are refused", () => {
  const start = play([0, 0, 0, 0, 0, 0]);
  expect(connect4.act(start.state, 0, 0, rng, 1)).toBe("That column is full");
  expect(connect4.act(start.state, 1, 1, rng, 1)).toBe("It's not your turn");
});

test("a full board with no line is a draw", () => {
  // Columns filled in pairs, in an order that never lines up four.
  const moves = [0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 2, 3, 2, 3, 3, 2, 3, 2, 2, 3, 2, 3, 4, 5, 4, 5, 5, 4, 5, 4, 4, 5, 4, 5, 6, 6, 6, 6, 6, 6];
  const step = play(moves);
  expect(step.result).toEqual({ places: [1, 1] });
});

test("one missed turn is played for you, and the second in a row forfeits", () => {
  const first = connect4.start(2, rng, 0, {});
  const mover = first.state.turn;
  const auto = connect4.tick(first.state, rng, DEFAULT_TURN_MS);
  expect(auto.result).toBeUndefined();
  expect(auto.state.board.filter(Boolean)).toHaveLength(1);
  expect(auto.state.misses[mover]).toBe(1);

  const replied = connect4.act(auto.state, auto.state.turn, 3, rng, DEFAULT_TURN_MS + 1);
  if (typeof replied === "string") throw new Error(replied);
  const forfeit = connect4.tick(replied.state, rng, DEFAULT_TURN_MS * 2);
  expect(forfeit.result?.places[mover]).toBe(2);
});

test("moving clears your missed turn", () => {
  const first = connect4.start(2, rng, 0, {});
  const mover = first.state.turn;
  const auto = connect4.tick(first.state, rng, 1);
  const reply = connect4.act(auto.state, auto.state.turn, 3, rng, 2);
  if (typeof reply === "string") throw new Error(reply);
  const mine = connect4.act(reply.state, mover, 4, rng, 3);
  if (typeof mine === "string") throw new Error(mine);
  expect(mine.state.misses[mover]).toBe(0);
});

test("the host's time per turn sets the deadline at the start and after a move", () => {
  const first = connect4.start(2, rng, 100, { turnMs: 5_000 });
  expect(first.deadlineAt).toBe(5_100);
  const next = connect4.act(first.state, first.state.turn, 0, rng, 200);
  if (typeof next === "string") throw new Error(next);
  expect(next.deadlineAt).toBe(5_200);
  expect(connect4.tick(next.state, rng, 300).deadlineAt).toBe(5_300);
});

test("with no time chosen the clock is the default", () => {
  const first = connect4.start(2, rng, 100, {});
  expect(first.state.turnMs).toBe(DEFAULT_TURN_MS);
  expect(first.deadlineAt).toBe(100 + DEFAULT_TURN_MS);
});

test("a game saved with no turnMs plays on with the default", () => {
  const saved = { ...connect4.start(2, rng, 0, { turnMs: 5_000 }).state };
  delete saved.turnMs;
  const next = connect4.act(saved, saved.turn, 0, rng, 100);
  if (typeof next === "string") throw new Error(next);
  expect(next.deadlineAt).toBe(100 + DEFAULT_TURN_MS);
});

test("legal moves only go to the player to move", () => {
  const { state } = connect4.start(2, rng, 0, {});
  expect(connect4.view(state, state.turn, 0).legal).toHaveLength(7);
  expect(connect4.view(state, state.turn === 0 ? 1 : 0, 0).legal).toEqual([]);
  expect(connect4.view(state, null, 0).legal).toEqual([]);
});
