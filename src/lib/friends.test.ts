import { afterEach, expect, test } from "bun:test";
import { blockUser, sendFriendRequest } from "./friends";

const g = globalThis as Record<string, unknown>;
const original = { fetch: g.fetch, localStorage: g.localStorage };
afterEach(() => Object.assign(g, original));

type Call = { url: string; init: RequestInit };

// `respond` returning null stands for a request that never reached the server.
function server(respond: () => Response | null) {
  const calls: Call[] = [];
  Object.assign(g, {
    localStorage: { getItem: () => "tok" },
    fetch: async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const res = respond();
      if (!res) throw new TypeError("Failed to fetch");
      return res;
    },
  });
  return calls;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

test("a friend request posts the bare username as the signed-in user", async () => {
  const calls = server(() => json({ success: true }));
  expect(await sendFriendRequest(" @ann ")).toEqual({ ok: true });
  expect(calls).toHaveLength(1);
  expect(calls[0].url).toBe("/api/friends/request");
  expect(calls[0].init.method).toBe("POST");
  expect((calls[0].init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
  expect(JSON.parse(String(calls[0].init.body))).toEqual({ username: "ann" });
});

test("a block goes by id or by username", async () => {
  const calls = server(() => json({ success: true }));
  expect(await blockUser({ userId: "u_1" })).toEqual({ ok: true });
  expect(await blockUser({ username: "ann" })).toEqual({ ok: true });
  expect(calls.map((c) => [c.url, JSON.parse(String(c.init.body))])).toEqual([
    ["/api/blocks", { userId: "u_1" }],
    ["/api/blocks", { username: "ann" }],
  ]);
});

test("a refusal carries the server's reason, and anything else a plain one", async () => {
  server(() => json({ error: "Already friends or pending" }, 409));
  expect(await sendFriendRequest("ann")).toEqual({ ok: false, error: "Already friends or pending" });

  // A proxy's HTML error page, or a body with no usable message.
  server(() => new Response("<html>502</html>", { status: 502 }));
  expect(await sendFriendRequest("ann")).toEqual({
    ok: false,
    error: "Couldn't send the friend request.",
  });
  server(() => json({ error: { code: 1 } }, 500));
  expect(await blockUser({ userId: "u_1" })).toEqual({ ok: false, error: "Couldn't block that user." });

  server(() => null);
  expect(await blockUser({ userId: "u_1" })).toEqual({ ok: false, error: "Couldn't block that user." });
});
