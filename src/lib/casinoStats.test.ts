import { expect, test } from "bun:test";
import { casinoNet, casinoStatsLine } from "./casinoStats";

test("casinoStatsLine", () => {
  expect(casinoStatsLine({ games: 0, wins: 0, net: 0, biggestWin: 0 })).toBe("No casino games yet");
  expect(casinoStatsLine({ games: 1, wins: 1, net: 80, biggestWin: 80 })).toBe("1 game · 1 win · net +80 · biggest win +80");
  expect(casinoStatsLine({ games: 1200, wins: 0, net: -15000, biggestWin: 0 })).toBe("1,200 games · 0 wins · net −15,000");
  expect(casinoNet(0)).toBe("0");
});
