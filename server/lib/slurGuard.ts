import { compileFilterWords, foldForFilter, type FilterRule } from "./wordFilter";

/** A built-in slur found in a message.
 * - `root` names the family without spelling the word, because it is logged
 *   and shown to staff.
 * - `obfuscated` is true when the word appears nowhere in the text in its
 *   plain spelling, i.e. the writer disguised it: a substitute, homoglyph,
 *   fullwidth or small-capital letter, separators, spelled-out letters, a
 *   hidden character, or a stretched letter. Case, accents, one visible
 *   separator inside the word and digits after it are not a disguise: a hit
 *   that is obfuscated can ban on the spot, and names ("Kiké"), strikethrough
 *   text, typos, domains and usernames carry those innocently.
 * - `sample` is at most 40 characters of the message around the hit. */
export type SlurHit = { root: string; obfuscated: boolean; sample: string };

const SCAN_LIMIT = 4000;
const SAMPLE_LENGTH = 40;

// Unambiguous hate slurs only. Insults that are also ordinary words are the
// staff word filter's job: a hit here can end in an instant ban. Plurals are
// listed because matching is whole-word, which is what keeps "snigger",
// "Nigeria", "spice" and "raccoon" clean. ROT13 keeps the words out of greps,
// diffs and editor tabs; they are decoded once at load.
const ENCODED: [root: string, words: string][] = [
  ["n-word", "avttre avttref avttn avttnf avttnm"],
  ["f-slur", "snttbg snttbgf snt sntf"],
  ["k-slur", "xvxr xvxrf"],
  ["ch-slur", "puvax puvaxf"],
  ["sp-slur", "fcvp fcvpf"],
  ["wb-slur", "jrgonpx jrgonpxf"],
  ["t-slur", "genaal genaavrf genaalf"],
  ["c-slur", "pbba pbbaf"],
];

const rot13 = (s: string) =>
  s.replace(/[a-z]/g, (c) => String.fromCharCode(((c.charCodeAt(0) - 84) % 26) + 97));

// The staff filter's s and t also match "$" and "+", which are not letters,
// so a word starting with one could begin at every character of a long run of
// them and read to the run's end each time: quadratic, 14 ms for 2,000 "+".
// A match may not begin right after a character it could have begun on.
const HEAD_GUARD: Record<string, string> = { s: "(?<![s5$])", t: "(?<![t7+])" };

// One visible separator inside the word ("ab.c", "a-bc", "abc,d", "ab'c")
// reads as plain: a typo, a domain or a contraction looks like that. Not
// a hidden character (zero-width, soft hyphen): nobody types one by accident.
// Not the substitute symbols either, which stand for letters.
const ONE_SEPARATOR = "(?![@€!|$+])[\\p{P}\\p{S}]";

// Digits after the word still end it ("word123", "word69"): tacking a number
// on is how a whole-word filter is dodged, and no listed word goes on into one.
// Digits then a letter are some other token ("word2go"). Digits are not a
// disguise, so the plain check reads them the same way.
const WORD_START = "(?<![\\p{L}\\p{N}])";
const WORD_END = "(?!\\p{N}*\\p{L})";

const FAMILIES = ENCODED.map(([root, encoded]) => {
  const words = rot13(encoded).split(" ");
  const spellings = words.flatMap((word) => [
    word,
    ...[...word.slice(1)].map((_, i) => word.slice(0, i + 1) + ONE_SEPARATOR + word.slice(i + 1)),
  ]);
  // The staff filter's own patterns, so folding, substitutes, junk between
  // letters and stretched letters behave exactly as they do there, with the
  // backtracking guards wordFilter.ts explains.
  const cores = compileFilterWords(words.map((word): FilterRule => ({ word, action: null, match: "anywhere" }))).map(
    (rule) => ({
      source: (HEAD_GUARD[rule.word[0]] ?? "") + rule.re.source,
      flags: rule.re.flags,
      // The short words and the ch-slur sit inside innocent ones ("suspicious",
      // "raccoon", "chinking"), so gluedHit needs three of those.
      long: root === "n-word" || (rule.word.length >= 6 && root !== "ch-slur"),
    }),
  );
  return {
    root,
    rules: cores.map(({ source, flags }) => new RegExp(WORD_START + source + WORD_END, flags)),
    // Without the word boundaries, for gluedHit.
    inside: cores.map(({ source, flags, long }) => ({ re: new RegExp(source, flags), long })),
    plain: new RegExp(`${WORD_START}(?:${spellings.join("|")})${WORD_END}`, "u"),
  };
});

// Characters that draw nothing and can sit inside a word unseen: format
// characters (zero-width space and joiners, soft hyphen, word joiner, BOM,
// bidi marks) and the combining marks NFC could not fold into a letter
// (variation selectors, stacked "zalgo" accents).
const INVISIBLE = /[\p{Cf}\p{M}]/gu;
// Hangul fillers are letters that draw nothing and stand in for spaces, so
// they become spaces: dropping them could glue two real words together.
const BLANK_LETTERS = /[\u115f\u1160\u3164\uffa0]/g;

// Lookalikes the staff filter's fold leaves alone: small capitals from
// "fancy text" generators, script g, and Greek eta and Cyrillic pe for n.
// With these two, Greek or Cyrillic alone still spells no listed word, only
// nonsense, so real Greek and Russian text is not read as one.
const LOOKALIKES: Record<string, string> = {
  ᴀ: "a", ʙ: "b", ᴄ: "c", ᴅ: "d", ᴇ: "e", ꜰ: "f", ɢ: "g", ʜ: "h", ɪ: "i", ᴊ: "j", ᴋ: "k", ʟ: "l",
  ᴍ: "m", ɴ: "n", ᴏ: "o", ᴘ: "p", ʀ: "r", ꜱ: "s", ᴛ: "t", ᴜ: "u", ᴠ: "v", ᴡ: "w", ʏ: "y", ᴢ: "z",
  ɡ: "g", η: "n", п: "n",
};
const LOOKALIKE = new RegExp(`[${Object.keys(LOOKALIKES).join("")}]`, "gu");

// One spelled-out letter: a letter, a digit, or one of the staff filter's
// substitute symbols (its SUBSTITUTE_SYMBOLS, which it does not export).
const UNIT = "[\\p{L}\\p{N}@€!|$+]";
const UNITS = new RegExp(UNIT, "gu");
const ADJACENT_UNITS = new RegExp(`${UNIT}{2}`, "u");
// Letters spelled out one at a time ("w o r d", "w . o . r . d", one per
// line) are joined back into a word. Only a chain of four or more
// single-character tokens is joined, and the whole chain has to be the word,
// so real words never merge ("big ger" stays two words), a spelled-out
// "r a c c o o n" stays innocent, and the notes "F A G" are a melody.
// Commas and semicolons end a chain: "a, b, c, d" is a list.
// Linear: a separator never matches a unit, and each is at most 5 long.
const CHAIN = new RegExp(
  `(?<![\\p{L}\\p{N}])${UNIT}(?:[^\\p{L}\\p{N}@€!|$+,;]{1,5}${UNIT}){3,}(?![\\p{L}\\p{N}])`,
  "gu",
);

// "you're a w o r d": a leading a, I or u is read as the word it is. Only
// with four or more letters after it, or the notes "A F A G" would spell a
// slur. A chain of nothing but A to G is notes ("F A G G", "F# A G G"), with
// or without a count or an octave after it ("F A G 2"), and is never joined.
function joinChain(chain: string): string {
  const units = chain.match(UNITS) ?? [];
  if (/^[a-g]+\d*$/i.test(units.join(""))) return chain;
  const [first = "", ...rest] = units;
  return rest.length >= 4 && /^[aiu]$/i.test(first) ? `${first} ${rest.join("")}` : first + rest.join("");
}

// Innocent phrases holding a listed word, blanked before both the plain and
// the full check. They run before folding, so the Polish "spić" (to get
// drunk) and the Croatian "špic" (rush hour) are told apart from a stray
// accent added as a disguise. Blanked with letters, not spaces, so blanking
// never makes a new word boundary.
const NW = "[^\\p{L}\\p{N}]";
const ALLOWED = [
  `spick?${NW}{0,3}(?:and|n)?${NW}{0,3}span`,
  `chinks?${NW}+in${NW}+(?:[\\p{L}\\p{N}]+${NW}+){0,2}armou?r`,
  `chinks?${NW}+of${NW}+light`,
  `maine${NW}+coons?`,
  `coons?${NW}+(?:hounds?|dogs?|cats?|hunt(?:s|ing|ers?)?)`,
  // A "wet-back" boiler; the joined spelling is only ever refused.
  `wet[^\\p{L}\\p{N}\\s]{1,2}backs?`,
  // British: a cigarette end, a smoke break.
  `fag${NW}+(?:ends?|breaks?)`,
  "špic|špić|spić",
  // Enrique "Kiké" Hernández, the baseball player.
  "kiké",
  // English words holding the n-word's letters: glued to another word that
  // holds a short one ("spicy"), they would read as slurs run together.
  `${rot13("favttre")}|${rot13("avttneq")}`,
].map((source) => new RegExp(source, "giu"));

function maskAllowed(text: string): string {
  for (const re of ALLOWED) text = text.replace(re, (m) => "x".repeat(m.length));
  return text;
}

// A link's path and query are an address, not words: a video id is random
// letters and digits ("youtu.be/…"). Blanked like the allowlist. The host is
// read, or "https://<word>.com" would carry any word past this, but each label
// as a word of its own: "fa.gg" is a domain, and so is a bare "word.com".
// A host starts where a run of [\w-] does: started at every \b instead, a
// long dotless run like "f-a-g-…" was read to its end from each letter.
const LINKS = /(https?:\/\/[^\s/?#]*|(?<![\w-])[\w-]+\.(?:com|net|org|be|io|gg|tv|ly|me|co|us|uk)\b)((?:[/?#]\S*)?)/gi;

function maskLinks(text: string): string {
  // The "/", "?" or "#" stays, so the blanking cannot run on from the host.
  return text.replace(
    LINKS,
    (_, host: string, rest: string) => host.replaceAll(".", " ") + rest.slice(0, 1) + "x".repeat(Math.max(0, rest.length - 1)),
  );
}

// "$pic", "${pics}", "$(pic)", "5pics": a variable in code, or a count. The
// "$" or "5" read as an s is the only thing making these a word.
const DOLLAR_OR_COUNT = /^[$5]+[^\p{L}\p{N}]?\p{L}+$/u;

// Digits stand in for letters, so a short or digit-heavy hit is more likely a
// code than a word: the jet "F-4G", the colours "#fa9" and "#fa95", "N1994".
function looksLikeCode(span: string): boolean {
  const digits = span.match(/\p{N}/gu)?.length ?? 0;
  if (!digits) return false;
  const letters = span.match(/[\p{L}@€!|$+]/gu)?.length ?? 0;
  return letters + digits <= 3 || digits > letters || /^[\da-f]+$/i.test(span);
}

interface Span {
  text: string;
  index: number;
  length: number;
}

// A pasted id, key or invite token is random letters, digits and symbols, and
// spells a listed word by chance about once in a million: inside one, a hit is
// read only when it is the whole token. A new account pasting one must never
// be banned for it. Both cases are required: random ids have them, and
// without that "w0rd-w0rd-w0rd" or "w0rd_xxxxxxxxxxxx" would read as one.
const BLOB_CHAR = /[A-Za-z0-9+/=_-]/;
const BLOB_CLASSES = [/[a-z]/, /[A-Z]/, /\d/, /[+/=_-]/];

// The run of blob characters around [index, end), and whether it is a blob:
// 16 or more with three of the classes, two of them the cases, nothing outside
// the set inside it (a "@" in the hit) and no other letter or digit against
// it. Whitespace, quotes, brackets or other punctuation may end it: a token is
// pasted as "…", (…), `…` or after "key:" as often as on its own.
function blobAround(text: string, index: number, end: number): { start: number; stop: number; is: boolean } {
  let start = index;
  while (start > 0 && BLOB_CHAR.test(text[start - 1])) start--;
  let stop = end;
  while (stop < text.length && BLOB_CHAR.test(text[stop])) stop++;
  const token = text.slice(start, stop);
  const is =
    stop - start >= 16 &&
    !/[\p{L}\p{N}\p{M}]/u.test(text[start - 1] ?? "") &&
    !/[\p{L}\p{N}\p{M}]/u.test(text[stop] ?? "") &&
    /^[A-Za-z0-9+/=_-]+$/.test(token) &&
    /[a-z]/.test(token) &&
    /[A-Z]/.test(token) &&
    BLOB_CLASSES.filter((re) => re.test(token)).length >= 3;
  return { start, stop, is };
}

// A hit with a separator between every letter is left to the chain joiner
// and its four-letter and whole-chain rules: read here, "A-F-A-G" holds the
// f-slur.
// Digits after a hit end the word only after one written in letters: with a
// digit inside too ("f4g1", "c00n1234") it is a code, as it was before
// trailing digits were read at all. They count toward looking like one.
function firstHit(text: string, folded: string, rules: RegExp[]): Span | null {
  // The last run measured, so many hits in one long token measure it once.
  let blob = { start: 0, stop: 0, is: false };
  for (const re of rules)
    for (const m of folded.matchAll(re)) {
      const end = m.index + m[0].length;
      const span = text.slice(m.index, end);
      if (DOLLAR_OR_COUNT.test(span)) continue;
      const digits = /^\p{N}*/u.exec(folded.slice(end, end + 64))?.[0] ?? "";
      if (digits && /\p{N}/u.test(span)) continue;
      if (!ADJACENT_UNITS.test(span) || looksLikeCode(span + digits)) continue;
      if (m.index < blob.start || end > blob.stop) blob = blobAround(text, m.index, end);
      if (blob.is && blob.stop - blob.start > end - m.index) continue;
      return { text, index: m.index, length: m[0].length };
    }
  return null;
}

// Slurs run together ("<w1><w2><w1>", spammed as one blob) have no word
// boundary between them, so the rules above never see one. Listed words
// inside one whitespace-free run that cover at least half of its letters are a
// disguise when there are two and one is long, or three of any length: no
// innocent word holds that, and an id or key that held it by chance would be
// mostly something else, which is why the blob rule above is not needed here.
// Checked against /usr/share/dict/words, every pair of its words that hold a
// listed word's letters, 300k random pairs of the rest and 200k random
// 40-character keys (2026-10-22): no hits.
const GLUED_MIN_SHARE = 0.5;

function gluedHit(text: string, folded: string): (Span & { root: string }) | null {
  const found: { index: number; end: number; root: string; long: boolean }[] = [];
  for (const { root, inside } of FAMILIES)
    for (const { re, long } of inside)
      for (const m of folded.matchAll(re)) {
        const span = text.slice(m.index, m.index + m[0].length);
        if (DOLLAR_OR_COUNT.test(span) || !ADJACENT_UNITS.test(span) || looksLikeCode(span)) continue;
        found.push({ index: m.index, end: m.index + m[0].length, root, long });
      }
  if (found.length < 2) return null;
  // Longest first where two start together, so a plural is one word, not two.
  found.sort((a, b) => a.index - b.index || b.end - a.end);
  const units = (s: string) => s.match(UNITS)?.length ?? 0;
  // A word never holds whitespace (the filter's gap excludes it), so each
  // one sits inside a single token, and the tokens come in the same order.
  let i = 0;
  for (const token of text.matchAll(/\S+/g)) {
    const stop = token.index + token[0].length;
    let words = 0;
    let long = false;
    let covered = 0;
    let end = token.index;
    let root = "";
    for (; i < found.length && found[i].index < stop; i++) {
      if (found[i].index < end) continue;
      root ||= found[i].root;
      words++;
      long ||= found[i].long;
      covered += units(text.slice(found[i].index, found[i].end));
      end = found[i].end;
    }
    if (words >= (long ? 2 : 3) && covered >= units(token[0]) * GLUED_MIN_SHARE)
      return { text, index: token.index, length: token[0].length, root };
  }
  return null;
}

function sampleOf({ text, index, length }: Span): string {
  const lead = Math.max(0, (SAMPLE_LENGTH - length) >> 1);
  const start = Math.max(0, Math.min(index - lead, text.length - SAMPLE_LENGTH));
  return text
    .slice(start, start + SAMPLE_LENGTH)
    .replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g, "")
    .replace(/\s+/g, " ");
}

/** The first built-in slur in `text`, preferring a disguised one, or null.
 * Only the first 4,000 characters are read. Never throws: a failure is a
 * miss, so a broken check cannot take chat down. */
export function findSlur(text: string): SlurHit | null {
  try {
    if (typeof text !== "string" || !text) return null;
    const raw = text.slice(0, SCAN_LIMIT);
    const clean = raw
      .normalize("NFC")
      .replace(INVISIBLE, "")
      .replace(BLANK_LETTERS, " ")
      .replace(LOOKALIKE, (c) => LOOKALIKES[c]);
    const joined = clean.replace(CHAIN, joinChain);
    const views = joined === clean ? [clean] : [clean, joined];
    // foldForFilter keeps one UTF-16 unit per unit, so an index in the folded
    // text is also an index in the view it came from.
    const folded = views.map((view) => foldForFilter(maskAllowed(maskLinks(view))));
    let plainText: string | null = null;
    let plainHit: SlurHit | null = null;
    for (const { root, rules, plain } of FAMILIES) {
      let span: Span | null = null;
      for (let i = 0; i < views.length && !span; i++) span = firstHit(views[i], folded[i], rules);
      if (!span) continue;
      // Plain means the word as a whole word in the lowercased original:
      // nothing folded, stripped, joined or substituted, give or take accents
      // and other combining marks (which also covers strikethrough text) and
      // one separator. Links are not masked here: a plain copy anywhere only
      // ever makes a hit plain.
      plainText ??= maskAllowed(raw.toLowerCase().normalize("NFC"))
        .normalize("NFD")
        .replace(/\p{M}/gu, "");
      const hit = { root, obfuscated: !plain.test(plainText), sample: sampleOf(span) };
      if (hit.obfuscated) return hit;
      plainHit ??= hit;
    }
    // Glued words are a disguise even beside a plain copy of one of them.
    for (let i = 0; i < views.length; i++) {
      const span = gluedHit(views[i], folded[i]);
      if (span) return { root: span.root, obfuscated: true, sample: sampleOf(span) };
    }
    return plainHit;
  } catch (err) {
    console.error("[slurGuard] check failed", err);
    return null;
  }
}
