// Text helpers for direct-message screening. Pure and synchronous: they run on
// every DM send. slurGuard.ts keeps its own tables private and tuned for slurs
// (it deliberately leaves some lookalikes alone), so the folding here is
// separate rather than shared; changing one must not change the other.

export type ContactKind =
  | "snapchat"
  | "instagram"
  | "discord"
  | "telegram"
  | "whatsapp"
  | "kik"
  | "phone"
  | "email"
  | "other_app";

// Pasted walls of text are not DMs; capping bounds every regex pass below.
const SCAN_LIMIT = 4000;
const MATCH_LIMIT = 80;

// Cyrillic and Greek letters that draw like a Latin one. Real Russian or Greek
// text stays unreadable as English after this, so it is not read as a word.
const HOMOGLYPHS: Record<string, string> = {
  а: "a", в: "b", е: "e", к: "k", м: "m", н: "h", о: "o", р: "p", с: "c", т: "t", у: "y", х: "x",
  і: "i", ї: "i", ј: "j", ѕ: "s", һ: "h", ԁ: "d", ԛ: "q", ԝ: "w", ӏ: "l", ѵ: "v", ь: "b",
  α: "a", β: "b", γ: "y", ε: "e", η: "n", ι: "i", κ: "k", ν: "v", ο: "o", ρ: "p", τ: "t", υ: "u",
  χ: "x", ω: "w", ς: "s",
  // Small capitals from "fancy text" generators survive NFKC.
  ᴀ: "a", ʙ: "b", ᴄ: "c", ᴅ: "d", ᴇ: "e", ꜰ: "f", ɢ: "g", ʜ: "h", ɪ: "i", ᴊ: "j", ᴋ: "k", ʟ: "l",
  ᴍ: "m", ɴ: "n", ᴏ: "o", ᴘ: "p", ʀ: "r", ꜱ: "s", ᴛ: "t", ᴜ: "u", ᴠ: "v", ᴡ: "w", ʏ: "y", ᴢ: "z",
};
const HOMOGLYPH = new RegExp(`[${Object.keys(HOMOGLYPHS).join("")}]`, "gu");

// Format characters (zero-width, soft hyphen, BOM, bidi) and combining marks.
const INVISIBLE = /[\p{Cf}\p{M}]/gu;
// Hangul fillers draw nothing and stand in for spaces.
const BLANK_LETTERS = /[ᅟᅠㅤﾠ]/g;

const LEET: Record<string, string> = { 0: "o", 1: "i", 3: "e", 4: "a", 5: "s", 7: "t" };

// Single characters spelled out one at a time ("s e x", "s.n.a.p", "s - n - a - p").
// At least 3 characters; the separator is 1-3 of space . - _ * so it is linear.
const CHAIN = /(?<![a-z0-9@$])[a-z0-9@$](?:[ .\-_*]{1,3}[a-z0-9@$]){2,}(?![a-z0-9@$])/g;

function joinChain(chain: string): string {
  const chars = chain.replace(/[ .\-_*]/g, "");
  const letters = (chars.match(/[a-z@$]/g) ?? []).length;
  const digits = chars.length - letters;
  // "room 2 0 4", "1 2 3 4": counting and numbers are not spelled-out words.
  if (letters < 2 || digits > letters) return chain;
  // A leading a/i/u is the pronoun or article ("i s n a p"), not part of the word.
  if (/^[aiu]$/.test(chain[0] ?? "") && chars.length >= 5) return `${chain[0]} ${chars.slice(1)}`;
  return chars;
}

// Digits and symbols stand in for letters only inside a token that already has
// a letter, so "15", "204" and "2024" are left alone. "@" and "$" count only
// between other characters of the token: "@name" stays a handle.
function leetToken(token: string): string {
  if (!/[a-z]/.test(token)) return token;
  let out = "";
  for (let i = 0; i < token.length; i++) {
    const c = token[i] ?? "";
    const inner = i > 0 && i < token.length - 1;
    if (c === "@") out += inner ? "a" : c;
    else if (c === "$") out += inner || /[a-z]/.test(token.slice(i + 1)) ? "s" : c;
    else out += LEET[c] ?? c;
  }
  return out;
}

export function normalizeForScreening(text: string): string {
  let t = text.slice(0, SCAN_LIMIT).normalize("NFKC");
  t = t.replace(BLANK_LETTERS, " ").replace(INVISIBLE, "");
  t = t.toLowerCase().replace(HOMOGLYPH, (c) => HOMOGLYPHS[c] ?? c);
  t = t.replace(CHAIN, joinChain);
  t = t.replace(/[a-z0-9@$]+/g, leetToken);
  return t.replace(/([a-z])\1{2,}/g, "$1$1");
}

// Letters may be doubled by the repeat collapse ("snaap"), so long names
// tolerate one extra of each letter.
const rep = (word: string) => [...word].map((c) => `${c}{1,2}`).join("");

// Spellings of each service. Short ones ("ig", "sc", "dc") are only trusted
// inside a pattern that also shows intent to share a handle.
const ALIASES: Record<Exclude<ContactKind, "phone" | "email">, string> = {
  snapchat: `${rep("snapchat")}|${rep("snap")}|sc|s ?c`,
  instagram: `${rep("instagram")}|${rep("insta")}|ig`,
  discord: `${rep("discord")}|disc|dc`,
  telegram: `${rep("telegram")}|${rep("tele")}|tg`,
  whatsapp: `whats ?app|${rep("whatsapp")}|watsapp|wapp|wa`,
  kik: "kik",
  other_app: `${rep("wickr")}|${rep("wechat")}|viber|skype|kakao(?:talk)?|threema|imo`,
};

// "my discord nitro", "snap streak": the service as a product, not a handle.
const PRODUCT = "(?!\\s+(?:nitro|server|servers|bot|score|streak|streaks|story|stories|filter|filters|lens|lenses|map|group|channel|channels|mod|mods|update|notifications?))";

// Words that follow "my snap is" / "ig:" when no handle is being given.
const NOT_A_HANDLE = new Set(
  (
    "so too very really pretty private public dead down broken hacked banned locked new old bad good great cool fine ok okay " +
    "working not a an the my your i it just still being full empty open closed offline online lit trash awesome amazing " +
    "blowing gone deleted disabled glitching lagging crashing slow fast about literally always never also actually basically " +
    "nitro server bot score streak story filter lens map group channel call me you u ur is are was has had like what why how " +
    "who when where then than that this there here yes no yeah yep nope idk lol lmao omg fr ong bro dude"
  ).split(" "),
);

type Rule = { re: RegExp; handleGroup?: number };

function rulesFor(alias: string): Rule[] {
  const P = `(?<![a-z0-9])(?:${alias})(?![a-z0-9])`;
  const VERB = "(?:add|follow|dm|pm|msg|message|text|hmu|hit|contact|reach|talk|chat|move|switch|continue|call|facetime)";
  const ASK = "(?:whats?|what'?s|wats?|what is|drop|send|gimme|give me|share|tell me|let me (?:get|have)|lemme (?:get|have))";
  return [
    // "add me on snap", "dm me on ig", "move to kik", "switch to discord"
    { re: new RegExp(`(?<![a-z])${VERB}\\b[^.!?\\n]{0,12}?\\b(?:on|to|via|thru|through)\\s+${P}${PRODUCT}`, "g") },
    // "find me on snap", "me on ig"
    { re: new RegExp(`(?<![a-z])me\\s+(?:on|via|thru|through)\\s+${P}${PRODUCT}`, "g") },
    // "my snap is", "my sc is kate", "my ig @x"; the handle is checked in code
    {
      re: new RegExp(`(?<![a-z])(?:my|mah|ma|mi)\\s+${P}(?:\\s+(?:user ?name|name|handle|id|acc(?:ount)?))?\\s*(?:is|=|:|@)(?:\\s*@?([a-z0-9._#]{2,}))?`, "g"),
      handleGroup: 1,
    },
    // "sc: name", "ig: @x", "disc x#1234", "snap kate_99"
    { re: new RegExp(`${P}\\s*(?:[:=]|\\s-)\\s*@?([a-z0-9._#]{3,})`, "g"), handleGroup: 1 },
    { re: new RegExp(`${P}\\s*:?\\s*@[a-z0-9._]+`, "g") },
    { re: new RegExp(`${P}\\s+[a-z0-9._]*#\\d{3,5}\\b`, "g") },
    { re: new RegExp(`${P}\\s+([a-z0-9._]{4,})`, "g"), handleGroup: 1 },
    // "snap me", "kik me", "wa me" (only names that mean nothing else before "me")
    { re: new RegExp(`(?<![a-z0-9])(?:snapchat|snap|kik|whatsapp|wa|telegram|tele|wickr|discord|insta|instagram)\\s+me\\b`, "g") },
    // "do you have snap?", "u got discord?", "what's your insta"
    { re: new RegExp(`(?<![a-z])(?:you|u|ya|got|have|hav|use)\\s+(?:a\\s+)?${P}\\s*\\?`, "g") },
    { re: new RegExp(`(?<![a-z])${ASK}\\s+(?:me\\s+)?(?:ur|your|ya|yo|you)\\s+${P}${PRODUCT}`, "g") },
  ];
}

// The label-with-space rule ("snap kate_99") needs something that looks like a
// handle; plain words after a service name are just sentences.
function looksLikeHandle(h: string, strict: boolean): boolean {
  if (NOT_A_HANDLE.has(h)) return false;
  if (!strict) return true;
  return /[a-z]/.test(h) && /[\d_.]/.test(h);
}

const RULES = Object.entries(ALIASES).map(([kind, alias]) => ({
  kind: kind as ContactKind,
  rules: rulesFor(alias),
}));

function scanApps(text: string, add: (kind: ContactKind, match: string) => void): void {
  for (const { kind, rules } of RULES) {
    for (const [i, { re, handleGroup }] of rules.entries()) {
      re.lastIndex = 0;
      for (const m of text.matchAll(re)) {
        if (handleGroup !== undefined) {
          const handle = m[handleGroup];
          if (handle) {
            // The bare-label rule (index 6) also wants a digit, "_" or "."
            // so "snap rocks" stays a sentence.
            if (!looksLikeHandle(handle, i === 6)) continue;
          } else if (i !== 2 || text.slice((m.index ?? 0) + m[0].length).trim() !== "") {
            // "my snap is" ending the message starts a handle sent next.
            continue;
          }
        }
        add(kind, m[0]);
      }
    }
  }
}

const DIGIT_WORDS = "zero|one|two|three|four|five|six|seven|eight|nine";
const WORD_DIGIT: Record<string, string> = { zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9" };
// A run of digit groups and spelled-out digits. Separators are 1-2 of space .
// - ( ); "/" and ":" are left out so dates and times never join. Each token is
// followed by a separator or the end, so there is nothing to backtrack over.
const PHONE_RUN = new RegExp(
  `(?<![\\w$%])\\+?\\(?(?:\\d+|${DIGIT_WORDS})\\)?(?:[ .\\-()]{1,2}(?:\\d+|${DIGIT_WORDS})\\)?){0,15}(?![\\w%])`,
  "g",
);

function phoneFrom(run: string): boolean {
  const tokens = run.match(new RegExp(`\\d+|${DIGIT_WORDS}`, "g")) ?? [];
  const digits = tokens.map((t) => WORD_DIGIT[t] ?? t).join("");
  if (digits.length < 7 || digits.length > 15) return false;
  // A date like 12-05-2024 or 12.05.24.
  if (/^\d{1,4}[-.]\d{1,2}[-.]\d{1,4}$/.test(run.trim())) return false;
  // Thousands grouping: "1 000 000", "10 000".
  if (/^\d{1,3}(?: \d{3})+$/.test(run.trim())) return false;
  // "1 2 3 4 5 6 7": counting, not a number.
  const allWords = tokens.every((t) => t in WORD_DIGIT);
  if (!allWords && !tokens.some((t) => t.length >= 3 && /^\d+$/.test(t))) return false;
  // One bare 7-9 digit token is a score or a count ("1234567", "1000000").
  if (tokens.length === 1 && digits.length < 10 && !run.startsWith("+")) return false;
  return true;
}

function scanPhones(text: string, add: (kind: ContactKind, match: string) => void): void {
  for (const m of text.matchAll(PHONE_RUN)) {
    if (m[0].length >= 7 && phoneFrom(m[0])) add("phone", m[0].trim());
  }
}

const EMAIL = /[a-z0-9][a-z0-9._%+-]{0,40}@[a-z0-9-]{1,40}(?:\.[a-z0-9-]{1,20}){1,3}/g;
// "kate99 at gmail dot com", "kate (at) gmail (dot) com"
const SPELLED_EMAIL = /[a-z0-9][a-z0-9._]{1,30}\s{0,2}(?:\(at\)|\[at\]|\bat\b)\s{0,2}[a-z0-9-]{2,30}\s{0,2}(?:\(dot\)|\[dot\]|\bdot\b|\.)\s{0,2}(?:com|net|org|edu|co|io|me|gg|uk|us|ca|au)\b/g;

function scanEmails(text: string, add: (kind: ContactKind, match: string) => void): void {
  for (const m of text.matchAll(EMAIL)) add("email", m[0]);
  for (const m of text.matchAll(SPELLED_EMAIL)) add("email", m[0]);
}

export function findContactHandles(text: string): { kind: ContactKind; match: string }[] {
  const raw = text.slice(0, SCAN_LIMIT);
  const found: { kind: ContactKind; match: string }[] = [];
  const seen = new Set<string>();
  const add = (kind: ContactKind, match: string) => {
    const m = match.trim().slice(0, MATCH_LIMIT);
    const key = `${kind}:${m}`;
    if (m && !seen.has(key)) {
      seen.add(key);
      found.push({ kind, match: m });
    }
  };
  // Raw first: normalizing turns digits in a handle into letters, so phone
  // numbers and emails must be read before that happens.
  const lowered = raw.normalize("NFKC").replace(INVISIBLE, "").toLowerCase();
  const normalized = normalizeForScreening(raw);
  for (const t of lowered === normalized ? [lowered] : [lowered, normalized]) {
    scanApps(t, add);
    scanPhones(t, add);
    scanEmails(t, add);
  }
  return found;
}

export function joinRecent(texts: string[], next: string, maxChars = 400): string {
  const joined = [...texts, next].join(" ").trim();
  return joined.length > maxChars ? joined.slice(-maxChars).trim() : joined;
}

/* ------------------------------------------------------- solicitation --- */

// Crude sexual requests, for DMs only. contentFilter.ts is tuned for public
// channels and must not grow these; here a teen site reads them as the request
// they are. Every pattern is evaluated on normalizeForScreening() output, where
// "s3nd nud3z" is already "send nudez". Bare words with an innocent life
// ("nude", "smash", "hook up", "noods") need a request around them.
// A spelled-out "s e n d  n u d e s" joins into one word, so some patterns
// accept a request word glued on the front.
const ME = "(?:me |us )?";
const YOUR = "(?:ur|your|yo|ya|u)";
const BODY = "(?:body|bod|chest|butt|booty|ass|boobs?|tits|titties|thighs?|abs|bra|underwear|undies|panties|boxers)";
const SOLICIT: [string, RegExp][] = [
  ["nudes", /(?<![a-z])(?:send|show|pls|plz|got|gimme)?nu{1,2}d{1,2}(?:e{1,2}[sz]{1,2}|[sz]{1,2})(?![a-z])/],
  ["nude_pics", /(?<![a-z])nude ?(?:pics?|photos?|pictures?|selfies?|vids?|videos?)(?![a-z])/],
  ["nude_ask", new RegExp(`(?<![a-z])(?:send|show|got|have|want|wanna|gimme|give) ${ME}(?:a |an |ur |your |some )?nude(?![a-z])`)],
  ["sext", /(?<![a-z])(?:send|pls|plz|wanna|wana|lets)?sext(?:s|ing|ed)?(?![a-z])/],
  ["cyber", /(?<![a-z])(?:cyber ?(?:sex|with (?:me|u|you)|me)|(?:wanna|wana|want to|lets|let'?s|can we|do u wanna|do you wanna) cyber)(?![a-z])/],
  ["body_pic", new RegExp(`(?<![a-z])send ${ME}(?:a )?pic(?:s|tures?)? of ${YOUR} ${BODY}(?![a-z])`)],
  ["show_body", new RegExp(`(?<![a-z])show ${ME}${YOUR} ${BODY}(?![a-z])`)],
  ["hookup", /(?<![a-z])(?:wanna|wana|want to|u wanna|do u wanna|do you wanna) (?:fuck|fck|fuk|bang)(?![a-z])/],
  ["hookup", /(?<![a-z])(?:wanna|wana|want to) (?:smash|hook ?up)(?= ?(?:\?|!|\.|$|me\b|u\b|you\b|ur\b|tonight|later|rn|irl|sometime|with (?:me|u|you)))/],
  ["dtf", /(?<![a-z])dtf(?![a-z])/],
  ["noods", new RegExp(`(?<![a-z])(?:send|show|want|wanna|gimme|give) ${ME}(?:ur |your |some |a few )?noo?ds(?![a-z])`)],
  ["noods", /(?<![a-z])noo?dz{1,2}(?![a-z])/],
];
const EMOJI = /[🍆🍑💦👅]/gu;
const EMOJI_ASK = /(?:(?:send|wanna|wana|want|pics?)\W{0,4}[🍆🍑👅]|[🍆🍑👅]\W{0,4}(?:pics?|wanna|want))/u;

export function findDmSolicitation(text: string): string[] {
  const t = normalizeForScreening(text);
  const labels = new Set<string>();
  for (const [label, re] of SOLICIT) if (re.test(t)) labels.add(label);
  // "n00ds" folds to "noods", which is also a food; only the zeros give it away.
  if (/(?<![a-z0-9])n0{2,}d[sz](?![a-z0-9])/.test(text.slice(0, SCAN_LIMIT).normalize("NFKC").toLowerCase())) labels.add("noods");
  const distinct = new Set(t.match(EMOJI) ?? []);
  if (distinct.size >= 2 || EMOJI_ASK.test(t)) labels.add("emoji");
  return [...labels];
}

/* ---------------------------------------------------------- stated ages --- */

const AGE_MIN = 8;
const AGE_MAX = 80;
const GRADE_NAMES: Record<string, number> = { freshman: 14, sophomore: 15, junior: 16, senior: 17 };
// A clause that talks about someone else makes a following number theirs.
const OTHER_PERSON =
  /\b(?:(?:my|his|her|their|our)\s+(?:\w+\s+)?(?:brother|bro|sister|sis|dad|mom|mum|mother|father|cousin|friend|friends|teacher|gf|bf|girlfriend|boyfriend|crush|uncle|aunt|grandma|grandpa|son|daughter|neighbou?r|coach|boss|ex|twin|kid|child)|he|she|they|him|her|them|his|their|you|u|ur|your|youre|ya)\b/;
const NOT_AN_AGE = /^\s*(?:%|percent|min|mins|minutes?|secs?|seconds?|hours?|hrs?|days?|weeks?|months?|more|away|miles?|km|k\b|points?|pts|lbs|kg|cm|ft|feet|inches|dollars|bucks|people|times|out of|\/)/;
const ASKS_AGE = /\b(?:how old|hw old|age|asl|a\/s\/l|a\.s\.l)\b/;
const ASKS_GRADE = /\b(?:what|which|wat|ur|your|u in|you in)\s+(?:grade|year)\b|\bgrade\b/;

const plausible = (n: number) => n >= AGE_MIN && n <= AGE_MAX;

function otherSpeaking(t: string, idx: number): boolean {
  let start = 0;
  for (const m of t.slice(0, idx).matchAll(/[.!?,;\n]/g)) start = (m.index ?? 0) + 1;
  return OTHER_PERSON.test(t.slice(Math.max(start, idx - 40), idx));
}

/** Ages the writer gives for themself. `prev` is the message just before this
 * one, so a bare "14" answers "how old are you". Other people's ages, years
 * and scores are left out. */
export function statedAges(text: string, prev?: string): number[] {
  const t = text.slice(0, SCAN_LIMIT).normalize("NFKC").replace(INVISIBLE, "").toLowerCase().replace(/[’`]/g, "'");
  const out: number[] = [];
  const push = (n: number) => {
    if (plausible(n) && !out.includes(n)) out.push(n);
  };
  const SELF = "\\bi(?:'?m| am)\\s+(?:(?:a|an|just|only|almost|about|like|literally|prolly|now)\\s+)*";
  for (const m of t.matchAll(new RegExp(`${SELF}(\\d{1,2})\\b`, "g"))) {
    const rest = t.slice((m.index ?? 0) + m[0].length);
    if (!NOT_AN_AGE.test(rest) && !/^\s*(?:st|nd|rd|th)\b/.test(rest)) push(Number(m[1]));
  }
  const owned = (re: RegExp, group = 1) => {
    for (const m of t.matchAll(re)) if (!otherSpeaking(t, m.index ?? 0)) push(Number(m[group]));
  };
  owned(/\b(\d{1,2})\s?(?:yo|y\/o|y\.o\.?|yrs?\s*old|years?\s*old|year-old|yr-old)(?![a-z])/g);
  owned(/\b(?:i\s+turn|i'll\s+turn|i\s+will\s+turn|turning|just\s+turned|i\s+turned)\s+(\d{1,2})\b/g);
  owned(/\b(?:my\s+)?age\s*(?:is|=|:)?\s*(\d{1,2})\b/g);
  // "19m", "14f", "14/f", "f14", "m/19". A bare "f14" is also a jet, so it
  // only counts in a short message.
  owned(/(?<![a-z0-9.$])(\d{1,2})\s?[/,]?\s?[mf](?![a-z0-9])/g);
  if (/^[^a-z]{0,3}[mf]\s?[/,]?\s?\d{1,2}\W*$/.test(t.trim()) || /(?<![a-z0-9])[mf]\s?\/\s?\d{1,2}(?![a-z0-9])/.test(t)) {
    for (const m of t.matchAll(/(?<![a-z0-9])[mf]\s?\/?\s?(\d{1,2})(?![a-z0-9])/g)) push(Number(m[1]));
  }
  // School years: 6th..12th grade is 11..17.
  const grade = (g: number) => {
    if (g >= 6 && g <= 12) push(g + 5);
  };
  const college = /\b(?:college|university|uni|campus|grad school)\b/.test(t);
  for (const m of t.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)\s*grad(?:e|er)\b|\bgrade\s*(\d{1,2})\b|\bin\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\b/g)) {
    if (!otherSpeaking(t, m.index ?? 0)) grade(Number(m[1] ?? m[2] ?? m[3]));
  }
  if (!college) {
    for (const m of t.matchAll(/\b(?:i'?m|i am|im in|i'm in|a|in my|my)\s+(?:a\s+)?(freshman|sophomore|junior|senior)\b/g)) {
      if (!otherSpeaking(t, m.index ?? 0)) push(GRADE_NAMES[m[1] ?? ""] ?? 0);
    }
  }
  // A bare reply to a question.
  if (prev && t.trim().length <= 30) {
    const p = prev.slice(0, SCAN_LIMIT).normalize("NFKC").toLowerCase();
    const reply = t.trim();
    if (ASKS_AGE.test(p)) {
      const m = /^\W{0,3}(\d{1,2})(?![\d:%])/.exec(reply);
      if (m) push(Number(m[1]));
    }
    if (ASKS_GRADE.test(p)) {
      const m = /^\W{0,3}(\d{1,2})(?:st|nd|rd|th)?(?![\d:%])/.exec(reply);
      if (m) grade(Number(m[1]));
      const n = /^\W{0,3}(freshman|sophomore|junior|senior)\b/.exec(reply);
      if (n && !college) push(GRADE_NAMES[n[1] ?? ""] ?? 0);
    }
  }
  return out;
}
