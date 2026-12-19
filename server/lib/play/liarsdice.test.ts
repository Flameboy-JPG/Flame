import { expect, test } from "bun:test";
import { fuzzEngine } from "./harness";
import { liarsdice as ld, matches, type LDState } from "./liarsdice";
import { DEFAULT_TURN_MS } from "./types";
import type { Rng, Step } from "./types";

const rng: Rng = () => 0;
/** Every die lands on 4. */
const fours: Rng = (n) => Math.min(3, n - 1);

function table(dice: number[][], over: Partial<LDState> = {}): LDState {
  return {
    counts: dice.map((d) => d.length),
    dice,
    turn: 0,
    bid: null,
    reveal: null,
    nexted: [],
    misses: dice.map(() => 0),
    out: [],
    round: 1,
    at: 0,
    ...over,
  };
}

function ok(out: Step<LDState> | string): Step<LDState> {
  if (typeof out === "string") throw new Error(out);
  return out;
}

const act = (s: LDState, seat: number, input: unknown, r = rng, now = 1) => ld.act(s, seat, input, r, now);
const bid = (qty: number, face: number) => ({ t: "bid", qty, face });
const legalOf = (s: LDState, seat: number | null) => ld.view(s, seat, 0).legal;

test("ones count toward any face, and can't be bid", () => {
  expect(matches(1, 4)).toBe(true);
  expect(matches(4, 4)).toBe(true);
  expect(matches(5, 4)).toBe(false);

  // Fours: 4, 1 and 4, 1 make four of them.
  const s = table([[4, 1, 2, 3, 6], [4, 1, 5, 5, 6]]);
  const made = ok(act(s, 0, bid(4, 4)));
  expect(ok(act(made.state, 1, { t: "liar" })).state.reveal?.total).toBe(4);
  expect(act(s, 0, bid(1, 1))).toBe("Ones are wild, so you can't bid on them");
});

test("a bid that is true, even exactly, costs the caller a die", () => {
  const s = table([[4, 1, 2], [4, 2, 2], [3, 3, 3]], { turn: 1 });
  const made = ok(act(s, 1, bid(3, 4)));
  expect(made.state.turn).toBe(2);
  const called = ok(act(made.state, 2, { t: "liar" }));
  expect(called.state.reveal).toEqual({ caller: 2, loser: 2, total: 3 });
  expect(called.state.counts).toEqual([3, 3, 2]);
  expect(called.state.turn).toBe(2);
  expect(called.deadlineAt).toBe(1 + 8000);
});

test("a bid that is short costs the bidder a die, and the bidder starts the next round", () => {
  const s = table([[4, 1, 2], [4, 2, 2], [3, 3, 3]], { turn: 1 });
  const made = ok(act(s, 1, bid(4, 4)));
  const called = ok(act(made.state, 2, { t: "liar" }));
  expect(called.state.reveal).toEqual({ caller: 2, loser: 1, total: 3 });
  expect(called.state.counts).toEqual([3, 2, 3]);
  expect(called.state.turn).toBe(1);
});

test("a raise is more dice, or the same number of a higher face", () => {
  const s = table([[2, 2, 2, 2, 2], [3, 3, 3, 3, 3]], { bid: { qty: 3, face: 4, by: 1 } });
  expect(act(s, 0, bid(3, 5))).toBeObject();
  expect(act(s, 0, bid(4, 2))).toBeObject();
  expect(act(s, 0, bid(10, 2))).toBeObject();
  const refusal = "Raise the bid: more dice, or the same number of a higher face";
  expect(act(s, 0, bid(3, 4))).toBe(refusal);
  expect(act(s, 0, bid(3, 3))).toBe(refusal);
  expect(act(s, 0, bid(2, 6))).toBe(refusal);
});

test("each refusal a player could hit", () => {
  const s = table([[2, 2], [3, 3], [5, 5]], { turn: 1 });
  expect(act(s, 0, bid(1, 2))).toBe("It's not your turn");
  expect(act(s, 1, { t: "liar" })).toBe("There's no bid to call yet");
  expect(act(s, 1, { t: "next" })).toBe("There's no wait to skip");
  expect(act(s, 1, bid(7, 2))).toBe("There are only 6 dice on the table");
  expect(act(s, 1, bid(0, 2))).toBe("Pick how many dice to bid on");
  expect(act(s, 1, bid(1.5, 2))).toBe("Pick how many dice to bid on");
  expect(act(s, 1, { t: "bid", qty: "2", face: 2 })).toBe("Pick how many dice to bid on");
  expect(act(s, 1, bid(2, 7))).toBe("Pick a face from 2 to 6");
  expect(act(s, 1, bid(2, 0))).toBe("Pick a face from 2 to 6");
  expect(act(s, 1, { t: "bid", qty: 2 })).toBe("Pick a face from 2 to 6");
  expect(act(s, 1, { t: "shove" })).toBe("Bid, or call liar");
  expect(act(s, 1, null)).toBe("Bid, or call liar");
  expect(act(s, 9, bid(1, 2))).toBe("You're out of this game");
  expect(act(s, -1, bid(1, 2))).toBe("You're out of this game");

  const gone = table([[2, 2], [], [5, 5]], { turn: 0 });
  expect(act(gone, 1, bid(1, 2))).toBe("You're out of this game");
});

test("a call puts every die on the table, and only then", () => {
  const s = table([[1, 2, 3, 4, 5], [6, 6, 6, 2, 3]], { turn: 0 });
  const before = JSON.stringify(ld.view(s, null, 0));
  expect(before).not.toContain("[6,6,6,2,3]");
  expect(JSON.stringify(ld.view(s, 0, 0))).not.toContain("[6,6,6,2,3]");
  expect(JSON.stringify(ld.view(s, 1, 0))).not.toContain("[1,2,3,4,5]");
  expect(ld.view(s, 0, 0).mine).toEqual([1, 2, 3, 4, 5]);
  expect(ld.view(s, null, 0).mine).toBeNull();

  const made = ok(act(s, 0, bid(2, 6)));
  const called = ok(act(made.state, 1, { t: "liar" }));
  for (const seat of [0, 1, null]) {
    const reveal = ld.view(called.state, seat, 0).reveal as { dice: number[][] };
    expect(reveal.dice).toEqual([[1, 2, 3, 4, 5], [6, 6, 6, 2, 3]]);
  }
});

test("during the reveal nobody bids, it ends once everyone still in has read it, and the next roll is the same either way", () => {
  const s = table([[4, 1, 2], [4, 2, 2], [3, 3, 3]], { turn: 1 });
  const called = ok(act(ok(act(s, 1, bid(4, 4))).state, 2, { t: "liar" }));
  const rev = called.state;

  expect(act(rev, 1, bid(1, 2))).toBe("Wait for the next round");
  expect(act(rev, 2, { t: "liar" })).toBe("Wait for the next round");
  for (const seat of [0, 1, 2]) expect(legalOf(rev, seat)).toEqual([{ t: "next" }]);
  expect(legalOf(rev, null)).toEqual([]);
  expect(ld.view(rev, 0, 0).turn).toBeNull();
  expect((ld.view(rev, 0, 0).reveal as { next: number }).next).toBe(1);

  // One player alone doesn't move the table on, and can't press twice.
  const first = ok(act(rev, 0, { t: "next" }, fours, 50));
  expect(first.state.reveal).not.toBeNull();
  expect(first.deadlineAt).toBe(called.deadlineAt);
  expect(legalOf(first.state, 0)).toEqual([]);
  expect(legalOf(first.state, 1)).toEqual([{ t: "next" }]);
  expect(act(first.state, 0, { t: "next" })).toBe("Waiting for the others");

  const second = ok(act(first.state, 1, { t: "next" }, fours, 60));
  expect(second.state.reveal).not.toBeNull();
  const skipped = ok(act(second.state, 2, { t: "next" }, fours, 100));
  const ticked = ld.tick(rev, fours, 100);
  expect(skipped).toEqual(ticked);
  expect(skipped.state.dice).toEqual([[4, 4, 4], [4, 4], [4, 4, 4]]);
  expect(skipped.state.reveal).toBeNull();
  expect(skipped.state.bid).toBeNull();
  expect(skipped.state.turn).toBe(1);
  expect(skipped.state.round).toBe(2);
  expect(skipped.deadlineAt).toBe(100 + DEFAULT_TURN_MS);
  expect(ld.view(skipped.state, 1, 0).legal.length).toBeGreaterThan(0);
});

test("a seat that is out isn't waited for, and the next round starts after them", () => {
  const s = table([[2, 2], [3], [5, 5]], { turn: 1 });
  const called = ok(act(ok(act(s, 1, bid(1, 6))).state, 2, { t: "liar" }));
  expect(called.state.counts).toEqual([2, 0, 2]);
  expect(called.state.out).toEqual([1]);
  expect(called.result).toBeUndefined();
  expect(called.state.turn).toBe(2);
  expect(legalOf(called.state, 1)).toEqual([]);
  expect(act(called.state, 1, { t: "next" })).toBe("You're out of this game");
  const next = ok(act(ok(act(called.state, 0, { t: "next" }, fours)).state, 2, { t: "next" }, fours));
  expect(next.state.dice).toEqual([[4, 4], [], [4, 4]]);
});

test("last one with dice wins, and places go by who went out last", () => {
  const s = table([[2, 2], [3], [5]], { turn: 1 });
  const first = ok(act(ok(act(s, 1, bid(1, 6))).state, 2, { t: "liar" }));
  expect(first.state.out).toEqual([1]);
  const round = ok(ld.tick(first.state, fours, 10));
  expect(round.state.turn).toBe(2);
  const raised = ok(act(round.state, 2, bid(1, 5), fours));
  expect(raised.state.turn).toBe(0);
  const last = ok(act(raised.state, 0, { t: "liar" }, fours));
  expect(last.result).toEqual({ places: [1, 3, 2] });
  expect(last.deadlineAt).toBeNull();
  expect(last.state.over).toBe(true);
  expect(act(last.state, 0, bid(1, 2))).toBe("This game is over");
  expect(ld.view(last.state, null, 0).reveal).not.toBeNull();
  expect(legalOf(last.state, 0)).toEqual([]);
});

test("legal bids are the lowest raise per face and two more, capped at the dice on the table", () => {
  const open = table([[2, 2, 2, 2, 2], [3, 3, 3, 3, 3]], { turn: 0 });
  const first = legalOf(open, 0) as { t: string; qty: number; face: number }[];
  expect(first).toHaveLength(15);
  expect(first.some((m) => m.t === "liar")).toBe(false);
  expect(first.filter((m) => m.face === 3).map((m) => m.qty)).toEqual([1, 2, 3]);

  const raised = table([[2, 2, 2, 2, 2], [3, 3, 3, 3, 3]], { turn: 0, bid: { qty: 3, face: 4, by: 1 } });
  const moves = legalOf(raised, 0) as { t: string; qty: number; face: number }[];
  const lows = (face: number) => moves.filter((m) => m.face === face).map((m) => m.qty);
  expect([2, 3, 4].map(lows)).toEqual([[4, 5, 6], [4, 5, 6], [4, 5, 6]]);
  expect([5, 6].map(lows)).toEqual([[3, 4, 5], [3, 4, 5]]);
  expect(moves[moves.length - 1] as unknown).toEqual({ t: "liar" });
  for (const m of moves) expect(act(raised, 0, m)).toBeObject();

  const tight = table([[2], [3]], { turn: 0, bid: { qty: 2, face: 5, by: 1 } });
  expect(legalOf(tight, 0)).toEqual([bid(2, 6), { t: "liar" }]);

  expect(legalOf(raised, 1)).toEqual([]);
  expect(legalOf(raised, null)).toEqual([]);
});

test("one missed turn raises by the smallest step, or calls when there is none", () => {
  const s = table([[2, 2], [3, 3], [5, 5]], { turn: 0 });
  const first = ld.tick(s, rng, DEFAULT_TURN_MS);
  expect(first.state.bid).toEqual({ qty: 1, face: 2, by: 0 });
  expect(first.state.misses).toEqual([1, 0, 0]);
  expect(first.state.turn).toBe(1);
  expect(first.deadlineAt).toBe(DEFAULT_TURN_MS * 2);

  const sixes = table([[2, 2], [3, 3], [5, 5]], { turn: 1, bid: { qty: 2, face: 6, by: 0 } });
  expect(ld.tick(sixes, rng, 1).state.bid).toEqual({ qty: 3, face: 2, by: 1 });

  const capped = table([[6], [2]], { turn: 1, bid: { qty: 2, face: 6, by: 0 } });
  const called = ld.tick(capped, rng, 1);
  expect(called.state.counts).toEqual([0, 1]);
  expect(called.result).toEqual({ places: [2, 1] });
});

test("a second missed turn in a row drops the seat, and moving yourself clears it", () => {
  const s = table([[2, 2], [3, 3], [5, 5]], { turn: 0, misses: [1, 0, 0], bid: { qty: 1, face: 2, by: 2 } });
  const dropped = ld.tick(s, rng, 1);
  expect(dropped.state.counts).toEqual([0, 2, 2]);
  expect(dropped.state.dice[0]).toEqual([]);
  expect(dropped.state.turn).toBe(1);
  expect(dropped.state.bid).toEqual({ qty: 1, face: 2, by: 2 });

  const moved = ok(act(s, 0, bid(2, 2)));
  expect(moved.state.misses).toEqual([0, 0, 0]);
});

test("dropping takes the seat's dice off the table and leaves the rest to play on", () => {
  const s = table([[2, 2, 2], [3, 3, 3], [5, 5, 5]], { turn: 1, bid: { qty: 5, face: 6, by: 0 } });

  const bidder = ld.drop(s, 0, rng, 1);
  expect(bidder.state.counts).toEqual([0, 3, 3]);
  expect(bidder.state.dice[0]).toEqual([]);
  expect(bidder.state.bid).toBeNull();
  expect(bidder.state.turn).toBe(1);
  expect(legalOf(bidder.state, 1).some((m) => (m as { t: string }).t === "liar")).toBe(false);

  const mover = ld.drop(s, 1, rng, 1);
  expect(mover.state.turn).toBe(2);
  expect(mover.state.bid).toEqual({ qty: 5, face: 6, by: 0 });
  expect(mover.deadlineAt).toBe(1 + DEFAULT_TURN_MS);

  const shrunk = ld.drop(ld.drop(s, 0, rng, 1).state, 1, rng, 1);
  expect(shrunk.result).toEqual({ places: [3, 2, 1] });
});

test("the host's time per turn sets the deadline at the start and after a move, and leaves the reveal's clock alone", () => {
  const first = ld.start(2, rng, 100, { turnMs: 5_000 });
  expect(first.deadlineAt).toBe(5_100);
  expect(first.state.at).toBe(5_100);
  const raised = ok(act(first.state, first.state.turn, bid(1, 2), rng, 200));
  expect(raised.deadlineAt).toBe(5_200);
  const called = ok(act(raised.state, raised.state.turn, { t: "liar" }, rng, 300));
  expect(called.deadlineAt).toBe(300 + 8000);
  expect(ld.tick(called.state, rng, 400).deadlineAt).toBe(5_400);
  expect(ld.tick(first.state, rng, 500).deadlineAt).toBe(5_500);
  const three = table([[2, 2], [3, 3], [5, 5]], { turn: 1, turnMs: 5_000 });
  expect(ld.drop(three, 1, rng, 600).deadlineAt).toBe(5_600);
});

test("with no time chosen the clock is the default", () => {
  const first = ld.start(2, rng, 100, {});
  expect(first.state.turnMs).toBe(DEFAULT_TURN_MS);
  expect(first.deadlineAt).toBe(100 + DEFAULT_TURN_MS);
});

test("a game saved with no turnMs plays on with the default", () => {
  const saved = table([[2, 2], [3, 3], [5, 5]]);
  expect(saved.turnMs).toBeUndefined();
  const raised = ok(act(saved, 0, bid(1, 2), rng, 100));
  expect(raised.deadlineAt).toBe(100 + DEFAULT_TURN_MS);
  const called = ok(act(raised.state, 1, { t: "liar" }, rng, 200));
  expect(ld.tick(called.state, rng, 300).deadlineAt).toBe(300 + DEFAULT_TURN_MS);
});

test("a bid that was already on the table can only be called once dice leave", () => {
  const s = table([[2, 2], [3, 3], [5, 5]], { turn: 2, bid: { qty: 4, face: 6, by: 1 } });
  const gone = ld.drop(s, 0, rng, 1);
  expect(legalOf(gone.state, 2)).toEqual([{ t: "liar" }]);
  expect(act(gone.state, 2, bid(5, 2))).toBe("There are only 4 dice on the table");
});

test("dropping twice, or after the end, changes nothing", () => {
  const s = table([[2, 2], [3, 3], [5, 5]], { turn: 0 });
  const once = ld.drop(s, 2, rng, 1);
  const twice = ld.drop(once.state, 2, rng, 2);
  expect(twice.state).toEqual(once.state);
  expect(twice.result).toBeUndefined();
  expect(twice.deadlineAt).toBe(once.deadlineAt);

  const end = ld.drop(once.state, 0, rng, 3);
  expect(end.result).toEqual({ places: [2, 1, 3] });
  expect(ld.drop(end.state, 1, rng, 4).result).toEqual({ places: [2, 1, 3] });
  expect(ld.tick(end.state, rng, 5).result).toEqual({ places: [2, 1, 3] });
  expect(ld.drop(s, 7, rng, 1).state).toEqual(s);
});

test("a seat that leaves during the reveal keeps the dice on show and sits out the next round", () => {
  const s = table([[4, 1, 2], [4, 2, 2], [3, 3, 3]], { turn: 1 });
  const called = ok(act(ok(act(s, 1, bid(4, 4))).state, 2, { t: "liar" }));
  const left = ld.drop(called.state, 1, rng, 2);
  expect(left.state.reveal).not.toBeNull();
  expect(left.state.dice).toEqual(called.state.dice);
  expect(left.state.turn).toBe(2);
  expect(left.deadlineAt).toBe(called.deadlineAt);
  const next = ld.tick(left.state, fours, 3);
  expect(next.state.dice[1]).toEqual([]);
  expect(next.state.counts).toEqual([3, 0, 3]);
});

test("random games always end, never leak a hand, and never throw on junk", () => {
  fuzzEngine(ld, {
    games: 60,
    secrets: (s: LDState, seat) => {
      const mine = JSON.stringify(s.dice[seat]);
      // The same dice in another seat's own view, or the dice-left row, are not a leak.
      const same = s.dice.some((d, i) => i !== seat && JSON.stringify(d) === mine) || mine === JSON.stringify(s.counts);
      return s.reveal || !s.dice[seat].length || same ? [] : [mine];
    },
  });
}, 60_000);
