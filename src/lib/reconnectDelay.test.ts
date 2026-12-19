import { describe, expect, test } from "bun:test";
import { reconnectDelay } from "./reconnectDelay";

describe("reconnectDelay", () => {
  test("backs off exponentially with a bounded spread", () => {
    expect(reconnectDelay(1006, 0, 0)).toBe(500);
    expect(reconnectDelay(1006, 0, 1)).toBe(1500);
    expect(reconnectDelay(1006, 2, 0.5)).toBe(4000);
  });

  test("caps the base at 15 seconds for a socket that has worked", () => {
    expect(reconnectDelay(1006, 10, 0)).toBe(7500);
    expect(reconnectDelay(1006, 10, 1)).toBe(22_500);
    expect(reconnectDelay(1006, 10, 0.5, true)).toBe(15_000);
  });

  test("a socket that never worked backs off to a minute", () => {
    expect(reconnectDelay(1006, 2, 0.5, false)).toBe(4000);
    expect(reconnectDelay(1006, 5, 0.5, false)).toBe(32_000);
    expect(reconnectDelay(1006, 6, 0.5, false)).toBe(60_000);
    expect(reconnectDelay(1006, 30, 0.5, false)).toBe(60_000);
  });

  test("a service restart waits longer on the first attempt", () => {
    expect(reconnectDelay(1012, 0, 0)).toBe(1500);
    expect(reconnectDelay(1012, 0, 1)).toBe(4500);
  });

  test("two clients rarely pick the same delay", () => {
    const a = reconnectDelay(1012, 0, 0.1);
    const b = reconnectDelay(1012, 0, 0.9);
    expect(a).not.toBe(b);
  });
});
