import { expect, test } from "bun:test";
import {
  compileFilterWords,
  evaluateFilter,
  findBlockedWordIn,
  foldForFilter,
  normalizeFilterAction,
  normalizeFilterMatch,
  normalizeFilterWord,
} from "./wordFilter";

test("normalises words", () => {
  expect(normalizeFilterWord("  Bad   Word ")).toBe("bad word");
  expect(normalizeFilterWord("")).toEqual({ error: "Word is required" });
  expect("error" in (normalizeFilterWord("x".repeat(65)) as object)).toBe(true);
});

test("normalises actions and match modes", () => {
  expect(normalizeFilterAction(undefined)).toBeNull();
  expect(normalizeFilterAction("default")).toBeNull();
  expect(normalizeFilterAction("censor")).toBe("censor");
  expect("error" in (normalizeFilterAction("nuke") as object)).toBe(true);
  expect(normalizeFilterMatch(undefined)).toBe("auto");
  expect(normalizeFilterMatch("anywhere")).toBe("anywhere");
  expect("error" in (normalizeFilterMatch("regex") as object)).toBe(true);
});

test("plain words match on word boundaries, case-insensitively", () => {
  const entries = compileFilterWords(["ass", "bad word"]);
  expect(findBlockedWordIn("what a class act", entries)).toBeNull();
  expect(findBlockedWordIn("you ASS", entries)).toBe("ass");
  expect(findBlockedWordIn("that's a Bad   Word right there", entries)).toBe("bad word");
  expect(findBlockedWordIn("badword", entries)).toBeNull();
});

test("symbol entries match anywhere", () => {
  const entries = compileFilterWords(["(╯°□°)╯", "$$$"]);
  expect(findBlockedWordIn("flip(╯°□°)╯table", entries)).toBe("(╯°□°)╯");
  expect(findBlockedWordIn("pay me $$$now", entries)).toBe("$$$");
});

test("unicode words are bounded by unicode letters", () => {
  const entries = compileFilterWords(["élan"]);
  expect(findBlockedWordIn("Élan!", entries)).toBe("élan");
  expect(findBlockedWordIn("mélange", entries)).toBeNull();
});

test("a rule can force whole-word or anywhere matching", () => {
  const anywhere = compileFilterWords([{ word: "ass", action: null, match: "anywhere" }]);
  expect(findBlockedWordIn("class", anywhere)).toBe("ass");
  const word = compileFilterWords([{ word: "$$$", action: null, match: "word" }]);
  expect(findBlockedWordIn("pay me $$$now", word)).toBeNull();
  expect(findBlockedWordIn("pay me $$$ now", word)).toBe("$$$");
});

test("matching does not leak state between messages", () => {
  const entries = compileFilterWords(["ass"]);
  expect(findBlockedWordIn("ass", entries)).toBe("ass");
  expect(findBlockedWordIn("ass", entries)).toBe("ass");
  expect(evaluateFilter("ass ass", entries, "censor")?.text).toBe("*** ***");
  expect(evaluateFilter("ass", entries, "censor")?.text).toBe("***");
});

test("the strongest action among the hits wins", () => {
  const entries = compileFilterWords([
    { word: "heck", action: "flag", match: "auto" },
    { word: "darn", action: "censor", match: "auto" },
    { word: "frick", action: "block", match: "auto" },
  ]);
  expect(evaluateFilter("nothing here", entries, "block")).toBeNull();
  expect(evaluateFilter("oh heck", entries, "block")).toEqual({
    action: "flag",
    words: ["heck"],
    text: "oh heck",
  });
  expect(evaluateFilter("oh Darn, heck", entries, "block")).toEqual({
    action: "censor",
    words: ["darn", "heck"],
    text: "oh ****, heck",
  });
  const blocked = evaluateFilter("darn frick", entries, "flag");
  expect(blocked?.action).toBe("block");
  expect(blocked?.words).toEqual(["frick", "darn"]);
  expect(blocked?.text).toBe("darn frick");
});

test("a rule without its own action takes the site default", () => {
  const entries = compileFilterWords([{ word: "meh", action: null, match: "auto" }]);
  expect(evaluateFilter("meh!", entries, "censor")?.text).toBe("***!");
  expect(evaluateFilter("meh!", entries, "flag")?.action).toBe("flag");
});

test("digits and symbols standing in for letters still match", () => {
  const entries = compileFilterWords(["badword"]);
  for (const text of ["b4dw0rd", "8@dword", "BADW0RD", "b4dw0rd!"])
    expect(findBlockedWordIn(text, entries)).toBe("badword");
  expect(findBlockedWordIn("ass", compileFilterWords(["ass"]))).toBe("ass");
  expect(findBlockedWordIn("a$$", compileFilterWords(["ass"]))).toBe("ass");
  expect(findBlockedWordIn("4ss", compileFilterWords(["ass"]))).toBe("ass");
});

test("accents, lookalike alphabets and fancy fonts fold to plain letters", () => {
  const entries = compileFilterWords(["badword"]);
  for (const text of [
    "bądwórd", // precomposed accents
    "bádword", // combining accent
    "bаdwоrd", // Cyrillic а and о
    "ＢＡＤＷＯＲＤ", // fullwidth
    "𝐛𝐚𝐝𝐰𝐨𝐫𝐝", // math bold, outside the BMP
  ])
    expect(findBlockedWordIn(text, entries)).toBe("badword");
});

test("junk between letters and repeated letters still match", () => {
  const entries = compileFilterWords(["badword"]);
  for (const text of ["b.a.d.w.o.r.d", "b_a_d_w_o_r_d", "b*a*d-w*o*r*d", "b​adword", "baaadwooord"])
    expect(findBlockedWordIn(text, entries)).toBe("badword");
  // Spaces are not junk: "bad word" is two words.
  expect(findBlockedWordIn("b a d w o r d", entries)).toBeNull();
});

test("substitutes don't break the word boundary or loosen double letters", () => {
  const ass = compileFilterWords(["ass"]);
  for (const text of ["class", "glass", "as", "a ss", "passage"])
    expect(findBlockedWordIn(text, ass)).toBeNull();
  expect(findBlockedWordIn("a5s5", ass)).toBe("ass");
  expect(findBlockedWordIn("a.s.s", ass)).toBe("ass");
  expect(findBlockedWordIn("badwords", compileFilterWords(["badword"]))).toBeNull();
});

test("censoring stars out exactly the original characters", () => {
  const entries = compileFilterWords([{ word: "badword", action: "censor", match: "auto" }]);
  expect(evaluateFilter("oh b4dw0rd!", entries, "block")?.text).toBe("oh *******!");
  expect(evaluateFilter("x b.a.d.w.o.r.d y", entries, "block")?.text).toBe("x ************* y");
  // Two UTF-16 units per math-bold letter: fourteen stars, no broken halves.
  expect(evaluateFilter("𝐛𝐚𝐝𝐰𝐨𝐫𝐝", entries, "block")?.text).toBe("*".repeat(14));
});

test("a rule that folds to nothing matches nothing", () => {
  expect(findBlockedWordIn("anything at all", compileFilterWords(["́"]))).toBeNull();
});

test("adversarial messages don't make matching slow", () => {
  const entries = compileFilterWords(["ass", "sass", "illegal", "bad word"]);
  const started = performance.now();
  for (const text of ["$".repeat(4000) + "x", "1|".repeat(2000) + "x", "a.".repeat(2000), "s".repeat(4000) + "!"])
    evaluateFilter(text, entries, "block");
  expect(performance.now() - started).toBeLessThan(500);
});

// The fast path answers "no rule can match" from one combined pattern. These
// hold it to the per-rule scan it stands in front of.
const scanEveryRule = (text: string, entries: ReturnType<typeof compileFilterWords>) =>
  entries.some((e) => foldForFilter(text).search(e.re) !== -1);

test("a clean message is cleared without running any rule's own pattern", () => {
  const entries = compileFilterWords(["ass", "bad word", "$$$", { word: "x", action: "censor", match: "anywhere" }]);
  const poisoned = entries.map((e) => ({
    ...e,
    re: { [Symbol.search]: () => { throw new Error(`scanned ${e.word}`); } } as unknown as RegExp,
  }));
  // Same array, so the fast path built for it still applies.
  entries.splice(0, entries.length, ...poisoned);
  expect(evaluateFilter("what a class act, honestly", entries, "block")).toBeNull();
  expect(findBlockedWordIn("nothing to see here", entries)).toBeNull();
  expect(() => evaluateFilter("you ASS", entries, "block")).toThrow("scanned ass");
});

test("a list the fast path has not seen is still scanned rule by rule", () => {
  const entries = compileFilterWords(["ass"]);
  expect(findBlockedWordIn("you a.s.s", [...entries])).toBe("ass");
  expect(findBlockedWordIn("class", [...entries])).toBeNull();
});

test("the fast path never hides a hit", () => {
  let seed = 20261010;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const pick = <T,>(list: readonly T[]) => list[Math.floor(rnd() * list.length)];
  const LETTERS = [..."abegilostzxkmn"];
  // Symbols that count as gaps, symbols that stand in for letters, digits,
  // other scripts, an accent, an emoji, a space.
  const ODD = [".", "-", "_", "*", "(", "╯", "°", "$", "+", "@", "!", "|", "4", "1", "0", "ж", "猫", "σ", "ς", "é", "😀", " "];
  const ruleWord = () => {
    const length = 1 + Math.floor(rnd() * 7);
    let word = "";
    for (let i = 0; i < length; i++) {
      const ch = rnd() < 0.75 ? pick(LETTERS) : pick(ODD);
      word += rnd() < 0.2 ? ch.repeat(2 + Math.floor(rnd() * 2)) : ch;
    }
    return word.trim() || "x";
  };
  const SWAPS: Record<string, string[]> = {
    a: ["@", "4", "A", "а", "ａ", "á"], b: ["8", "B"], e: ["3", "€", "E", "é"], g: ["9"], i: ["1", "!", "|", "I", "і"],
    l: ["1", "|", "L"], o: ["0", "O", "о", "ο"], s: ["5", "$", "S", "ѕ"], t: ["7", "+", "T"], z: ["2", "Z"],
  };
  const JUNK = [".", "_", "*", "-", "​", "😀", "~", "'"];
  // A message built around a rule, bent the ways people bend a word: swaps,
  // junk between letters, doubled letters, and whatever lands next to it.
  const disguise = (word: string) => {
    let out = "";
    for (const ch of word) {
      const swapped = rnd() < 0.3 && SWAPS[ch] ? pick(SWAPS[ch]) : ch;
      out += rnd() < 0.2 ? swapped.repeat(2) : swapped;
      if (rnd() < 0.3) out += pick(JUNK).repeat(1 + Math.floor(rnd() * 3));
    }
    const edge = () => pick(["", " ", "a", "!", ".", "1", "é", "​", "x "]);
    return `${edge()}${out}${edge()}`;
  };
  const noise = () => Array.from({ length: 5 + Math.floor(rnd() * 30) }, () => (rnd() < 0.7 ? pick(LETTERS) : pick(ODD))).join("");

  let hits = 0;
  let total = 0;
  for (let round = 0; round < 60; round++) {
    const words = [...new Set(Array.from({ length: 1 + Math.floor(rnd() * 12) }, ruleWord))];
    const entries = compileFilterWords(
      words.map((word) => ({ word, action: null, match: pick(["auto", "auto", "word", "anywhere"] as const) })),
    );
    for (let i = 0; i < 80; i++) {
      const text = rnd() < 0.7 ? `${noise()} ${disguise(pick(words))} ${noise()}`.slice(0, 120) : noise();
      const expected = scanEveryRule(text, entries);
      total++;
      if (expected) hits++;
      if ((evaluateFilter(text, entries, "block") !== null) !== expected)
        throw new Error(`fast path disagrees on ${JSON.stringify(text)} with rules ${JSON.stringify(words)}`);
    }
  }
  // The comparison means nothing unless both outcomes are well represented.
  expect(hits).toBeGreaterThan(total * 0.15);
  expect(total - hits).toBeGreaterThan(total * 0.15);
});

test("a long run of symbols in a rule does not make matching slow", () => {
  const started = performance.now();
  const dashes = compileFilterWords(["-".repeat(40)]);
  expect(findBlockedWordIn("-".repeat(39), dashes)).toBeNull();
  expect(findBlockedWordIn(`x${"-".repeat(45)}x`, dashes)).toBe("-".repeat(40));
  // Different symbols in the rule: the fast path reads them as one run.
  const faces = compileFilterWords(["😀😃😄😁😆😅😂🙂🙃😉😊😇🥰😍🤩😘😗😚😙😋"]);
  expect(findBlockedWordIn("😀😃😄😁😆😅😂🙂🙃😉😊😇🥰😍🤩😘😗😚😙", faces)).toBeNull();
  expect(findBlockedWordIn("***********************************", faces)).toBeNull();
  expect(performance.now() - started).toBeLessThan(1000);
});
