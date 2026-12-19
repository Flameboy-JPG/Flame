import { afterAll, beforeAll, expect, test } from "bun:test";
import { pollWhileShown, watchShown } from "./chatShownPoll";

const g = globalThis as Record<string, unknown>;
const real = {
  document: g.document,
  ResizeObserver: g.ResizeObserver,
  setInterval: g.setInterval,
  clearInterval: g.clearInterval,
};

// Captured rather than run, so the test decides when the interval ticks, when
// the root resizes and when the document changes visibility.
let tickTimer = () => {};
let resized = () => {};
let visibilityChanged = () => {};
let stopped = 0;
const doc = {
  visibilityState: "visible",
  addEventListener: (_: string, fn: () => void) => {
    visibilityChanged = fn;
  },
  removeEventListener: () => {
    stopped++;
  },
};

beforeAll(() => {
  g.document = doc;
  g.ResizeObserver = class {
    constructor(fn: () => void) {
      resized = fn;
    }
    observe() {}
    disconnect() {
      stopped++;
    }
  };
  g.setInterval = (fn: () => void) => {
    tickTimer = fn;
    return 1;
  };
  g.clearInterval = () => {
    stopped++;
  };
});
afterAll(() => {
  Object.assign(g, real);
});

function mount(runNow?: boolean) {
  const root = { current: { offsetParent: {} as object | null } };
  const state = { calls: 0 };
  const stop = pollWhileShown(root as never, () => state.calls++, 1000, runNow);
  return { root, state, stop };
}

test("a tick that falls while hidden is paid once when the root is shown again", () => {
  const { root, state, stop } = mount();
  expect(state.calls).toBe(0);
  tickTimer();
  expect(state.calls).toBe(1);
  // An ordinary resize with nothing owed must not fetch.
  resized();
  expect(state.calls).toBe(1);

  root.current.offsetParent = null;
  tickTimer();
  tickTimer();
  resized();
  expect(state.calls).toBe(1);

  root.current.offsetParent = {};
  resized();
  resized();
  expect(state.calls).toBe(2);

  doc.visibilityState = "hidden";
  tickTimer();
  expect(state.calls).toBe(2);
  doc.visibilityState = "visible";
  visibilityChanged();
  expect(state.calls).toBe(3);

  stopped = 0;
  stop();
  expect(stopped).toBe(3);
});

test("runNow runs at once when shown and waits for the root when hidden", () => {
  expect(mount(true).state.calls).toBe(1);

  const root = { current: { offsetParent: null as object | null } };
  let calls = 0;
  pollWhileShown(root as never, () => calls++, 1000, true);
  expect(calls).toBe(0);
  root.current.offsetParent = {};
  resized();
  expect(calls).toBe(1);
});

test("watchShown reports the first state and then only changes", () => {
  doc.visibilityState = "visible";
  const root = { current: { offsetParent: {} as object | null } };
  const seen: boolean[] = [];
  const stop = watchShown(root as never, (shown) => seen.push(shown));
  expect(seen).toEqual([true]);
  // A resize that leaves it on screen is not a change.
  resized();
  expect(seen).toEqual([true]);

  root.current.offsetParent = null;
  resized();
  resized();
  expect(seen).toEqual([true, false]);

  root.current.offsetParent = {};
  resized();
  expect(seen).toEqual([true, false, true]);

  doc.visibilityState = "hidden";
  visibilityChanged();
  doc.visibilityState = "visible";
  visibilityChanged();
  expect(seen).toEqual([true, false, true, false, true]);

  stopped = 0;
  stop();
  expect(stopped).toBe(3);
});

test("watchShown finds the root shown again without a resize", () => {
  const root = { current: { offsetParent: null as object | null } };
  const seen: boolean[] = [];
  watchShown(root as never, (shown) => seen.push(shown));
  expect(seen).toEqual([false]);
  tickTimer();
  expect(seen).toEqual([false]);

  // The resize that should have announced this never came.
  root.current.offsetParent = {};
  tickTimer();
  expect(seen).toEqual([false, true]);

  // While shown the timer reads nothing: a missed hide only costs renders.
  root.current.offsetParent = null;
  tickTimer();
  expect(seen).toEqual([false, true]);
});

test("watchShown starts hidden for a root that is not mounted", () => {
  const seen: boolean[] = [];
  watchShown({ current: null }, (shown) => seen.push(shown));
  expect(seen).toEqual([false]);
});
