import type { Engine, Result, Rng, Step } from "./types";
import { WORDS } from "./wordspyWords";

export const TALK_MS = 120_000;
export const VOTE_MS = 45_000;
export const GUESS_MS = 30_000;
const OPTIONS = 8;
/** Below this the others can't out-talk anyone, so the spy takes it. */
const MIN_PLAYERS = 3;
const CATEGORIES = Object.keys(WORDS);

export type WordSpyState = {
  phase: "talk" | "vote" | "guess" | "over";
  n: number;
  category: string;
  word: string;
  spy: number;
  gone: number[];
  ready: number[];
  /** Whom each seat votes for, or null. Never sent to a browser until the game is over. */
  votes: (number | null)[];
  /** The spy's eight choices, once the spy has been caught. */
  options: string[];
  /** Set when the vote lands on someone, and shown only once the game is over: while it
   * runs, `guess` would otherwise say who the spy is. */
  accused: number | null;
  guessed: string | null;
  winner: "spy" | "others" | null;
  /** When the phase ends, kept so a move that doesn't change the phase can return it. */
  until: number;
};

const seatsOf = (s: WordSpyState) => Array.from({ length: s.n }, (_, i) => i).filter((i) => !s.gone.includes(i));
const hold = (s: WordSpyState): Step<WordSpyState> => ({ state: s, deadlineAt: s.until });

function shuffle<T>(items: T[], rng: Rng): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = rng(i + 1);
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

/** A leaver is never a winner, so leaving can't be the way to win. */
function resultOf(s: WordSpyState): Result {
  const won = (i: number) => (s.winner === "spy" ? i === s.spy : i !== s.spy && !s.gone.includes(i));
  return { places: Array.from({ length: s.n }, (_, i) => (won(i) ? 1 : 2)) };
}

function end(s: WordSpyState, winner: "spy" | "others", extra: Partial<WordSpyState> = {}): Step<WordSpyState> {
  const state: WordSpyState = { ...s, ...extra, phase: "over", winner };
  return { state, deadlineAt: null, result: resultOf(state) };
}

function startVote(s: WordSpyState, now: number): Step<WordSpyState> {
  const until = now + VOTE_MS;
  return { state: { ...s, phase: "vote", votes: Array(s.n).fill(null), until }, deadlineAt: until };
}

/** Counts the votes. Only a single most-voted seat is accused, and only the spy being
 * accused gives the spy a last chance. */
function tally(s: WordSpyState, rng: Rng, now: number): Step<WordSpyState> {
  const counts = Array<number>(s.n).fill(0);
  for (const v of s.votes) if (v !== null) counts[v]++;
  const top = Math.max(...counts);
  const leaders = counts.flatMap((c, i) => (c === top ? [i] : []));
  const accused = top > 0 && leaders.length === 1 ? leaders[0] : null;
  if (accused !== s.spy) return end(s, "spy", { accused });
  const options = shuffle([s.word, ...shuffle(WORDS[s.category].filter((w) => w !== s.word), rng).slice(0, OPTIONS - 1)], rng);
  const until = now + GUESS_MS;
  return { state: { ...s, phase: "guess", accused, options, until }, deadlineAt: until };
}

/** Whatever a ready press, a vote or a leaver can finish early. */
function settle(s: WordSpyState, rng: Rng, now: number): Step<WordSpyState> {
  const seats = seatsOf(s);
  if (s.phase === "talk" && s.ready.length * 2 > seats.length) return startVote(s, now);
  if (s.phase === "vote" && seats.every((i) => s.votes[i] !== null)) return tally(s, rng, now);
  return hold(s);
}

export const wordspy: Engine<WordSpyState> = {
  seats: [MIN_PLAYERS, 10],

  start(n, rng, now) {
    const category = CATEGORIES[rng(CATEGORIES.length)];
    const word = WORDS[category][rng(WORDS[category].length)];
    const until = now + TALK_MS;
    return {
      state: {
        phase: "talk",
        n,
        category,
        word,
        spy: rng(n),
        gone: [],
        ready: [],
        votes: Array(n).fill(null),
        options: [],
        accused: null,
        guessed: null,
        winner: null,
        until,
      },
      deadlineAt: until,
    };
  },

  act(s, seat, input, rng, now) {
    if (s.phase === "over") return "This game is over";
    if (!Number.isInteger(seat) || seat < 0 || seat >= s.n) return "You're not in this game";
    if (s.gone.includes(seat)) return "You have left this game";
    const move = typeof input === "object" && input !== null && !Array.isArray(input) ? (input as Record<string, unknown>) : {};

    if (move.t === "ready") {
      if (s.phase !== "talk") return "The talking is over";
      if (s.ready.includes(seat)) return "You're already ready";
      return settle({ ...s, ready: [...s.ready, seat] }, rng, now);
    }
    if (move.t === "vote") {
      if (s.phase !== "vote") return "It's not time to vote";
      const target = move.seat;
      if (typeof target !== "number" || !Number.isInteger(target) || target < 0 || target >= s.n) return "Pick a player";
      if (target === seat) return "You can't vote for yourself";
      if (s.gone.includes(target)) return "That player has left";
      const votes = [...s.votes];
      votes[seat] = target;
      return settle({ ...s, votes }, rng, now);
    }
    if (move.t === "guess") {
      if (s.phase !== "guess") return "It's not time to guess";
      if (seat !== s.spy) return "Only the spy guesses";
      if (typeof move.word !== "string" || !s.options.includes(move.word)) return "Pick one of the words";
      return end(s, move.word === s.word ? "spy" : "others", { guessed: move.word });
    }
    return "That isn't a move in this game";
  },

  tick(s, rng, now) {
    if (s.phase === "talk") return startVote(s, now);
    if (s.phase === "vote") return tally(s, rng, now);
    if (s.phase === "guess") return end(s, "others");
    return { state: s, deadlineAt: null, result: resultOf(s) };
  },

  drop(s, seat, rng, now) {
    if (s.phase === "over") return { state: s, deadlineAt: null, result: resultOf(s) };
    if (!Number.isInteger(seat) || seat < 0 || seat >= s.n || s.gone.includes(seat)) return hold(s);
    const gone = [...s.gone, seat];
    const next: WordSpyState = {
      ...s,
      gone,
      ready: s.ready.filter((i) => i !== seat),
      votes: s.votes.map((v, i) => (i === seat || v === seat ? null : v)),
    };
    if (seat === s.spy) return end(next, "others");
    if (s.n - gone.length < MIN_PLAYERS) return end(next, "spy");
    return settle(next, rng, now);
  },

  view(s, seat) {
    const over = s.phase === "over";
    const me = seat !== null && Number.isInteger(seat) && seat >= 0 && seat < s.n ? seat : null;
    const spy = me !== null && me === s.spy;
    const legal: unknown[] = [];
    if (me !== null && !over && !s.gone.includes(me)) {
      if (s.phase === "talk" && !s.ready.includes(me)) legal.push({ t: "ready" });
      if (s.phase === "vote") for (const i of seatsOf(s)) if (i !== me) legal.push({ t: "vote", seat: i });
      if (s.phase === "guess" && spy) for (const word of s.options) legal.push({ t: "guess", word });
    }
    return {
      phase: s.phase,
      category: s.category,
      word: over || (me !== null && !spy) ? s.word : null,
      youSpy: spy,
      gone: s.gone,
      ready: s.ready.length,
      youReady: me !== null && s.ready.includes(me),
      voted: s.votes.filter((v) => v !== null).length,
      myVote: me === null ? null : s.votes[me],
      options: s.phase === "guess" && spy ? s.options : null,
      // A team win shares first place, which the generic result line would read as a tie.
      headline: over ? (s.winner === "spy" ? "The spy won" : "The spy was caught") : null,
      reveal: over ? { spy: s.spy, winner: s.winner, accused: s.accused, guessed: s.guessed, votes: s.votes } : null,
      legal,
    };
  },
};
