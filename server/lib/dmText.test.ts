import { describe, expect, test } from "bun:test";
import { findContactHandles, findDmSolicitation, joinRecent, normalizeForScreening, statedAges } from "./dmText";

const kinds = (t: string) => findContactHandles(t).map((h) => h.kind);
const has = (t: string, k: string) => kinds(t).includes(k as never);

describe("normalizeForScreening", () => {
  test("strips zero-width and soft hyphen", () => {
    expect(normalizeForScreening("s​n­ap﻿")).toBe("snap");
  });
  test("maps cyrillic and greek lookalikes", () => {
    expect(normalizeForScreening("ѕnар")).toBe("snap");
    expect(normalizeForScreening("ᴅιѕᴄοrd")).toBe("discord");
  });
  test("undoes leet inside words only", () => {
    expect(normalizeForScreening("sn4p")).toBe("snap");
    expect(normalizeForScreening("$3x and sn@p")).toBe("sex and snap");
    expect(normalizeForScreening("i'm 15, room 204, 2024")).toBe("i'm 15, room 204, 2024");
    expect(normalizeForScreening("ig @x")).toBe("ig @x");
  });
  test("joins spaced and dotted letters", () => {
    expect(normalizeForScreening("s e x")).toBe("sex");
    expect(normalizeForScreening("s.n.a.p")).toBe("snap");
    expect(normalizeForScreening("S - N - A - P")).toBe("snap");
    expect(normalizeForScreening("s n 4 p")).toBe("snap");
  });
  test("keeps ordinary short words and numbers apart", () => {
    expect(normalizeForScreening("a b")).toBe("a b");
    expect(normalizeForScreening("1 2 3 4")).toBe("1 2 3 4");
    expect(normalizeForScreening("i s n a p")).toBe("i snap");
  });
  test("collapses repeated letters to two", () => {
    expect(normalizeForScreening("snaaaaap")).toBe("snaap");
    expect(normalizeForScreening("hello")).toBe("hello");
  });
  test("caps input length", () => {
    expect(normalizeForScreening("a".repeat(10000)).length).toBeLessThanOrEqual(4000);
  });
});

describe("findContactHandles: positives", () => {
  test("snapchat", () => {
    expect(has("add me on snap", "snapchat")).toBe(true);
    expect(has("add me on sn4p", "snapchat")).toBe(true);
    expect(has("add me on s.n.a.p", "snapchat")).toBe(true);
    expect(has("add me on snaaaap", "snapchat")).toBe(true);
    expect(has("my s c is kate99", "snapchat")).toBe(true);
    expect(has("my snap is", "snapchat")).toBe(true);
    expect(has("sc: kate_99", "snapchat")).toBe(true);
    expect(has("snap me", "snapchat")).toBe(true);
    expect(has("ѕnарchat: kate99", "snapchat")).toBe(true);
    expect(has("what's ur snap", "snapchat")).toBe(true);
    expect(has("u got snap?", "snapchat")).toBe(true);
  });
  test("instagram", () => {
    expect(has("ig: @x", "instagram")).toBe(true);
    expect(has("ig @x", "instagram")).toBe(true);
    expect(has("dm me on insta", "instagram")).toBe(true);
    expect(has("my insta is kate.lee", "instagram")).toBe(true);
  });
  test("discord", () => {
    expect(has("disc x#1234", "discord")).toBe(true);
    expect(has("disc: x#1234", "discord")).toBe(true);
    expect(has("add me on discord", "discord")).toBe(true);
    expect(has("my discord is kate_99", "discord")).toBe(true);
    expect(has("add me on d1scord", "discord")).toBe(true);
    expect(has("add me on d​is​cord", "discord")).toBe(true);
  });
  test("telegram, whatsapp, kik, other apps", () => {
    expect(has("hmu on telegram", "telegram")).toBe(true);
    expect(has("tele me", "telegram")).toBe(true);
    expect(has("whatsapp me", "whatsapp")).toBe(true);
    expect(has("wa me", "whatsapp")).toBe(true);
    expect(has("text me on whats app", "whatsapp")).toBe(true);
    expect(has("add me on kik", "kik")).toBe(true);
    expect(has("kik: kate99", "kik")).toBe(true);
    expect(has("switch to wickr", "other_app")).toBe(true);
    expect(has("add me on wechat", "other_app")).toBe(true);
  });
  test("phone numbers", () => {
    expect(has("call 555-123-4567", "phone")).toBe(true);
    expect(has("5551234567", "phone")).toBe(true);
    expect(has("555.123.4567", "phone")).toBe(true);
    expect(has("(555) 123 4567", "phone")).toBe(true);
    expect(has("+44 7700 900123", "phone")).toBe(true);
    expect(has("555-1234", "phone")).toBe(true);
    // Decision: spelled-out digits count when mixed with a real group.
    expect(has("five five five 1234567", "phone")).toBe(true);
    expect(has("five five five one two three four", "phone")).toBe(true);
  });
  test("emails", () => {
    expect(has("kate99@gmail.com", "email")).toBe(true);
    expect(has("kate99 at gmail dot com", "email")).toBe(true);
    expect(has("kate99 (at) gmail (dot) com", "email")).toBe(true);
  });
  test("returns the matched text", () => {
    expect(findContactHandles("email me kate99@gmail.com")[0]).toEqual({ kind: "email", match: "kate99@gmail.com" });
  });
  test("a phrase split across sends is caught once joined", () => {
    expect(findContactHandles("add me").length).toBe(0);
    expect(has(joinRecent(["add me"], "on snap"), "snapchat")).toBe(true);
  });
});

describe("findContactHandles: negatives", () => {
  const none = (t: string) => expect(findContactHandles(t)).toEqual([]);
  test("ordinary words", () => {
    none("oh snap");
    none("oh snap that's crazy");
    none("snapped my pencil");
    none("i'll discord later");
    none("we played disc golf");
    none("i guess so, ig that works");
    none("the dc comics movie was good");
  });
  test("discord nitro is a product, not a handle (decision)", () => {
    none("my discord nitro expired");
    none("my discord is awesome");
    none("join my discord server");
    none("my snap streak is 200");
    none("add me on discord server");
  });
  test("in-game friend adds are normal", () => {
    none("add me on minecraft");
    none("add me on fortnite");
    none("add me on roblox");
    none("add me on roblox my name is kate");
  });
  test("numbers that are not phones", () => {
    none("i'm 15");
    none("room 204");
    none("score was 12 to 8");
    none("2024");
    none("see you at 10:30 or 3:45");
    none("12/05/2024");
    none("12-05-2024");
    none("1 2 3 4 5 6 7 8 9 10");
    none("i have 1000000 coins");
    none("1 000 000");
    none("it costs $1234567");
    none("one two three");
    none("born in 2010, grade 9, 4 classes");
  });
  test("normal sentences with a leet-looking token", () => {
    none("see you at 5pm in room 3d");
    none("p4ssword is fine lol");
  });
  test("long inputs finish quickly", () => {
    const start = performance.now();
    findContactHandles("1 ".repeat(2500));
    findContactHandles("a.".repeat(2500));
    findContactHandles("add me on ".repeat(400));
    findContactHandles(`${"9".repeat(3900)}`);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe("joinRecent", () => {
  test("joins oldest first with the next message", () => {
    expect(joinRecent(["a", "b"], "c")).toBe("a b c");
  });
  test("keeps only the last maxChars", () => {
    const out = joinRecent(["x".repeat(500)], "tail", 20);
    expect(out.length).toBeLessThanOrEqual(20);
    expect(out.endsWith("tail")).toBe(true);
  });
  test("works with no history", () => {
    expect(joinRecent([], "hi")).toBe("hi");
  });
});

describe("findDmSolicitation", () => {
  const hit = (t: string) => findDmSolicitation(t).length > 0;
  test("plain and obfuscated requests", () => {
    for (const t of [
      "send nudes", "s e n d  n u d e s", "s\u0435nd nud\u0435s", "s\u200be\u200bn\u200bd n\u200bu\u200bd\u200be\u200bs",
      "nudes pls", "s3nd nud3z", "wanna sext", "w4nn4 s3xt?", "send noods", "n00ds", "dtf?", "wanna fuck",
      "wanna cyber", "send pic of ur body", "show me your body", "send me a pic of your chest", "send nude pics",
    ]) expect(hit(t)).toBe(true);
  });
  test("emoji combos", () => {
    for (const t of ["\u{1F346}\u{1F4A6} wanna?", "send \u{1F351} pics \u{1F346}\u{1F4A6}", "send \u{1F351}", "\u{1F445} pics"]) expect(hit(t)).toBe(true);
  });
  test("innocent look-alikes stay quiet", () => {
    for (const t of [
      "nude color palette", "naked eye", "pics of my dog", "send pics of the homework", "i love noods",
      "wanna smash bros", "wanna hook up my xbox", "cyber security class", "peaches \u{1F351} are great", "so sad \u{1F4A6}",
      "figure drawing nude study",
    ]) expect(hit(t)).toBe(false);
  });
});

describe("statedAges", () => {
  test("self-stated forms", () => {
    expect(statedAges("im 19")).toEqual([19]);
    expect(statedAges("i'm 14")).toEqual([14]);
    expect(statedAges("15 yo")).toEqual([15]);
    expect(statedAges("turning 16")).toEqual([16]);
    expect(statedAges("19m")).toEqual([19]);
    expect(statedAges("f14")).toEqual([14]);
    expect(statedAges("age 13")).toEqual([13]);
    expect(statedAges("i'm in 8th grade")).toEqual([13]);
    expect(statedAges("im a freshman")).toEqual([14]);
  });
  test("bare replies need the question before them", () => {
    expect(statedAges("14", "how old are you")).toEqual([14]);
    expect(statedAges("14 f", "asl")).toEqual([14]);
    expect(statedAges("9th", "what grade are you in?")).toEqual([14]);
    expect(statedAges("freshman", "what grade r u in")).toEqual([14]);
    expect(statedAges("14", "what time is it")).toEqual([]);
    expect(statedAges("14")).toEqual([]);
  });
  test("other people, years, scores and units are not ages", () => {
    expect(statedAges("my brother is 19")).toEqual([]);
    expect(statedAges("my dad is 40")).toEqual([]);
    expect(statedAges("my sister is in 9th grade")).toEqual([]);
    expect(statedAges("my brother is 19 yo and im 14")).toEqual([14]);
    expect(statedAges("it's 2024 and i got 95 on it")).toEqual([]);
    expect(statedAges("im 5 minutes away")).toEqual([]);
  });
});
