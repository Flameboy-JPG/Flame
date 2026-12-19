import { expect, spyOn, test } from "bun:test";

// constants.ts reads these once at import, so they have to be set first.
process.env.NAVY_API_KEY ||= "test-navy";
process.env.FREEWAY_API_KEY ||= "test-freeway";
const { createAiChatCompletion, providers } = await import("./ai");

test("cloudflare is tried first, then navy, then freeway", () => {
  const names = providers().map((p) => p.name);
  expect(names[0]).toBe("cloudflare");
  expect(names).toEqual(
    ["cloudflare", "navy", "freeway"].filter((n) => names.includes(n)),
  );
});

test("maxTokens goes out as max_tokens, and only when asked for", async () => {
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async () =>
    Response.json({ choices: [{ message: { content: "ok" } }] })) as unknown as typeof fetch);
  try {
    await createAiChatCompletion({ messages: [{ role: "user", content: "hi" }], maxTokens: 1024 });
    await createAiChatCompletion({ messages: [{ role: "user", content: "hi" }] });
    const bodies = fetchSpy.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    expect(bodies[0].max_tokens).toBe(1024);
    expect(bodies[1]).not.toHaveProperty("max_tokens");
  } finally {
    fetchSpy.mockRestore();
  }
});

test("a thinking model's reasoning comes back beside the answer, and out of it", async () => {
  const replies = [
    { content: "a", reasoning_content: "r1" },
    { content: "b", reasoning: "r2" },
    { content: "<think>\nr3\n</think>\n\nc" },
    { content: "d", reasoning: { effort: "low" } },
  ];
  let next = 0;
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async () =>
    Response.json({ choices: [{ message: replies[next++] }] })) as unknown as typeof fetch);
  try {
    const got: [string, string][] = [];
    while (next < replies.length) {
      const { content, reasoning } = await createAiChatCompletion({ messages: [{ role: "user", content: "hi" }] });
      got.push([content, reasoning]);
    }
    expect(got).toEqual([["a", "r1"], ["b", "r2"], ["c", "r3"], ["d", ""]]);
  } finally {
    fetchSpy.mockRestore();
  }
});
