import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { ProxyFault } from "./faults";

// A fresh copy of the module per test: it keeps what it has reported.
let n = 0;
const load = () => import(`./faultLog.ts?case=${n++}`) as Promise<typeof import("./faultLog")>;

const sent: { url: string; body: Record<string, unknown> }[] = [];
const heard: (null | { code: string; tag: string; report: string; retrying: boolean })[] = [];
const origFetch = globalThis.fetch;
const hadWindow = "window" in globalThis;
let warn: ReturnType<typeof spyOn>;

beforeEach(() => {
  sent.length = 0;
  heard.length = 0;
  warn = spyOn(console, "warn").mockImplementation(() => {});
  globalThis.fetch = (async (url: string, init: { body: string }) => {
    sent.push({ url, body: JSON.parse(init.body) });
    return new Response(null, { status: 202 });
  }) as unknown as typeof fetch;
  const target = new EventTarget();
  (globalThis as unknown as { window: unknown }).window = Object.assign(target, {
    dispatchEvent: target.dispatchEvent.bind(target),
  });
  target.addEventListener("cherri:proxy-fault", (e) => heard.push((e as CustomEvent).detail));
});

afterEach(() => {
  globalThis.fetch = origFetch;
  warn.mockRestore();
  if (!hadWindow) delete (globalThis as { window?: unknown }).window;
});

test("a failure of the proxy itself raises the notice and is reported without any address", async () => {
  const { recordFault } = await load();
  const f = new ProxyFault("RL01", "websocket did not open", { transport: "epoxy", ticket: "attached" });
  recordFault(f, { url: "https://example.com/secret", retrying: true });
  expect(heard).toHaveLength(1);
  expect(heard[0]).toMatchObject({ code: "RL01", retrying: true });
  expect(heard[0]!.tag).toBe(`CH-RL01-${f.ref}`);
  expect(heard[0]!.report).toContain("site: example.com");
  expect(sent).toEqual([
    { url: "/api/diag/net", body: { code: "RL01", ref: f.ref, transport: "epoxy", ticket: "attached" } },
  ]);
});

test("a failure of one site's page is reported but does not raise the notice", async () => {
  const { recordFault } = await load();
  recordFault(new ProxyFault("DN01"));
  expect(heard).toHaveLength(0);
  expect(sent).toHaveLength(1);
});

test("the same code twice in a row is one notice, and one report a minute", async () => {
  const { recordFault, recentFaults } = await load();
  recordFault(new ProxyFault("RL03"));
  recordFault(new ProxyFault("RL03"));
  recordFault(new ProxyFault("RL03"));
  expect(heard).toHaveLength(1);
  expect(sent).toHaveLength(1);
  // Both still kept for the console.
  expect(recentFaults()).toHaveLength(3);
});

test("a page reports at most eight times", async () => {
  const { recordFault } = await load();
  const codes = ["RL01", "RL02", "RL03", "RL04", "RL05", "DN01", "NT01", "NT02", "NT03", "NT04"] as const;
  for (const code of codes) recordFault(new ProxyFault(code));
  expect(sent).toHaveLength(8);
});

test("clearing tells the notice to go", async () => {
  const { recordFault, clearFault } = await load();
  recordFault(new ProxyFault("SW03"));
  clearFault();
  expect(heard.at(-1)).toBeNull();
});
