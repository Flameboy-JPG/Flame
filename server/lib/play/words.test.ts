import { expect, test } from "bun:test";
import { randomInt } from "crypto";
import { guestName, newCode, normalizeCode, parseRoll } from "./words";

test("a new code reads back as itself, and has no vowels to spell with", () => {
  for (let i = 0; i < 200; i++) {
    const code = newCode(randomInt);
    expect(normalizeCode(code)).toBe(code);
    expect(code).not.toMatch(/[AEIOUY01]/);
  }
});

test("a typed code is forgiven its case and spacing, but not its length or letters", () => {
  expect(normalizeCode(" ktr-xm ")).toBe("KTRXM");
  expect(normalizeCode("KTRX")).toBeNull();
  expect(normalizeCode("KTRXMM")).toBeNull();
  expect(normalizeCode("KATXM")).toBeNull();
  expect(normalizeCode(null)).toBeNull();
});

test("a guest's name is stable for a browser and changes with a reroll", () => {
  const did = "01890000-0000-7000-8000-000000000000";
  expect(guestName(did, 0)).toBe(guestName(did, 0));
  const names = new Set(Array.from({ length: 20 }, (_, i) => guestName(did, i)));
  expect(names.size).toBeGreaterThan(10);
  for (const name of names) expect(name).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
});

test("a bad reroll count reads as the first name", () => {
  for (const bad of [-1, 1.5, "x", null, undefined, 1e9]) expect(parseRoll(bad)).toBe(0);
  expect(parseRoll("3")).toBe(3);
});
