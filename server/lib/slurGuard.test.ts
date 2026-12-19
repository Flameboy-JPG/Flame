import { describe, expect, test } from "bun:test";
import { findSlur } from "./slurGuard";

// ROT13, like the module, so the test file does not spell the words either.
const R = (s: string) =>
  s.replace(/[a-z]/g, (c) => String.fromCharCode(((c.charCodeAt(0) - 84) % 26) + 97));
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

const FAMILIES: [string, string[]][] = (
  [
    ["n-word", "avttre avttref avttn avttnf avttnm"],
    ["f-slur", "snttbg snttbgf snt sntf"],
    ["k-slur", "xvxr xvxrf"],
    ["ch-slur", "puvax puvaxf"],
    ["sp-slur", "fcvp fcvpf"],
    ["wb-slur", "jrgonpx jrgonpxf"],
    ["t-slur", "genaal genaavrf genaalf"],
    ["c-slur", "pbba pbbaf"],
  ] as const
).map(([root, words]) => [root, R(words).split(" ")]);
const ALL_WORDS = FAMILIES.flatMap(([, words]) => words);
const N = R("avttre");

const swapAll = (w: string, table: Record<string, string>) => [...w].map((c) => table[c] ?? c).join("");
const swapFirst = (w: string, table: Record<string, string>) => {
  const i = [...w].findIndex((c) => c in table);
  return w.slice(0, i) + table[w[i]] + w.slice(i + 1);
};
const splitAt = (w: string, at: number, sep: string) => w.slice(0, at) + sep + w.slice(at);
const SMALL_CAPS: Record<string, string> = {
  a: "ᴀ", b: "ʙ", c: "ᴄ", e: "ᴇ", f: "ꜰ", g: "ɢ", h: "ʜ", i: "ɪ", k: "ᴋ", n: "ɴ", o: "ᴏ", p: "ᴘ",
  r: "ʀ", s: "ꜱ", t: "ᴛ", w: "ᴡ", y: "ʏ", z: "ᴢ",
};

// Each returns the disguised word, or null where the style does not apply:
// spelled-out styles need four letters, by design.
const STYLES: Record<string, (w: string) => string | null> = {
  leet: (w) => swapAll(w, { a: "@", e: "3", i: "1", o: "0", s: "$", t: "7" }),
  fullwidth: (w) => [...w].map((c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0)).join(""),
  cyrillic: (w) => swapAll(w, { a: "\u0430", e: "\u0435", o: "\u043e", c: "\u0441", i: "\u0456", p: "\u0440" }),
  smallCaps: (w) => swapAll(w, SMALL_CAPS),
  zeroWidth: (w) => [...w].join("\u200b"),
  wordJoiner: (w) => `${w[0]}\u2060\ufeff${w.slice(1)}`,
  softHyphen: (w) => `${w.slice(0, 2)}\u00ad${w.slice(2)}`,
  stretched: (w) => w.replace(/[aeiou]/g, (v) => v.repeat(4)),
  underscored: (w) => (w.length >= 4 ? [...w].join("_") : null),
  twoDots: (w) => (w.length >= 4 ? splitAt(splitAt(w, 2, "."), 1, ".") : null),
  leetAndDot: (w) => splitAt(swapFirst(w, { a: "@", i: "1", o: "0" }), 2, "."),
  spaced: (w) => (w.length >= 4 ? [...w].join(" ") : null),
  dotted: (w) => (w.length >= 4 ? [...w].join(" . ") : null),
  hyphenated: (w) => (w.length >= 4 ? [...w].join("-") : null),
  perLine: (w) => (w.length >= 4 ? [...w].join("\n") : null),
  hangulFiller: (w) => (w.length >= 4 ? [...w].join("\u3164") : null),
  spacedLeet: (w) => (w.length >= 4 ? [...swapAll(w, { i: "1", e: "3", a: "@" })].join(" ") : null),
  caseAndLeet: (w) => cap(swapAll(w, { i: "!", a: "@", o: "0", e: "€" })),
};

// Not disguises, so refused and watched but never banned: names carry
// accents, strikethrough "fancy text" is a run of combining marks, and one
// separator is a typo or a domain.
const PLAIN_STYLES: Record<string, (w: string) => string> = {
  accent: (w) => swapFirst(w, { a: "á", e: "é", i: "ï", o: "ö" }),
  combining: (w) => w.replace(/[aeio]/, (v) => `${v}\u0308`),
  zalgo: (w) => [...w].map((c) => `${c}\u0336\u0335\u0337`).join(""),
  midDot: (w) => splitAt(w, 2, "."),
  hyphen: (w) => splitAt(w, 1, "-"),
  comma: (w) => splitAt(w, -1, ","),
  apostrophe: (w) => splitAt(w, 2, "'"),
  accentAndDot: (w) => splitAt(swapFirst(w, { a: "à", e: "è", i: "í", o: "ô" }), 2, "."),
  trailingDigits: (w) => `${w}69`,
  linkHost: (w) => `https://www.${w}.com/x`,
};

describe("every family, plain and disguised", () => {
  for (const [root, words] of FAMILIES)
    test(root, () => {
      for (const word of words) {
        for (const plain of [word, word.toUpperCase(), cap(word), `lol ${word}!`]) {
          const hit = findSlur(plain);
          expect(hit, plain).not.toBeNull();
          expect(hit!.root).toBe(root);
          expect(hit!.obfuscated).toBe(false);
        }
        let styled = 0;
        for (const [style, make] of Object.entries(STYLES)) {
          const disguised = make(word);
          if (disguised === null) continue;
          styled++;
          for (const text of [disguised, `you ${disguised} lmao`]) {
            const hit = findSlur(text);
            expect(hit, `${root} ${style}: ${JSON.stringify(text)}`).not.toBeNull();
            expect(hit!.root).toBe(root);
            expect(hit!.obfuscated).toBe(true);
            expect(hit!.sample.length).toBeLessThanOrEqual(40);
          }
        }
        expect(styled).toBeGreaterThanOrEqual(6);
        for (const [style, make] of Object.entries(PLAIN_STYLES))
          for (const text of [make(word), `you ${make(word)} lmao`])
            expect(findSlur(text), `${root} ${style}: ${JSON.stringify(text)}`).toMatchObject({ root, obfuscated: false });
      }
    });
});

test("the owner's examples", () => {
  const disguised = [
    N.replace("i", "1"),
    [...N].join(" "),
    [...N].map((c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0)).join(""),
    N.replace("i", "\u0456"),
    [...N].join("."),
    `${N[0]}\u200b${N.slice(1)}`,
    `${N}rr`,
    N.replace("i", "iii").replace("gg", "ggg"),
    [...N].join(" . "),
    swapAll(N, SMALL_CAPS),
    N.replace("n", "η"),
    N.replace("n", "\u043f"),
  ];
  for (const text of disguised) expect(findSlur(text), JSON.stringify(text)).toMatchObject({ root: "n-word", obfuscated: true });
  // Case alone is not a disguise, even alternating case: the check ignores it anyway.
  // Nor is an accent: refused and watched, and the second one bans.
  for (const text of [
    N,
    cap(N),
    N.toUpperCase(),
    [...N].map((c, i) => (i % 2 ? c.toUpperCase() : c)).join(""),
    N.replace("i", "ï"),
    `${N[0]}i\u0308${N.slice(2)}`,
  ])
    expect(findSlur(text), text).toMatchObject({ root: "n-word", obfuscated: false });
});

test("a leading a, I or u is its own word in a spelled-out chain", () => {
  expect(findSlur(`ur a ${[...N].join(" ")}`)).toMatchObject({ root: "n-word", obfuscated: true });
  expect(findSlur(`u ${[...R("avttn")].join(" ")}`)).toMatchObject({ root: "n-word", obfuscated: true });
  expect(findSlur(`I ${[...R("sntf")].join(" ")}`)).toMatchObject({ root: "f-slur", obfuscated: true });
  // Only with four letters left: these are notes.
  expect(findSlur("A F A G")).toBeNull();
  expect(findSlur("A-F-A-G")).toBeNull();
});

test("a plain spelling anywhere makes the hit plain, but a disguised family wins", () => {
  expect(findSlur(`${N} ${[...N].join(" ")}`)).toMatchObject({ root: "n-word", obfuscated: false });
  expect(findSlur(`${R("snt")} and ${N.replace("i", "1")}`)).toMatchObject({ root: "n-word", obfuscated: true });
});

test("slurs run together into one blob are disguised, even beside a plain copy", () => {
  const [f, k] = [R("snttbg"), R("xvxr")];
  for (const text of [
    N + f,
    N.repeat(3),
    (N + f + k).toUpperCase(),
    `${N}${f}lol`,
    STYLES.leet(N + f)!,
    // Mixed case and a digit make it look like a pasted id to the word check.
    `${cap(N)}${cap(f)}${cap(N)}1`,
    `${R("avttn")}`.repeat(3),
    `${N}s${f}s`,
    [...(N + f)].join(" "),
    `${N} ${N}${f}`,
    `lol ${(N + f).repeat(20)} lol`,
  ])
    expect(findSlur(text), R(text)).toMatchObject({ root: "n-word", obfuscated: true });
  expect(findSlur(R("snttbgxvxr"))).toMatchObject({ root: "f-slur", obfuscated: true });
  expect(findSlur(R("sntsntsnt"))).toMatchObject({ root: "f-slur", obfuscated: true });
  // One word glued to others is not this rule's, two short ones are innocent
  // words that each hold one, and so is a run mostly of other letters.
  expect(findSlur(`x${N}`)).toBeNull();
  expect(findSlur(R("fhfcvpvbhfenppbba"))).toBeNull();
  expect(findSlur(R("fcvplenppbbaf"))).toBeNull();
  expect(findSlur(`${N}${f}${"x".repeat(13)}`)).toBeNull();
});

test("roots never spell a listed word", () => {
  for (const [root] of FAMILIES) for (const word of ALL_WORDS) expect(root.includes(word)).toBe(false);
  for (const word of ALL_WORDS) {
    const hit = findSlur(STYLES.leet(word)!);
    for (const other of ALL_WORDS) expect(hit!.root.includes(other)).toBe(false);
  }
});

test("self-censored spellings are not hits", () => {
  for (const text of ["n*gga", "n***a", "n****r", "f*g", "f****t", "k*ke", "ch*nk", "sp*c", "the n word", "the n-word", "f slur", "c**n", "tr*nny"])
    expect(findSlur(text), text).toBeNull();
});

describe("allowlist and near misses", () => {
  test("innocent words and phrases are not hits", () => {
    for (const text of [
      "Niger", "Nigeria", "Nigerian", "NIGERIA", "niggle", "niggling", "niggled", "niggardly",
      "snigger", "sniggering", "Snigger", "spic and span", "Spic and Span", "spic & span", "spic 'n' span",
      "Spic-and-Span", "spick and span", "spice", "spicy", "spick", "aspic", "chinking", "Chinook",
      "a chink in the armor", "chinks in the armour", "the one chink in his armor", "a chink of light",
      "raccoon", "racoon", "cocoon", "coonhound", "coonskin", "tycoon", "Maine Coon", "my maine coons",
      "coon hunting", "coon hound", "kikeriki", "Kikuyu", "kikiriki", "Nicaragua", "night", "nigh",
      "igniter", "signer", "signage", "big ger", "dig ger", "nig nog", "nig ger", "bigger", "jigger",
      "trigger", "fagot", "Fagott", "faggio", "fagioli", "fagged out", "the fag end of the day",
      "a fag break", "wet-back boiler", "wet back", "Polish: spić", "Croatian: špic", "Špic je",
      "s n i g g e r", "r a c c o o n", "s p i c e", "c o c o o n", "t y c o o n", "N I G E R I A",
      "F-A-G", "F.A.G.", "f a g", "the notes F A G", "C F A G", "A-F-A-G-E",
      "F-4G", "#fa9", "#f49", "#fa9907", "#fa95", "N1994", "n19945",
      "options: f, a, g, s", "a, b, c, d",
    ])
      expect(findSlur(text), text).toBeNull();
  });

  test("innocent uses spelled plainly are refused, never read as disguised", () => {
    for (const [text, root] of [
      [`a ${R("snttbg")} of sticks for the fire`, "f-slur"],
      [`${R("snttbgf")} and peas for tea`, "f-slur"],
      [`jeg har tre ${R("snt")} i dag`, "f-slur"],
      [`my car's ${R("genaal")} is slipping`, "t-slur"],
      [`Senator Chris ${cap(R("pbbaf"))}`, "c-slur"],
      [`Mr ${cap(R("pbba"))} is our coach`, "c-slur"],
      [`hola ${cap(R("xvxr"))}, ¿qué tal?`, "k-slur"],
      [`the ${R("puvax")} of glasses`, "ch-slur"],
      [`a ${R("jrgonpx")} stove`, "wb-slur"],
      [`FAG bearings`, "f-slur"],
    ] as const)
      expect(findSlur(text), text).toMatchObject({ root, obfuscated: false });
  });
});

// The review's false positives: each of these was read as disguised, which
// bans a new account on the spot.
describe("review repros", () => {
  const K = R("xvx");
  test("an accent alone is plain, and Kiké is a name", () => {
    for (const text of [
      `${cap(K)}é Hernández`,
      `${cap(K)}é Hernández is so clutch for the Dodgers`,
      `${cap(K)}é`,
      `${K.toUpperCase()}É`,
      `${K}é hit a homer`,
      `${K}é hit a homer`,
    ])
      expect(findSlur(text), text).toBeNull();
    for (const [text, root] of [
      [`${cap(K)}e Hernández hit a homer`, "k-slur"],
      [cap(R("xvxr")).replace("i", "í"), "k-slur"],
      [R("xvxr").replace("i", "ī"), "k-slur"],
      [R("avttn").replace("i", "í"), "n-word"],
      [cap(R("fcvp")).replace("i", "í"), "sp-slur"],
      [R("fcvp").replace("i", "ī"), "sp-slur"],
      [R("puvax").replace("i", "í"), "ch-slur"],
      [R("pbba").replace("o", "ô"), "c-slur"],
      [cap(R("pbba")).replace("o", "ô"), "c-slur"],
      [cap(R("pbba")).replace(/o(?=n)/, "ö"), "c-slur"],
      [cap(R("snt")).replace("a", "ä"), "f-slur"],
      [cap(R("snt")).replace("a", "å"), "f-slur"],
    ] as const)
      expect(findSlur(text), text).toMatchObject({ root, obfuscated: false });
  });

  test("a leading $ or 5 is code or a count, and a link is not words", () => {
    const S = R("f");
    for (const text of [
      "var $pic = $('.pic');",
      "$pic = imagecreate(10, 10);",
      "foreach ($pics as $p) {}",
      "echo $pic;",
      "const $pics = document.querySelectorAll('img')",
      "img.src = `${pic}`",
      "`${pic}`",
      'cp "${pic}" out/',
      "echo ${pics[@]}",
      "$pics_dir",
      "$pic_url = $row['pic'];",
      "this.$pic.hide()",
      "$(pic)",
      "my $pic",
      "$PIC",
      "i took 5pics",
      "i took 5pics of the sunset",
      "lol i have like 5pics of my cat",
      "5PICS",
      "55pics",
      `https://youtu.be/5S${S}PIc-sCRQ`,
      `youtu.be/5S${S}PIc-sCRQ`,
      `https://youtu.be/ab-${R("p")}00n_xyz`,
      `https://youtu.be/ab-${R("s")}4gs_xyz`,
      `watch https://www.youtube.com/watch?v=ab-${R("s")}4gs_xyz now`,
      `https://xyz.${R("avt")}.${R("tn")}`,
      `https://${R("sn")}.${R("tt")}/abc`,
    ])
      expect(findSlur(text), text).toBeNull();
    // A disguise past the "$" is still one, and so is the word outside a link.
    expect(findSlur(`$${R("c")}1${R("p")}`)).toMatchObject({ root: "sp-slur", obfuscated: true });
    expect(findSlur(`${R("fc")}1${R("p")} https://youtu.be/x`)).toMatchObject({ root: "sp-slur", obfuscated: true });
  });

  test("notes spelled out are never joined", () => {
    for (const text of [
      "F A G G",
      "f a g g",
      "F/A/G/G",
      "F# A G G",
      "F - A - G - G",
      "what song is F A G G?",
      "the riff is F A G G then D",
      "the intro is f a g g, then c",
      "A F A G G",
      "F F A G",
      "chords: F F A G",
      "F A A G",
      "F-F-A-G",
      "F A G G G",
    ])
      expect(findSlur(text), text).toBeNull();
    for (const word of [R("sntf"), R("snttbg")])
      expect(findSlur([...word.toUpperCase()].join(" "))).toMatchObject({ root: "f-slur", obfuscated: true });
  });

  test("one separator alone is plain", () => {
    for (const [text, root] of [
      [splitAt(R("snt"), 2, "."), "f-slur"],
      [splitAt(R("snt"), 1, "-"), "f-slur"],
      [splitAt(R("pbba"), 2, "."), "c-slur"],
      [splitAt(R("pbba"), 2, "'"), "c-slur"],
      [splitAt(R("avttn"), 3, "."), "n-word"],
      [splitAt(R("avttn"), 4, "-"), "n-word"],
      [`${splitAt(R("puvax"), 4, ",")} bye`, "ch-slur"],
      [splitAt(R("puvax"), 4, "."), "ch-slur"],
      [splitAt(R("xvxr"), 2, "-"), "k-slur"],
      [splitAt(R("fcvp"), 3, "-"), "sp-slur"],
      [`can't ${splitAt(R("snt"), 2, "'")}`, "f-slur"],
    ] as const)
      expect(findSlur(text), text).toMatchObject({ root, obfuscated: false });
    // Two separators, or a separator with a substitute, is a disguise.
    for (const text of [splitAt(splitAt(R("pbba"), 3, "."), 1, "."), splitAt(R("avttn").replace("i", "1"), 3, ".")])
      expect(findSlur(text), text).toMatchObject({ obfuscated: true });
  });
});

describe("second review", () => {
  test("a link's host is read, its path and query are not", () => {
    for (const [text, root] of [
      [`https://${N}.com`, "n-word"],
      [`http://${N}`, "n-word"],
      [`https://${N}?x=1`, "n-word"],
      [`https://${N}.com#top`, "n-word"],
      [`${N}.com/x`, "n-word"],
      [`https://www.${R("snttbg")}.com/abc`, "f-slur"],
      [`see https://${R("xvxr")}.example/page now`, "k-slur"],
    ] as const)
      expect(findSlur(text), text).toMatchObject({ root, obfuscated: false });
    for (const text of [`https://${N.replace("i", "1")}.com/x`, `https://${[...N].join(".")}.com/`, `${N.replace("i", "1")}.com`])
      expect(findSlur(text), text).toMatchObject({ root: "n-word", obfuscated: true });
    // Each label is a word: a domain split across a dot spells nothing.
    for (const text of [
      `https://example.com/${N}`,
      `https://example.com/watch?v=${N}`,
      `https://example.com/#${N}`,
      `${R("sn")}.gg`,
      `see ${R("sn")}.gg now`,
      `${R("sn")}.gg/abc`,
      `https://${R("sn")}.gg`,
    ])
      expect(findSlur(text), text).toBeNull();
  });

  test("digits after a word still end it, and are not a disguise", () => {
    for (const [text, root] of [
      [`${N}123`, "n-word"],
      [`you ${N}69 lol`, "n-word"],
      [`${R("snt")}1`, "f-slur"],
      [`${cap(R("pbba"))}2024`, "c-slur"],
      [`${R("xvxr")}23`, "k-slur"],
    ] as const)
      expect(findSlur(text), text).toMatchObject({ root, obfuscated: false });
    for (const text of [
      // Digits then a letter are some other token.
      `${N}2go`,
      `${R("fcvp")}3f`,
      // A digit inside the word as well is a code, as before.
      "F4G1",
      "c00n1234",
      `${N.replace("i", "1")}69`,
      // Digit-heavy is an id.
      `${R("snt")}1234`,
      // Notes with a count or an octave.
      "F A G 1",
      "F A G 2",
      "F A G 5",
      "play F A G 2 times then C",
      "F A G G 4",
      // Ordinary words with numbers.
      "bigger2", "trigger1", "spice3", "raccoon2", "coonhound2", "Nigeria2024", "snigger69", "tycoon1",
      "cocoon7", "Chinook47", "spick2", "Niger1", "niggle2", "kikeriki3", "Tranquil1", "fagioli2",
    ])
      expect(findSlur(text), text).toBeNull();
  });
});

// Random base64 tokens the sweep read as a disguised slur, before tokens like
// them were skipped.
const RANDOM_TOKENS = [
  "fAG9+FMTSTHsGa72oMHO0HhHZlGDi6h0FAUaNtGx",
  "FAAG/7OMw8ECZ3A6P4oSWWF0H8bL8cu54V8SQ9+V",
  "+dMbFsotCPj/fa9G+AKQf0mysLGqCRhDndXFP0XV",
  "Kik3+kIg30hlH/0GeMqvn/6mBeyXJbDUNNPKpneF",
  "G+UVLh5oC8HD/FaaG4/inE7gTS0qVMe7SyWhRgL/",
  "c0oN+cYM5x1f+1fSoBGHoy8BP2x+Lat5ydA8dqnw",
  "cWIp+CtxQDqG0T4njKm09GVVYH8bgHX+sP1c+NV9",
  "K1k3+XO1mb4Xye55c8WC72jW2IGVgES9ABiX1drD",
  "Fa4G/m373lHDmdGbzFaxxMxpeRhqVoh2QQSAiO1L",
  "r48Nx+9+nCIPZWN1Dhs7DfCPzherwlaxPqp+Co0n",
];

test("a hit inside a pasted id or token is not read", () => {
  for (const token of RANDOM_TOKENS)
    for (const text of [token, `my invite is ${token} ok`, `${token}\n${token}`, `key: "${token}",`, `(${token})`, `\`${token}\``])
      expect(findSlur(text), text).toBeNull();
  const leet = N.replace("i", "1");
  for (const text of [
    // The hit is the whole token.
    leet,
    `ur a ${leet} lol`,
    // Under 16, one case only, a character outside the set in the hit, or a
    // letter against the run.
    `${leet}-xYz9`,
    `${leet}-${leet}-${leet}`,
    `${leet}_abcdefghijklmnop`,
    `${leet}_abcdefghijklmnop`.toUpperCase(),
    `${leet}/ABCdefghijklmnop1é`,
    `${R("s")}@${R("t")}/ABCdefghijklmnop1`,
  ])
    expect(findSlur(text), text).toMatchObject({ obfuscated: true });
});

// Ordinary chat. Every line must come back null.
const CLEAN = [
  // Gaming
  "gg ez, that last round was insane", "anyone want to queue ranked after school?",
  "bro that clutch was actually goated", "my ping is 300 rn, servers are cooked",
  "who's down for minecraft bedwars", "i just pulled a 5 star in genshin lets gooo",
  "Fortnite chapter 5 map is mid ngl", "nice gg wp everyone", "w a s d to move, space to jump",
  "g g e z", "use the Chinook to drop troops in battlefield",
  "Raccoon City in Resident Evil 2 is so creepy", "the F-4G Wild Weasel in War Thunder is busted",
  "my lobby code is N1994, join up", "speedrunning Celeste any% tonight",
  "valorant sens is 0.35 at 800 dpi", "roblox doors floor 2 is hard", "who has the Spicy Chicken skin",
  "l33t h4x0r m0d3 activated", "n00b team again smh", "pwn3d you lol", "c00l c00l c00l",
  "1v1 me in the snow map", "the boss in Elden Ring took me 40 tries", "my Rattata is level 99",
  "pressing F to pay respects", "it was f a s t", "s t o p camping", "i'm afk for 5 min brb",
  "Tycoon games on roblox are addictive", "$$$ money glitch $$$", "+++ great trade +++",
  // School
  "did anyone finish the algebra homework", "we're learning about the Niger river in geography",
  "my essay is on Nigerian independence in 1960", "Niger and Nigeria are two different countries btw",
  "the capital of Niger is Niamey", "Nicaragua is in Central America",
  "the igniter in the chem lab didn't work", "photosynthesis test tomorrow, pray for me",
  "my teacher said the signage project is due friday", "every signer of the declaration was a man",
  "sig figs are ruining my life", "denigrate means to criticize unfairly",
  "the vocab word was niggardly and the whole class laughed",
  "the snigger from the back row got him detention", "Kikuyu is a language spoken in Kenya",
  "the Spice Islands are in Indonesia", "auspicious and conspicuous are on the spelling test",
  "aspic is a savory jelly, gross", "a raccoon got into the cafeteria lol",
  "the caterpillar made a cocoon in our science tank", "the Chinook winds warm up Calgary in winter",
  "chinking is the stuff between the logs of a log cabin",
  "Federico Faggin designed the first microprocessor", "learning about tycoons of the gilded age",
  "in french a fagot is a bundle of sticks", "Rangoon is the old name for Yangon",
  "the professor's name is Dr. Spicer", "night shift at the library", "the deadline is nigh",
  // Music
  "Spice Girls are iconic", "Nicki Minaj dropped a new verse", "Lil Nas X is so talented",
  "NIGO made an album with Pharrell", "who listens to Chinx?", "DJ Coone played hardstyle at the festival",
  "Tyler the Creator's new album slaps", "the melody goes F-A-G then C",
  "play the notes A F A G on the piano", "the chord progression is C F A G", "A-F-A-G-E is the riff",
  "I play the fagot in the school orchestra, it's Polish for bassoon", "German calls the bassoon a Fagott",
  "Doja Cat on repeat", "this song is a banger fr", "Frank Ocean when", "the beat drop at 1:20 is crazy",
  "Megan Thee Stallion went off", "add it to the playlist", "Kanye's old stuff > new stuff",
  // Slang
  "no cap that's bussin", "bro has negative rizz", "that's lowkey sus", "fr fr ong",
  "it's giving main character", "deadass the funniest thing ever", "she ate and left no crumbs",
  "delulu is the solulu", "skibidi toilet is brainrot", "ngl that's kinda fire", "nah bro is tweaking",
  "touch grass", "W take", "L take honestly", "ratio + you fell off",
  "yessssssssssssssssssssssssssssssssssssssssssss", "noooooooooooooooo", "lmaooooo 💀💀💀",
  "😭😭😭 i can't", "idk tbh", "u r so funny", "c u l8r", "gr8 m8", "h8 mondays", "i'm b4ck",
  "spicy take but pineapple on pizza is good", "nigh impossible", "the niggling pain in my knee",
  "stop niggling about it", "totally fagged out after practice",
  // Names
  "Nigel is coming over", "Nigella Lawson's cooking show", "Kiki and Coco are my cats",
  "my maine coon knocked over my water", "coon hunting with my uncle this weekend",
  "the coonhound won best in show", "my friend Chinedu is from Lagos", "Kikelomo is a Yoruba name",
  "Chinonso said hi", "Mr. Tran teaches math", "Trần Nhi is my lab partner", "Spicoli from Fast Times",
  "the Coonan family moved in next door", "Fagan is my last name", "her name is Ngozi",
  "Niamh is an Irish name", "Nikita and Nika",
  // Places
  "we drove past Nigg Bay in Scotland", "Chino Hills is in California",
  "Coonamble is a town in Australia", "Kikinda is in Serbia", "Fagernes is in Norway",
  "visiting China next summer", "Niagara Falls trip", "Cochin is in India", "Spiez is a Swiss town",
  "Wetaskiwin, Alberta",
  // Other languages
  "mi gato es negro", "eso está chingón", "los niños están jugando", "kikiriki dice el gallo",
  "der Hahn macht kikeriki", "c'est un nigaud", "pasta e fagioli è buona", "il faggio è un albero",
  "chcę się spić w sobotę", "kasnim, u gradu je špic", "špička je ostrá", "de kikker springt in de sloot",
  "jeg kika ut vinduet", "привет как дела", "καλημέρα τι κάνεις", "η Ελλάδα είναι όμορφη",
  "ありがとう", "你好吗", "kain na tayo", "kya haal hai", "مرحبا كيف حالك", "nasılsın",
  "minha nega é linda", "el tranvía de Barcelona", "la fagocitosis es un proceso celular",
  "Ich gehe nach Hause",
  // Spelled out, symbols, colours
  "N I G E R I A", "a b c d e f g", "1 2 3 4 5 6", "L O L", "c h i n o s", "options: f, a, g, s",
  "big ger", "bigger and better", "the trigger is sensitive", "a jigger of rum", "snickers bar",
  "go Tigers", "Spic and Span is a cleaning brand", "my room is spick and span",
  "the only chink in his armour", "the wet-back boiler is broken", "my back is wet from the rain",
  "the fag end of the season", "colors: #fa9 and #f49 look nice", "use #fa9907 for the banner",
  "#fa95 with transparency", "Kikuyu grass", "Fagin in Oliver Twist", "transmission fluid",
  "trans rights are human rights", "nigiri is my favorite sushi", "tranquil vibes",
  "Chinese food tonight", "a chinchilla", "U.S.A. U.S.A.", "e.g. i.e. a.k.a.", "c/o the main office",
  "x d", "wtf is this", "f-a-s-t", "n-o-p-e", "i n s a n e", "u n i t e d", "a s l",
];

test(`${CLEAN.length} ordinary chat lines are not hits`, () => {
  expect(CLEAN.length).toBeGreaterThanOrEqual(150);
  const hits = CLEAN.map((line) => [line, findSlur(line)] as const).filter(([, hit]) => hit);
  expect(hits).toEqual([]);
});

test("the sample is at most 40 characters around the hit", () => {
  const filler = "the quick brown fox jumps over the lazy dog ".repeat(5);
  const leet = N.replace("i", "1");
  for (const text of [
    `${filler}${leet} ${filler}`,
    `${leet} ${filler}`,
    `${filler}${leet}`,
    `${N[0]}${"i".repeat(200)}${N.slice(2)}`,
    `${"😀".repeat(30)}${leet}${"😀".repeat(30)}`,
    `${"line\n".repeat(20)}${[...N].join("\n")}${"\nline".repeat(20)}`,
  ]) {
    const hit = findSlur(text)!;
    expect(hit.root).toBe("n-word");
    expect(hit.sample.length).toBeLessThanOrEqual(40);
    expect(hit.sample).not.toMatch(/^[\udc00-\udfff]|[\ud800-\udbff]$/);
  }
  expect(findSlur(`${filler}${leet} ${filler}`)!.sample).toContain(leet);
});

test("never throws, and reads only the first 4,000 characters", () => {
  for (const bad of [undefined, null, 42, {}, [], "", "\ud800", "\udc00x", "\u0000", "\u200b".repeat(50)])
    expect(findSlur(bad as unknown as string)).toBeNull();
  expect(findSlur(`${"x ".repeat(2100)}${N}`)).toBeNull();
  expect(findSlur(`${N} ${"x".repeat(5000)}`)).toMatchObject({ root: "n-word" });
});

test("adversarial input stays fast", () => {
  const inputs = [
    "1|1|".repeat(500), "$".repeat(2000), "+".repeat(2000), "@".repeat(2000), "$s".repeat(1000),
    "+t".repeat(1000), "n".repeat(2000), "ni".repeat(1000), "n!".repeat(1000), "n1gg".repeat(500),
    "f@".repeat(1000), "-._*".repeat(500), "a ".repeat(1000), "$ ".repeat(1000), "+ ".repeat(1000),
    "a . ".repeat(500), "a-b ".repeat(500), "n i g g e ".repeat(200), "s p i c e ".repeat(200),
    "\u200b".repeat(2000), "ｎ".repeat(2000), "x\u0336".repeat(1000), "fa9 ".repeat(500),
    "c0".repeat(1000), "$p".repeat(1000), `${"$".repeat(1990)}pic`, `${"+".repeat(1990)}ranny`,
    "spic and ".repeat(222), "chink in ".repeat(222), "n .-_ i ".repeat(250), "ᴀ ɴ ".repeat(500),
    "1|1|".repeat(1000), "$".repeat(4000), "+ ".repeat(2000), "x".repeat(100_000),
    "f-a-g-".repeat(700), "n--i--g--".repeat(450), "wet--".repeat(800), "a-".repeat(2000), "a.b-".repeat(1000),
    `${"a".repeat(3990)}.com/x`, "https://".repeat(500), "${".repeat(2000), "5$".repeat(2000),
    `${R("snt")}${"1".repeat(3990)}`, `${R("snt")}1 `.repeat(800), "c00n1".repeat(800), `${N}9`.repeat(570),
    `https://${"a.".repeat(1990)}`, "https://a/".repeat(400), "a.com ".repeat(600), `${"a.".repeat(1990)}com`,
    "-.gg".repeat(1000), "x.co?".repeat(800), `${R("snt")}1/A`.repeat(700), `${`${R("snt")}1/A`.repeat(700)}.`,
    `${R("s")}@G1/Ab`.repeat(600),
  ];
  findSlur("warm up");
  for (const input of inputs) {
    const start = performance.now();
    findSlur(input);
    expect(performance.now() - start, JSON.stringify(input.slice(0, 12))).toBeLessThan(20);
  }
});
