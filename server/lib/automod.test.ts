import { beforeEach, expect, test } from "bun:test";
import {
  AUTOMOD_WARN_WINDOW_MS,
  FILTER_SPAM_COUNT,
  FILTER_SPAM_WINDOW_MS,
  SPAM_BURST_COUNT,
  SPAM_BURST_WINDOW_MS,
  SPAM_REPEAT_COUNT,
  LINK_STRIKE_WARN_AT,
  LINK_STRIKE_WINDOW_MS,
  SHORT_SPAM_COUNT,
  SHORT_SPAM_WINDOW_MS,
  WALL_MIN_LINES,
  WALL_REPEAT_MIN_RUN,
  isWall,
  noteBlockedLink,
  noteFilterHit,
  noteMessage,
  noteShortMessage,
  resetAutomod,
  spamStrike,
} from "./automod";

beforeEach(resetAutomod);

test("a burst of distinct messages trips on the last one", () => {
  const t = 1_000_000;
  for (let i = 0; i < SPAM_BURST_COUNT - 1; i++) expect(noteMessage("a", `msg ${i}`, t + i * 100)).toBeNull();
  expect(noteMessage("a", "last", t + 1_000)).toBe("burst");
});

test("the same burst spread past the window is fine", () => {
  const gap = SPAM_BURST_WINDOW_MS / (SPAM_BURST_COUNT - 1) + 10;
  for (let i = 0; i < SPAM_BURST_COUNT * 2; i++) expect(noteMessage("a", `msg ${i}`, i * gap)).toBeNull();
});

test("repeating a message trips even when slow, ignoring case and spacing", () => {
  const texts = ["buy now", "BUY  now", " buy now ", "Buy Now"];
  expect(texts).toHaveLength(SPAM_REPEAT_COUNT);
  texts.slice(0, -1).forEach((m, i) => expect(noteMessage("a", m, i * 5_000)).toBeNull());
  expect(noteMessage("a", texts.at(-1)!, 20_000)).toBe("repeat");
});

test("empty content never counts as a repeat", () => {
  for (let i = 0; i < SPAM_REPEAT_COUNT + 1; i++) expect(noteMessage("a", "", i * 5_000)).toBeNull();
});

test("a verdict resets the window and users are tracked apart", () => {
  for (let i = 0; i < SPAM_BURST_COUNT; i++) noteMessage("a", `m${i}`, i);
  expect(noteMessage("a", "again", 100)).toBeNull();
  for (let i = 0; i < SPAM_BURST_COUNT - 1; i++) expect(noteMessage("b", `m${i}`, i)).toBeNull();
});

test("filter spam trips at the count inside the window only", () => {
  for (let i = 0; i < FILTER_SPAM_COUNT - 1; i++) expect(noteFilterHit("a", i * 1_000)).toBe(false);
  expect(noteFilterHit("a", 10_000)).toBe(true);
  expect(noteFilterHit("a", 11_000)).toBe(false);

  const gap = FILTER_SPAM_WINDOW_MS / (FILTER_SPAM_COUNT - 1) + 10;
  for (let i = 0; i < FILTER_SPAM_COUNT * 2; i++) expect(noteFilterHit("b", i * gap)).toBe(false);
});

test("the first spam strike warns, a second one while on notice times out", () => {
  expect(spamStrike("a", 0)).toBe("warn");
  expect(spamStrike("b", 0)).toBe("warn");
  expect(spamStrike("a", AUTOMOD_WARN_WINDOW_MS - 1)).toBe("timeout");
  // That strike restarted the window.
  expect(spamStrike("a", AUTOMOD_WARN_WINDOW_MS * 2 - 2)).toBe("timeout");
  expect(spamStrike("a", AUTOMOD_WARN_WINDOW_MS * 4)).toBe("warn");
});

test("different very short messages trip the short rule and hand back their ids", () => {
  const words = ["a", "b", "lol", "yo", "k", "hi", "x"];
  const gap = SHORT_SPAM_WINDOW_MS / SHORT_SPAM_COUNT - 100;
  for (let i = 0; i < SHORT_SPAM_COUNT - 1; i++)
    expect(noteShortMessage("a", words[i], 100 + i, i * gap)).toBeNull();
  expect(noteShortMessage("a", words[SHORT_SPAM_COUNT - 1], 105, (SHORT_SPAM_COUNT - 1) * gap)).toEqual([
    100, 101, 102, 103, 104, 105,
  ]);
});

test("longer messages and slow short ones never trip the short rule", () => {
  for (let i = 0; i < SHORT_SPAM_COUNT * 2; i++)
    expect(noteShortMessage("a", "this is a normal sentence", i, i * 100)).toBeNull();
  for (let i = 0; i < SHORT_SPAM_COUNT * 2; i++)
    expect(noteShortMessage("b", "ok", i, i * SHORT_SPAM_WINDOW_MS)).toBeNull();
});

test("blocked links: nothing, nothing, a warning on the third, then timeouts", () => {
  expect(noteBlockedLink("a", 0)).toBeNull();
  expect(noteBlockedLink("a", 1000)).toBeNull();
  expect(noteBlockedLink("a", 2000)).toBe("warn");
  expect(noteBlockedLink("a", 3000)).toBe("mute");
  expect(noteBlockedLink("a", 4000)).toBe("mute");
  expect(LINK_STRIKE_WARN_AT).toBe(3);
});

test("blocked links older than a day stop counting, and users are separate", () => {
  noteBlockedLink("a", 0);
  noteBlockedLink("a", 1);
  expect(noteBlockedLink("b", 2)).toBeNull();
  expect(noteBlockedLink("a", LINK_STRIKE_WINDOW_MS + 10)).toBeNull();
});

test("walls: blank lines, one-letter lines, invisible blanks, zalgo and long repeats", () => {
  expect(isWall(`hi${"\n".repeat(1990)}bye`)).toBe("lines");
  expect(isWall("a\n".repeat(WALL_MIN_LINES))).toBe("lines");
  expect(isWall("😂\n".repeat(WALL_MIN_LINES))).toBe("lines");
  expect(isWall("\u2800\u2800\n".repeat(WALL_MIN_LINES))).toBe("lines");
  expect(isWall("\u200b\r\n".repeat(WALL_MIN_LINES))).toBe("lines");
  // A code block is drawn at full height too.
  expect(isWall(`\`\`\`\n${"\n".repeat(200)}\`\`\``)).toBe("lines");
  expect(isWall(`he${"̷̛̖̰͓̤͙́"}llo`)).toBe("zalgo");
  expect(isWall("a".repeat(WALL_REPEAT_MIN_RUN))).toBe("repeat");
  expect(isWall("😂".repeat(WALL_REPEAT_MIN_RUN))).toBe("repeat");
  expect(isWall("ha".repeat(WALL_REPEAT_MIN_RUN / 2))).toBe("repeat");
  expect(isWall(`look ${"👍🏽".repeat(WALL_REPEAT_MIN_RUN / 2)} ok`)).toBe("repeat");
});

test("honest long messages are not walls", () => {
  const lyrics = Array.from({ length: 60 }, (_, i) => (i % 5 === 4 ? "" : `line ${i} of the song, sung along`)).join("\n");
  const prose = "This is a long honest message about my day at school. ".repeat(36).slice(0, 2000);
  const code = `\`\`\`ts\n${Array.from({ length: 100 }, (_, i) => `const x${i} = ${i};`).join("\n")}\n\`\`\``;
  const art = "```\n  /\\_/\\\n ( o.o )\n  > ^ <\n /|   |\\\n(_|   |_)\n" + "=".repeat(80) + "\n```";
  const numbered = Array.from({ length: 30 }, (_, i) => `${i + 1}. item`).join("\n");
  const emojiLines = "😂\n".repeat(WALL_MIN_LINES - 2);
  const cases = [
    lyrics,
    prose,
    code,
    art,
    numbered,
    emojiLines,
    "lmao" + "o".repeat(40),
    "a".repeat(WALL_REPEAT_MIN_RUN - 1),
    "Tiếng Việt có dấu: người, được, những, Nguyễn",
    "नमस्ते, आप कैसे हैं? क्षत्रिय, स्त्री",
    "ที่นี่ น้ำ ปั่น กี่ ครั้ง ผู้ใหญ่",
    "بِسْمِ ٱللَّٰهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ",
    "בְּרֵאשִׁ֖ית בָּרָ֣א אֱלֹהִ֑ים",
    "❤️❤️❤️ 1️⃣2️⃣3️⃣ 🏴󠁧󠁢󠁳󠁣󠁴󠁿",
  ];
  for (const text of cases) expect([text.slice(0, 20), isWall(text)]).toEqual([text.slice(0, 20), null]);
});
