import { expect, test } from "bun:test";
import { MAX_PRONOUNS_LENGTH } from "../config/constants";
import { cleanPronouns } from "./pronouns";

test("trims, collapses whitespace and strips control characters", () => {
  expect(cleanPronouns("  she / her ")).toEqual({ value: "she / her" });
  expect(cleanPronouns("they\n\tthem")).toEqual({ value: "they them" });
  expect(cleanPronouns("he​/him")).toEqual({ value: "he /him" });
});

test("empty or whitespace-only clears it", () => {
  expect(cleanPronouns("")).toEqual({ value: null });
  expect(cleanPronouns(" \n ")).toEqual({ value: null });
});

test("the limit applies after cleaning", () => {
  expect(cleanPronouns("a".repeat(MAX_PRONOUNS_LENGTH))).toEqual({ value: "a".repeat(MAX_PRONOUNS_LENGTH) });
  expect(cleanPronouns("a".repeat(MAX_PRONOUNS_LENGTH + 1))).toEqual({ tooLong: true });
  expect(cleanPronouns(`   ${"a".repeat(MAX_PRONOUNS_LENGTH)}   `)).toEqual({ value: "a".repeat(MAX_PRONOUNS_LENGTH) });
});
