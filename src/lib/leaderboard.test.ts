import { expect, test } from "bun:test";
import { BOARDS } from "../../server/lib/leaderboard";
import { LEADERBOARD_BOARDS, boardInfo, formatLeaderboardValue, rankLabel } from "./leaderboard";

test("the page lists exactly the boards and periods the server answers", () => {
  expect(LEADERBOARD_BOARDS.map((b): string => b.id).sort()).toEqual(Object.keys(BOARDS).sort());
  for (const b of LEADERBOARD_BOARDS) expect([...b.periods]).toEqual([...BOARDS[b.id].periods]);
});

test("net winnings carry a sign and the rest are plain counts", () => {
  expect(formatLeaderboardValue("casino_net", 1234)).toBe("+1,234");
  expect(formatLeaderboardValue("casino_net", -50)).toBe("−50");
  expect(formatLeaderboardValue("casino_net", 0)).toBe("0");
  expect(formatLeaderboardValue("coins", 9_997_863)).toBe("9,997,863");
  expect(formatLeaderboardValue("versus_wins", 3.4)).toBe("3");
  expect(rankLabel(1204)).toBe("#1,204");
});

test("an unknown board falls back to the first", () => {
  expect(boardInfo("nope").id).toBe("coins");
  expect(boardInfo("versus_wins").label).toBe("1v1 wins");
});
