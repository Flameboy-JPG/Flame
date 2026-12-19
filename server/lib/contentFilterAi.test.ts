import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import * as ai from "../types/ai";
import { classifyDm, classifyWatched, parseDmVerdict, parseWatchVerdict } from "./contentFilterAi";

const completion = spyOn(ai, "createAiChatCompletion");
const reply = (content: string) => completion.mockImplementation(async () => ({ model: "m", content, reasoning: "" }));
// Distinct per test: verdicts are cached by text.
const fresh = (label: string) => `${label} ${Math.random()}`;

afterEach(() => completion.mockReset());
// bun test shares modules across files: a spy left behind breaks theirs.
afterAll(() => completion.mockRestore());

test("a block comes back with its kind, confidence and reason, and only the text is sent", async () => {
  reply('Sure: {"block": true, "kind": "sexual_solicitation", "confidence": 0.93, "reason": "asks for nudes"}');
  const text = fresh("send pics");
  expect(await classifyWatched(text)).toEqual({
    block: true,
    kind: "sexual_solicitation",
    confidence: 0.93,
    reason: "asks for nudes",
  });
  const [input] = completion.mock.calls[0];
  expect(input.temperature).toBe(0);
  // Room for the model to reason and still answer.
  expect(input.maxTokens).toBe(1024);
  expect(input.signal).toBeInstanceOf(AbortSignal);
  expect(input.messages.at(-1)).toEqual({ role: "user", content: text });
  expect(input.messages).toHaveLength(2);
  // Nothing primes the model against the sender, and pornography means sharing or asking for it.
  const prompt = String(input.messages[0].content);
  expect(prompt).not.toContain("under review");
  expect(prompt).toContain("- sharing, linking to or asking for pornography\n");
  expect(prompt).not.toContain("pornography references");
});

test("verdicts are cached by text, and a cached one says so", async () => {
  reply('{"block": true, "kind": "sexual_content", "confidence": 0.9, "reason": "explicit"}');
  const text = fresh("hello there");
  const first = await classifyWatched(text);
  const again = await classifyWatched(text);
  expect(completion).toHaveBeenCalledTimes(1);
  expect(first).not.toHaveProperty("cached");
  expect(again).toEqual({ block: true, kind: "sexual_content", confidence: 0.9, reason: "explicit", cached: true });
  // The cache itself keeps no flag: a third read is the same.
  expect(await classifyWatched(text)).toEqual(again);
});

test("an unreadable reply is no block, never unavailable", async () => {
  for (const content of [
    "I can't help with that.",
    '{"block": true',
    '{"block": "yes", "confidence": 0.99}',
    '{"block": true, "confidence": 7}',
    '{"block": true, "kind": "sexual_content"}',
  ]) {
    reply(content);
    expect(await classifyWatched(fresh("odd reply"))).toMatchObject({ block: false });
  }
  // An unknown kind on a well-formed block is still a block.
  expect(parseWatchVerdict('{"block": true, "kind": "other", "confidence": 0.9, "reason": "x"}')).toMatchObject({
    block: true,
    kind: "sexual_content",
  });
});

test("a failed or timed-out call is unavailable", async () => {
  completion.mockImplementation(async () => {
    throw new DOMException("The operation timed out.", "TimeoutError");
  });
  expect(await classifyWatched(fresh("slow provider"))).toBe("unavailable");
  completion.mockImplementation(async () => {
    throw new ai.AiProviderError("down", 502);
  });
  expect(await classifyWatched(fresh("down provider"))).toBe("unavailable");
});

test("a full queue is unavailable at once", async () => {
  const release: (() => void)[] = [];
  completion.mockImplementation(
    () =>
      new Promise((resolve) => release.push(() => resolve({ model: "m", content: '{"block": false}', reasoning: "" }))),
  );
  // Eight running and sixty-four waiting fill the gate.
  const held = Array.from({ length: 72 }, (_, i) => classifyWatched(fresh(`queued ${i}`)));
  expect(await classifyWatched(fresh("one too many"))).toBe("unavailable");
  // Bounded: a microtask-only loop would also starve the test's own timeout.
  expect(completion.mock.calls.length).toBe(8);
  for (let spins = 0; spins < 10_000 && (release.length || completion.mock.calls.length < 72); spins++) {
    release.shift()?.();
    await Promise.resolve();
  }
  expect((await Promise.all(held)).every((v) => v !== "unavailable" && !v.block)).toBe(true);
});

const good = '{"action":"flag","kinds":["grooming"],"confidence":0.7,"reason":"age probing then secrecy"}';

test("parseDmVerdict reads an exact JSON reply", () => {
  expect(parseDmVerdict(good)).toEqual({ action: "flag", kinds: ["grooming"], confidence: 0.7, reason: "age probing then secrecy" });
  expect(parseDmVerdict("```json\n" + good + "\n```")?.action).toBe("flag");
});

test("parseDmVerdict rejects everything that is not exactly a verdict", () => {
  for (const raw of [
    "",
    "   ",
    "I'm sorry, but I can't help with that.",
    `Sure! ${good}`,
    `${good} hope that helps`,
    '{"action":"maybe","kinds":[],"confidence":0.5,"reason":""}',
    '{"action":"allow","kinds":[],"confidence":2,"reason":""}',
    '{"action":"allow","kinds":[],"reason":""}',
    '{"action":"allow","kinds":"x","confidence":0.5}',
    '{"block":true,"confidence":0.9}',
    "[1]",
    "{not json}",
  ]) {
    expect(parseDmVerdict(raw)).toBeNull();
  }
});

test("classifyDm is unavailable on a refusal, an empty reply and a thrown error", async () => {
  reply("I can't assist with that request.");
  expect(await classifyDm(fresh("explicit"))).toBe("unavailable");
  reply("");
  expect(await classifyDm(fresh("explicit"))).toBe("unavailable");
  completion.mockImplementation(async () => {
    throw new Error("down");
  });
  expect(await classifyDm(fresh("explicit"))).toBe("unavailable");
  expect(await classifyDm("   ")).toBe("unavailable");
});

test("classifyDm pins the gateway, caches good verdicts and never caches a refusal", async () => {
  reply(good);
  const text = fresh("dm");
  const first = await classifyDm(text);
  expect(first).toMatchObject({ action: "flag" });
  const [input] = completion.mock.calls[0];
  expect(input.gatewayModel).toBeTruthy();
  expect(input.temperature).toBe(0);
  expect(await classifyDm(text)).toMatchObject({ action: "flag", cached: true });
  expect(completion).toHaveBeenCalledTimes(1);

  reply("no");
  const other = fresh("dm2");
  expect(await classifyDm(other)).toBe("unavailable");
  reply(good);
  expect(await classifyDm(other)).toMatchObject({ action: "flag" });
});
