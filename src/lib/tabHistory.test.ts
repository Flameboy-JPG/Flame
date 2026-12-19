import { expect, test } from "bun:test";
import { canGo, followEntry, type EntryTrail } from "./tabHistory";

const start: EntryTrail = { keys: ["default"], at: 0 };
const walk = (steps: [string, string][], from = start) =>
  steps.reduce((trail, [key, type]) => followEntry(trail, key, type), from);

test("a fresh tab has nowhere to go", () => {
  expect(canGo(start)).toEqual({ canBack: false, canForward: false });
  // The router reports its first entry as a POP.
  expect(followEntry(start, "default", "POP")).toBe(start);
});

test("pushes go forward, pops move along what is there", () => {
  const pushed = walk([["a", "PUSH"], ["b", "PUSH"]]);
  expect(pushed).toEqual({ keys: ["default", "a", "b"], at: 2 });
  expect(canGo(pushed)).toEqual({ canBack: true, canForward: false });

  const back = followEntry(pushed, "a", "POP");
  expect(canGo(back)).toEqual({ canBack: true, canForward: true });
  expect(canGo(followEntry(back, "default", "POP"))).toEqual({ canBack: false, canForward: true });
  expect(followEntry(back, "b", "POP").at).toBe(2);
});

test("a push from the middle drops what was ahead", () => {
  const trail = walk([["a", "PUSH"], ["b", "PUSH"], ["a", "POP"], ["c", "PUSH"]]);
  expect(trail).toEqual({ keys: ["default", "a", "c"], at: 2 });
  expect(canGo(trail).canForward).toBe(false);
});

test("a redirect replaces the entry it left", () => {
  // Profile with no session: /profile is replaced by /login.
  const trail = walk([["a", "PUSH"], ["login", "REPLACE"]]);
  expect(trail).toEqual({ keys: ["default", "login"], at: 1 });
  expect(canGo(walk([["login", "REPLACE"]]))).toEqual({ canBack: false, canForward: false });
});

test("the same entry twice changes nothing", () => {
  const trail = walk([["a", "PUSH"]]);
  expect(followEntry(trail, "a", "PUSH")).toBe(trail);
});
