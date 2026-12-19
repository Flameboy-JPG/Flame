import { expect, test } from "bun:test";
import { DEFAULT_TURN, PLAY_GAMES, QUICK_CHAT, TURN_CHOICES as CLIENT_TURN_CHOICES } from "../../../src/lib/playGames";
import { playGameTitle } from "../economy";
import { QUICK_CHAT_MAX } from "../../routes/play";
import { fuzzEngine } from "./harness";
import { GAMES, TURN_CHOICES } from "./registry";
import { DEFAULT_TURN_MS } from "./types";

test("the page and the server list the same games and boards", () => {
  expect(PLAY_GAMES.map((g) => g.id).sort()).toEqual(Object.keys(GAMES).sort());
  for (const g of PLAY_GAMES) expect(g.boards?.map((b) => b.id)).toEqual(GAMES[g.id].boards as string[] | undefined);
});

test("only games that turn on luck and hidden hands can be played for coins", () => {
  expect(Object.keys(GAMES).filter((id) => GAMES[id].stakes).sort()).toEqual(["lastcard", "liarsdice", "rentday"]);
  for (const g of PLAY_GAMES) expect(!!g.stakes).toBe(!!GAMES[g.id].stakes);
});

test("the page and the server agree on which games have a turn clock, and its choices", () => {
  expect([...CLIENT_TURN_CHOICES]).toEqual([...TURN_CHOICES]);
  expect(TURN_CHOICES as readonly number[]).toContain(DEFAULT_TURN);
  expect(DEFAULT_TURN * 1000).toBe(DEFAULT_TURN_MS);
  for (const g of PLAY_GAMES) expect(!!g.turnClock).toBe(!!GAMES[g.id].turnClock);
});

test("the ledger and invites have a title for every game", () => {
  for (const g of PLAY_GAMES) expect(playGameTitle(g.id)).toBe(g.title);
});

test("no comparison to another game sneaks into a title", () => {
  for (const g of PLAY_GAMES) expect(g.title).not.toMatch(/monopoly|uno\b/i);
});

test("every quick chat phrase fits the server's range", () => {
  expect(QUICK_CHAT.length).toBeLessThanOrEqual(QUICK_CHAT_MAX);
});

for (const [id, info] of Object.entries(GAMES))
  test(`${id}: random games always end, with idle players and walkouts`, () => {
    fuzzEngine(info.engine, { boards: info.boards, games: 100 });
  }, 60_000);
