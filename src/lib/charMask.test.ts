import { afterAll, expect, test } from "bun:test";

// settings.ts and app-root.ts read these when they are evaluated.
const g = globalThis as Record<string, unknown>;
const saved = {
  window: g.window,
  document: g.document,
  MutationObserver: g.MutationObserver,
  NodeFilter: g.NodeFilter,
};
const win = new EventTarget();
let observing = false;
let observeCalls = 0;
Object.assign(g, {
  __API_POOL__: [],
  __API_URL__: "",
  __PORTABLE__: false,
  __STORAGE_SALT__: "test",
  __WISP_URL__: btoa([..."wss://baked.test/wi/"].reverse().join("")),
  window: win,
  document: { body: {}, createTreeWalker: () => ({ nextNode: () => null }) },
  NodeFilter: { SHOW_TEXT: 4 },
  MutationObserver: class {
    observe() {
      observing = true;
      observeCalls++;
    }
    disconnect() {
      observing = false;
    }
  },
});

const { startCharMask } = await import("./charMask");
const { SETTINGS_EVENT } = await import("./settings");

afterAll(() => {
  Object.assign(g, saved);
});

const setLevel = (charMaskLevel: number) =>
  win.dispatchEvent(new CustomEvent(SETTINGS_EVENT, { detail: { charMaskLevel } }));

test("the tree observer is attached only while the mask level is above 0", () => {
  startCharMask();
  expect(observeCalls).toBe(0);

  setLevel(30);
  expect(observing).toBe(true);

  setLevel(0);
  expect(observing).toBe(false);

  setLevel(10);
  expect(observing).toBe(true);
});
