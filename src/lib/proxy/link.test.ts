import { afterEach, describe, expect, test } from "bun:test";
import { _resetWispAuthCache } from "../wispAuth";
import { linkOrder, openLink, relayKind, ticketContext, validRelayUrl } from "./link";

afterEach(_resetWispAuthCache);

describe("linkOrder", () => {
  test("the chosen transport first, the other as the fallback", () => {
    expect(linkOrder("epoxy")).toEqual(["epoxy", "libcurl"]);
    expect(linkOrder("libcurl")).toEqual(["libcurl", "epoxy"]);
  });
});

describe("validRelayUrl", () => {
  test("ws or wss, a host, and the trailing slash both transports insist on", () => {
    expect(validRelayUrl("wss://relay.example/")).toBe(true);
    expect(validRelayUrl("ws://127.0.0.1:9998/")).toBe(true);
    expect(validRelayUrl("wss://relay.example/socket/")).toBe(true);
    expect(validRelayUrl("wss://relay.example/socket/s/abc.def/")).toBe(true);
  });

  test("everything else", () => {
    expect(validRelayUrl("")).toBe(false);
    expect(validRelayUrl("wss://relay.example")).toBe(false);
    expect(validRelayUrl("wss://relay.example/socket")).toBe(false);
    expect(validRelayUrl("https://relay.example/")).toBe(false);
    expect(validRelayUrl("relay.example/")).toBe(false);
    expect(validRelayUrl("wss://re lay.example/")).toBe(false);
    expect(validRelayUrl("wss:///")).toBe(false);
  });
});

describe("ticketContext", () => {
  test("a relay the person typed in has no ticket in it", () => {
    expect(ticketContext("wss://relay.example/")).toEqual({ ticket: "none" });
  });
  test("relayKind calls an address that is not ours custom", () => {
    expect(relayKind("wss://relay.example/")).toBe("custom");
  });
});

describe("openLink", () => {
  test("an address no transport takes is CF01, and nothing is built", async () => {
    const err = await openLink("epoxy", "wss://relay.example/no-slash").catch((e) => e);
    expect(err.code).toBe("CF01");
    expect(err.message).toStartWith("[CH-CF01]");
    expect((await openLink("libcurl", "").catch((e) => e)).code).toBe("CF01");
  });
});
