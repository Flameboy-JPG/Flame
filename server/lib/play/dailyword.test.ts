import { expect, test } from "bun:test";
import { SAMPLE, answerFor, dailyword, feedback, type DWState } from "./dailyword";
import { ANSWERS, GUESSES } from "./dailywordWords";
import { fuzzEngine } from "./harness";
import type { Step } from "./types";

const rng = () => 0;
const DAY = "2026-11-01";
const T0 = Date.UTC(2026, 10, 1, 12);
const DAY_END = Date.UTC(2026, 10, 2);

const start = (day = DAY, now = T0) => dailyword.start(1, rng, now, { board: day });
const wrong = (answer: string, n: number) => SAMPLE.filter((w) => w !== answer).slice(0, n);

function guess(step: Step<DWState>, word: unknown, at = T0 + 1000, seat = 0) {
  return dailyword.act(step.state, seat, { guess: word }, rng, at);
}

function play(step: Step<DWState>, words: string[], at = T0 + 1000) {
  for (const word of words) {
    const next = guess(step, word, at);
    if (typeof next === "string") throw new Error(`${word}: ${next}`);
    step = next;
  }
  return step;
}

function withSecret<T>(secret: string | undefined, fn: () => T): T {
  const before = process.env.JWT_SECRET;
  if (secret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = secret;
  try {
    return fn();
  } finally {
    if (before === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = before;
  }
}

const days = (n: number) => Array.from({ length: n }, (_, i) => new Date(Date.UTC(2026, 10, 1 + i)).toISOString().slice(0, 10));

test("a right letter in the right place, one elsewhere, and one that is not there", () => {
  expect(feedback("crane", "crane")).toEqual([2, 2, 2, 2, 2]);
  expect(feedback("crate", "crane")).toEqual([2, 2, 2, 0, 2]);
  expect(feedback("nacre", "crane")).toEqual([1, 1, 1, 1, 2]);
  expect(feedback("blimp", "crane")).toEqual([0, 0, 0, 0, 0]);
});

test("a repeated letter is marked only as often as the word has it", () => {
  // Two Es against one E: only the first can be marked.
  expect(feedback("speed", "abide")).toEqual([0, 0, 1, 0, 1]);
  // A letter in its place takes the credit before an earlier copy can.
  expect(feedback("eerie", "crane")).toEqual([0, 0, 1, 0, 2]);
  // Two copies in the word, two in the guess, one of them in place.
  expect(feedback("array", "tarry")).toEqual([1, 1, 2, 0, 2]);
  expect(feedback("llama", "hello")).toEqual([1, 1, 0, 0, 0]);
  expect(feedback("hello", "llama")).toEqual([0, 0, 1, 1, 0]);
});

test("the word comes from the day, and the secret", () => {
  expect(start().state.answer).toBe(answerFor(DAY));
  expect(start().state.answer).toBe(start().state.answer);
  const week = days(60);
  const a = withSecret("one", () => week.map(answerFor));
  const b = withSecret("two", () => week.map(answerFor));
  expect(new Set(a).size).toBeGreaterThan(50);
  expect(a.filter((w, i) => w !== b[i]).length).toBeGreaterThan(50);
  expect(withSecret(undefined, () => answerFor(DAY))).toBe(withSecret("dev", () => answerFor(DAY)));
  for (const w of a) expect(ANSWERS).toContain(w);
});

test("a run with no day set plays the test word", () => {
  const { state } = dailyword.start(1, rng, T0, {});
  expect(state.day).toBe("test");
  expect(state.answer).toBe(answerFor("test"));
  expect(start("").state.day).toBe("test");
});

test("the run ends at the end of that UTC day", () => {
  expect(start().deadlineAt).toBe(DAY_END);
  expect(start(DAY, DAY_END - 1).deadlineAt).toBe(DAY_END);
  expect(start(DAY, DAY_END).deadlineAt).toBe(DAY_END + 86_400_000);
  const next = guess(start(), wrong(start().state.answer, 1)[0]);
  if (typeof next === "string") throw new Error(next);
  expect(next.deadlineAt).toBe(DAY_END);
});

test("a solve scores its guesses in millions and the clock in the rest", () => {
  const first = start();
  const { answer } = first.state;
  const step = play(first, [...wrong(answer, 2), answer], T0 + 12_345);
  expect(step.result).toEqual({ places: [1], score: 3_012_345 });
  expect(step.deadlineAt).toBeNull();
  expect(play(start(), [answer]).result).toEqual({ places: [1], score: 1_001_000 });
});

test("the clock only splits ties: fewer guesses always rank first", () => {
  const { answer } = start().state;
  const slowTwo = play(start(), [...wrong(answer, 1), answer], T0 + 11 * 3_600_000);
  const quickThree = play(start(), [...wrong(answer, 2), answer], T0);
  expect(slowTwo.result?.score).toBe(2_999_999);
  expect(quickThree.result?.score).toBe(3_000_000);
  expect(slowTwo.result!.score!).toBeLessThan(quickThree.result!.score!);
});

test("six wrong guesses fail the run, with no score", () => {
  const { answer } = start().state;
  const step = play(start(), wrong(answer, 6));
  expect(step.result).toEqual({ places: [1] });
  expect(step.result).not.toHaveProperty("score");
  expect(step.state.over).toBe(true);
  expect(guess(step, answer)).toBe("This run is over");
});

test("a guess is trimmed and any case", () => {
  const { answer } = start().state;
  const word = wrong(answer, 1)[0];
  const next = guess(start(), `  ${word.toUpperCase()}\n`);
  if (typeof next === "string") throw new Error(next);
  expect(next.state.guesses).toEqual([word]);
});

test("each refusal says why", () => {
  const first = start();
  const tried = play(first, wrong(first.state.answer, 1));
  const word = tried.state.guesses[0];
  expect(guess(first, "cat")).toBe("That's not 5 letters");
  expect(guess(first, "planet")).toBe("That's not 5 letters");
  expect(guess(first, "")).toBe("That's not 5 letters");
  expect(guess(first, "ab1de")).toBe("Use letters only");
  expect(guess(first, "ab de")).toBe("Use letters only");
  expect(guess(first, "zzzzz")).toBe("That's not a word we know");
  expect(guess(tried, word)).toBe("You already tried that word");
  expect(guess(tried, word.toUpperCase())).toBe("You already tried that word");
  expect(guess(first, "about", T0, 1)).toBe("Only the player can guess");
  expect(guess(first, "about", DAY_END)).toBe("Today's word has ended. Come back tomorrow");
});

test("a refused guess uses no turn", () => {
  const first = start();
  expect(typeof guess(first, "zzzzz")).toBe("string");
  const after = play(first, wrong(first.state.answer, 5));
  expect(after.result).toBeUndefined();
  expect(after.state.guesses).toHaveLength(5);
});

test("junk is refused, never thrown", () => {
  const first = start();
  const before = JSON.stringify(first.state);
  for (const junk of [null, undefined, "", "crane", 5, NaN, [], {}, [[]], true, { guess: 5 }, { guess: null }, { guess: ["crane"] }, { guess: {} }, { guess: "x".repeat(100_000) }, { word: "crane" }]) {
    expect(typeof dailyword.act(first.state, 0, junk, rng, T0)).toBe("string");
    for (const seat of [-1, 1, 7, 1.5, NaN]) expect(typeof dailyword.act(first.state, seat, junk, rng, T0)).toBe("string");
  }
  expect(JSON.stringify(first.state)).toBe(before);
});

test("the day running out fails the run, and so does leaving", () => {
  const ticked = dailyword.tick(start().state, rng, DAY_END);
  expect(ticked.result).toEqual({ places: [1] });
  expect(ticked.state.over).toBe(true);
  expect(ticked.deadlineAt).toBeNull();

  const dropped = dailyword.drop(start().state, 0, rng, T0 + 5);
  expect(dropped.result).toEqual({ places: [1] });
  expect(dailyword.drop(dropped.state, 0, rng, T0 + 6).result).toEqual({ places: [1] });
  expect(dailyword.tick(dropped.state, rng, DAY_END).result).toEqual({ places: [1] });
});

test("leaving or a late tick after a solve keeps the score", () => {
  const { answer } = start().state;
  const solved = play(start(), [answer], T0 + 777);
  expect(dailyword.drop(solved.state, 0, rng, T0 + 9999).result).toEqual(solved.result);
  expect(dailyword.tick(solved.state, rng, DAY_END).result).toEqual(solved.result);
});

test("legal is a small fixed sample the engine accepts, less what was tried", () => {
  const first = start();
  const legal = dailyword.view(first.state, 0, T0).legal as { guess: string }[];
  expect(legal).toHaveLength(8);
  for (const w of SAMPLE) expect(GUESSES.has(w)).toBe(true);
  for (const move of legal) expect(typeof dailyword.act(first.state, 0, move, rng, T0)).toBe("object");

  const tried = legal[0].guess === first.state.answer ? legal[1].guess : legal[0].guess;
  const after = play(first, [tried]);
  const next = dailyword.view(after.state, 0, T0).legal as { guess: string }[];
  expect(next).toHaveLength(8);
  expect(next.map((m) => m.guess)).not.toContain(tried);

  // The same words whatever today's answer is, so it tells nobody anything.
  const other = days(30).map((d) => (dailyword.view(start(d).state, 0, T0).legal as { guess: string }[]).map((m) => m.guess));
  for (const words of other) expect(words).toEqual(legal.map((m) => m.guess));
});

test("only the player has moves, and none once it is over", () => {
  const first = start();
  expect(dailyword.view(first.state, 0, T0).legal.length).toBeGreaterThan(0);
  expect(dailyword.view(first.state, null, T0).legal).toEqual([]);
  expect(dailyword.view(first.state, 1, T0).legal).toEqual([]);
  expect(dailyword.view(dailyword.drop(first.state, 0, rng, T0).state, 0, T0).legal).toEqual([]);
});

test("the answer stays out of the view until the run is over, and out of a watcher's after", () => {
  const first = start();
  const { answer } = first.state;
  const mid = play(first, wrong(answer, 2));
  const live = dailyword.view(mid.state, 0, T0);
  expect(live.answer).toBeNull();
  expect(live.guesses).toHaveLength(2);

  const lost = play(first, wrong(answer, 6));
  expect(dailyword.view(lost.state, 0, T0).answer).toBe(answer);
  const watcher = dailyword.view(lost.state, null, T0);
  expect(watcher.answer).toBeNull();
  expect(JSON.stringify(watcher)).not.toContain(answer);
  expect((watcher.guesses as { word: string }[]).every((g) => g.word === "")).toBe(true);
  expect((watcher.guesses as { feedback: number[] }[]).every((g) => g.feedback.length === 5)).toBe(true);

  const won = play(first, [answer]);
  expect(JSON.stringify(dailyword.view(won.state, null, T0))).not.toContain(answer);
  expect((dailyword.view(won.state, 0, T0).guesses as { feedback: number[] }[])[0].feedback).toEqual([2, 2, 2, 2, 2]);
});

test("no answer is spelled out by a watcher's view, keys included", () => {
  const first = start();
  const mid = play(first, wrong(first.state.answer, 1));
  const shapes = [first.state, mid.state, dailyword.drop(first.state, 0, rng, T0).state].map((s) => JSON.stringify(dailyword.view(s, null, T0)));
  for (const w of ANSWERS) for (const json of shapes) expect(json).not.toContain(w);
});

test("the word lists", () => {
  expect(ANSWERS.length).toBeGreaterThanOrEqual(800);
  expect(new Set(ANSWERS).size).toBe(ANSWERS.length);
  for (const w of ANSWERS) {
    expect(w).toMatch(/^[a-z]{5}$/);
    expect(GUESSES.has(w)).toBe(true);
  }
  expect(GUESSES.size).toBeGreaterThan(8000);
  for (const w of GUESSES) expect(w).toMatch(/^[a-z]{5}$/);
  for (const rude of ["bitch", "whore", "pussy", "penis", "fucks", "dildo"]) expect(GUESSES.has(rude)).toBe(false);
});

test("random runs always end, and never show the word", () => {
  const secrets = (s: DWState) => [s.answer];
  fuzzEngine(dailyword, { secrets, games: 40 });
  fuzzEngine(dailyword, { secrets, boards: days(12), games: 40 });
});
