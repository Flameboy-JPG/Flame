import { expect, test } from "bun:test";
import type { IpVerdict } from "./intelligence";
import { parseLight, peekBlockedNetwork, visitNetwork, type NetFacts, type Sources } from "./ipLight";

const db2 = (as: object, extra: object = {}) => ({
  ip: "203.0.113.9",
  geo: { city: "Ashburn", region: "Virginia", country: "United States", country_code: "US", timezone: "America/New_York" },
  as,
  anonymous: { is_proxy: false, is_relay: false, is_tor: false, is_vpn: false },
  is_hosting: false,
  ...extra,
});

test("a cloud server reads as hosting on its ASN, with its place", () => {
  const f = parseLight(db2({ asn: "AS16509", name: "Amazon.com, Inc.", domain: "amazon.com", type: "hosting" }, { is_hosting: true }));
  expect(f).toMatchObject({ asn: "AS16509", provider: "Amazon.com, Inc.", type: "hosting", hosting: true, school: false, country: "US", city: "Ashburn", source: "light" });
});

test("a school is a school by type or by name, and a filter's exit on a cloud is still a school", () => {
  expect(parseLight(db2({ asn: "AS1", name: "Example Networks", type: "edu" }))).toMatchObject({ type: "education", school: true });
  expect(parseLight(db2({ asn: 12345, name: "Springfield Unified School District", type: "isp" }))).toMatchObject({ asn: "AS12345", type: "education", school: true });
  // Securly sends students out through AWS; only the hostname says so.
  const securly = parseLight(db2({ asn: "AS16509", name: "Amazon.com, Inc.", type: "hosting" }, { is_hosting: true, hostname: "exit-3.securly.com" }));
  expect(securly).toMatchObject({ hosting: true, school: true, type: "education" });
});

test("an answer that names no network is nothing, and flags are read only when true", () => {
  expect(parseLight({})).toBeNull();
  expect(parseLight(null)).toBeNull();
  expect(parseLight(db2({ asn: "AS7922", name: "Comcast", type: "isp" }, { anonymous: { is_vpn: true, is_tor: "yes" } }))).toMatchObject({ vpn: true, tor: false, proxy: false });
});

test("a private address is never looked up or refused", async () => {
  expect(await visitNetwork("127.0.0.1")).toEqual({ facts: null, blocked: false });
  expect(await visitNetwork("10.1.2.3")).toEqual({ facts: null, blocked: false });
});

const verdict = (over: Partial<IpVerdict>): IpVerdict => ({
  ip: "203.0.113.9", blocked: false, score: 0, reasons: [], asn: "AS7922", asnName: "Comcast", source: "live",
  asnType: "isp", companyType: null, country: "US", region: null, city: null, timezone: null, route: null,
  privacy: null, school: false, freshUntil: null, ...over,
});
const sources = (light: NetFacts | null | undefined, full: IpVerdict) => {
  const asked: string[] = [];
  return {
    asked,
    s: {
      cached: async () => null,
      light: async () => (asked.push("light"), light),
      full: async () => (asked.push("full"), full),
    } satisfies Sources,
  };
};

test("when ip-api does not answer, the visit asks proxycheck instead", async () => {
  const { s, asked } = sources(undefined, verdict({ asn: "AS16509", asnName: "Amazon.com, Inc.", asnType: "hosting", reasons: ["datacenter"] }));
  expect(await visitNetwork("203.0.113.9", undefined, s)).toMatchObject({ blocked: true, facts: { asn: "AS16509", source: "proxycheck" } });
  expect(asked).toEqual(["light", "full"]);
});

test("a proxycheck over its budget leaves the visitor unclassified and let in", async () => {
  const { s } = sources(undefined, verdict({ source: "skip", asn: null }));
  expect(await visitNetwork("203.0.113.9", undefined, s)).toEqual({ facts: null, blocked: false });
});

test("an ordinary network ip-api answered for never reaches proxycheck", async () => {
  const { s, asked } = sources(parseLight(db2({ asn: "AS7922", name: "Comcast", type: "isp" })), verdict({}));
  expect(await visitNetwork("203.0.113.9", undefined, s)).toMatchObject({ blocked: false, facts: { asn: "AS7922", source: "light" } });
  expect(asked).toEqual(["light"]);
});

test("confirmed refused cloud IPs are remembered for zero-I/O gate peeks and cleared when allowed", async () => {
  const ip = "198.51.100.77";
  expect(peekBlockedNetwork(ip)).toBeNull();
  const blockedSrc = sources(undefined, verdict({ ip, asn: "AS16509", asnName: "Amazon.com, Inc.", asnType: "hosting", reasons: ["datacenter"] }));
  expect((await visitNetwork(ip, undefined, blockedSrc.s)).blocked).toBe(true);
  expect(peekBlockedNetwork(ip)).toMatchObject({ blocked: true, facts: { asn: "AS16509" } });

  const allowedSrc = sources(parseLight(db2({ asn: "AS7922", name: "Comcast", type: "isp" })), verdict({ ip }));
  expect((await visitNetwork(ip, undefined, allowedSrc.s)).blocked).toBe(false);
  expect(peekBlockedNetwork(ip)).toBeNull();
});
