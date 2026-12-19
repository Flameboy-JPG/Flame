import { expect, test } from "bun:test";
import { matchScore, rankCommands, registerCommands, registeredCommands, rememberPick, type Command } from "./commands";

const cmd = (id: string, title: string, extra: Partial<Command> = {}): Command => ({
  id,
  title,
  group: "Pages",
  run: () => {},
  ...extra,
});

test("characters must appear in order", () => {
  expect(matchScore("gm", "Games")).toBeGreaterThan(0);
  expect(matchScore("mg", "Games")).toBe(0);
  expect(matchScore("", "Games")).toBe(1);
});

test("a prefix beats a word start beats a scattered match", () => {
  const prefix = matchScore("set", "Settings");
  const word = matchScore("set", "Reset password");
  const scattered = matchScore("set", "Sweet treats");
  expect(prefix).toBeGreaterThan(word);
  expect(word).toBeGreaterThan(scattered);
});

test("ranking puts the obvious result first and drops misses", () => {
  const list = [cmd("music", "Music"), cmd("members", "Members"), cmd("shop", "Shop")];
  expect(rankCommands("mus", list).map((c) => c.id)).toEqual(["music"]);
  expect(rankCommands("m", list).map((c) => c.id)).toEqual(["music", "members"]);
});

test("keywords and hints find a command", () => {
  const list = [cmd("g", "Games", { keywords: ["play", "arcade"] }), cmd("t", "Tab", { hint: "example.com" })];
  expect(rankCommands("arcade", list).map((c) => c.id)).toEqual(["g"]);
  expect(rankCommands("example", list).map((c) => c.id)).toEqual(["t"]);
});

test("empty query keeps order with recent picks first", () => {
  const list = [cmd("a", "A"), cmd("b", "B"), cmd("c", "C")];
  expect(rankCommands("", list, ["c", "gone"]).map((c) => c.id)).toEqual(["c", "a", "b"]);
});

test("recent picks are newest first, unique and capped", () => {
  expect(rememberPick(["a", "b"], "b")).toEqual(["b", "a"]);
  expect(rememberPick(["a", "b", "c"], "d", 3)).toEqual(["d", "a", "b"]);
});

test("registered providers add commands and can be removed", () => {
  const off = registerCommands((q) => [cmd("x", `Workspace ${q}`)]);
  expect(registeredCommands("w").map((c) => c.title)).toEqual(["Workspace w"]);
  off();
  expect(registeredCommands("w")).toEqual([]);
});
