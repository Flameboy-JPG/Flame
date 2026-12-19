import { createHmac } from "node:crypto";
import { ANSWERS, GUESSES } from "./dailywordWords";
import type { Engine, Step } from "./types";

const LEN = 5;
const MAX_GUESSES = 6;
const DAY_MS = 86_400_000;
const BRACKET = 1_000_000;
const LEGAL_COUNT = 8;

/** What `legal` offers, minus what was tried. Fixed and unrelated to the answer, so it says
 * nothing about it; the browser only reads whether the list is empty. */
export const SAMPLE = [
  "about", "other", "which", "their", "there", "first", "would", "these",
  "click", "price", "state", "might", "while", "where",
] as const;

export type DWState = {
  /** The UTC day this puzzle belongs to, `YYYY-MM-DD`. */
  day: string;
  answer: string;
  guesses: string[];
  startedAt: number;
  endsAt: number;
  /** Set only on a solved run. */
  score?: number;
  over?: true;
};

/** Keyed, so the source says nothing about tomorrow's word. `JWT_SECRET` is config, not luck. */
export function answerFor(day: string): string {
  const digest = createHmac("sha256", process.env.JWT_SECRET ?? "dev").update(`dailyword:${day}`).digest();
  return ANSWERS[digest.readUInt32BE(0) % ANSWERS.length];
}

/** Per letter: 2 right place, 1 in the word elsewhere, 0 not in it. A letter earns a 1 only
 * while the answer still has an unmatched copy of it, so a second E against one E stays 0. */
export function feedback(guess: string, answer: string): number[] {
  const out: number[] = Array(LEN).fill(0);
  const spare: Record<string, number> = {};
  for (let i = 0; i < LEN; i++) {
    if (guess[i] === answer[i]) out[i] = 2;
    else spare[answer[i]] = (spare[answer[i]] ?? 0) + 1;
  }
  for (let i = 0; i < LEN; i++)
    if (!out[i] && spare[guess[i]] > 0) {
      out[i] = 1;
      spare[guess[i]]--;
    }
  return out;
}

const done = (s: DWState): Step<DWState> => ({
  state: s,
  deadlineAt: null,
  result: s.score === undefined ? { places: [1] } : { places: [1], score: s.score },
});

/** Fewer guesses always rank first: the clock is capped inside its guess's million. */
const solved = (s: DWState, now: number): Step<DWState> =>
  done({ ...s, over: true, score: s.guesses.length * BRACKET + Math.min(Math.max(0, now - s.startedAt), BRACKET - 1) });

const failed = (s: DWState): Step<DWState> => done({ ...s, over: true });

export const dailyword: Engine<DWState> = {
  seats: [1, 1],

  start(_n, _rng, now, opts) {
    const day = typeof opts.board === "string" && opts.board ? opts.board : "test";
    const endsAt = (Math.floor(now / DAY_MS) + 1) * DAY_MS;
    return { state: { day, answer: answerFor(day), guesses: [], startedAt: now, endsAt }, deadlineAt: endsAt };
  },

  act(s, seat, input, _rng, now) {
    if (s.over) return "This run is over";
    if (seat !== 0) return "Only the player can guess";
    if (now >= s.endsAt) return "Today's word has ended. Come back tomorrow";
    const raw = input && typeof input === "object" ? (input as { guess?: unknown }).guess : undefined;
    if (typeof raw !== "string" || raw.length > 32) return "Type a 5-letter word";
    const guess = raw.trim().toLowerCase();
    if (guess.length !== LEN) return "That's not 5 letters";
    if (!/^[a-z]+$/.test(guess)) return "Use letters only";
    if (s.guesses.includes(guess)) return "You already tried that word";
    if (!GUESSES.has(guess)) return "That's not a word we know";

    const next = { ...s, guesses: [...s.guesses, guess] };
    if (guess === s.answer) return solved(next, now);
    if (next.guesses.length >= MAX_GUESSES) return failed(next);
    return { state: next, deadlineAt: s.endsAt };
  },

  tick(s) {
    return failed(s);
  },

  drop(s) {
    return failed(s);
  },

  view(s, seat) {
    const player = seat === 0;
    return {
      day: s.day,
      // A watcher gets the colours but not the letters: the same word is everyone's puzzle
      // today, and a finished run's last row is the answer.
      guesses: s.guesses.map((word) => ({ word: player ? word : "", feedback: feedback(word, s.answer) })),
      answer: player && s.over ? s.answer : null,
      legal: player && !s.over ? SAMPLE.filter((w) => !s.guesses.includes(w)).slice(0, LEGAL_COUNT).map((guess) => ({ guess })) : [],
    };
  },
};
