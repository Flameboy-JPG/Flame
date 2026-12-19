import { expect, test } from "bun:test";
import { fuzzEngine, seeded } from "./harness";
import { GUESS_MS, TALK_MS, VOTE_MS, wordspy, type WordSpyState } from "./wordspy";
import { WORDS } from "./wordspyWords";
import type { Engine, Step } from "./types";

const rng = () => 0;
const CATEGORIES = Object.keys(WORDS);
type Out = Step<WordSpyState>;

/** Category 0 (Food), word 0 (Pizza), and the spy where the test wants them. */
function table(n: number, spy: number): Out {
  const picks = [0, 0, spy];
  let i = 0;
  return wordspy.start(n, () => picks[i++] ?? 0, 0, {});
}

function go(step: Out, seat: number, input: unknown, now = 1, r = rng): Out {
  const next = wordspy.act(step.state, seat, input, r, now);
  if (typeof next === "string") throw new Error(next);
  return next;
}

const ready = (step: Out, seats: number[], now = 1) => seats.reduce((s, seat) => go(s, seat, { t: "ready" }, now), step);

/** Everyone listed votes, `votes[seat]` being whom. */
function vote(step: Out, votes: Record<number, number>, now = 2) {
  return Object.entries(votes).reduce((s, [seat, target]) => go(s, Number(seat), { t: "vote", seat: target }, now), step);
}

/** Five seats, spy 4, into the vote. */
const voting = (n = 5, spy = 4): Out => ready(table(n, spy), Array.from({ length: Math.floor(n / 2) + 1 }, (_, i) => i));

const view = (s: WordSpyState, seat: number | null) => wordspy.view(s, seat, 0);
const json = (s: WordSpyState, seat: number | null) => JSON.stringify(view(s, seat));
const legalOf = (s: WordSpyState, seat: number | null) => view(s, seat).legal;

/** The spy's own seat and the word are the two secrets. Nobody but the spy may be able to
 * tell which seat the spy is, so swapping the spy to another seat must not change any
 * other player's or a watcher's view; and the spy and a watcher must never be sent the word
 * (the spy's eight choices contain it, among seven others). */
function leaks(s: WordSpyState) {
  if (s.phase === "over") return;
  const seats = Array.from({ length: s.n }, (_, i) => i);
  for (const viewer of [null, ...seats]) {
    if (viewer === s.spy) continue;
    const seen = json(s, viewer);
    for (const other of seats) {
      if (other === s.spy || other === viewer) continue;
      const swapped = { ...s, spy: other, accused: s.accused === null ? null : other };
      expect(json(swapped, viewer)).toBe(seen);
    }
  }
  for (const viewer of [null, s.spy]) {
    const { options, legal, ...rest } = view(s, viewer);
    expect(options === null || viewer === s.spy).toBe(true);
    // The spy's guesses are the one place the word may be, among seven others.
    expect(JSON.stringify({ ...rest, legal: s.phase === "guess" ? [] : legal })).not.toContain(s.word);
  }
}

test("the word list: twelve categories of everyday words, enough to always offer eight", () => {
  expect(CATEGORIES).toEqual([
    "Food", "Animals", "Places", "Jobs", "Sports", "Things at school", "At home", "Weather", "Instruments", "Vehicles", "Clothes", "Hobbies",
  ]);
  for (const words of Object.values(WORDS)) {
    expect(words.length).toBeGreaterThanOrEqual(15);
    for (const w of words) expect(w).toMatch(/^[A-Z][A-Za-z ]+$/);
  }
  const all = Object.values(WORDS).flat();
  expect(all.length).toBeGreaterThanOrEqual(300);
  expect(new Set(all).size).toBe(all.length);
});

test("a game picks a category, a word from it and a spy from the table, and starts the talk clock", () => {
  const step = wordspy.start(6, ((values) => () => values.shift() ?? 0)([1, 2, 4]), 100, {});
  expect(step.state.category).toBe("Animals");
  expect(step.state.word).toBe(WORDS.Animals[2]);
  expect(step.state.spy).toBe(4);
  expect(step.state.phase).toBe("talk");
  expect(step.deadlineAt).toBe(100 + TALK_MS);
  expect(wordspy.seats).toEqual([3, 10]);
});

test("everyone but the spy sees the word, the spy sees only the category, a watcher sees neither", () => {
  const { state } = table(4, 2);
  for (const seat of [0, 1, 3]) {
    const v = view(state, seat);
    expect(v.word).toBe("Pizza");
    expect(v.category).toBe("Food");
    expect(v.youSpy).toBe(false);
  }
  const spy = view(state, 2);
  expect(spy.word).toBeNull();
  expect(spy.category).toBe("Food");
  expect(spy.youSpy).toBe(true);
  const watcher = view(state, null);
  expect(watcher.word).toBeNull();
  expect(watcher.category).toBe("Food");
  expect(watcher.youSpy).toBe(false);
  leaks(state);
});

test("more than half have to be ready before the talk ends early", () => {
  const four = table(4, 0);
  const two = ready(four, [0, 1]);
  expect(two.state.phase).toBe("talk");
  expect(two.deadlineAt).toBe(TALK_MS);
  expect(view(two.state, 0).ready).toBe(2);
  expect(view(two.state, 0).youReady).toBe(true);
  expect(view(two.state, 2).youReady).toBe(false);
  const three = go(two, 2, { t: "ready" }, 5_000);
  expect(three.state.phase).toBe("vote");
  expect(three.deadlineAt).toBe(5_000 + VOTE_MS);

  const five = table(5, 0);
  expect(ready(five, [1, 2]).state.phase).toBe("talk");
  expect(ready(five, [1, 2, 3]).state.phase).toBe("vote");
  expect(ready(table(3, 0), [0]).state.phase).toBe("talk");
  expect(ready(table(3, 0), [0, 1]).state.phase).toBe("vote");
});

test("the talk clock ends it with nobody ready, and the vote starts clean", () => {
  const out = wordspy.tick(table(5, 4).state, rng, TALK_MS);
  expect(out.state.phase).toBe("vote");
  expect(out.deadlineAt).toBe(TALK_MS + VOTE_MS);
  expect(out.state.votes).toEqual([null, null, null, null, null]);
});

test("readying twice, or after the talk, is refused, and a ready press is only offered once", () => {
  const step = go(table(5, 4), 0, { t: "ready" });
  expect(wordspy.act(step.state, 0, { t: "ready" }, rng, 2)).toBe("You're already ready");
  expect(legalOf(step.state, 0)).toEqual([]);
  expect(legalOf(step.state, 1)).toEqual([{ t: "ready" }]);
  const voteStep = voting();
  expect(wordspy.act(voteStep.state, 3, { t: "ready" }, rng, 2)).toBe("The talking is over");
  expect(legalOf(voteStep.state, 3)).not.toContainEqual({ t: "ready" });
});

test("voting is refused before its time, for yourself, for nobody, and for someone who left", () => {
  const talking = table(5, 4);
  expect(wordspy.act(talking.state, 0, { t: "vote", seat: 1 }, rng, 1)).toBe("It's not time to vote");
  const step = voting();
  expect(wordspy.act(step.state, 0, { t: "vote", seat: 0 }, rng, 2)).toBe("You can't vote for yourself");
  for (const seat of [-1, 5, 1.5, "1", null, undefined, [1], {}, NaN])
    expect(wordspy.act(step.state, 0, { t: "vote", seat }, rng, 2)).toBe("Pick a player");
  const gone = wordspy.drop(step.state, 2, rng, 2);
  expect(wordspy.act(gone.state, 0, { t: "vote", seat: 2 }, rng, 3)).toBe("That player has left");
  expect(legalOf(gone.state, 0)).toEqual([{ t: "vote", seat: 1 }, { t: "vote", seat: 3 }, { t: "vote", seat: 4 }]);
});

test("everyone is offered every other seat to vote for, spy or not", () => {
  const { state } = voting();
  for (const seat of [0, 1, 2, 3, 4])
    expect(legalOf(state, seat)).toEqual([0, 1, 2, 3, 4].filter((i) => i !== seat).map((i) => ({ t: "vote", seat: i })));
  expect(legalOf(state, null)).toEqual([]);
});

test("a vote can be changed until the vote ends, and nobody sees whom anyone voted for", () => {
  const start = voting();
  const before = [0, 1, 2, 3, 4, null].map((seat) => json(start.state, seat));
  const first = go(start, 1, { t: "vote", seat: 2 });
  expect(view(first.state, 1).myVote).toBe(2);
  const changed = go(first, 1, { t: "vote", seat: 3 });
  expect(view(changed.state, 1).myVote).toBe(3);
  expect(changed.state.phase).toBe("vote");
  expect(changed.deadlineAt).toBe(start.deadlineAt);
  // What seat 1 voted for is in seat 1's view only: everyone else sees one more vote.
  for (const seat of [0, 2, 3, 4, null]) {
    expect(view(changed.state, seat).voted).toBe(1);
    expect(json(changed.state, seat)).toBe(json(go(first, 1, { t: "vote", seat: 4 }).state, seat));
    expect(json(changed.state, seat)).not.toBe(before[seat === null ? 5 : seat]);
  }
});

test("the vote ends the moment everyone has voted", () => {
  const out = vote(voting(), { 0: 1, 1: 2, 2: 1, 3: 1 });
  expect(out.state.phase).toBe("vote");
  const done = go(out, 4, { t: "vote", seat: 1 });
  expect(done.state.phase).toBe("over");
  expect(done.result).toEqual({ places: [2, 2, 2, 2, 1] });
});

test("someone who never votes simply has no vote when the clock ends", () => {
  const part = vote(voting(), { 0: 4, 1: 4, 2: 3 });
  const out = wordspy.tick(part.state, rng, 100_000);
  expect(out.state.phase).toBe("guess");
  expect(out.state.accused).toBe(4);
});

test("a tie for the most votes accuses nobody and the spy wins", () => {
  const out = vote(voting(), { 0: 4, 1: 4, 2: 3, 3: 2, 4: 3 });
  expect(out.state.phase).toBe("over");
  expect(out.state.accused).toBeNull();
  expect(out.result).toEqual({ places: [2, 2, 2, 2, 1] });
});

test("an unfinished vote with nobody voting is a tie, so the spy wins", () => {
  const out = wordspy.tick(voting().state, rng, 100_000);
  expect(out.result).toEqual({ places: [2, 2, 2, 2, 1] });
  expect(out.state.accused).toBeNull();
});

test("accusing the wrong player lets the spy walk", () => {
  const out = vote(voting(), { 0: 2, 1: 2, 2: 3, 3: 2, 4: 2 });
  expect(out.state.accused).toBe(2);
  expect(out.result).toEqual({ places: [2, 2, 2, 2, 1] });
  expect(out.deadlineAt).toBeNull();
});

test("one vote is enough if it is the only one", () => {
  const out = wordspy.tick(go(voting(), 0, { t: "vote", seat: 4 }).state, rng, 100_000);
  expect(out.state.phase).toBe("guess");
});

test("catching the spy gives the spy one guess at eight words from the category", () => {
  const out = vote(voting(), { 0: 4, 1: 4, 2: 4, 3: 4, 4: 0 }, 9_000);
  expect(out.state.phase).toBe("guess");
  expect(out.result).toBeUndefined();
  expect(out.deadlineAt).toBe(9_000 + GUESS_MS);
  const options = out.state.options;
  expect(options).toHaveLength(8);
  expect(new Set(options).size).toBe(8);
  expect(options).toContain("Pizza");
  for (const w of options) expect(WORDS.Food).toContain(w);
  expect(view(out.state, 4).options).toEqual(options);
  expect(legalOf(out.state, 4)).toEqual(options.map((word) => ({ t: "guess", word })));
  for (const seat of [0, 1, 2, 3, null]) {
    expect(view(out.state, seat).options).toBeNull();
    expect(legalOf(out.state, seat)).toEqual([]);
  }
  leaks(out.state);
});

test("the eight words are shuffled with the game's randomness", () => {
  const part = vote(voting(), { 0: 4, 1: 4 });
  const orders = new Set<string>();
  for (let seed = 1; seed <= 20; seed++) orders.add(wordspy.tick(part.state, seeded(seed), 3).state.options.join());
  expect(orders.size).toBeGreaterThan(5);
});

test("a right guess wins it for the spy, a wrong one or the clock loses it", () => {
  const caught = vote(voting(), { 0: 4, 1: 4, 2: 4, 3: 4, 4: 0 });
  const right = go(caught, 4, { t: "guess", word: "Pizza" }, 3);
  expect(right.result).toEqual({ places: [2, 2, 2, 2, 1] });
  expect(right.state.guessed).toBe("Pizza");
  expect(right.deadlineAt).toBeNull();

  const wrong = go(caught, 4, { t: "guess", word: caught.state.options.find((w) => w !== "Pizza") });
  expect(wrong.result).toEqual({ places: [1, 1, 1, 1, 2] });

  const late = wordspy.tick(caught.state, rng, 100_000);
  expect(late.result).toEqual({ places: [1, 1, 1, 1, 2] });
  expect(late.state.guessed).toBeNull();
});

test("only the spy can guess, only during the guess, and only from the eight", () => {
  const caught = vote(voting(), { 0: 4, 1: 4, 2: 4, 3: 4, 4: 0 });
  expect(wordspy.act(caught.state, 0, { t: "guess", word: "Pizza" }, rng, 3)).toBe("Only the spy guesses");
  for (const word of ["Piano", "pizza", "", null, undefined, 4, ["Pizza"], {}])
    expect(wordspy.act(caught.state, 4, { t: "guess", word }, rng, 3)).toBe("Pick one of the words");
  expect(wordspy.act(voting().state, 4, { t: "guess", word: "Pizza" }, rng, 3)).toBe("It's not time to guess");
  expect(wordspy.act(caught.state, 4, { t: "vote", seat: 1 }, rng, 3)).toBe("It's not time to vote");
  expect(wordspy.act(caught.state, 4, { t: "ready" }, rng, 3)).toBe("The talking is over");
});

test("nothing is accepted once the game is over, and the reveal shows everything", () => {
  const over = go(vote(voting(), { 0: 4, 1: 4, 2: 4, 3: 4, 4: 0 }), 4, { t: "guess", word: "Pizza" }, 3);
  for (const seat of [0, 4]) {
    expect(wordspy.act(over.state, seat, { t: "ready" }, rng, 4)).toBe("This game is over");
    expect(wordspy.act(over.state, seat, { t: "vote", seat: 1 }, rng, 4)).toBe("This game is over");
  }
  for (const seat of [0, 4, null]) {
    const v = view(over.state, seat);
    expect(v.word).toBe("Pizza");
    expect(v.legal).toEqual([]);
    expect(v.reveal).toEqual({ spy: 4, winner: "spy", accused: 4, guessed: "Pizza", votes: [4, 4, 4, 4, 0] });
  }
});

test("a seat that is not at the table, or has left, cannot act", () => {
  const { state } = table(4, 0);
  for (const seat of [-1, 4, 1.5, NaN, null as unknown as number]) expect(wordspy.act(state, seat, { t: "ready" }, rng, 1)).toBe("You're not in this game");
  const gone = wordspy.drop(state, 3, rng, 2);
  expect(wordspy.act(gone.state, 3, { t: "ready" }, rng, 3)).toBe("You have left this game");
  expect(legalOf(gone.state, 3)).toEqual([]);
  expect(wordspy.act(state, 1, { t: "dance" }, rng, 1)).toBe("That isn't a move in this game");
});

test("junk input is refused in every phase and never thrown", () => {
  const caught = vote(voting(), { 0: 4, 1: 4, 2: 4, 3: 4, 4: 0 });
  const junk = [null, undefined, "", "ready", 1, -1, 1e9, 1.5, NaN, true, [], [[]], { t: null }, { t: [] }, { t: {} }, { t: "vote" }, { t: "guess" }, { t: "ready", seat: {} }, { seat: 1 }, [{ t: "ready" }]];
  for (const step of [table(5, 4), voting(), caught])
    for (const input of junk)
      for (let seat = 0; seat < 5; seat++) expect(["string", "object"]).toContain(typeof wordspy.act(step.state, seat, input, rng, 5));
});

test("every clock moves the game on, and always changes the state", () => {
  const talk = table(5, 4);
  const toVote = wordspy.tick(talk.state, rng, TALK_MS);
  expect(toVote.state).not.toEqual(talk.state);
  const toGuess = wordspy.tick(go(toVote, 0, { t: "vote", seat: 4 }).state, rng, 100_000);
  expect(toGuess.state.phase).toBe("guess");
  const toEnd = wordspy.tick(toGuess.state, rng, 200_000);
  expect(toEnd.state.phase).toBe("over");
  expect(toEnd.result).toBeDefined();
});

test("the spy leaving hands it to the others, at any point", () => {
  for (const step of [table(5, 2), voting(5, 2), vote(voting(5, 2), { 0: 2, 1: 2, 3: 2, 4: 2 })]) {
    const out = wordspy.drop(step.state, 2, rng, 9);
    expect(out.result).toEqual({ places: [1, 1, 2, 1, 1] });
    expect(out.deadlineAt).toBeNull();
  }
});

test("dropping so only two are left hands it to the spy, however many it started with", () => {
  const out = wordspy.drop(table(3, 0).state, 2, rng, 5);
  expect(out.result).toEqual({ places: [1, 2, 2] });
  const four = wordspy.drop(table(4, 3).state, 0, rng, 5);
  expect(four.result).toBeUndefined();
  expect(wordspy.drop(four.state, 1, rng, 6).result).toEqual({ places: [2, 2, 2, 1] });
});

test("a leaver does not share the others' win", () => {
  const four = wordspy.drop(voting(5, 4).state, 0, rng, 3);
  expect(four.state.phase).toBe("vote");
  const caught = vote(four, { 1: 4, 2: 4, 3: 4, 4: 1 }, 4);
  expect(caught.state.phase).toBe("guess");
  const lost = wordspy.tick(caught.state, rng, 100_000);
  expect(lost.result).toEqual({ places: [2, 1, 1, 1, 2] });
});

test("someone leaving can be what tips the talk into the vote", () => {
  const step = ready(table(5, 4), [0, 1]);
  const one = wordspy.drop(step.state, 3, rng, 7);
  expect(one.state.phase).toBe("talk");
  expect(one.deadlineAt).toBe(TALK_MS);
  const two = wordspy.drop(one.state, 2, rng, 8);
  expect(two.state.phase).toBe("vote");
  expect(two.deadlineAt).toBe(8 + VOTE_MS);
});

test("someone leaving mid-vote can complete it, and takes their votes with them", () => {
  const part = vote(voting(4, 0), { 0: 1, 1: 2, 2: 1 });
  const out = wordspy.drop(part.state, 3, rng, 9);
  expect(out.state.phase).toBe("over");
  expect(out.state.accused).toBe(1);
  expect(out.result).toEqual({ places: [1, 2, 2, 2] });

  const five = vote(voting(), { 0: 3, 1: 3 });
  const dropped = wordspy.drop(five.state, 3, rng, 9);
  expect(dropped.state.votes).toEqual([null, null, null, null, null]);
  expect(view(dropped.state, 0).voted).toBe(0);
  expect(view(dropped.state, 0).myVote).toBeNull();
  expect(dropped.state.phase).toBe("vote");
});

test("dropping a seat twice, or after the game, changes nothing", () => {
  const step = voting();
  const once = wordspy.drop(step.state, 1, rng, 5);
  const twice = wordspy.drop(once.state, 1, rng, 6);
  expect(twice.state).toEqual(once.state);
  expect(twice.result).toBeUndefined();
  expect(wordspy.drop(step.state, 99, rng, 5).state).toEqual(step.state);
  const over = wordspy.drop(step.state, 4, rng, 7);
  expect(wordspy.drop(over.state, 0, rng, 8).result).toEqual(over.result!);
  expect(wordspy.tick(over.state, rng, 9).result).toEqual(over.result!);
});

test("while it runs, nobody can tell who the spy is from their view, and the word stays off the spy's and the watcher's", () => {
  const talking = table(5, 1);
  const voteStep = ready(talking, [0, 2, 3]);
  const caught = vote(voteStep, { 0: 1, 2: 1, 3: 1, 4: 1, 1: 0 });
  expect(caught.state.phase).toBe("guess");
  for (const step of [talking, voteStep, go(voteStep, 4, { t: "vote", seat: 0 }), caught]) leaks(step.state);
  // The guess phase is the one that could give the spy away: the others see it began and
  // nothing else.
  expect(JSON.stringify(view(caught.state, 0))).not.toMatch(/accused|"spy"|reveal":\{/);
  expect(view(caught.state, 0).reveal).toBeNull();
});

test("random games always end, with idle players and walkouts, and keep both secrets", () => {
  const checked = (out: Out | string) => {
    if (typeof out !== "string") leaks(out.state);
    return out;
  };
  const guarded: Engine<WordSpyState> = {
    ...wordspy,
    start: (n, r, now, opts) => checked(wordspy.start(n, r, now, opts)) as Out,
    act: (s, seat, input, r, now) => checked(wordspy.act(s, seat, input, r, now)),
    tick: (s, r, now) => checked(wordspy.tick(s, r, now)) as Out,
    drop: (s, seat, r, now) => checked(wordspy.drop(s, seat, r, now)) as Out,
  };
  fuzzEngine(guarded as Engine<unknown>, {
    games: 100,
    secrets: (s: WordSpyState, owner) => (owner === s.spy ? ['"youSpy":true', `"spy":${s.spy}`, `"accused":${s.spy}`] : []),
  });
}, 120_000);
