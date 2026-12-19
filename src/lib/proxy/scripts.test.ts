import { afterEach, beforeEach, describe, expect, test } from "bun:test";

// The load promise is cached at module scope, so each test imports its own copy.
let copy = 0;
const fresh = async () =>
  (await import(`./scripts.ts?copy=${copy++}`)) as typeof import("./scripts");

type FakeScript = {
  src: string;
  async: boolean;
  removed: boolean;
  onload: (() => void) | null;
  onerror: (() => void) | null;
  remove(): void;
};

const g = globalThis as Record<string, unknown>;
let appended: FakeScript[] = [];
const originalDocument = globalThis.document;

beforeEach(() => {
  appended = [];
  delete g.$scramjet;
  delete g.$scramjetController;
  Object.assign(globalThis, {
    document: {
      createElement: (): FakeScript => ({
        src: "",
        async: true,
        removed: false,
        onload: null,
        onerror: null,
        remove() {
          this.removed = true;
        },
      }),
      head: { appendChild: (s: FakeScript) => void appended.push(s) },
    },
  });
});

afterEach(() => {
  Object.assign(globalThis, { document: originalDocument });
  delete g.$scramjet;
  delete g.$scramjetController;
});

describe("ensureProxyScripts", () => {
  test("does nothing when the tags already defined the globals", async () => {
    const { ensureProxyScripts } = await fresh();
    g.$scramjet = {};
    g.$scramjetController = {};
    await ensureProxyScripts();
    expect(appended).toHaveLength(0);
  });

  test("appends both scripts in order and shares one load between callers", async () => {
    const { ensureProxyScripts } = await fresh();
    const a = ensureProxyScripts();
    const b = ensureProxyScripts();
    expect(appended.map((s) => s.src)).toEqual([
      "/scramjet/scramjet.js",
      "/controller/controller.api.js",
    ]);
    expect(appended.every((s) => s.async === false)).toBe(true);
    for (const s of appended) s.onload?.();
    await Promise.all([a, b]);
    expect(appended).toHaveLength(2);
  });

  test("a failed load rejects, drops the tag and is retried on the next call", async () => {
    const { ensureProxyScripts } = await fresh();
    const first = ensureProxyScripts();
    appended[0].onerror?.();
    await expect(first).rejects.toThrow();
    expect(appended[0].removed).toBe(true);

    const retry = ensureProxyScripts();
    expect(appended).toHaveLength(4);
    for (const s of appended.slice(2)) s.onload?.();
    await retry;
  });

  test("a retry only reloads the script that failed", async () => {
    const { ensureProxyScripts } = await fresh();
    const first = ensureProxyScripts();
    appended[0].onload?.();
    g.$scramjet = {};
    appended[1].onerror?.();
    await expect(first).rejects.toThrow();

    const retry = ensureProxyScripts();
    expect(appended.slice(2).map((s) => s.src)).toEqual(["/controller/controller.api.js"]);
    appended[2].onload?.();
    await retry;
  });
});
