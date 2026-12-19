import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { ProxyTransport, RawHeaders } from "@mercuryworkshop/proxy-transports";
import { guardTransport } from "./guard";
import { ProxyFault } from "./faults";
import { recentFaults } from "./faultLog";

const NAV: RawHeaders = [["accept", "text/html,application/xhtml+xml"]];
const SCRIPT: RawHeaders = [["accept", "*/*"]];
const url = new URL("https://example.com/");

function fake(fail: unknown, extra: Record<string, unknown> = {}) {
  const calls = { request: 0 };
  const inner = {
    ready: true,
    init: async () => {},
    connect: () => [() => {}, () => {}] as [() => void, () => void],
    request: async () => {
      calls.request++;
      if (fail instanceof Function) return fail();
      if (fail) throw fail;
      return { body: "ok", headers: [] as RawHeaders, status: 200, statusText: "OK" };
    },
    ...extra,
  } as unknown as ProxyTransport;
  return { inner, calls };
}

const ctx = () => ({ transport: "epoxy" as const, ticket: "attached" as const });
let warn: ReturnType<typeof spyOn>;
beforeEach(() => {
  warn = spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

const asText = async (b: unknown) => (typeof b === "string" ? b : "");

describe("guardTransport", () => {
  test("passes a good answer through untouched", async () => {
    const { inner } = fake(null);
    const t = guardTransport(inner, { context: ctx });
    const res = await t.request(url, "GET", null, NAV, undefined);
    expect(res.status).toBe(200);
    expect(res.body).toBe("ok");
  });

  test("a page that failed becomes an error page with the code in it", async () => {
    const { inner } = fake(new Error("Hyper client: hyper_util::client::legacy::Error(Connect, Wisp(MuxTaskEnded))"));
    const t = guardTransport(inner, { context: ctx });
    const res = await t.request(url, "GET", null, NAV, undefined);
    expect(res.status).toBe(502);
    expect(res.headers).toContainEqual(["content-type", "text/html; charset=utf-8"]);
    const html = await asText(res.body);
    expect(html).toContain("CH-RL03-");
    expect(html).toContain("example.com");
  });

  test("a script that failed throws the coded error, which the worker's text carries", async () => {
    const { inner } = fake(new Error("Stream creation failed due to destination refusing connection"));
    const t = guardTransport(inner, { context: ctx });
    const err = await t.request(url, "GET", null, SCRIPT, undefined).catch((e) => e);
    expect(err).toBeInstanceOf(ProxyFault);
    expect(err.code).toBe("NT02");
    expect(err.message).toStartWith("[CH-NT02]");
  });

  test("a request the page gave up on is not a fault", async () => {
    const ctl = new AbortController();
    ctl.abort();
    const before = recentFaults().length;
    const { inner } = fake(new DOMException("aborted", "AbortError"));
    const t = guardTransport(inner, { context: ctx });
    await expect(t.request(url, "GET", null, NAV, ctl.signal)).rejects.toThrow("aborted");
    expect(recentFaults().length).toBe(before);
  });

  test("a page that never answers gets TO01 instead of waiting for ever", async () => {
    const { inner } = fake(() => new Promise(() => {}));
    const t = guardTransport(inner, { context: ctx, navTimeoutMs: 20 });
    const res = await t.request(url, "GET", null, NAV, undefined);
    expect(res.status).toBe(502);
    expect(await asText(res.body)).toContain("CH-TO01-");
  });

  test("a script is never timed out", async () => {
    const { inner } = fake(
      () => new Promise((resolve) => setTimeout(() => resolve({ body: "late", headers: [], status: 200, statusText: "OK" }), 60)),
    );
    const t = guardTransport(inner, { context: ctx, navTimeoutMs: 10 });
    const res = await t.request(url, "GET", null, SCRIPT, undefined);
    expect(res.body).toBe("late");
  });

  test("the ticket state is read when the request fails, not when the guard was made", async () => {
    let ticket: "attached" | "missing" = "attached";
    const { inner } = fake(new Error('WebSocketConnectFailed("websocket did not open")'));
    const t = guardTransport(inner, { context: () => ({ transport: "epoxy", ticket, ticketFault: "TK02" }) });
    expect(await t.request(url, "GET", null, SCRIPT, undefined).catch((e) => e.code)).toBe("RL02");
    ticket = "missing";
    expect(await t.request(url, "GET", null, SCRIPT, undefined).catch((e) => e.code)).toBe("TK02");
  });

  test("the OpenSSL transport's 'error code 7' is the relay's when the relay does not open", async () => {
    const err = new TypeError("Request failed with error code 7: Could not connect to server");
    const { inner } = fake(err, { wisp: "wss://relay.invalid/" });
    const make = (verdict: "open" | "failed") =>
      guardTransport(inner, {
        context: () => ({ transport: "openssl", ticket: "none" }),
        probe: async () => verdict,
      });
    expect(await make("failed").request(url, "GET", null, SCRIPT, undefined).catch((e) => e.code)).toBe("RL01");
    expect(await make("open").request(url, "GET", null, SCRIPT, undefined).catch((e) => e.code)).toBe("NT02");
  });

  test("other members of the transport still work through the wrapper", async () => {
    const { inner } = fake(null, { wisp: "wss://relay.invalid/" });
    const t = guardTransport(inner, { context: ctx }) as ProxyTransport & { wisp: string };
    expect(t.wisp).toBe("wss://relay.invalid/");
    expect(t.ready).toBe(true);
    await t.init();
  });
});
