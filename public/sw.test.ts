import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

type Router = {
  shouldRoute: (event: FetchEvent) => boolean;
  route: (event: FetchEvent) => Response;
};

function loadFetchHandler(scramjet: Router): (event: FetchEvent) => void {
  const listeners = new Map<string, EventListener>();
  const source = readFileSync(new URL("./sw.js", import.meta.url), "utf8");
  const run = new Function(
    "navigator",
    "self",
    "importScripts",
    "addEventListener",
    "$sapphireRouter",
    "$scramjetController",
    source,
  );

  run(
    { userAgent: "test" },
    { skipWaiting() {}, clients: { claim() {} } },
    () => {},
    (type: string, listener: EventListener) => listeners.set(type, listener),
    { shouldRoute: () => false, route: () => new Response("sapphire") },
    scramjet,
  );

  return listeners.get("fetch") as (event: FetchEvent) => void;
}

describe("service worker routing", () => {
  test("routes a Scramjet frame request when the app is hosted on jsDelivr", async () => {
    const routed = new Response("proxied");
    const handler = loadFetchHandler({
      shouldRoute: () => true,
      route: () => routed,
    });
    let response: Response | undefined;
    const event = {
      request: new Request(
        "https://cdn.jsdelivr.net/gh/cherriunblocked/svg@main/fn5315/frame/url",
      ),
      respondWith(value: Response) {
        response = value;
      },
    } as unknown as FetchEvent;

    handler(event);

    expect(response).toBe(routed);
    expect(await response?.text()).toBe("proxied");
  });
});
