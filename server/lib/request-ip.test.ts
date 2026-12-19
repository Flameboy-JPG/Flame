import { describe, expect, test } from "bun:test";
import type { FastifyRequest } from "fastify";
import { ipNetKey, realClientIp } from "./request-ip";

function req(peer: string, headers: Record<string, string>): FastifyRequest {
  return { socket: { remoteAddress: peer }, headers } as unknown as FastifyRequest;
}

describe("realClientIp", () => {
  test("behind our own proxy, the address the proxy sent is the visitor", () => {
    expect(realClientIp(req("127.0.0.1", { "x-real-ip": "203.0.113.7" }))).toBe("203.0.113.7");
    expect(
      realClientIp(req("127.0.0.1", { "cf-connecting-ip": "198.51.100.9", "x-real-ip": "203.0.113.7" })),
    ).toBe("198.51.100.9");
  });

  test("a public peer is not believed about anyone else's address", () => {
    expect(
      realClientIp(req("203.0.113.50", { "cf-connecting-ip": "1.2.3.4", "x-real-ip": "1.2.3.4" })),
    ).toBe("203.0.113.50");
  });

  test("strips TCP ports from CloudFront-Viewer-Address and X-Real-IP", () => {
    expect(realClientIp(req("127.0.0.1", { "x-real-ip": "203.0.113.7:54321" }))).toBe("203.0.113.7");
    expect(
      realClientIp(
        req("127.0.0.1", { "x-real-ip": "2001:0db8:0000:0000:0000:0000:0000:0001:54321" }),
      ),
    ).toBe("2001:0db8:0000:0000:0000:0000:0000:0001");
    expect(realClientIp(req("127.0.0.1", { "x-real-ip": "[2001:db8::1]:54321" }))).toBe("2001:db8::1");
    expect(
      realClientIp(req("127.0.0.1", { "cloudfront-viewer-address": "198.51.100.42:12345" })),
    ).toBe("198.51.100.42");
    // CF-Connecting-IP and X-Real-IP always outrank CloudFront-Viewer-Address so a client behind Cloudflare cannot spoof it.
    expect(
      realClientIp(
        req("127.0.0.1", {
          "cf-connecting-ip": "198.51.100.9",
          "cloudfront-viewer-address": "1.2.3.4:1234",
        }),
      ),
    ).toBe("198.51.100.9");
    expect(
      realClientIp(
        req("127.0.0.1", {
          "x-real-ip": "203.0.113.7",
          "cloudfront-viewer-address": "1.2.3.4:1234",
        }),
      ),
    ).toBe("203.0.113.7");
  });
});

describe("ipNetKey", () => {
  test("IPv4 is itself, a mapped IPv4 is unwrapped in either spelling", () => {
    expect(ipNetKey("203.0.113.7")).toBe("203.0.113.7");
    expect(ipNetKey("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(ipNetKey("::FFFF:cb00:7107")).toBe("203.0.113.7");
  });

  test("IPv6 is its /64, one key however the address is written", () => {
    const key = "2001:0db8:0000:0042::/64";
    expect(ipNetKey("2001:db8:0:42::1")).toBe(key);
    expect(ipNetKey("2001:DB8:0:42:abcd:ef01:2345:6789")).toBe(key);
    expect(ipNetKey("2001:0db8:0000:0042:0000:0000:0000:0001")).toBe(key);
    expect(ipNetKey("2001:db8::42:0:0:1")).toBe("2001:0db8:0000:0000::/64");
    expect(ipNetKey("fe80::1%eth0")).toBe("fe80:0000:0000:0000::/64");
    expect(ipNetKey("::1")).toBe("0000:0000:0000:0000::/64");
    expect(ipNetKey("::")).toBe("0000:0000:0000:0000::/64");
  });

  test("junk comes back as it is", () => {
    expect(ipNetKey("not an ip")).toBe("not an ip");
    expect(ipNetKey("")).toBe("");
    expect(ipNetKey("2001:db8::1::2")).toBe("2001:db8::1::2");
  });
});
