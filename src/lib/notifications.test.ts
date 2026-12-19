import { afterEach, expect, test } from "bun:test";
import { mentionTitle, unsubscribePush } from "./notifications";

test("titles name the sender, the kind of ping and the room", () => {
  expect(mentionTitle({ room: "general", from: "sam" })).toBe("@sam mentioned you in #general");
  expect(mentionTitle({ room: "general", from: "sam", staff: true })).toBe(
    "@sam pinged staff in #general",
  );
  expect(mentionTitle({ room: "news", from: "sam", everyone: true })).toBe(
    "@sam pinged everyone in #news",
  );
  expect(mentionTitle({ room: "news" })).toBe("Someone mentioned you in #news");
});

const g = globalThis as Record<string, unknown>;
const GLOBALS = ["window", "navigator", "localStorage", "fetch"];
const original = GLOBALS.map((key) => [key, Object.getOwnPropertyDescriptor(g, key)] as const);
afterEach(() => {
  for (const [key, descriptor] of original) {
    if (descriptor) Object.defineProperty(g, key, descriptor);
    else delete g[key];
  }
});

// A browser with one push subscription, and a record of what was done to it.
function fakeBrowser(opts: { token: string | null; subscribed?: boolean; offline?: boolean }) {
  const seen = { unsubscribed: 0, requests: [] as { url: string; init: RequestInit }[] };
  const sub = {
    endpoint: "https://push.example/abc",
    unsubscribe: async () => {
      seen.unsubscribed++;
      return true;
    },
  };
  const stubs: Record<string, unknown> = {
    window: { PushManager: class {} },
    navigator: {
      serviceWorker: {
        getRegistration: async () => ({
          pushManager: { getSubscription: async () => (opts.subscribed === false ? null : sub) },
        }),
      },
    },
    localStorage: { getItem: () => opts.token },
    fetch: async (url: string, init: RequestInit) => {
      seen.requests.push({ url, init });
      if (opts.offline) throw new TypeError("Failed to fetch");
      return new Response(JSON.stringify({ ok: true }));
    },
  };
  // defineProperty, not assignment: Bun's own `navigator` is a getter.
  for (const [key, value] of Object.entries(stubs))
    Object.defineProperty(g, key, { value, configurable: true, writable: true });
  return seen;
}

test("unsubscribing drops the browser subscription and the server's row for it", async () => {
  const seen = fakeBrowser({ token: "tok" });
  await unsubscribePush();
  expect(seen.unsubscribed).toBe(1);
  expect(seen.requests).toHaveLength(1);
  const [{ url, init }] = seen.requests;
  expect(url).toBe("/api/push/subscribe");
  expect(init.method).toBe("DELETE");
  expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
  expect(JSON.parse(String(init.body))).toEqual({ endpoint: "https://push.example/abc" });
});

test("a failed request still leaves the browser unsubscribed, and never throws", async () => {
  const seen = fakeBrowser({ token: "tok", offline: true });
  await unsubscribePush();
  expect(seen.unsubscribed).toBe(1);
});

test("nothing is requested without a subscription or without a session", async () => {
  const none = fakeBrowser({ token: "tok", subscribed: false });
  await unsubscribePush();
  expect(none.unsubscribed).toBe(0);
  expect(none.requests).toEqual([]);

  const signedOut = fakeBrowser({ token: null });
  await unsubscribePush();
  expect(signedOut.unsubscribed).toBe(1);
  expect(signedOut.requests).toEqual([]);
});
