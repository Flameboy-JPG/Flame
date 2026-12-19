import { expect, test } from "bun:test";
import { mergeParticipants, type VoiceParticipant } from "./use-voice";

const p = (id: string, extra: Partial<VoiceParticipant> = {}): VoiceParticipant => ({
  id,
  username: id,
  avatar: "",
  speaking: false,
  muted: false,
  serverMuted: false,
  isLocal: false,
  volume: 100,
  ...extra,
});

test("an identical roster keeps the previous array", () => {
  const prev = [p("a"), p("b")];
  expect(mergeParticipants(prev, [p("a"), p("b")])).toBe(prev);
});

test("only the participant who changed gets a new object", () => {
  const prev = [p("a"), p("b"), p("c")];
  const next = mergeParticipants(prev, [p("a"), p("b", { speaking: true }), p("c")]);
  expect(next).not.toBe(prev);
  expect(next[0]).toBe(prev[0]);
  expect(next[1]).not.toBe(prev[1]);
  expect(next[1].speaking).toBe(true);
  expect(next[2]).toBe(prev[2]);
});

test("someone joining, leaving or swapping places is a change", () => {
  const prev = [p("a"), p("b")];
  expect(mergeParticipants(prev, [p("a"), p("b"), p("c")]).map((x) => x.id)).toEqual(["a", "b", "c"]);
  expect(mergeParticipants(prev, [p("a")]).map((x) => x.id)).toEqual(["a"]);
  const swapped = mergeParticipants(prev, [p("b"), p("a")]);
  expect(swapped.map((x) => x.id)).toEqual(["b", "a"]);
  expect(swapped[0]).toBe(prev[1]);
});
