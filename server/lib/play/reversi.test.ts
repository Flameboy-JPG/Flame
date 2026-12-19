import { expect, test } from "bun:test";
import { fuzzEngine } from "./harness";
import { reversi, type ReversiState } from "./reversi";
import { DEFAULT_TURN_MS } from "./types";
import type { Engine, Step } from "./types";

const rng = () => 0;
const at = (row: number, col: number) => row * 8 + col;

/** A state from a few discs: `[row, col, seat]`. */
function with_(discs: [number, number, number][], turn = 0): ReversiState {
  const board = Array(64).fill(0);
  for (const [r, c, seat] of discs) board[at(r, c)] = seat + 1;
  return { board, turn, misses: [0, 0], last: null, flipped: [], passed: null };
}

function move(step: Step<ReversiState>, cell: number, now = 1): Step<ReversiState> {
  const next = reversi.act(step.state, step.state.turn, cell, rng, now);
  if (typeof next === "string") throw new Error(next);
  return next;
}

const legalFor = (s: ReversiState, seat: number) => reversi.view(s, seat, 0).legal as number[];

test("the opening is the standard four discs, with four moves for whoever goes first", () => {
  const { state } = reversi.start(2, rng, 0, {});
  expect(state.board.filter(Boolean)).toHaveLength(4);
  expect(state.board[at(3, 3)]).toBe(2);
  expect(state.board[at(3, 4)]).toBe(1);
  expect(legalFor(state, state.turn)).toEqual([at(2, 3), at(3, 2), at(4, 5), at(5, 4)]);
  expect(legalFor(state, state.turn === 0 ? 1 : 0)).toEqual([]);
  expect(reversi.view(state, null, 0).legal).toEqual([]);
});

test("the coin toss can give either seat the first move", () => {
  expect(reversi.start(2, () => 0, 0, {}).state.turn).toBe(0);
  expect(reversi.start(2, () => 1, 0, {}).state.turn).toBe(1);
});

test("a move flips the line it closes and hands over the turn", () => {
  const first = reversi.start(2, rng, 0, {});
  const step = move(first, at(2, 3));
  expect(step.state.board[at(2, 3)]).toBe(1);
  expect(step.state.board[at(3, 3)]).toBe(1);
  expect(step.state.turn).toBe(1);
  expect(step.state.last).toBe(at(2, 3));
  expect(reversi.view(step.state, 0, 0).flipped).toEqual([at(3, 3)]);
  expect(reversi.view(step.state, 0, 0).counts).toEqual([4, 1]);
  expect(step.deadlineAt).toBe(1 + DEFAULT_TURN_MS);
});

test("one move flips in several directions and several discs at once", () => {
  // Playing (3,3) closes a run of two to the east and one to the south.
  const s = with_([[3, 4, 1], [3, 5, 1], [3, 6, 0], [4, 3, 1], [5, 3, 0]]);
  const step = move({ state: s, deadlineAt: null }, at(3, 3));
  for (const [r, c] of [[3, 4], [3, 5], [4, 3]]) expect(step.state.board[at(r, c)]).toBe(1);
});

test("a run that ends at the edge, or in a gap, flips nothing", () => {
  const edge = with_([[0, 1, 1], [0, 2, 1], [0, 3, 1], [0, 4, 1], [0, 5, 1], [0, 6, 1], [0, 7, 1], [5, 5, 0]]);
  expect(reversi.act(edge, 0, at(0, 0), rng, 1)).toBe("A move has to flip at least one of their discs");
  const gap = with_([[4, 1, 1], [4, 3, 0]]);
  expect(reversi.act(gap, 0, at(4, 0), rng, 1)).toBe("A move has to flip at least one of their discs");
  expect(legalFor(gap, 0)).toEqual([]);
});

test("a player cannot play out of turn, on a taken square, or without flipping", () => {
  const { state } = reversi.start(2, rng, 0, {});
  expect(reversi.act(state, 1, at(2, 3), rng, 1)).toBe("It's not your turn");
  expect(reversi.act(state, 0, at(3, 3), rng, 1)).toBe("That square is taken");
  expect(reversi.act(state, 0, at(0, 0), rng, 1)).toBe("A move has to flip at least one of their discs");
  expect(reversi.act(state, 0, at(4, 3), rng, 1)).toBe("That square is taken");
});

test("junk input is refused, never thrown", () => {
  const { state } = reversi.start(2, rng, 0, {});
  for (const junk of [null, undefined, "19", -1, 64, 1e9, 1.5, NaN, Infinity, {}, [], [19], { cell: 19 }, true])
    expect(typeof reversi.act(state, 0, junk, rng, 1)).toBe("string");
  expect(reversi.act(state, null as unknown as number, 19, rng, 1)).toBe("It's not your turn");
});

test("a player with no move is skipped and the other goes again", () => {
  // Seat 1 has one disc and no way to flank anything once (0,1) is flipped.
  const s = with_([[0, 0, 0], [0, 1, 1], [5, 7, 1], [6, 7, 0], [7, 7, 0]]);
  const step = move({ state: s, deadlineAt: null }, at(0, 2));
  expect(step.result).toBeUndefined();
  expect(step.state.turn).toBe(0);
  expect(step.state.passed).toBe(1);
  expect(step.deadlineAt).toBe(1 + DEFAULT_TURN_MS);
  expect(reversi.view(step.state, 0, 0).passed).toBe(1);

  // Moving again clears the note, and wiping the other side out ends the game.
  const again = move(step, at(4, 7));
  expect(again.state.passed).toBeNull();
  expect(again.result).toEqual({ places: [1, 2] });
});

test("the turn passes normally while the other side still has a move", () => {
  const step = move(reversi.start(2, rng, 0, {}), at(2, 3));
  expect(step.state.passed).toBeNull();
});

test("a full board decides it by discs, and equal discs is a draw", () => {
  const filled = (darkExtra: number) => {
    // Everything is filled but (0,0). Seat 0 playing it flips only (0,1).
    const board = Array(64).fill(0);
    board[at(0, 1)] = 2;
    board[at(0, 2)] = board[at(1, 0)] = board[at(1, 1)] = 1;
    let dark = 27 + darkExtra;
    for (let i = 0; i < 64; i++) if (!board[i] && i !== 0) board[i] = dark-- > 0 ? 1 : 2;
    return { board, turn: 0, misses: [0, 0], last: null, flipped: [], passed: null } as ReversiState;
  };
  const draw = move({ state: filled(0), deadlineAt: null }, 0);
  expect(draw.state.board.every(Boolean)).toBe(true);
  expect(reversi.view(draw.state, 0, 0).counts).toEqual([32, 32]);
  expect(draw.result).toEqual({ places: [1, 1] });
  expect(draw.deadlineAt).toBeNull();

  expect(move({ state: filled(1), deadlineAt: null }, 0).result).toEqual({ places: [1, 2] });
  expect(move({ state: filled(-1), deadlineAt: null }, 0).result).toEqual({ places: [2, 1] });
});

test("the game ends when neither side can move, even with squares left", () => {
  // Seat 0 closes the last seat 1 disc; nobody can flank anything after.
  const s = with_([[0, 0, 0], [0, 1, 1]]);
  const step = move({ state: s, deadlineAt: null }, at(0, 2));
  expect(step.result).toEqual({ places: [1, 2] });
  expect(step.state.board.filter((v) => !v).length).toBeGreaterThan(0);
  expect(reversi.view(step.state, 0, 0).legal).toEqual([]);
  expect(reversi.act(step.state, 0, at(5, 5), rng, 2)).toBe("This game is over");
  expect(reversi.act(step.state, 1, at(5, 5), rng, 2)).toBe("This game is over");
});

test("seat 1 can win too", () => {
  const s = with_([[0, 0, 1], [0, 1, 0]], 1);
  expect(move({ state: s, deadlineAt: null }, at(0, 2)).result).toEqual({ places: [2, 1] });
});

test("one missed turn is played for you, and the second in a row forfeits", () => {
  const first = reversi.start(2, rng, 0, {});
  const mover = first.state.turn;
  const auto = reversi.tick(first.state, rng, DEFAULT_TURN_MS);
  expect(auto.result).toBeUndefined();
  expect(auto.state.board.filter(Boolean)).toHaveLength(5);
  expect(auto.state.misses[mover]).toBe(1);
  expect(auto.deadlineAt).toBe(DEFAULT_TURN_MS * 2);

  const replied = move(auto, legalFor(auto.state, auto.state.turn)[0], DEFAULT_TURN_MS + 1);
  const forfeit = reversi.tick(replied.state, rng, DEFAULT_TURN_MS * 2);
  expect(forfeit.result?.places[mover]).toBe(2);
  expect(forfeit.deadlineAt).toBeNull();
});

test("moving clears your missed turn", () => {
  const first = reversi.start(2, rng, 0, {});
  const mover = first.state.turn;
  const auto = reversi.tick(first.state, rng, 1);
  const reply = move(auto, legalFor(auto.state, auto.state.turn)[0], 2);
  const mine = move(reply, legalFor(reply.state, mover)[0], 3);
  expect(mine.state.misses[mover]).toBe(0);
});

test("an idle player's auto-play is always a legal move", () => {
  const { state } = reversi.start(2, (n) => n - 1, 0, {});
  const auto = reversi.tick(state, (n) => n - 1, 1);
  expect(legalFor(state, state.turn)).toContain(auto.state.last!);
});

test("a seat that leaves loses, and leaving twice or after the end changes nothing", () => {
  const { state } = reversi.start(2, rng, 0, {});
  for (const seat of [0, 1]) {
    const out = reversi.drop(state, seat, rng, 5);
    expect(out.result).toEqual({ places: seat === 0 ? [2, 1] : [1, 2] });
    expect(out.deadlineAt).toBeNull();
    expect(reversi.drop(out.state, seat, rng, 6).result).toEqual(out.result!);
    expect(reversi.tick(out.state, rng, 7).result).toEqual(out.result!);
  }
  const won = move({ state: with_([[0, 0, 0], [0, 1, 1]]), deadlineAt: null }, at(0, 2));
  expect(reversi.drop(won.state, 0, rng, 6).result).toEqual({ places: [1, 2] });
});

test("the host's time per turn sets the deadline at the start and after a move", () => {
  const first = reversi.start(2, rng, 100, { turnMs: 5_000 });
  expect(first.deadlineAt).toBe(5_100);
  expect(move(first, at(2, 3), 200).deadlineAt).toBe(5_200);
  expect(reversi.tick(first.state, rng, 300).deadlineAt).toBe(5_300);
  // The other seat is stuck here, so the mover goes again on the same clock.
  const again = { ...with_([[0, 0, 0], [0, 1, 1], [5, 7, 1], [6, 7, 0], [7, 7, 0]]), turnMs: 5_000 };
  expect(move({ state: again, deadlineAt: null }, at(0, 2), 400).deadlineAt).toBe(5_400);
});

test("with no time chosen the clock is the default", () => {
  const first = reversi.start(2, rng, 100, {});
  expect(first.state.turnMs).toBe(DEFAULT_TURN_MS);
  expect(first.deadlineAt).toBe(100 + DEFAULT_TURN_MS);
});

test("a game saved with no turnMs plays on with the default", () => {
  const saved = with_([[3, 4, 0], [4, 3, 0], [3, 3, 1], [4, 4, 1]]);
  expect(saved.turnMs).toBeUndefined();
  expect(move({ state: saved, deadlineAt: null }, at(2, 3), 100).deadlineAt).toBe(100 + DEFAULT_TURN_MS);
});

test("only the player to move is offered moves", () => {
  const { state } = reversi.start(2, rng, 0, {});
  expect(legalFor(state, state.turn).length).toBeGreaterThan(0);
  expect(legalFor(state, 1 - state.turn)).toEqual([]);
});

test("random games always end, with idle players and walkouts", () => {
  fuzzEngine(reversi as Engine<unknown>, { games: 100 });
}, 60_000);
