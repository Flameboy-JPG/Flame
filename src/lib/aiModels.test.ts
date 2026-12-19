import { expect, test } from "bun:test";
import { AI_MODELS, DEFAULT_AI_MODEL, chatModel } from "./aiModels";

test("staff send their pick; everyone else, and stale ids, send the default", () => {
  const sol = AI_MODELS[1].id;
  expect(DEFAULT_AI_MODEL).toBe("dynamic/primary");
  expect(chatModel(sol, true)).toBe(sol);
  expect(chatModel(sol, false)).toBe(DEFAULT_AI_MODEL);
  expect(chatModel("gpt-4o", true)).toBe(DEFAULT_AI_MODEL);
  expect(chatModel(undefined, true)).toBe(DEFAULT_AI_MODEL);
});
