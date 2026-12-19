import { afterEach, expect, test } from "bun:test";
import { navigateShell, showRewardedAgain, showRewardedOnLoad } from "./shellNavigate";

const g = globalThis as Record<string, unknown>;
const hadWindow = "window" in g;
const savedWindow = g.window;

afterEach(() => {
  if (hadWindow) g.window = savedWindow;
  else delete g.window;
});

test("goes through the shell when there is one and skips the fallback", () => {
  const seen: string[] = [];
  g.window = { parent: { __cherriNavigate: (u: string) => void seen.push(u) } };
  let fell = false;
  navigateShell("cherri://g", () => {
    fell = true;
  });
  expect(seen).toEqual(["cherri://g"]);
  expect(fell).toBe(false);
});

test("runs the fallback when the shell has no navigate", () => {
  g.window = { parent: {} };
  let fell = 0;
  navigateShell("cherri://g", () => void fell++);
  expect(fell).toBe(1);
});

test("runs the fallback when there is no parent window at all", () => {
  g.window = { parent: null };
  let fell = 0;
  navigateShell("cherri://g", () => void fell++);
  expect(fell).toBe(1);
});

test("turns on-load showing on for rewarded slots only, as the tag assigns its config", () => {
  const target: { avConfig?: unknown } = {};
  showRewardedOnLoad(target);
  target.avConfig = {
    slots: [
      { type: "rewarded", extraOptions: { implicit: false, duration: 15 } },
      { type: "rewarded" },
      { type: "interstitial", extraOptions: { implicit: false } },
    ],
  };
  expect(target.avConfig).toEqual({
    slots: [
      { type: "rewarded", extraOptions: { implicit: true, duration: 15 } },
      { type: "rewarded", extraOptions: { implicit: true } },
      { type: "interstitial", extraOptions: { implicit: false } },
    ],
  });
});

test("asks rewarded slots for the ad again, except one that is on screen", () => {
  const asked: string[] = [];
  const slot = (name: string, type: string, lifecycle: string) => ({ type, lifecycle, triggerRefresh: () => void asked.push(name) });
  showRewardedAgain({
    av: {
      slots: [
        slot("idle", "rewarded", "unready"),
        slot("open", "rewarded", "opened"),
        slot("granted", "rewarded", "granted"),
        slot("other", "interstitial", "unready"),
      ],
    },
  });
  expect(asked).toEqual(["idle"]);
});

test("does nothing before the tag has loaded, and survives the tag throwing", () => {
  showRewardedAgain({});
  showRewardedAgain({
    av: {
      slots: [
        {
          type: "rewarded",
          triggerRefresh: () => {
            throw new Error("theirs");
          },
        },
      ],
    },
  });
});
