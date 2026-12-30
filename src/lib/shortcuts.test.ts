import { expect, test } from "bun:test";
import { SCHEME } from "./internalPages";
import { PINNED_IDS, loadShortcuts, makeShortcut, openShortcut, openShortcutInBrowser } from "./shortcuts";

function withStorage(saved: string | null, run: () => void) {
  const original = globalThis.localStorage;
  Object.assign(globalThis, { localStorage: { getItem: () => saved } });
  try {
    run();
  } finally {
    Object.assign(globalThis, { localStorage: original });
  }
}

test("a saved list wins, less the retired pinned shortcuts", () => {
  const mine = { id: "1", label: "Mine", url: "https://example.com" };
  const retired = [
    { id: "aether", label: "Aether", url: "x" },
    { id: "hellfire", label: "Hellfire", url: "https://hellfire.vtx.chat/" },
  ];
  withStorage(JSON.stringify([mine, ...retired]), () => {
    expect(loadShortcuts().filter((s) => !PINNED_IDS.has(s.id))).toEqual([mine]);
  });
});

test("nothing saved, or nothing usable, gives the defaults", () => {
  withStorage(null, () => expect(loadShortcuts().length).toBeGreaterThan(0));
  withStorage("[]", () => expect(loadShortcuts().length).toBeGreaterThan(0));
  withStorage("{", () => expect(loadShortcuts().length).toBeGreaterThan(0));
});

test("an internal shortcut has no favicon, an outside one does", () => {
  expect(makeShortcut("Chat", `${SCHEME}chat`, "a")).toEqual({
    id: "a",
    label: "Chat",
    url: `${SCHEME}chat`,
    isInternal: true,
    favicon: undefined,
  });
  expect(makeShortcut("Ex", "example.com").favicon).toContain("domain=example.com");
});

test("with no shell, internal goes to its route and outside to a launch", () => {
  const original = globalThis.window;
  Object.assign(globalThis, { window: {} });
  try {
    const to: string[] = [];
    openShortcut(`${SCHEME}chat`, (t) => to.push(t));
    openShortcut("example.com", (t) => to.push(t));
    openShortcut("", (t) => to.push(t));
    expect(to[0]).toBe("/chat");
    expect(to[1]).toStartWith("/?");
    expect(to[1]).toContain("w=");
    expect(to.length).toBe(2);
  } finally {
    Object.assign(globalThis, { window: original });
  }
});

test("in-browser shortcut sends its specific url to the shell browser opener", () => {
  const original = globalThis.window;
  const seen: string[] = [];
  Object.assign(globalThis, {
    window: { parent: { __flameOpenInBrowser: (u: string) => void seen.push(u) } },
  });
  try {
    const to: string[] = [];
    openShortcutInBrowser("smashkarts.io", (t) => to.push(t));
    openShortcutInBrowser(`${SCHEME}music`, (t) => to.push(t));
    expect(seen).toEqual(["http://smashkarts.io", `${SCHEME}music`]);
    expect(to).toEqual([]);
  } finally {
    Object.assign(globalThis, { window: original });
  }
});
