import { expect, test } from "bun:test";
import { checkers, type CheckersState, type Move } from "./checkers";
import { fuzzEngine } from "./harness";
import { DEFAULT_TURN_MS } from "./types";
import type { Step } from "./types";

const rng = () => 0;

// Squares are row * 8 + col. Seat 0 starts at the bottom and moves toward row 0.
function position(pieces: Record<number, number>, turn = 0, extra: Partial<CheckersState> = {}): CheckersState {
  const board = Array<number>(64).fill(0);
  for (const [i, p] of Object.entries(pieces)) board[Number(i)] = p;
  return { board, turn, chain: null, quiet: 0, misses: [0, 0], last: null, ...extra };
}

function move(s: CheckersState, from: number, to: number, now = 1): Step<CheckersState> {
  const out = checkers.act(s, s.turn, { from, to }, rng, now);
  if (typeof out === "string") throw new Error(out);
  return out;
}

const legalOf = (s: CheckersState, seat: number | null = s.turn) => checkers.view(s, seat, 0).legal as Move[];

function playFirst(s: CheckersState, now: number) {
  const m = legalOf(s)[0];
  return move(s, m.from, m.to, now);
}

test("twelve men each on the dark squares, and the coin toss picks who moves", () => {
  for (const toss of [0, 1]) {
    const { state, deadlineAt } = checkers.start(2, () => toss, 5, {});
    expect(state.turn).toBe(toss);
    expect(deadlineAt).toBe(5 + DEFAULT_TURN_MS);
    expect(state.board.filter((p) => p === 1)).toHaveLength(12);
    expect(state.board.filter((p) => p === 2)).toHaveLength(12);
    state.board.forEach((p, i) => {
      if (p) expect(((i >> 3) + (i & 7)) % 2).toBe(1);
    });
    expect(legalOf(state)).toHaveLength(7);
  }
});

test("a man steps one square diagonally forward and never back or sideways", () => {
  const s = position({ 37: 1, 1: 2 });
  expect(legalOf(s)).toEqual([
    { from: 37, to: 28 },
    { from: 37, to: 30 },
  ]);
  expect(checkers.act(s, 0, { from: 37, to: 46 }, rng, 1)).toBe("That piece can't go there");
  expect(checkers.act(s, 0, { from: 37, to: 29 }, rng, 1)).toBe("That piece can't go there");
  expect(checkers.act(s, 0, { from: 37, to: 19 }, rng, 1)).toBe("That piece can't go there");
});

test("captures are forced, so a plain step is refused while one is open", () => {
  const s = position({ 37: 1, 28: 2, 56: 1, 5: 2 });
  expect(legalOf(s)).toEqual([{ from: 37, to: 19 }]);
  expect(checkers.act(s, 0, { from: 56, to: 49 }, rng, 1)).toBe("You have to capture");
  expect(checkers.act(s, 0, { from: 37, to: 30 }, rng, 1)).toBe("You have to capture");
  const jumped = move(s, 37, 19);
  expect(jumped.state.board[28]).toBe(0);
  expect(jumped.state.board[19]).toBe(1);
  expect(jumped.state.turn).toBe(1);
});

test("a jump needs an empty landing square and an enemy to clear", () => {
  const blocked = position({ 37: 1, 28: 2, 19: 2, 1: 2 });
  expect(legalOf(blocked).some((m) => m.to === 19)).toBe(false);
  const friend = position({ 37: 1, 28: 1, 19: 2 });
  expect(legalOf(friend).some((m) => m.from === 37 && m.to === 19)).toBe(false);
});

test("a multi-jump is finished by the same piece and the turn does not pass", () => {
  const s = position({ 53: 1, 44: 2, 26: 2, 56: 1, 5: 2 });
  const first = move(s, 53, 35);
  expect(first.state.turn).toBe(0);
  expect(first.state.chain).toBe(35);
  expect(first.result).toBeUndefined();
  expect(first.deadlineAt).toBe(1 + DEFAULT_TURN_MS);
  expect(legalOf(first.state)).toEqual([{ from: 35, to: 17 }]);
  expect(checkers.view(first.state, 1, 0).legal).toEqual([]);
  expect(checkers.act(first.state, 0, { from: 56, to: 49 }, rng, 2)).toBe("Finish the jump with the same piece");
  expect(checkers.act(first.state, 1, { from: 5, to: 12 }, rng, 2)).toBe("It's not your turn");

  const second = move(first.state, 35, 17, 2);
  expect(second.state.turn).toBe(1);
  expect(second.state.chain).toBeNull();
  expect(second.state.board.filter((p) => p === 2)).toHaveLength(1);
});

test("a man that reaches the far row is crowned and its turn ends, even with another jump open", () => {
  const s = position({ 21: 1, 12: 2, 10: 2 });
  const crowned = move(s, 21, 3);
  expect(crowned.state.board[3]).toBe(3);
  expect(crowned.state.chain).toBeNull();
  expect(crowned.state.turn).toBe(1);
  expect(crowned.result).toBeUndefined();
  // Next turn the new king may take the piece behind it.
  const back = { ...crowned.state, turn: 0 };
  expect(legalOf(back)).toEqual([{ from: 3, to: 17 }]);
});

test("seat 1 is crowned on row 7", () => {
  const s = position({ 49: 2, 8: 1 }, 1);
  expect(move(s, 49, 58).state.board[58]).toBe(4);
});

test("a man cannot capture backwards, a king can", () => {
  const man = position({ 28: 1, 37: 2 });
  expect(legalOf(man).some((m) => m.to === 46)).toBe(false);
  const king = position({ 28: 3, 37: 2 });
  expect(legalOf(king)).toContainEqual({ from: 28, to: 46 });
  expect(legalOf(king)).toHaveLength(1);
});

test("a king moves one square in every direction", () => {
  const s = position({ 28: 3, 1: 2 });
  expect(legalOf(s).map((m) => m.to).sort((a, b) => a - b)).toEqual([19, 21, 35, 37]);
});

test("a king's multi-jump can change direction", () => {
  const s = position({ 56: 3, 49: 2, 33: 2, 1: 2 });
  const first = move(s, 56, 42);
  expect(first.state.chain).toBe(42);
  const second = move(first.state, 42, 24, 2);
  expect(second.state.board.filter((p) => p === 2)).toHaveLength(1);
});

test("capturing the last piece wins", () => {
  const step = move(position({ 37: 1, 28: 2 }), 37, 19);
  expect(step.result).toEqual({ places: [1, 2] });
  expect(step.deadlineAt).toBeNull();
  const seat1 = move(position({ 37: 1, 28: 2 }, 1), 28, 46);
  expect(seat1.result).toEqual({ places: [2, 1] });
});

test("a player with no legal move loses", () => {
  const s = position({ 24: 1, 26: 1, 8: 2 });
  const step = move(s, 24, 17);
  expect(step.result).toEqual({ places: [1, 2] });
});

test("forty turns with no capture and no man moved is a draw, and either one resets the count", () => {
  let step: Step<CheckersState> = { state: position({ 56: 3, 7: 4 }), deadlineAt: 0 };
  const shuffle = new Set(["56,49", "49,56", "7,14", "14,7"]);
  for (let ply = 0; ply < 40; ply++) {
    expect(step.result).toBeUndefined();
    const m = legalOf(step.state).find((x) => shuffle.has(`${x.from},${x.to}`))!;
    step = move(step.state, m.from, m.to);
  }
  expect(step.result).toEqual({ places: [1, 1] });

  const near = position({ 56: 3, 7: 4, 40: 1 }, 0, { quiet: 39 });
  const manMoved = move(near, 40, 33);
  expect(manMoved.result).toBeUndefined();
  expect(manMoved.state.quiet).toBe(0);

  const capture = position({ 56: 3, 7: 4, 49: 2 }, 0, { quiet: 39 });
  const taken = move(capture, 56, 42);
  expect(taken.result).toBeUndefined();
  expect(taken.state.quiet).toBe(0);

  expect(checkers.view(position({ 56: 3, 7: 4 }, 0, { quiet: 30 }), 0, 0).drawIn).toBe(10);
});

test("each refusal a player can hit says why", () => {
  const { state } = checkers.start(2, () => 0, 0, {});
  const other = 1;
  expect(checkers.act(state, other, { from: 17, to: 24 }, rng, 1)).toBe("It's not your turn");
  expect(checkers.act(state, 0, { from: 17, to: 24 }, rng, 1)).toBe("Pick one of your own pieces");
  expect(checkers.act(state, 0, { from: 33, to: 24 }, rng, 1)).toBe("Pick one of your own pieces");
  expect(checkers.act(state, 0, { from: 40, to: 24 }, rng, 1)).toBe("That piece can't go there");
  expect(checkers.act(state, 0, { from: 40, to: 49 }, rng, 1)).toBe("That piece can't go there");
  expect(checkers.act(state, 0, { from: 40, to: 33 }, rng, 1)).toMatchObject({ state: { turn: 1 } });
  const done = move(position({ 37: 1, 28: 2 }), 37, 19);
  expect(checkers.act(done.state, 1, { from: 1, to: 2 }, rng, 1)).toBe("This game is over");
  expect(legalOf(done.state, 0)).toEqual([]);
});

test("junk input is refused, never thrown", () => {
  const { state } = checkers.start(2, () => 0, 0, {});
  const junk = [null, undefined, "", "x", -1, 1e9, 1.5, 33, {}, [], { from: 40 }, { to: 33 }, { from: "40", to: "33" }, { from: 40.5, to: 33 }, { from: 64, to: 33 }, { from: -1, to: 33 }, { from: NaN, to: 33 }, [[]], true, { from: null, to: null }];
  for (const input of junk) for (const seat of [0, 1, 2, -1, 1.5]) expect(typeof checkers.act(state, seat, input, rng, 1)).toBe("string");
});

test("one missed turn is played for you, and the second in a row forfeits", () => {
  const first = checkers.start(2, rng, 0, {});
  const mover = first.state.turn;
  const auto = checkers.tick(first.state, rng, DEFAULT_TURN_MS);
  expect(auto.result).toBeUndefined();
  expect(auto.state.turn).toBe(1 - mover);
  expect(auto.state.misses[mover]).toBe(1);
  expect(auto.deadlineAt).toBe(DEFAULT_TURN_MS * 2);

  const replied = playFirst(auto.state, DEFAULT_TURN_MS + 1);
  const forfeit = checkers.tick(replied.state, rng, DEFAULT_TURN_MS * 2);
  expect(forfeit.result?.places[mover]).toBe(2);
});

test("moving clears your missed turn", () => {
  const first = checkers.start(2, rng, 0, {});
  const mover = first.state.turn;
  const auto = checkers.tick(first.state, rng, 1);
  const reply = playFirst(auto.state, 2);
  const mine = playFirst(reply.state, 3);
  expect(mine.state.misses[mover]).toBe(0);
});

test("the host's time per turn sets the deadline at the start and after a move", () => {
  const first = checkers.start(2, rng, 100, { turnMs: 5_000 });
  expect(first.deadlineAt).toBe(5_100);
  expect(playFirst(first.state, 200).deadlineAt).toBe(5_200);
  expect(checkers.tick(first.state, rng, 300).deadlineAt).toBe(5_300);
  const jump = move(position({ 53: 1, 44: 2, 26: 2, 56: 1, 5: 2 }, 0, { turnMs: 5_000 }), 53, 35, 400);
  expect(jump.state.chain).toBe(35);
  expect(jump.deadlineAt).toBe(5_400);
});

test("with no time chosen the clock is the default", () => {
  const first = checkers.start(2, rng, 100, {});
  expect(first.state.turnMs).toBe(DEFAULT_TURN_MS);
  expect(first.deadlineAt).toBe(100 + DEFAULT_TURN_MS);
});

test("a game saved with no turnMs plays on with the default", () => {
  const saved = position({ 37: 1, 1: 2 });
  expect(saved.turnMs).toBeUndefined();
  expect(move(saved, 37, 28, 100).deadlineAt).toBe(100 + DEFAULT_TURN_MS);
});

test("the clock plays out a whole multi-jump as one missed turn", () => {
  const s = position({ 53: 1, 44: 2, 26: 2, 56: 1, 5: 2 });
  const out = checkers.tick(s, rng, 100);
  expect(out.state.turn).toBe(1);
  expect(out.state.chain).toBeNull();
  expect(out.state.board.filter((p) => p === 2)).toHaveLength(1);
  expect(out.state.misses).toEqual([1, 0]);

  const mid = move(s, 53, 35).state;
  const finished = checkers.tick(mid, rng, 100);
  expect(finished.state.turn).toBe(1);
  expect(finished.state.misses[0]).toBe(1);
});

test("a clock win ends the game with the result", () => {
  const out = checkers.tick(position({ 37: 1, 28: 2 }), rng, 100);
  expect(out.result).toEqual({ places: [1, 2] });
});

test("a seat that leaves comes last, and leaving twice or after the end changes nothing", () => {
  const { state } = checkers.start(2, rng, 0, {});
  expect(checkers.drop(state, 0, rng, 1).result).toEqual({ places: [2, 1] });
  expect(checkers.drop(state, 1, rng, 1).result).toEqual({ places: [1, 2] });
  const gone = checkers.drop(state, 0, rng, 1);
  expect(checkers.drop(gone.state, 0, rng, 2).result).toEqual({ places: [2, 1] });
  expect(checkers.drop(gone.state, 1, rng, 2).result).toEqual({ places: [2, 1] });

  const won = move(position({ 37: 1, 28: 2 }), 37, 19);
  expect(checkers.drop(won.state, 0, rng, 2).result).toEqual({ places: [1, 2] });
  expect(checkers.drop(state, 7, rng, 1).result).toBeUndefined();
});

test("random games always end, with idle players and walkouts", () => {
  fuzzEngine(checkers, { games: 150 });
}, 60_000);
