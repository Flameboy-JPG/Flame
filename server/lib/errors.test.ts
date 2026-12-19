import { afterAll, beforeAll, expect, test } from "bun:test";
import { alertOps } from "./errors";

const realFetch = globalThis.fetch;
const realWebhook = process.env.ALERT_WEBHOOK_URL;
const URL = "https://hooks.example.test/secret-path";
const posts: { url: string; content: string }[] = [];
let down = false;

beforeAll(() => {
  process.env.ALERT_WEBHOOK_URL = URL;
  globalThis.fetch = (async (url: string, init?: { body?: string }) => {
    if (down) throw new Error("network down");
    posts.push({ url, content: JSON.parse(init?.body ?? "{}").content });
    return new Response("ok");
  }) as unknown as typeof fetch;
});

afterAll(() => {
  globalThis.fetch = realFetch;
  if (realWebhook === undefined) delete process.env.ALERT_WEBHOOK_URL;
  else process.env.ALERT_WEBHOOK_URL = realWebhook;
});

const flush = () => new Promise((r) => setTimeout(r, 5));

// The dedupe map and the 5-per-5-minutes window are module state, so these two
// tests share one budget: the first spends 1 of the 5, the second the rest.
test("alertOps swallows a failing webhook", async () => {
  down = true;
  expect(() => alertOps("Webhook down", "body")).not.toThrow();
  await flush();
  down = false;
  expect(posts).toHaveLength(0);
});

test("alertOps posts once per incident, masks IPs and secrets, and stops at the cap", async () => {
  alertOps("Signup spike", "23 signups in 10 minutes");
  alertOps("Signup spike", "23 signups in 10 minutes");
  await flush();
  expect(posts).toHaveLength(1);
  expect(posts[0].url).toBe(URL);
  expect(posts[0].content).toContain("**Signup spike**");
  expect(posts[0].content).toContain("23 signups in 10 minutes");

  alertOps(
    "Leaky",
    "from 203.0.113.42 and 2001:db8::1234 and 2001:db8:0:0:0:0:0:1 at 12:34:56 token=abc123 password: hunter2",
  );
  await flush();
  const leaky = posts[1].content;
  expect(leaky).not.toContain("203.0.113.42");
  expect(leaky).not.toContain("2001:db8");
  expect(leaky).not.toContain("abc123");
  expect(leaky).not.toContain("hunter2");
  expect(leaky).toContain("12:34:56");
  expect(leaky).not.toContain("hooks.example.test");

  // Three of the five slots are gone (the failed one counts); two more fit.
  for (let i = 0; i < 6; i++) alertOps("Burst", `incident ${i}`);
  await flush();
  expect(posts).toHaveLength(4);

  expect(() => alertOps(undefined as unknown as string, null as unknown as string)).not.toThrow();
});
