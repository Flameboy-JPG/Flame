import { expect, test } from "bun:test";
import { createFormTrace } from "./formTrace";

test("counts keys, pastes, focuses and pointer moves, and times the first input", async () => {
  const trace = createFormTrace();
  trace.onFocusCapture();
  trace.onFocusCapture();
  expect(trace.snapshot().t0).toBe(-1);
  await Bun.sleep(5);
  trace.onKeyDownCapture();
  trace.onKeyDownCapture();
  trace.onPaste();
  trace.onPointerMove();
  const snap = trace.snapshot();
  expect(snap).toMatchObject({ kd: 2, pc: 1, fc: 2, pm: 1, it: 0 });
  expect(snap.t0).toBeGreaterThanOrEqual(4);
  expect(snap.t1).toBeGreaterThanOrEqual(snap.t0);
});

test("a paste alone counts as the first input without counting as a key", () => {
  const trace = createFormTrace();
  trace.onPaste();
  const snap = trace.snapshot();
  expect(snap.kd).toBe(0);
  expect(snap.pc).toBe(1);
  expect(snap.t0).toBeGreaterThanOrEqual(0);
});

test("pointer moves stop counting at 50", () => {
  const trace = createFormTrace();
  for (let i = 0; i < 500; i++) trace.onPointerMove();
  expect(trace.snapshot().pm).toBe(50);
});

test("it comes from the submit event, React's or a native one", () => {
  const trace = createFormTrace();
  expect(trace.snapshot({ nativeEvent: { isTrusted: true } }).it).toBe(1);
  expect(trace.snapshot({ nativeEvent: { isTrusted: false } }).it).toBe(0);
  expect(trace.snapshot({ isTrusted: true }).it).toBe(1);
  expect(trace.snapshot().it).toBe(0);
});
