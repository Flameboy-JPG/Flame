import { asc } from "drizzle-orm";
import { db } from "../data/db";
import { filterWords } from "../data/schema";

// The manager-curated word list. Matching runs on every message send, so
// the list lives in memory and is rebuilt only when it changes.

export const MAX_FILTER_WORD_LENGTH = 64;
export const MAX_FILTER_WORDS = 500;
export const MAX_FILTER_MESSAGE_LENGTH = 200;
export const DEFAULT_FILTER_MESSAGE =
  "That message contains a word that isn't allowed here.";

/** What a hit does. `block` refuses the message, `censor` replaces the match
 * with asterisks and lets the rest through, `flag` lets it through untouched.
 * Every action still echoes the attempt to staff. */
export type FilterAction = "block" | "censor" | "flag";
export const FILTER_ACTIONS: readonly FilterAction[] = ["block", "censor", "flag"];

/** How an entry matches. `auto` is the old heuristic (whole words for entries
 * that start and end with a letter or digit, anywhere otherwise); `word` and
 * `anywhere` force one or the other. */
export type FilterMatch = "auto" | "word" | "anywhere";
export const FILTER_MATCHES: readonly FilterMatch[] = ["auto", "word", "anywhere"];

export interface FilterRule {
  word: string;
  /** null falls back to the site-wide default action. */
  action: FilterAction | null;
  match: FilterMatch;
}

export interface CompiledRule extends FilterRule {
  re: RegExp;
}

let stored: FilterRule[] | null = null;
let compiled: CompiledRule[] | null = null;

export function normalizeFilterWord(input: unknown): string | { error: string } {
  const word = String(input ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!word) return { error: "Word is required" };
  if (word.length > MAX_FILTER_WORD_LENGTH)
    return { error: `Words must be ${MAX_FILTER_WORD_LENGTH} characters or fewer` };
  return word;
}

/** "default", null and undefined all mean "use the site-wide action". */
export function normalizeFilterAction(
  input: unknown,
): FilterAction | null | { error: string } {
  if (input === undefined || input === null || input === "" || input === "default") return null;
  if (typeof input === "string" && (FILTER_ACTIONS as readonly string[]).includes(input))
    return input as FilterAction;
  return { error: `action must be one of ${FILTER_ACTIONS.join(", ")} or default` };
}

export function normalizeFilterMatch(input: unknown): FilterMatch | { error: string } {
  if (input === undefined || input === null || input === "") return "auto";
  if (typeof input === "string" && (FILTER_MATCHES as readonly string[]).includes(input))
    return input as FilterMatch;
  return { error: `match must be one of ${FILTER_MATCHES.join(", ")}` };
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isBoundedWord(word: string): boolean {
  return /^[\p{L}\p{N}]/u.test(word) && /[\p{L}\p{N}]$/u.test(word);
}

// Stands in for a character that folds to nothing (a combining accent) or
// for the second half of a surrogate pair, so the folded text keeps the
// original's length and a match's index is also its index in the original.
const FILLER = "\u200b";

// Other alphabets' letters that look Latin, plus Latin letters NFKD leaves
// alone. Keyed by the character itself and by its lowercase form, because
// uppercase Cyrillic В and Н look like B and H but their lowercase does not.
const CONFUSABLES: Record<string, string> = {
  а: "a", А: "a", В: "b", е: "e", Е: "e", К: "k", к: "k", М: "m", Н: "h", о: "o", О: "o",
  р: "p", Р: "p", с: "c", С: "c", Т: "t", у: "y", х: "x", Х: "x", і: "i", І: "i", ј: "j",
  ѕ: "s", ԁ: "d", ӏ: "l", α: "a", ε: "e", ι: "i", κ: "k", ν: "v", ο: "o", ρ: "p", τ: "t",
  υ: "u", χ: "x", ı: "i", ł: "l", ø: "o", đ: "d", ħ: "h",
};

function foldChar(ch: string): string {
  const base = [...ch.normalize("NFKD")][0] ?? ch;
  if (/\p{M}/u.test(base)) return FILLER;
  const lower = base.toLowerCase();
  const out = CONFUSABLES[base] ?? CONFUSABLES[lower] ?? lower;
  if (out.length === 1) return out;
  return ch.length === 1 ? ch : FILLER;
}

/** Lowercases, strips accents (ś → s), and maps fullwidth, math-alphabet and
 * Cyrillic/Greek lookalikes to plain Latin. One UTF-16 unit out per unit in. */
export function foldForFilter(text: string): string {
  let out = "";
  for (const ch of text) {
    const folded = foldChar(ch);
    out += ch.length === 2 ? folded + FILLER : folded;
  }
  return out;
}

// Digits and symbols people swap in for letters. A rule letter matches any
// of these, so "bad" also catches "b4d" and "8@d".
const SUBSTITUTES: Record<string, string> = {
  a: "a@4",
  b: "b8",
  e: "e3€",
  g: "g9",
  i: "i1!|",
  l: "l1|",
  o: "o0",
  s: "s5$",
  t: "t7+",
  z: "z2",
};
const SUBSTITUTE_SYMBOLS = "@€!|$+";

function escapeClass(s: string): string {
  return s.replace(/[\\\]^-]/g, "\\$&");
}

// Up to two junk characters may sit between the letters of a rule: "b.a.d",
// "b_a_d", "b*a*d", zero-width spaces. Spaces don't count, and neither do the
// substitute symbols: letting "$" be both a letter and a gap made the pattern
// backtrack exponentially on a message of dollar signs.
const GAP_CLASS = `[^\\p{L}\\p{N}\\s${escapeClass(SUBSTITUTE_SYMBOLS)}]`;
const GAP = `${GAP_CLASS}{0,2}`;

/** How a rule is spelled out as a pattern: what may stand between two
 * letters, which character each rule character is matched as, and the one
 * character (if any) whose runs are not atomic. */
interface PatternStyle {
  gap: string;
  char: (ch: string) => string;
  loose?: string;
}
const EXACT: PatternStyle = { gap: GAP, char: (ch) => ch };

// Each run of the same letter becomes one unit with a minimum count, so
// "ass" matches "asss" and "a.s.s" but not "as". Every unit is atomic (the
// lookahead-and-backreference idiom, since JS has no possessive
// quantifiers): once it has taken its characters it never gives them back.
// Without that, i and l both accepting "1" and "|" let a message of "1|1|…"
// backtrack through every way of splitting it, which took over a minute.
// The cost is that "i11egal" is read as i-then-nothing, a miss on a narrow
// spelling rather than a stalled server.
//
// `firstGroup` shifts the backreference numbers so several rules can share
// one pattern. `head` is the first thing the pattern has to see.
function rulePattern(
  word: string,
  style: PatternStyle = EXACT,
  firstGroup = 0,
): { source: string; groups: number; head: string } {
  const chars = [...foldForFilter(word).replaceAll(FILLER, "")].map(style.char);
  let source = "";
  let head = "";
  let group = 0;
  let prevAlnum = false;
  for (let i = 0; i < chars.length; ) {
    const ch = chars[i];
    let run = 1;
    while (chars[i + run] === ch) run++;
    i += run;
    if (/\s/u.test(ch)) {
      source += "\\s+";
      head ||= "\\s";
      prevAlnum = false;
      continue;
    }
    const alnum = /[\p{L}\p{N}]/u.test(ch);
    if (alnum && prevAlnum) source += style.gap;
    const subs = SUBSTITUTES[ch];
    const one = subs ? `[${escapeClass(subs)}]` : escapeRe(ch);
    head ||= one;
    prevAlnum = alnum;
    if (ch === style.loose) {
      source += `${one}{${run},}`;
      continue;
    }
    const unit = `${one}+`;
    // A run of one symbol is a plain count. Spelled as nested repeats like a
    // letter run, a rule of 30 dashes met a message of 29 and tried every way
    // of splitting them: seconds, doubling with each dash.
    const body = run === 1 ? unit : alnum ? `(?:${unit}${style.gap}){${run - 1}}${unit}` : `${one}{${run},}`;
    group += 1;
    source += `(?=(${body}))\\${firstGroup + group}`;
  }
  return { source, groups: group, head };
}

// --- Clean-message fast path -------------------------------------------------
// Nearly every message is clean, and proving it took one scan per rule: about
// 6 ms for 2,000 characters against 300 rules, on the path every send takes.
// One pattern now answers "could any rule match?" in a single scan, and only
// a yes goes on to the per-rule scan that finds which.
//
// A plain alternation of the rule patterns is slower than the loop it would
// replace (every position still tries every rule, 12 ms in the same test), so
// rules are grouped behind a lookahead on their first character and the
// word-boundary checks are shared: about 0.5 ms.
//
// It scans a copy of the text in which every gap character is one stand-in, so
// a gap is a literal instead of a Unicode property class. A pattern holding a
// few thousand of those classes takes 400 ms to compile; this one takes 5.
//
// It may match more than the rules do, never less: a rule's own gap
// characters become the stand-in too, so "(╯°□°)╯" is read as seven or more of
// them in a row, whichever they are. That run is the one unit that is not
// atomic. In the text it also swallows any junk after the rule's symbols, and
// it has to be able to stop where they did, or a word boundary that the rule
// finds right behind "╯" is never seen here. It cannot backtrack badly:
// nothing that can stand next to it in a pattern matches a stand-in.
const STAND_IN = "\x02";
// The class and the flags the rule patterns use, so both agree on what a gap is.
const GAP_CHARS = new RegExp(GAP_CLASS, "giu");
const withStandIns = (text: string) => text.replace(GAP_CHARS, STAND_IN);
const PREFILTER: PatternStyle = { gap: `${STAND_IN}{0,2}`, char: withStandIns, loose: STAND_IN };

// Keyed by the array compileFilterWords returned. A list with no entry here
// (or whose combined pattern the engine refused) is scanned rule by rule.
const prefilters = new WeakMap<CompiledRule[], RegExp>();

function buildPrefilter(rules: { word: string; bounded: boolean }[]): RegExp | null {
  // Bucketed first and spelled out second: a backreference is a number, and
  // groups are numbered in the order they stand in the finished pattern, not
  // the order of the list.
  const bounded = new Map<string, string[]>();
  const anywhere = new Map<string, string[]>();
  for (const rule of rules) {
    const head = rulePattern(rule.word, PREFILTER).head;
    // Folds to nothing: its own pattern never matches either.
    if (!head) continue;
    const byHead = rule.bounded ? bounded : anywhere;
    const words = byHead.get(head);
    if (words) words.push(rule.word);
    else byHead.set(head, [rule.word]);
  }
  let groups = 0;
  const dispatch = (byHead: Map<string, string[]>) =>
    [...byHead]
      .map(([head, words]) => {
        const sources = words.map((word) => {
          const pattern = rulePattern(word, PREFILTER, groups);
          groups += pattern.groups;
          return pattern.source;
        });
        return `(?=${head})(?:${sources.join("|")})`;
      })
      .join("|");
  const parts: string[] = [];
  if (bounded.size)
    parts.push(`(?<![\\p{L}\\p{N}])(?:${dispatch(bounded)})(?![\\p{L}\\p{N}])`);
  if (anywhere.size) parts.push(dispatch(anywhere));
  try {
    // Not global: test() must not carry lastIndex from one message to the next.
    return new RegExp(parts.join("|") || "(?!)", "iu");
  } catch {
    return null;
  }
}

/** False only when no rule in `entries` can match `folded`. */
function mayMatch(folded: string, entries: CompiledRule[]): boolean {
  const prefilter = prefilters.get(entries);
  return !prefilter || prefilter.test(withStandIns(folded));
}

export interface CompileOptions {
  /** Overrides each rule's own match mode, e.g. for usernames. */
  match?: (rule: FilterRule) => FilterMatch;
}

// Word-bounded when the entry starts and ends with a letter or digit, so
// "ass" does not block "class"; symbols and phrases match anywhere. A rule can
// force either mode. Patterns run against foldForFilter(text), never the raw
// text. Compiled with the global flag so censoring can find every
// occurrence; callers must use search()/matchAll(), never test(), which would
// carry lastIndex between messages.
export function compileFilterWords(
  rules: Array<string | FilterRule>,
  opts: CompileOptions = {},
): CompiledRule[] {
  const shapes: { word: string; bounded: boolean }[] = [];
  const compiledRules = rules.map((r) => {
    const rule: FilterRule =
      typeof r === "string" ? { word: r, action: null, match: "auto" } : r;
    const match = opts.match?.(rule) ?? rule.match;
    const bounded = match === "word" || (match === "auto" && isBoundedWord(rule.word));
    shapes.push({ word: rule.word, bounded });
    // A rule that folds to nothing (a lone accent) would otherwise match
    // the empty string in every message.
    const core = rulePattern(rule.word).source || "(?!)";
    const source = bounded
      ? `(?<![\\p{L}\\p{N}])${core}(?![\\p{L}\\p{N}])`
      : core;
    return { ...rule, re: new RegExp(source, "giu") };
  });
  const prefilter = buildPrefilter(shapes);
  if (prefilter) prefilters.set(compiledRules, prefilter);
  return compiledRules;
}

/** The first configured word the text contains, or null. */
export function findBlockedWordIn(text: string, entries: CompiledRule[]): string | null {
  const folded = foldForFilter(text);
  if (!mayMatch(folded, entries)) return null;
  for (const entry of entries) if (folded.search(entry.re) !== -1) return entry.word;
  return null;
}

export interface FilterVerdict {
  /** The strongest action among the words that hit: block > censor > flag. */
  action: FilterAction;
  /** Every configured word that matched, strongest first. */
  words: string[];
  /** The message with censored words starred out; unchanged unless the
   * verdict is `censor`. */
  text: string;
}

const SEVERITY: Record<FilterAction, number> = { block: 3, censor: 2, flag: 1 };

/** Applies every rule to `text`. Returns null when nothing matched. */
export function evaluateFilter(
  text: string,
  entries: CompiledRule[],
  defaultAction: FilterAction,
): FilterVerdict | null {
  const folded = foldForFilter(text);
  if (!mayMatch(folded, entries)) return null;
  const hits: { word: string; action: FilterAction; re: RegExp }[] = [];
  for (const entry of entries) {
    if (folded.search(entry.re) === -1) continue;
    hits.push({ word: entry.word, action: entry.action ?? defaultAction, re: entry.re });
  }
  if (hits.length === 0) return null;
  hits.sort((a, b) => SEVERITY[b.action] - SEVERITY[a.action]);
  const action = hits[0].action;
  let out = text;
  if (action === "censor") {
    // Matches are found in the folded text, which has the same length, so
    // their positions star out the original characters.
    const starred = new Uint8Array(text.length);
    for (const hit of hits) {
      if (hit.action !== "censor") continue;
      for (const m of folded.matchAll(hit.re))
        starred.fill(1, m.index, m.index + m[0].length);
    }
    out = "";
    for (let i = 0; i < text.length; i++) {
      // Never leave half of a surrogate pair behind.
      const code = text.charCodeAt(i);
      if (starred[i] && code >= 0xd800 && code <= 0xdbff) starred[i + 1] = 1;
      out += starred[i] ? "*" : text[i];
    }
  }
  return { action, words: hits.map((h) => h.word), text: out };
}

export async function listFilterWords(): Promise<
  { word: string; action: FilterAction | null; match: FilterMatch; addedBy: string | null; createdAt: string }[]
> {
  const rows = await db.select().from(filterWords).orderBy(asc(filterWords.word));
  return rows.map((r) => ({
    word: r.word,
    action: (FILTER_ACTIONS as readonly string[]).includes(r.action ?? "")
      ? (r.action as FilterAction)
      : null,
    match: (FILTER_MATCHES as readonly string[]).includes(r.matchMode)
      ? (r.matchMode as FilterMatch)
      : "auto",
    addedBy: r.addedBy,
    createdAt: r.createdAt,
  }));
}

/** The list as stored, cached until invalidateWordFilter(). A new array
 * after every change, so callers can key their own derived caches on it. */
export async function loadFilterRules(): Promise<FilterRule[]> {
  if (!stored) stored = await listFilterWords();
  return stored;
}

async function load(): Promise<CompiledRule[]> {
  if (!compiled) compiled = compileFilterWords(await loadFilterRules());
  return compiled;
}

export function invalidateWordFilter(): void {
  stored = null;
  compiled = null;
}

/** Runs the configured list over `text`. Returns null on no hit, and on any
 * failure: a filter outage must not take chat down. */
export async function filterMessage(
  text: string,
  defaultAction: FilterAction,
): Promise<FilterVerdict | null> {
  try {
    return evaluateFilter(text, await load(), defaultAction);
  } catch (err) {
    console.error("[filter] lookup failed", err);
    return null;
  }
}
