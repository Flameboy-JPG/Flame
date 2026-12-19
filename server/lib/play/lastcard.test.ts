import { expect, test } from "bun:test";
import { fuzzEngine, seeded } from "./harness";
import { fullDeck, lastcard as g, type LCState } from "./lastcard";
import { DEFAULT_TURN_MS } from "./types";
import type { Step } from "./types";

const [A, B, C, D] = [0, 1, 2, 3];
const [SKIP, REVERSE, PLUS2, WILD, WILD4] = [10, 11, 12, 52, 53];
const face = (color: number, rank: number) => color * 13 + rank;
const zero = () => 0;

/** A table in the middle of a game: seat 0 to move, an A5 on top, and a deck whose next
 * draw is D8 (nothing in it matches, unless a test sets its own). */
function table(hands: number[][], o: Partial<LCState> = {}): LCState {
  const n = hands.length;
  return {
    hands,
    deck: [face(A, 1), face(A, 2), face(B, 3), face(C, 6), face(D, 7), face(D, 8)],
    pile: [face(A, 5)],
    color: A,
    turn: 0,
    dir: 1,
    drawn: -1,
    misses: Array(n).fill(0),
    gone: Array(n).fill(false),
    until: Array(n).fill(0),
    called: Array(n).fill(false),
    due: 0,
    turns: 0,
    log: [],
    ...o,
  };
}

function go(s: LCState, seat: number, input: unknown, now = 1000): Step<LCState> {
  const out = g.act(s, seat, input, zero, now);
  if (typeof out === "string") throw new Error(out);
  return out;
}

const refuse = (s: LCState, seat: number, input: unknown, now = 1000) => g.act(s, seat, input, zero, now);
const play = (card: number, color?: string) => ({ t: "play", card, ...(color ? { color } : {}) });
const hold = (...faces: number[]) => faces;
const cards = (s: LCState) => s.hands.flat().length + s.deck.length + s.pile.length;

test("the deck is the 108 cards, dealt seven each with a coloured card turned up", () => {
  const deck = fullDeck();
  expect(deck).toHaveLength(108);
  const count = (f: number) => deck.filter((x) => x === f).length;
  expect([count(face(A, 0)), count(face(D, 0)), count(face(B, 4)), count(face(C, SKIP)), count(face(D, REVERSE)), count(face(A, PLUS2)), count(WILD), count(WILD4)]).toEqual([1, 1, 2, 2, 2, 2, 4, 4]);
  for (let seed = 1; seed <= 200; seed++) {
    const n = 2 + (seed % 7);
    const { state } = g.start(n, seeded(seed), 0, {});
    expect(state.hands.map((h) => h.length)).toEqual(Array(n).fill(7));
    expect(state.pile).toHaveLength(1);
    expect(state.pile[0]).toBeLessThan(WILD);
    expect(state.color).toBe(Math.floor(state.pile[0] / 13));
    expect([...state.hands.flat(), ...state.deck, ...state.pile].sort((a, b) => a - b)).toEqual(deck.sort((a, b) => a - b));
  }
});

test("a card goes on the same colour or the same number, and a wild goes on anything", () => {
  const s = table([hold(face(B, 5), face(A, 9), face(B, 9), WILD)]);
  expect(go(s, 0, play(0)).state.pile.at(-1)).toBe(face(B, 5));
  expect(go(s, 0, play(0)).state.color).toBe(B);
  expect(go(s, 0, play(1)).state.color).toBe(A);
  expect(refuse(s, 0, play(2))).toBe("That card doesn't match the colour or number");
  expect(go(s, 0, play(3, "c")).state.color).toBe(C);
});

test("a wild needs a colour, and the next card has to match the one it named", () => {
  const s = table([hold(WILD, WILD4, face(A, 1)), hold(face(C, 1), face(A, 4), face(D, 2))]);
  expect(refuse(s, 0, play(0))).toBe("Pick a colour");
  expect(refuse(s, 0, play(0, "z"))).toBe("Pick a colour");
  expect(refuse(s, 0, { t: "play", card: 0, color: 2 })).toBe("Pick a colour");
  const named = go(s, 0, play(0, "c")).state;
  expect(named.color).toBe(C);
  expect(refuse(named, 1, play(1))).toBe("That card doesn't match the colour or number");
  expect(go(named, 1, play(0)).state.color).toBe(C);

  const onWild = table([hold(WILD4, face(A, 1))], { pile: [WILD], color: C });
  expect(go(onWild, 0, play(0, "d")).state.color).toBe(D);
  expect(refuse(onWild, 0, play(1))).toBe("That card doesn't match the colour or number");
});

test("Skip passes over the next player", () => {
  const s = table([hold(face(A, SKIP), face(B, 1)), hold(face(C, 1)), hold(face(C, 2))]);
  const next = go(s, 0, play(0)).state;
  expect(next.turn).toBe(2);
  expect(next.hands[1]).toHaveLength(1);
});

test("Reverse turns the table round, and with two players it is a Skip", () => {
  const three = table([hold(face(C, 1), face(C, 2)), hold(face(A, REVERSE), face(A, 1)), hold(face(C, 3), face(C, 4))], { turn: 1 });
  const turned = go(three, 1, play(0)).state;
  expect(turned.dir).toBe(-1);
  expect(turned.turn).toBe(0);
  // Seat 0 draws and passes: going round the other way, seat 2 is next, not seat 1.
  const drew = go(turned, 0, { t: "draw" }).state;
  expect(go(drew, 0, { t: "pass" }).state.turn).toBe(2);

  const two = table([hold(face(A, REVERSE), face(A, 1)), hold(face(C, 1))]);
  expect(go(two, 0, play(0)).state.turn).toBe(0);
});

test("Draw 2 and Wild Draw 4 make the next player draw and lose the turn, with no stacking", () => {
  const s = table([hold(face(A, PLUS2), WILD4, face(B, 1)), hold(face(B, PLUS2), WILD4), hold(face(C, 1))]);
  const two = go(s, 0, play(0)).state;
  expect(two.hands[1]).toHaveLength(4);
  expect(two.turn).toBe(2);
  expect(two.hands[1].slice(2)).toEqual([face(D, 8), face(D, 7)]);

  const four = go(s, 0, play(1, "b")).state;
  expect(four.hands[1]).toHaveLength(6);
  expect(four.turn).toBe(2);
  expect(four.color).toBe(B);
});

test("you draw one card, then play it if it fits or pass", () => {
  const s = table([hold(face(B, 1), face(B, 2)), hold(face(C, 1))]);
  expect(refuse(s, 0, { t: "pass" })).toBe("Draw a card first");
  const drew = go(s, 0, { t: "draw" }).state;
  expect(drew.hands[0]).toHaveLength(3);
  expect(drew.drawn).toBe(2);
  expect(refuse(drew, 0, { t: "draw" })).toBe("You already drew. Play that card or pass");
  expect(g.view(drew, 0, 1000).legal).toEqual([{ t: "pass" }]);
  expect(go(drew, 0, { t: "pass" }).state.turn).toBe(1);

  const lucky = table([hold(face(B, 1), face(B, 2)), hold(face(C, 1))], { deck: [face(D, 8), face(A, 3)] });
  const hit = go(lucky, 0, { t: "draw" }).state;
  expect(g.view(hit, 0, 1000).legal).toEqual([{ t: "play", card: 2 }, { t: "pass" }]);
  expect(refuse(hit, 0, play(0))).toBe("You can only play the card you just drew");
  const played = go(hit, 0, play(2)).state;
  expect(played.pile.at(-1)).toBe(face(A, 3));
  expect(played.turn).toBe(1);
});

test("someone else's turn is refused", () => {
  const s = table([hold(face(A, 1), face(A, 2)), hold(face(A, 3), face(A, 4))]);
  expect(refuse(s, 1, play(0))).toBe("It's not your turn");
  expect(refuse(s, 1, { t: "draw" })).toBe("It's not your turn");
  expect(refuse(s, 1, { t: "pass" })).toBe("It's not your turn");
  expect(refuse(s, 0, play(5))).toBe("Pick a card from your hand");
  expect(refuse(s, 0, { t: "wave" })).toBe("Pick a move");
});

test("an empty deck is refilled from the discards, keeping the top card", () => {
  const s = table([hold(face(B, 1)), hold(face(C, 1))], { deck: [], pile: [face(B, 2), face(C, 2), face(D, 2), face(A, 5)] });
  const drew = go(s, 0, { t: "draw" }).state;
  expect(drew.hands[0]).toHaveLength(2);
  expect(drew.pile).toEqual([face(A, 5)]);
  expect(drew.deck).toHaveLength(2);
  expect(cards(drew)).toBe(cards(s));
});

test("with nothing left to draw you pass instead", () => {
  const s = table([hold(face(B, 1), face(B, 2)), hold(face(C, 1), face(C, 2))], { deck: [] });
  expect(refuse(s, 0, { t: "draw" })).toBe("There's nothing left to draw. Pass instead");
  expect(g.view(s, 0, 1000).legal).toEqual([{ t: "pass" }]);
  expect(go(s, 0, { t: "pass" }).state.turn).toBe(1);

  // Only the old top card is left to draw, so a Draw 2 is a Draw 1.
  const short = table([hold(face(A, PLUS2), face(B, 1)), hold(face(C, 1)), hold(face(C, 2))], { deck: [] });
  expect(go(short, 0, play(0)).state.hands[1]).toHaveLength(2);
});

test("emptying your hand ends the game; the rest rank by cards left and tie", () => {
  const s = table([hold(face(A, 1)), hold(face(B, 1), face(B, 2)), hold(face(C, 1), face(C, 2)), hold(face(D, 1), face(D, 2), face(D, 3))]);
  const done = go(s, 0, play(0));
  expect(done.result).toEqual({ places: [1, 2, 2, 4] });
  expect(done.deadlineAt).toBeNull();
  expect(refuse(done.state, 1, { t: "draw" })).toBe("This game is over");
  expect(g.view(done.state, 1, 1000).legal).toEqual([]);
  expect(g.view(done.state, 1, 1000).hands).toEqual(done.state.hands);
});

test("a Draw 2 that goes out still lands on the next player before the places are counted", () => {
  const s = table([hold(face(A, PLUS2)), hold(face(B, 1)), hold(face(C, 1), face(C, 2))]);
  expect(go(s, 0, play(0)).result).toEqual({ places: [1, 3, 2] });
});

test("one card left opens a five second window to be caught, and a catch draws two", () => {
  const s = table([hold(face(A, 1), face(A, 2)), hold(face(B, 1), face(B, 2), face(B, 3)), hold(face(C, 1), face(C, 2))]);
  const moved = go(s, 0, play(0), 1000).state;
  expect(g.view(moved, 0, 1000).legal).toEqual([{ t: "call" }]);
  expect(g.view(moved, 1, 1000).legal).toContainEqual({ t: "catch", seat: 0 });
  expect(g.view(moved, 2, 1000).legal).toContainEqual({ t: "catch", seat: 0 });
  expect(g.view(moved, 1, 5999).legal).toContainEqual({ t: "catch", seat: 0 });
  expect(g.view(moved, 1, 6000).legal).not.toContainEqual({ t: "catch", seat: 0 });
  expect(g.view(moved, 1, 1200).catchMs).toEqual([4800, 0, 0]);

  const caught = go(moved, 2, { t: "catch", seat: 0 }, 5999);
  expect(caught.state.hands[0]).toHaveLength(3);
  expect(caught.state.turn).toBe(moved.turn);
  expect(caught.deadlineAt).toBe(moved.due);
  expect(refuse(caught.state, 1, { t: "catch", seat: 0 }, 5999)).toBe("Too late. They're safe");
  expect(cards(caught.state)).toBe(cards(moved));

  expect(refuse(moved, 1, { t: "catch", seat: 0 }, 6000)).toBe("Too late. They're safe");
});

test("calling it first makes you safe", () => {
  const moved = go(table([hold(face(A, 1), face(A, 2)), hold(face(B, 1), face(B, 2))]), 0, play(0), 1000).state;
  expect(g.view(moved, 1, 1000).legal).toContainEqual({ t: "catch", seat: 0 });
  const called = go(moved, 0, { t: "call" }, 1100).state;
  expect(g.view(called, 0, 1100).legal).toEqual([]);
  expect(g.view(called, 1, 1100).legal.filter((m) => (m as { t: string }).t === "catch")).toEqual([]);
  expect(refuse(called, 1, { t: "catch", seat: 0 }, 1200)).toBe("Too late. They're safe");
  expect(refuse(called, 0, { t: "call" }, 1200)).toBe("You already called it");
});

test("only a player on one card can call or be caught, and not by themselves", () => {
  const s = table([hold(face(A, 1), face(A, 2)), hold(face(B, 1), face(B, 2))], { until: [9999, 9999] });
  expect(refuse(s, 0, { t: "call" })).toBe("You can only call with one card left");
  expect(refuse(s, 1, { t: "catch", seat: 0 })).toBe("Too late. They're safe");
  expect(refuse(s, 0, { t: "catch", seat: 0 })).toBe("You can't catch yourself");
  expect(refuse(s, 0, { t: "catch", seat: 7 })).toBe("Pick a player");
  expect(refuse(s, 0, { t: "catch", seat: "1" })).toBe("Pick a player");
});

test("a player knocked off one card can't be caught, and gets a fresh window next time", () => {
  const s = table([hold(face(A, PLUS2), face(A, 1)), hold(face(B, 1)), hold(face(C, 1), face(C, 2))], { until: [0, 9999, 0] });
  expect(g.view(s, 2, 1000).legal).toContainEqual({ t: "catch", seat: 1 });
  const hit = go(s, 0, play(0)).state;
  expect(hit.hands[1]).toHaveLength(3);
  expect(g.view(hit, 2, 1000).legal).not.toContainEqual({ t: "catch", seat: 1 });

  const again = table([hold(face(A, 1), face(A, 2)), hold(face(B, 1), face(B, 2))], { called: [true, false] });
  const down = go(again, 0, play(0), 5000).state;
  expect(down.called[0]).toBe(false);
  expect(down.until[0]).toBe(10_000);
});

test("a missed turn draws and passes for you, and the second in a row drops the seat", () => {
  const s = table([hold(face(B, 1), face(B, 2)), hold(face(C, 1), face(C, 2))]);
  const first = g.tick(s, zero, DEFAULT_TURN_MS);
  expect(first.result).toBeUndefined();
  expect(first.state.hands[0]).toHaveLength(3);
  expect(first.state.turn).toBe(1);
  expect(first.state.misses[0]).toBe(1);
  expect(first.deadlineAt).toBe(DEFAULT_TURN_MS * 2);

  const back = go(go(first.state, 1, { t: "draw" }).state, 1, { t: "pass" });
  expect(back.state.turn).toBe(0);
  const forfeit = g.tick(back.state, zero, DEFAULT_TURN_MS * 3);
  expect(forfeit.result).toEqual({ places: [2, 1] });
});

test("moving clears your missed turns", () => {
  const s = table([hold(face(A, 1), face(A, 2)), hold(face(C, 1))], { misses: [1, 0] });
  expect(go(s, 0, play(0)).state.misses[0]).toBe(0);
  const drew = go(table([hold(face(B, 1), face(B, 2)), hold(face(C, 1))], { misses: [1, 0] }), 0, { t: "draw" }).state;
  expect(go(drew, 0, { t: "pass" }).state.misses[0]).toBe(0);
});

test("a clock that runs out after you drew passes without drawing again", () => {
  const drew = go(table([hold(face(B, 1), face(B, 2)), hold(face(C, 1))]), 0, { t: "draw" }, 1000);
  expect(drew.deadlineAt).toBe(1000 + DEFAULT_TURN_MS);
  const out = g.tick(drew.state, zero, 1000 + DEFAULT_TURN_MS);
  expect(out.state.hands[0]).toHaveLength(3);
  expect(out.state.turn).toBe(1);
});

test("the host's time per turn sets the deadline at the start and after a move, and leaves the catch window alone", () => {
  const first = g.start(2, zero, 100, { turnMs: 7_000 });
  expect(first.deadlineAt).toBe(7_100);
  expect(first.state.due).toBe(7_100);
  const s = table([hold(face(B, 1), face(B, 2)), hold(face(C, 1), face(C, 2))], { turnMs: 7_000 });
  const drew = go(s, 0, { t: "draw" }, 200);
  expect(drew.deadlineAt).toBe(7_200);
  expect(go(drew.state, 0, { t: "pass" }, 300).deadlineAt).toBe(7_300);
  expect(g.tick(s, zero, 400).deadlineAt).toBe(7_400);
  const low = go(table([hold(face(A, 1), face(A, 2)), hold(face(B, 1), face(B, 2))], { turnMs: 7_000 }), 0, play(0), 1000);
  expect(low.deadlineAt).toBe(8_000);
  expect(low.state.until[0]).toBe(6_000);
});

test("with no time chosen the clock is the default", () => {
  const first = g.start(2, zero, 100, {});
  expect(first.state.turnMs).toBe(DEFAULT_TURN_MS);
  expect(first.deadlineAt).toBe(100 + DEFAULT_TURN_MS);
});

test("a game saved with no turnMs plays on with the default", () => {
  const saved = table([hold(face(B, 1), face(B, 2)), hold(face(C, 1), face(C, 2))]);
  expect(saved.turnMs).toBeUndefined();
  const drew = go(saved, 0, { t: "draw" }, 100);
  expect(drew.deadlineAt).toBe(100 + DEFAULT_TURN_MS);
  expect(go(drew.state, 0, { t: "pass" }, 200).deadlineAt).toBe(200 + DEFAULT_TURN_MS);
});

test("a dropped seat's cards go back in the deck and the others play on", () => {
  const s = table([hold(face(A, 1), face(A, 2)), hold(face(B, 1), face(B, 2), face(B, 3)), hold(face(A, 3), face(A, 4))]);
  const left = g.drop(s, 1, zero, 1000);
  expect(left.result).toBeUndefined();
  expect(left.state.hands[1]).toEqual([]);
  expect(left.state.deck).toHaveLength(s.deck.length + 3);
  expect(cards(left.state)).toBe(cards(s));
  expect(left.state.turn).toBe(0);

  // The clock keeps running for whoever's turn it still is, and play skips the empty seat.
  expect(go(left.state, 0, { t: "draw" }).state.hands[0]).toHaveLength(3);
  expect(go(go(left.state, 0, { t: "draw" }).state, 0, { t: "pass" }).state.turn).toBe(2);
  expect(g.view(left.state, 1, 1000).legal).toEqual([]);
  expect(refuse(left.state, 1, { t: "draw" })).toBe("You're not in this game");

  const finished = go(go(go(left.state, 0, play(0)).state, 2, play(0)).state, 0, play(0));
  expect(finished.result).toEqual({ places: [1, 3, 2] });
});

test("dropping the player to move hands the turn on, and a second drop does nothing", () => {
  const s = table([hold(face(A, 1), face(A, 2)), hold(face(B, 1), face(B, 2)), hold(face(C, 1), face(C, 2))], { turn: 1, drawn: 1 });
  const left = g.drop(s, 1, zero, 5000);
  expect(left.state.turn).toBe(2);
  expect(left.state.drawn).toBe(-1);
  expect(left.deadlineAt).toBe(5000 + DEFAULT_TURN_MS);
  const again = g.drop(left.state, 1, zero, 9000);
  expect(again.state).toEqual(left.state);
  expect(again.deadlineAt).toBe(5000 + DEFAULT_TURN_MS);
  expect(again.result).toBeUndefined();
});

test("the last seat standing wins, with the others behind", () => {
  const two = g.drop(table([hold(face(A, 1), face(A, 2)), hold(face(B, 1), face(B, 2))]), 1, zero, 0);
  expect(two.result).toEqual({ places: [1, 2] });
  expect(g.drop(two.state, 0, zero, 1).result).toEqual({ places: [1, 2] });

  const three = g.drop(g.drop(table([hold(face(A, 1)), hold(face(B, 1)), hold(face(C, 1))]), 1, zero, 0).state, 0, zero, 1);
  expect(three.result).toEqual({ places: [2, 2, 1] });
});

test("it ends on its own if a table never finishes", () => {
  const s = table([hold(face(B, 1), face(B, 2), face(B, 3)), hold(face(C, 1), face(C, 2))], { turns: 399 });
  expect(go(go(s, 0, { t: "draw" }).state, 0, { t: "pass" }).result).toEqual({ places: [2, 1] });
});

test("legal lists a wild once per colour, only to the player to move, and act takes all of it", () => {
  const s = table([hold(WILD, face(A, 1), face(B, 9)), hold(face(C, 1), face(C, 3)), hold(face(C, 2), face(C, 4))]);
  const legal = g.view(s, 0, 1000).legal;
  expect(legal).toHaveLength(4 + 1 + 1);
  expect(legal.filter((m) => (m as { card: number }).card === 0).map((m) => (m as { color: string }).color)).toEqual(["a", "b", "c", "d"]);
  expect(legal).toContainEqual({ t: "draw" });
  expect(g.view(s, 1, 1000).legal).toEqual([]);
  expect(g.view(s, null, 1000).legal).toEqual([]);
  for (const move of legal) expect(typeof g.act(s, 0, move, zero, 1000)).toBe("object");
});

test("a view shows card counts, never another hand or the deck", () => {
  const s = table([hold(face(A, 1), face(B, 2), face(C, 3)), hold(face(D, 4), face(D, 5)), hold(face(D, 6))], { deck: [face(A, 7), face(A, 8), face(A, 9)] });
  const theirs = JSON.stringify(g.view(s, 1, 1000));
  expect(g.view(s, 1, 1000).hand).toEqual([face(D, 4), face(D, 5)]);
  expect(g.view(s, 1, 1000).counts).toEqual([3, 2, 1]);
  expect(g.view(s, 1, 1000).deck).toBe(3);
  expect(theirs).not.toContain(JSON.stringify(s.hands[0]));
  expect(theirs).not.toContain(JSON.stringify(s.deck));
  expect(g.view(s, null, 1000).hand).toEqual([]);
  expect(g.view(s, null, 1000).hands).toBeNull();
});

test("junk is refused, never thrown", () => {
  const s = table([hold(face(A, 1), WILD), hold(face(B, 1), face(B, 2))], { until: [9999, 0] });
  const junk = [null, undefined, "", "play", 0, -1, 1e9, NaN, {}, [], [[]], true, { t: null }, { t: "play" }, { t: "play", card: "0" }, { t: "play", card: 1.5 }, { t: "play", card: -1 }, { t: "play", card: [0] }, { t: "play", card: 1, color: {} }, { t: "catch" }, { t: "catch", seat: null }, { t: "catch", seat: [0] }, { t: "call", seat: 9 }];
  for (const seat of [-1, 0, 1, 2, 1.5, NaN, 99])
    for (const input of junk) expect(["string", "object"]).toContain(typeof g.act(s, seat, input, zero, 1000));
  expect(refuse(s, 5, { t: "draw" })).toBe("You're not in this game");
});

test("random games always end, with idle players and walkouts, and keep every hand secret", () => {
  fuzzEngine(g, {
    games: 40,
    secrets: (s: LCState, seat) => {
      const out: string[] = [];
      if (s.hands[seat].length >= 6) out.push(JSON.stringify(s.hands[seat]));
      if (seat === 0 && s.deck.length >= 6) out.push(JSON.stringify(s.deck.slice(-6)));
      return out;
    },
  });
}, 60_000);
