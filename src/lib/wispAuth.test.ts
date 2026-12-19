import { afterEach, describe, expect, test } from "bun:test";
import {
  _resetWispAuthCache,
  attachWispToken,
  authorizeWispUrl,
  getWispToken,
  isWispVerifying,
  stripWispToken,
  ticketOutcome,
  subscribeWispVerifying,
} from "./wispAuth";
import { WISP_WIRE_TYPE, decodeWispReq, encodeWispRes } from "./wispWire";

const SAMPLE_TOK = `${"a".repeat(52)}.${"b".repeat(43)}`;
const origFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = origFetch;
  _resetWispAuthCache();
});

describe("wispAuth", () => {
  test("reports a check in progress only while a ticket waits on one", async () => {
    const states: boolean[] = [];
    const off = subscribeWispVerifying(() => states.push(isWispVerifying()));
    const answer = (status: number, body: unknown) =>
      (async () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch;

    // A ticket handed over at once never shows the notice.
    globalThis.fetch = answer(200, { status: "ok", token: SAMPLE_TOK, exp: Date.now() + 30 * 60_000 });
    expect(await getWispToken()).toBe(SAMPLE_TOK);
    expect(states).toEqual([]);

    // The server asks for a check: on while it runs, off again however it ends
    // (there is no page to run it in here, so it ends without a pass).
    _resetWispAuthCache();
    globalThis.fetch = answer(401, { error: "Verification required", check: "wisp" });
    await getWispToken().catch(() => null);
    off();
    expect(states).toEqual([true, false]);
    expect(isWispVerifying()).toBe(false);
  });

  test("attachWispToken and stripWispToken always preserve a trailing slash", () => {
    const withTok = attachWispToken("wss://girlspreples.org/wi/", SAMPLE_TOK);
    expect(withTok).toBe(`wss://girlspreples.org/wi/s/${SAMPLE_TOK}/`);
    expect(withTok.endsWith("/")).toBe(true);
    // Re-attaching replaces the old token cleanly instead of nesting /s/.../s/...
    const tok2 = `${"c".repeat(52)}.${"d".repeat(43)}`;
    expect(attachWispToken(withTok, tok2)).toBe(`wss://girlspreples.org/wi/s/${tok2}/`);
    expect(stripWispToken(withTok)).toBe("wss://girlspreples.org/wi/");
  });

  test("caches valid tickets and skips backend calls when server reports status off", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response(
        JSON.stringify({ status: "ok", token: SAMPLE_TOK, exp: Date.now() + 30 * 60_000 }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    expect(await getWispToken()).toBe(SAMPLE_TOK);
    expect(await getWispToken()).toBe(SAMPLE_TOK);
    expect(calls).toBe(1);

    // Force refresh bypasses the cache.
    expect(await getWispToken(true)).toBe(SAMPLE_TOK);
    expect(calls).toBe(2);

    // Backend off caches the backoff so repeated calls do not spam the API.
    _resetWispAuthCache();
    calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response(JSON.stringify({ status: "off" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    expect(await getWispToken()).toBeNull();
    expect(await getWispToken()).toBeNull();
    expect(calls).toBe(1);
  });

  test("authorizeWispUrl leaves unmanaged third-party wisp servers untouched", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response(
        JSON.stringify({ status: "ok", token: SAMPLE_TOK, exp: Date.now() + 30 * 60_000 }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    expect(await authorizeWispUrl("wss://third-party.example/wisp/", { managed: false })).toBe(
      "wss://third-party.example/wisp/",
    );
    expect(calls).toBe(0);

    expect(await authorizeWispUrl("wss://girlspreples.org/wi/", { managed: true })).toBe(
      `wss://girlspreples.org/wi/s/${SAMPLE_TOK}/`,
    );
    expect(calls).toBe(1);
  });

  test("sends masked protobuf requests and decodes HTTP 200 protobuf ticket responses", async () => {
    const seenCt: string[] = [];
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const h = (init?.headers ?? {}) as Record<string, string>;
      seenCt.push(h["Content-Type"] ?? "");
      expect(decodeWispReq(init?.body as Uint8Array)).toEqual({});
      return new Response(Buffer.from(encodeWispRes({ status: "ok", token: SAMPLE_TOK, exp: Date.now() + 30 * 60_000 })), {
        status: 200,
        headers: { "content-type": WISP_WIRE_TYPE },
      });
    }) as unknown as typeof fetch;

    expect(await getWispToken()).toBe(SAMPLE_TOK);
    expect(seenCt).toEqual([WISP_WIRE_TYPE]);
  });

  test("says why a ticket could not be had", async () => {
    const json = (status: number, body: unknown) =>
      (async () =>
        new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
    const outcomeFor = async (f: typeof fetch) => {
      _resetWispAuthCache();
      globalThis.fetch = f;
      await getWispToken();
      return ticketOutcome();
    };

    expect(ticketOutcome()).toEqual({ state: "unknown" });
    expect(await outcomeFor(json(200, { status: "ok", token: SAMPLE_TOK, exp: Date.now() + 30 * 60_000 }))).toEqual({ state: "ok" });
    expect(await outcomeFor(json(200, { status: "off" }))).toEqual({ state: "off" });
    expect(await outcomeFor((async () => { throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch)).toEqual({ state: "failed", why: "network" });
    expect(await outcomeFor(json(403, { error: "Verification failed", status: "fail" }))).toEqual({ state: "failed", why: "denied" });
    expect(await outcomeFor(json(502, { error: "bad gateway" }))).toEqual({ state: "failed", why: "garbled" });
    expect(await outcomeFor((async () => new Response("<html>blocked</html>", { status: 200, headers: { "content-type": "text/html" } })) as unknown as typeof fetch)).toEqual({ state: "failed", why: "garbled" });
    // The check was asked for and could not be run (there is no page here to run it in).
    expect(await outcomeFor(json(401, { error: "Verification required", check: "wisp" }))).toEqual({ state: "failed", why: "incomplete" });
  });

  test("a ticket that could not be had is not asked for again at once, unless forced", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    await getWispToken();
    await getWispToken();
    expect(calls).toBe(1);
    await getWispToken(true);
    expect(calls).toBe(2);
  });
});
