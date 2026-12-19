import { expect, test } from "bun:test";
import { framesToCheck, moderateStill, moderateTextOmni } from "./imageModeration";

const png = Buffer.from("fake");
const ok = (scores: Record<string, number>) =>
  new Response(JSON.stringify({ results: [{ category_scores: scores }] }), { status: 200 });

/** A fetch stand-in that answers from a list and records which key asked. */
function fakeFetch(answers: (() => Response | Promise<Response>)[]) {
  const keys: string[] = [];
  const impl = async (_url: string, init: RequestInit) => {
    keys.push(String((init.headers as Record<string, string>).Authorization).replace("Bearer ", ""));
    const next = answers.shift();
    if (!next) throw new Error("no more answers");
    return next();
  };
  return { impl, keys };
}

test("animations are checked at the first, middle and last frame", () => {
  expect(framesToCheck(1)).toEqual([0]);
  expect(framesToCheck(2)).toEqual([0, 1]);
  expect(framesToCheck(10)).toEqual([0, 4, 9]);
  expect(framesToCheck(0)).toEqual([0]);
});

test("scores at or over the threshold reject, naming the category", async () => {
  const { impl } = fakeFetch([() => ok({ sexual: 0.93, violence: 0.1 })]);
  const r = await moderateStill(png, 0.55, ["a"], impl);
  expect(r.flagged).toBe(true);
  expect(r.unavailable).toBeUndefined();
  expect(r.reason).toContain("sexual");
  const clean = fakeFetch([() => ok({ sexual: 0.01 })]);
  expect(await moderateStill(png, 0.55, ["a"], clean.impl)).toEqual({ flagged: false });
});

test("keys take turns, and a failing key hands over to the other", async () => {
  const turns = fakeFetch([() => ok({}), () => ok({ sexual: 0 }), () => ok({ sexual: 0 })]);
  // The first answer has no scores, so it counts as a failure and retries.
  await moderateStill(png, 0.5, ["one", "two"], turns.impl);
  await moderateStill(png, 0.5, ["one", "two"], turns.impl);
  expect(turns.keys.length).toBe(3);
  expect(new Set(turns.keys)).toEqual(new Set(["one", "two"]));

  const limited = fakeFetch([
    () => new Response("rate limited", { status: 429 }),
    () => ok({ violence: 0.2 }),
  ]);
  expect(await moderateStill(png, 0.5, ["one", "two"], limited.impl)).toEqual({ flagged: false });
  expect(limited.keys[0]).not.toBe(limited.keys[1]);
});

test("no answer from either key is 'unavailable', never a verdict", async () => {
  const down = fakeFetch([
    () => {
      throw new Error("offline");
    },
    () => new Response("bad key", { status: 401 }),
  ]);
  const r = await moderateStill(png, 0.5, ["one", "two"], down.impl);
  expect(r).toMatchObject({ flagged: true, unavailable: true });
  expect(r.reason).toContain("401");
  expect(await moderateStill(png, 0.5, [], down.impl)).toMatchObject({ unavailable: true });
});

test("a 400 is about the image, so the other key isn't tried", async () => {
  const bad = fakeFetch([() => new Response("unsupported image", { status: 400 })]);
  const r = await moderateStill(png, 0.5, ["one", "two"], bad.impl);
  expect(r).toMatchObject({ flagged: true, unavailable: true });
  expect(bad.keys.length).toBe(1);
});

test("text gets its sexual, minors and hate scores, sent as plain text input", async () => {
  let sent: unknown;
  const impl = async (_url: string, init: RequestInit) => {
    sent = JSON.parse(String(init.body));
    return ok({ sexual: 0.71, "sexual/minors": 0.04, hate: 0.3, "hate/threatening": 0.6, violence: 0.9 });
  };
  const text = `omni scores ${Math.random()}`;
  expect(await moderateTextOmni(text, ["a"], impl)).toEqual({ sexual: 0.71, minors: 0.04, hate: 0.6 });
  expect(sent).toMatchObject({ model: "omni-moderation-latest", input: text });
});

test("text with no answer is null, and only answers are cached", async () => {
  const text = `omni cache ${Math.random()}`;
  const down = fakeFetch([() => new Response("down", { status: 503 }), () => new Response("down", { status: 503 })]);
  expect(await moderateTextOmni(text, ["one", "two"], down.impl)).toBeNull();
  expect(await moderateTextOmni(text, [], down.impl)).toBeNull();
  const thrown = fakeFetch([() => Promise.reject(new Error("offline"))]);
  expect(await moderateTextOmni(text, ["a"], thrown.impl)).toBeNull();

  const once = fakeFetch([() => ok({ sexual: 0.2, "sexual/minors": 0 })]);
  expect(await moderateTextOmni(text, ["a"], once.impl)).toEqual({ sexual: 0.2, minors: 0, hate: 0 });
  // The fake has no answers left, so a second fetch would be a null.
  expect(await moderateTextOmni(text, ["a"], once.impl)).toEqual({ sexual: 0.2, minors: 0, hate: 0 });
  expect(once.keys.length).toBe(1);
});

test("a text check that hangs gives up after two seconds", async () => {
  const hang = async (_url: string, init: RequestInit) =>
    new Promise<Response>((_, reject) => {
      // As fetch does: an already-aborted signal rejects at once.
      if (init.signal?.aborted) return reject(new Error("aborted"));
      init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    });
  const started = Date.now();
  expect(await moderateTextOmni(`omni hang ${Math.random()}`, ["one", "two"], hang)).toBeNull();
  expect(Date.now() - started).toBeLessThan(3_000);
});
