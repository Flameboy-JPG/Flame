import { expect, test } from "bun:test";
import { soundsFor, type SoundState } from "./playSounds";

const base: SoundState = { rolls: 1, turn: 1, cash: [1500, 1500], owner: [-1, -1], built: [0, 0], log: ["a"], auction: null };

test("a view that didn't change is silent", () => {
  expect(soundsFor(base, base, 0)).toEqual([]);
});

test("a roll, a card and a bid are heard by everyone, watchers too", () => {
  const next = { ...base, rolls: 2, log: ["a", "{1} drew: something"], auction: { high: 20 } };
  expect(soundsFor(base, next, null)).toEqual(["dice", "card", "bid"]);
});

test("what happens to your own money sounds different from what happens to theirs", () => {
  expect(soundsFor(base, { ...base, cash: [1400, 1600] }, 0)).toEqual(["pay"]);
  expect(soundsFor(base, { ...base, cash: [1400, 1600] }, 1)).toEqual(["earn"]);
});

test("buying and building win over the money they cost", () => {
  expect(soundsFor(base, { ...base, cash: [1400, 1500], owner: [0, -1] }, 0)).toEqual(["buy"]);
  const mine = { ...base, owner: [0, -1] };
  expect(soundsFor(mine, { ...mine, cash: [1400, 1500], built: [1, 0] }, 0)).toEqual(["build"]);
});

test("your turn only chimes as it reaches you", () => {
  expect(soundsFor(base, { ...base, turn: 0 }, 0)).toEqual(["turn"]);
  expect(soundsFor({ ...base, turn: 0 }, { ...base, turn: 0 }, 0)).toEqual([]);
  expect(soundsFor(base, { ...base, turn: 0 }, 1)).toEqual([]);
});
