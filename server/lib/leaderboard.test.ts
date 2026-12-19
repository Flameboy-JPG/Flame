import { expect, test } from "bun:test";
import { BOARD_IDS, WEEK_MS, competitionRanks, parseLeaderboardQuery, periodCutoff } from "./leaderboard";

test("a tie shares the better rank and the next value skips the places it took", () => {
  expect(competitionRanks([])).toEqual([]);
  expect(competitionRanks([9])).toEqual([1]);
  expect(competitionRanks([9, 7, 7, 3])).toEqual([1, 2, 2, 4]);
  expect(competitionRanks([5, 5, 5])).toEqual([1, 1, 1]);
  expect(competitionRanks([4, 2, -1, -1, -8])).toEqual([1, 2, 3, 3, 5]);
});

test("only listed boards and the periods each keeps are accepted", () => {
  expect(parseLeaderboardQuery({ board: "coins" })).toEqual({ board: "coins", period: "all" });
  expect(parseLeaderboardQuery({ board: " versus_wins ", period: "week" })).toEqual({
    board: "versus_wins",
    period: "week",
  });
  // A week of balances is not a thing, so it is refused, not answered all-time.
  expect(parseLeaderboardQuery({ board: "coins", period: "week" })).toHaveProperty("error");
  expect(parseLeaderboardQuery({ board: "achievements", period: "month" })).toHaveProperty("error");
  expect(parseLeaderboardQuery({ board: "messages" })).toHaveProperty("error");
  expect(parseLeaderboardQuery({ board: "toString" })).toHaveProperty("error");
  expect(parseLeaderboardQuery(undefined)).toHaveProperty("error");
  for (const board of BOARD_IDS) expect(parseLeaderboardQuery({ board })).not.toHaveProperty("error");
});

test("a week reaches back seven days and all time has no cutoff", () => {
  const now = Date.UTC(2026, 10, 8);
  expect(periodCutoff("all", now)).toBeNull();
  expect(periodCutoff("week", now)).toBe(new Date(now - WEEK_MS).toISOString());
});
