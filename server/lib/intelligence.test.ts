import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import type { FastifyRequest } from "fastify";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../data/db";
import {
  blockedSignups,
  hardwareBans,
  ipAllowlist,
  ipIntelligenceCache,
  riskEvents,
  userDevices,
  userIps,
  users,
} from "../data/schema";
import { runMigrations } from "../db/migrate";
import type { DeviceContext, DevicePayloadV2 } from "./devicePayload";
import { DERIVED_BAN_REASON } from "./hardwareBans";
import {
  DEVICE_BAN_MESSAGE,
  IP_BAN_MESSAGE,
  IP_BLOCK_MESSAGE,
  RISK_WEIGHTS,
  SIGNUP_BURST_ALERT,
  SIGNUP_CAP_MESSAGE,
  activeDeviceNetBlock,
  activeIpBan,
  activeIpHwBan,
  assessLogin,
  assessSignup,
  cachedIpVerdict,
  checkIpIntelligence,
  closeEvaderNetworks,
  decide,
  finalizeSignup,
  invalidateIpCache,
  isSchoolNetwork,
  ipBackfill,
  networkClass,
  noGpuAccel,
  normalizeForLikeness,
  parseRiskRef,
  pruneRiskEvents,
  recomputeSharedNetworks,
  recordRiskEvent,
  riskRef,
  setRiskMode,
  tzMismatch,
  tzOffsetMinutes,
  watchAccount,
  type Signal,
} from "./intelligence";

const realFetch = globalThis.fetch;
const env = { ...process.env };

beforeAll(async () => {
  await runMigrations();
});

afterEach(() => {
  globalThis.fetch = realFetch;
  process.env.IP_INTELLIGENCE_ENABLED = env.IP_INTELLIGENCE_ENABLED;
  process.env.PROXYCHECK_KEY = env.PROXYCHECK_KEY;
  if (env.IP_INTELLIGENCE_ENABLED === undefined) delete process.env.IP_INTELLIGENCE_ENABLED;
  if (env.PROXYCHECK_KEY === undefined) delete process.env.PROXYCHECK_KEY;
});

// Never the real key: every test here answers fetch itself.
function withProxycheck() {
  process.env.IP_INTELLIGENCE_ENABLED = "true";
  process.env.PROXYCHECK_KEY = "test-key";
}

let ipSeq = Math.floor(Math.random() * 200);
// TEST-NET-3 (203.0.113.0/24): routable as far as isNonRoutableIp knows.
const testIp = () => `203.0.113.${(ipSeq++ % 250) + 1}`;
const asnNo = () => `AS${64_512 + Math.floor(Math.random() * 1000)}`;

type Calls = { url: string; headers: Record<string, string> }[];
function answer(body: unknown, init: { status?: number; type?: string } = {}): Calls {
  const calls: Calls = [];
  globalThis.fetch = (async (url: string | URL | Request, opts?: RequestInit) => {
    calls.push({ url: String(url), headers: (opts?.headers ?? {}) as Record<string, string> });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status: init.status ?? 200,
      headers: { "content-type": init.type ?? "application/json" },
    });
  }) as typeof fetch;
  return calls;
}

type PcOpts = {
  privacy?: Partial<Record<"vpn" | "proxy" | "tor" | "relay" | "hosting", boolean>>;
  /** isp | business | hosting | education | mobile, as the verdict calls it. */
  asnType?: string;
  asn?: string;
  name?: string;
  org?: string;
  hostname?: string;
  operator?: string;
  timezone?: string;
  /** detection_history.delist_datetime */
  delist?: string;
};
const PC_TYPES: Record<string, string> = {
  isp: "Residential",
  mobile: "Wireless",
  business: "Business",
  hosting: "Hosting",
  // proxycheck has no education type: a school is a Business named like one.
  education: "Business",
};
/** One address as proxycheck.io v3 writes it. */
const pcRecord = (o: PcOpts = {}) => {
  const type = o.asnType ?? "isp";
  const relay = !!o.privacy?.relay;
  const name = o.name ?? (type === "education" ? "Test School District" : "Test Net");
  return {
    network: {
      asn: o.asn ?? "AS64500",
      range: "203.0.113.0/24",
      hostname: o.hostname ?? null,
      provider: name,
      organisation: relay ? "iCloud Private Relay" : (o.org ?? name),
      type: PC_TYPES[type],
    },
    location: {
      country_code: "US",
      region_name: "Somestate",
      city_name: "Somewhere",
      timezone: o.timezone ?? "America/New_York",
    },
    detections: {
      proxy: false,
      vpn: relay,
      compromised: false,
      scraper: false,
      tor: false,
      hosting: relay,
      anonymous: false,
      risk: 0,
      confidence: 100,
      ...o.privacy,
    },
    detection_history: o.delist ? { delisted: false, delist_datetime: o.delist } : null,
    operator: relay ? { name: "iCloud" } : o.operator ? { name: o.operator } : null,
  };
};
/** A single-address reply. */
const pc = (ip: string, o: PcOpts = {}) => ({ status: "ok", [ip]: pcRecord(o), query_time: 1 });

const silent = { warn() {}, info() {}, error() {}, debug() {} };
const fakeReq = (ip: string) =>
  ({
    headers: { "cf-connecting-ip": ip },
    socket: { remoteAddress: "127.0.0.1" },
    log: silent,
  }) as unknown as FastifyRequest;

describe("proxycheck mapping", () => {
  const blockedFor = async (privacy: Record<string, boolean>, extra: PcOpts = {}) => {
    withProxycheck();
    const ip = testIp();
    try {
      answer(pc(ip, { ...extra, privacy }));
      return await checkIpIntelligence(ip);
    } finally {
      await invalidateIpCache(ip);
    }
  };

  test("tor is blocked anywhere; vpn and proxy are blocked on a hosting network", async () => {
    const tor = await blockedFor({ tor: true });
    expect(tor.blocked).toBe(true);
    expect(tor.reasons).toContain("tor");
    for (const flag of ["vpn", "proxy"]) {
      const v = await blockedFor({ [flag]: true, hosting: true }, { asnType: "hosting" });
      expect(v.blocked).toBe(true);
      expect(v.reasons).toContain(flag);
      expect(v.source).toBe("live");
    }
  });

  test("a vpn or proxy flag on a home, business or school network is recorded, not refused", async () => {
    // What prod saw with ipinfo: Comcast lines, school districts and the
    // iboss web filter all flagged vpn.
    for (const type of ["isp", "mobile", "business", "education"]) {
      for (const flag of ["vpn", "proxy"]) {
        const v = await blockedFor({ [flag]: true }, { asnType: type });
        expect(v.blocked).toBe(false);
        expect(v.reasons).toContain(`${flag}_unconfirmed`);
      }
    }
  });

  test("a vpn whose operator proxycheck names is refused off a hosting network too", async () => {
    const v = await blockedFor({ vpn: true }, { asnType: "isp", operator: "NordVPN" });
    expect(v.blocked).toBe(true);
    expect(v.reasons).toContain("vpn");
    expect(v.privacy?.service).toBe("NordVPN");
  });

  test("a school is found by its network's name; a carrier is mobile, not a home line", async () => {
    for (const name of ["Houston Independent School District", "Network Nebraska", "Tri-County Computer Services Association", "Ceres USD"]) {
      const v = await blockedFor({}, { asnType: "business", name });
      expect(v.school).toBe(true);
      expect(v.asnType).toBe("education");
    }
    for (const name of ["Comcast Cable Communications, LLC", "Surf Air Wireless, LLC", "Lightspeed Communications"]) {
      const v = await blockedFor({}, { asnType: "isp", name });
      expect(v.school).toBe(false);
      expect(v.asnType).toBe("isp");
    }
    expect((await blockedFor({}, { asnType: "mobile", name: "T-Mobile USA, Inc." })).asnType).toBe("mobile");
  });

  test("a school or school filter named only in the hostname or organisation is a school, even on AWS", async () => {
    // What proxycheck answered on prod: Securly's and Cisco Umbrella's exits
    // on Amazon, and districts on a carrier's business line.
    for (const extra of [
      { asn: "AS16509", name: "Amazon.com, Inc.", hostname: "pool-3-us-oh.securly.com" },
      { asn: "AS14618", name: "Amazon.com, Inc.", org: "Cisco OpenDNS LLC" },
    ]) {
      const v = await blockedFor({ hosting: true }, { asnType: "hosting", ...extra });
      expect(v.blocked).toBe(false);
      expect(v.school).toBe(true);
    }
    const k12 = await blockedFor({}, { asnType: "business", name: "Spirit Communications", hostname: "fw.chesterfield.k12.sc.us" });
    expect(k12.school).toBe(true);
    // AT&T names its home DSL "lightspeed"; Lightspeed Systems is the filter.
    const att = await blockedFor({}, { asnType: "isp", name: "AT&T Enterprises, LLC", hostname: "adsl-1-2-3-4.lightspeed.hstntx.sbcglobal.net" });
    expect(att.school).toBe(false);
  });

  test("a school web filter is a school network even on a hosting network", async () => {
    withProxycheck();
    const ip = testIp();
    try {
      answer(pc(ip, { privacy: { vpn: true, hosting: true }, asnType: "hosting", name: "iboss,inc" }));
      const v = await checkIpIntelligence(ip);
      expect(v.blocked).toBe(false);
      expect(v.school).toBe(true);
      expect(v.reasons).toContain("vpn_unconfirmed");
      expect(isSchoolNetwork("business", "business", "Zscaler, Inc.")).toBe(true);
      expect(isSchoolNetwork("isp", "isp", "Comcast Cable Communications, LLC")).toBe(false);
      expect(isSchoolNetwork("isp", "isp", "Lightspeed Communications")).toBe(false);
    } finally {
      await invalidateIpCache(ip);
    }
  });

  test("a cloud provider's hosting is blocked as a datacenter", async () => {
    const v = await blockedFor({ hosting: true }, { asnType: "hosting", asn: "AS16509" });
    expect(v.blocked).toBe(true);
    expect(v.reasons).toContain("datacenter");
  });

  test("the big clouds and the vpn hosts are refused", async () => {
    for (const asn of ["AS14618", "AS15169", "AS8075", "AS60068", "AS9009", "AS136787"]) {
      const v = await blockedFor({ hosting: true }, { asnType: "hosting", asn });
      expect(v.blocked).toBe(true);
      expect(v.reasons).toContain("datacenter");
    }
  });

  test("another cloud provider is flagged, not refused", async () => {
    for (const asn of ["AS14061", "AS16276", "AS24940"]) {
      const v = await blockedFor({ hosting: true }, { asnType: "hosting", asn });
      expect(v.blocked).toBe(false);
      expect(v.reasons).toContain("datacenter_flagged");
    }
    // The flag alone is a watch, never a refusal.
    expect(decide(["cloud_hosting"], "enforce")).toEqual({ action: "watch", enforced: true, score: 50 });
  });

  test("hosting on a network that is not a cloud provider is recorded, not refused", async () => {
    // What prod saw: the ISPs that carry whole school districts, typed hosting.
    for (const asn of ["AS20335", "AS26068", "AS17025"]) {
      const v = await blockedFor({ hosting: true }, { asnType: "hosting", asn });
      expect(v.blocked).toBe(false);
      expect(v.reasons).toContain("datacenter_unconfirmed");
    }
  });

  test("education beats hosting and a vpn flag, never tor", async () => {
    const school = await blockedFor({ hosting: true }, { asnType: "education" });
    expect(school.blocked).toBe(false);
    expect(school.school).toBe(true);
    expect(school.reasons).toContain("datacenter_education");
    // School districts' own gateways carried ipinfo's vpn flag.
    const vpn = await blockedFor({ hosting: true, vpn: true }, { asnType: "hosting", name: "Fairfax County Public Schools" });
    expect(vpn.blocked).toBe(false);
    expect(vpn.reasons).toContain("vpn_unconfirmed");
    const tor = await blockedFor({ tor: true }, { asnType: "education" });
    expect(tor.blocked).toBe(true);
  });

  test("relay is not blocked while relay blocking is off", async () => {
    const v = await blockedFor({ relay: true });
    expect(v.blocked).toBe(false);
    expect(v.reasons).toContain("relay_ignored");
    expect(v.privacy?.relay).toBe(true);
  });

  test("iCloud Private Relay is not a vpn or a datacenter while relay blocking is off", async () => {
    withProxycheck();
    // What proxycheck answered for a real relay egress: a hosted VPN run by iCloud.
    const ip = "172.225.46.64";
    await invalidateIpCache(ip);
    try {
      answer({
        status: "ok",
        [ip]: {
          network: {
            asn: "AS36183",
            range: "172.225.46.0/24",
            hostname: null,
            provider: "Akamai Technologies, Inc.",
            organisation: "iCloud Private Relay",
            type: "Hosting",
          },
          location: { country_code: "US", region_name: "Illinois", city_name: "Chicago", timezone: "America/Chicago" },
          detections: { proxy: false, vpn: true, compromised: false, scraper: false, tor: false, hosting: true, anonymous: true, risk: 50 },
          operator: { name: "iCloud", services: ["datacenter_vpns"] },
        },
      });
      const v = await checkIpIntelligence(ip);
      expect(v.blocked).toBe(false);
      expect(v.reasons).not.toContain("vpn");
      expect(v.reasons).not.toContain("datacenter");
      expect(v.privacy?.relay).toBe(true);
    } finally {
      await invalidateIpCache(ip);
    }
  });

  test("the key goes in the query string proxycheck reads, and the verdict is cached", async () => {
    withProxycheck();
    const ip = testIp();
    try {
      const calls = answer(pc(ip));
      const first = await checkIpIntelligence(ip);
      expect(calls[0].url).toBe(`https://proxycheck.io/v3/${ip}?key=test-key`);
      expect(first.timezone).toBe("America/New_York");
      expect(first.asnType).toBe("isp");
      const again = await checkIpIntelligence(ip);
      expect(calls.length).toBe(1);
      expect(again.source).toBe("cache");
    } finally {
      await invalidateIpCache(ip);
    }
  });

  test("non-JSON, a 500 and a timeout all fail open", async () => {
    withProxycheck();
    for (const [body, init] of [
      ["<html>nope</html>", { type: "text/html" }],
      [{ error: "boom" }, { status: 500 }],
      [{ status: "ok", query_time: 1 }, {}], // no record
      [{ status: "denied", message: "Out of queries." }, { status: 429 }],
    ] as const) {
      const ip = testIp();
      try {
        answer(body, init);
        const v = await checkIpIntelligence(ip);
        expect(v.blocked).toBe(false);
        expect(v.source).toBe("error");
      } finally {
        await invalidateIpCache(ip);
      }
    }
    const ip = testIp();
    try {
      globalThis.fetch = ((_url: string, opts?: RequestInit) =>
        new Promise((_, reject) =>
          opts?.signal?.addEventListener("abort", () => reject(opts.signal!.reason)),
        )) as typeof fetch;
      const v = await checkIpIntelligence(ip, undefined, { timeoutMs: 30 });
      expect(v).toMatchObject({ blocked: false, source: "error" });
      // The remembered failure stays a failure for the next caller.
      expect((await checkIpIntelligence(ip)).source).toBe("error");
    } finally {
      await invalidateIpCache(ip);
    }
    // A good answer ends the 429's backoff, which would hold up later tests'
    // background lookups.
    const ok = testIp();
    answer(pc(ok));
    expect((await checkIpIntelligence(ok)).source).toBe("live");
    await invalidateIpCache(ok);
  });

  test("without a key nothing is looked up", async () => {
    process.env.IP_INTELLIGENCE_ENABLED = "true";
    delete process.env.PROXYCHECK_KEY;
    const ip = testIp();
    const calls = answer(pc(ip, { privacy: { vpn: true, hosting: true }, asnType: "hosting" }));
    const v = await checkIpIntelligence(ip);
    expect(calls.length).toBe(0);
    expect(v).toMatchObject({ blocked: false, source: "disabled" });
  });
});

describe("allowlist", () => {
  test("an allowlisted ASN lifts the datacenter flag, even from the cache, and is a school", async () => {
    withProxycheck();
    const ip = testIp();
    // A cloud network, the only kind whose hosting refuses.
    const asn = "AS16509";
    const id = crypto.randomUUID();
    try {
      answer(pc(ip, { asn, asnType: "hosting", privacy: { hosting: true } }));
      expect((await checkIpIntelligence(ip)).blocked).toBe(true);
      await db.insert(ipAllowlist).values({ id, ip: asn, addedBy: "test", createdAt: new Date().toISOString() });
      await invalidateIpCache(asn);
      const v = await checkIpIntelligence(ip);
      expect(v.blocked).toBe(false);
      expect(v.source).toBe("allowlist");
      expect(await networkClass(ip)).toBe("school");
    } finally {
      await db.delete(ipAllowlist).where(eq(ipAllowlist.id, id));
      await invalidateIpCache(asn);
      await invalidateIpCache(ip);
    }
  });

  test("an allowlisted ASN never lets a VPN, proxy or Tor exit through", async () => {
    withProxycheck();
    const asn = asnNo();
    const id = crypto.randomUUID();
    const ips: string[] = [];
    try {
      await db.insert(ipAllowlist).values({ id, ip: asn, addedBy: "test", createdAt: new Date().toISOString() });
      await invalidateIpCache(asn);
      for (const flag of ["vpn", "proxy", "tor"]) {
        const ip = testIp();
        ips.push(ip);
        answer(pc(ip, { asn, asnType: "hosting", privacy: { [flag]: true, hosting: true } }));
        const v = await checkIpIntelligence(ip);
        expect(v.blocked).toBe(true);
        expect(v.reasons).toContain(flag);
        expect((await checkIpIntelligence(ip)).blocked).toBe(true);
      }
    } finally {
      await db.delete(ipAllowlist).where(eq(ipAllowlist.id, id));
      await invalidateIpCache(asn);
      for (const ip of ips) await invalidateIpCache(ip);
    }
  });
});

// --- seeded accounts ---------------------------------------------------------

const created: string[] = [];
async function seedUser(
  opts: { banned?: boolean; badges?: string[]; trust?: string; exempt?: boolean; ageDays?: number } = {},
) {
  const id = crypto.randomUUID();
  const now = new Date(Date.now() - (opts.ageDays ?? 0) * 86_400_000).toISOString();
  await db.insert(users).values({
    id,
    username: `t_${id.slice(0, 12).replace(/-/g, "")}`,
    passwordHash: "x",
    display: "t",
    pfp: "",
    badges: JSON.stringify(opts.badges ?? []),
    chatBannedUntil: opts.banned ? "9999-12-31T00:00:00.000Z" : null,
    banReason: opts.banned ? "test ban" : null,
    trustOverride: opts.trust ?? null,
    deviceBanExempt: opts.exempt ?? false,
    createdAt: now,
    updatedAt: now,
  });
  created.push(id);
  return id;
}
async function seen(userId: string, keys: string[], ips: string[]) {
  const now = new Date().toISOString();
  for (const fingerprint of keys)
    await db.insert(userDevices).values({ userId, fingerprint, firstSeen: now, lastSeen: now });
  for (const ip of ips) await db.insert(userIps).values({ userId, ip, firstSeen: now, lastSeen: now });
}
async function dropSeeded() {
  const ids = created.splice(0);
  if (!ids.length) return;
  await db.delete(userDevices).where(inArray(userDevices.userId, ids));
  await db.delete(userIps).where(inArray(userIps.userId, ids));
  await db.delete(riskEvents).where(inArray(riskEvents.userId, ids));
  await db.delete(users).where(inArray(users.id, ids));
}

describe("networkClass", () => {
  test("school from the cache, normal otherwise", async () => {
    withProxycheck();
    const school = testIp();
    const plain = testIp();
    try {
      answer(pc(school, { asnType: "education" }));
      await checkIpIntelligence(school);
      expect(await networkClass(school)).toBe("school");
      expect(await networkClass(plain)).toBe("normal");
    } finally {
      await invalidateIpCache(school);
    }
  });

  test("a CIDR rule is a school", async () => {
    const ip = testIp();
    const id = crypto.randomUUID();
    const rule = `${ip.split(".").slice(0, 3).join(".")}.0/24`;
    try {
      await db.insert(ipAllowlist).values({ id, ip: rule, addedBy: "test", createdAt: new Date().toISOString() });
      await invalidateIpCache(rule);
      expect(await networkClass(ip)).toBe("school");
    } finally {
      await db.delete(ipAllowlist).where(eq(ipAllowlist.id, id));
      await invalidateIpCache(rule);
    }
  });

  test("shared needs ten live accounts and six browsers", async () => {
    const many = `198.51.100.${(ipSeq++ % 250) + 1}`;
    const oneBrowser = `198.51.100.${(ipSeq++ % 250) + 1}`;
    const did = `did:${Bun.randomUUIDv7()}`;
    try {
      for (let i = 0; i < 10; i++) {
        const a = await seedUser();
        await seen(a, i < 6 ? [`did:${Bun.randomUUIDv7()}`] : [], [many]);
        const b = await seedUser();
        await seen(b, [did], [oneBrowser]);
      }
      await recomputeSharedNetworks();
      expect(await networkClass(many)).toBe("shared");
      expect(await networkClass(oneBrowser)).toBe("normal");
    } finally {
      await dropSeeded();
      await recomputeSharedNetworks();
    }
  });
});

describe("decide", () => {
  const always: Signal[] = [
    "banned_device",
    "vpn",
    "proxy",
    "tor",
    "hosting",
    "ip_reputation",
    "signup_cap",
    "ip_banned",
    "ip_hw_banned",
  ];
  const watchLinks: Signal[] = ["linked_past_did", "linked_live_did", "linked_banned_fp", "linked_banned_hw_net", "banned_hw"];

  test("every signal alone, in both modes", () => {
    for (const s of Object.keys(RISK_WEIGHTS) as Signal[]) {
      for (const mode of ["log", "enforce"] as const) {
        const d = decide([s], mode);
        if (always.includes(s)) expect(d).toMatchObject({ action: "deny", enforced: true });
        else if (s === "linked_banned_did")
          expect(d).toMatchObject(
            mode === "enforce" ? { action: "deny", enforced: true } : { action: "watch", enforced: false },
          );
        // cloud_hosting, network_ban_burst and no_gpu_accel are weighted to watch by themselves.
        else if (watchLinks.includes(s) || s === "cloud_hosting" || s === "network_ban_burst" || s === "no_gpu_accel")
          expect(d).toMatchObject({ action: "watch", enforced: mode === "enforce" });
        else expect(d).toMatchObject({ action: "allow", enforced: true, score: RISK_WEIGHTS[s] });
      }
    }
  });

  test("an address, a provider or a crowded browser alone never watches", () => {
    for (const s of ["linked_banned_net", "linked_banned_hw_asn", "linked_shared_did"] as Signal[])
      expect(decide([s], "enforce")).toMatchObject({ action: "allow", enforced: true });
    expect(decide(["banned_hw"], "enforce")).toMatchObject({ action: "watch", enforced: true });
    expect(decide(["banned_hw"], "log")).toMatchObject({ action: "watch", enforced: false });
  });

  test("small signals add up to a watch at 50", () => {
    expect(decide(["multi_account_did", "tz_mismatch"], "enforce")).toMatchObject({ action: "allow", score: 45 });
    expect(decide(["multi_account_did", "username_like_banned"], "enforce").action).toBe("watch");
    expect(decide(["multi_account_did", "high_activity_hw"], "enforce")).toEqual({
      action: "watch",
      enforced: true,
      score: 60,
    });
    expect(decide(["multi_account_did", "high_activity_hw"], "log").enforced).toBe(false);
    expect(decide(["tor", "vpn", "proxy"], "log").score).toBe(100);
    expect(decide(["did_missing", "did_missing"], "log").score).toBe(10);
  });
});

describe("pure helpers", () => {
  test("tz_mismatch compares offsets, not names", () => {
    const winter = Date.parse("2026-01-15T12:00:00Z");
    const summer = Date.parse("2026-07-15T12:00:00Z");
    expect(tzMismatch("America/Detroit", "America/New_York", winter)).toBe(false);
    expect(tzMismatch("America/Los_Angeles", "America/New_York", winter)).toBe(true);
    expect(tzMismatch("Europe/London", "UTC", winter)).toBe(false);
    expect(tzMismatch("Europe/London", "UTC", summer)).toBe(true);
    expect(tzMismatch("Not/AZone", "UTC", winter)).toBe(false);
    expect(tzMismatch(undefined, "UTC", winter)).toBe(false);
    expect(tzOffsetMinutes("Asia/Kolkata", winter)).toBe(330);
    expect(tzOffsetMinutes("America/St_Johns", winter)).toBe(-210);
  });

  test("username likeness: lowercase, digits and _ gone, four letters", () => {
    expect(normalizeForLikeness("Alex_2010")).toBe("alex");
    expect(normalizeForLikeness("a_l_e_x_9")).toBe("alex");
    expect(normalizeForLikeness("Bob123")).toBeNull();
    expect(normalizeForLikeness("1234_")).toBeNull();
  });

  test("a ref is six base-32 characters and reads back", () => {
    expect(riskRef(1)).toBe("000001");
    expect(riskRef(1234567)).toHaveLength(6);
    expect(parseRiskRef(riskRef(1234567))).toBe(1234567);
    expect(parseRiskRef("??")).toBeNull();
  });

  test("noGpuAccel flags software renderers and unavailable WebGL, not real GPUs or timeouts", () => {
    const base = (over: Partial<DevicePayloadV2> = {}): DevicePayloadV2 => ({
      v: 2,
      did: "",
      lg: "",
      hw: "",
      s: 15,
      ua: "test",
      ctx: {},
      c: {},
      hm: "",
      hb: "",
      hp: "",
      x: 0,
      e: [],
      tm: 40,
      ...over,
    });
    for (const gpu of [
      "llvmpipe, or similar",
      "llvmpipe (LLVM 15.0.7, 256 bits)",
      "Google SwiftShader",
      "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftSh",
      "ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)",
      "Mesa OffScreen",
      "OSMesa",
      "Gallium 0.4 on softpipe",
      "Gallium 0.4 on swrast",
      "Apple Software Renderer",
      "Chromium Software Rasterizer",
      "Direct3D11 WARP",
      "ANGLE (Mesa, lavapipe)",
    ]) {
      expect(noGpuAccel(base({ ctx: { gpu } }))).toBe(true);
    }
    expect(noGpuAccel(base({ e: ["gpu"] }))).toBe(true);
    expect(noGpuAccel(base({ e: ["webGlBasics"] }))).toBe(true);

    for (const gpu of [
      "ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)",
      "ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)",
      "Apple GPU",
      "ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0 ps_5_0, D3D11)",
      "Mesa Intel(R) UHD Graphics 600 (GLK 2)",
      "Mali-G52",
      "Adreno (TM) 610",
      "virgl (Apple M1)",
    ]) {
      expect(noGpuAccel(base({ ctx: { gpu } }))).toBe(false);
    }
    expect(noGpuAccel(null)).toBe(false);
    expect(noGpuAccel(undefined)).toBe(false);
    expect(noGpuAccel(base({ e: ["signals"] }))).toBe(false);
    expect(noGpuAccel(base({ e: ["signals", "gpu"] }))).toBe(false);
    expect(noGpuAccel(base({ ctx: { tz: "America/New_York" }, e: [] }))).toBe(false);
  });
});

describe("risk events", () => {
  test("recordRiskEvent truncates and never throws", async () => {
    const id = await recordRiskEvent({
      event: "login",
      action: "allow",
      username: "u".repeat(500),
      hw: "h".repeat(500),
      signals: Array.from({ length: 100 }, (_, i) => `s${i}`),
      detail: { blob: "x".repeat(10_000) },
      score: 900,
    });
    try {
      expect(id).toBeGreaterThan(0);
      const [row] = await db.select().from(riskEvents).where(eq(riskEvents.id, id!));
      expect(row.username).toHaveLength(64);
      expect(row.hw).toHaveLength(128);
      expect(JSON.parse(row.signals)).toHaveLength(40);
      expect(JSON.parse(row.detail!).truncated).toBe(true);
      expect(row.score).toBe(100);
      expect(await recordRiskEvent({ event: "login", action: "allow", detail: { n: 10n } })).toBeNull();
    } finally {
      if (id) await db.delete(riskEvents).where(eq(riskEvents.id, id));
    }
  });

  test("pruneRiskEvents removes old rows in batches and keeps the rest", async () => {
    const mem = new Database(":memory:");
    mem.run(
      "CREATE TABLE risk_events (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, event TEXT NOT NULL, action TEXT NOT NULL)",
    );
    const now = Date.parse("2026-10-01T00:00:00Z");
    for (let i = 0; i < 11; i++)
      mem.run("INSERT INTO risk_events (at, event, action) VALUES (?, 'login', 'allow')", [
        new Date(now - (400 - i) * 86_400_000).toISOString(),
      ]);
    for (let i = 0; i < 3; i++)
      mem.run("INSERT INTO risk_events (at, event, action) VALUES (?, 'login', 'allow')", [
        new Date(now - i * 86_400_000).toISOString(),
      ]);
    expect(await pruneRiskEvents(now, mem, 4)).toBe(11);
    expect((mem.query("SELECT COUNT(*) AS n FROM risk_events").get() as { n: number }).n).toBe(3);
    expect(await pruneRiskEvents(now, mem, 4)).toBe(0);
  });
});

describe("watchAccount", () => {
  test("keeps the later expiry and skips staff and trusted accounts", async () => {
    try {
      const plain = await seedUser();
      const reason = { label: "test", linkedUserIds: ["a"], signals: ["linked_banned_fp"] };
      await watchAccount(plain, reason, 14);
      const [one] = await db.select().from(users).where(eq(users.id, plain));
      const days = (Date.parse(one.watchedUntil!) - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(13.9);
      expect(JSON.parse(one.watchReason!).linkedUserIds).toEqual(["a"]);

      const later = new Date(Date.now() + 30 * 86_400_000).toISOString();
      await db.update(users).set({ watchedUntil: later }).where(eq(users.id, plain));
      await watchAccount(plain, { ...reason, linkedUserIds: ["b"] }, 14);
      const [two] = await db.select().from(users).where(eq(users.id, plain));
      expect(two.watchedUntil).toBe(later);
      expect(JSON.parse(two.watchReason!).linkedUserIds).toEqual(["a", "b"]);

      const owner = await seedUser({ badges: ["OWNER"] });
      const trusted = await seedUser({ trust: "granted" });
      await watchAccount(owner, reason);
      await watchAccount(trusted, reason);
      const skipped = await db.select().from(users).where(inArray(users.id, [owner, trusted]));
      expect(skipped.every((u) => u.watchedUntil === null)).toBe(true);

      await watchAccount(trusted, reason, 14, { definitive: true });
      const [forced] = await db.select().from(users).where(eq(users.id, trusted));
      expect(forced.watchedUntil).not.toBeNull();
    } finally {
      await dropSeeded();
    }
  });
});

describe("assessSignup", () => {
  const payload = (over: Partial<DevicePayloadV2> = {}): DevicePayloadV2 => ({
    v: 2,
    did: "",
    lg: "",
    hw: "",
    s: 15,
    ua: "test",
    ctx: { tz: "America/New_York" },
    c: {},
    hm: "",
    hb: "",
    hp: "",
    x: 0,
    e: [],
    f: { t0: 900, t1: 4000, kd: 12, pc: 2, fc: 2, pm: 30, it: 1 },
    tm: 40,
    ...over,
  });
  const device = (over: Partial<DeviceContext> = {}): DeviceContext & { username: string } => ({
    did: Bun.randomUUIDv7(),
    didMinted: false,
    didToken: null,
    hw: `t${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`,
    fp: null,
    payload: payload(),
    username: `new_${crypto.randomUUID().slice(0, 8)}`,
    ...over,
  });
  const cleanupIp = async (ip: string) => {
    await db.delete(riskEvents).where(eq(riskEvents.ip, ip));
    await db.delete(blockedSignups).where(eq(blockedSignups.ip, ip));
    await invalidateIpCache(ip);
  };

  test("a banned account's browser: deny in enforce, an unenforced watch in log", async () => {
    withProxycheck();
    const ip = testIp();
    const ctx = device();
    try {
      const banned = await seedUser({ banned: true });
      await seen(banned, [`did:${ctx.did}`], []);
      answer(pc(ip));

      await setRiskMode("log", "test");
      const logged = await assessSignup(fakeReq(ip), ctx);
      expect(logged).toMatchObject({ action: "watch", enforced: false, message: null });
      expect(logged.signals).toContain("linked_banned_did");
      expect(logged.links[0]).toMatchObject({ userId: banned, strength: "definitive", kind: "did" });
      expect(await db.select().from(hardwareBans).where(eq(hardwareBans.fingerprint, `did:${ctx.did}`))).toEqual([]);

      await setRiskMode("enforce", "test");
      const refused = await assessSignup(fakeReq(ip), ctx);
      expect(refused).toMatchObject({ action: "deny", enforced: true, message: DEVICE_BAN_MESSAGE });
      expect(refused.ref).toHaveLength(6);
      const [ban] = await db.select().from(hardwareBans).where(eq(hardwareBans.fingerprint, `did:${ctx.did}`));
      expect(ban.sourceUserId).toBe(banned);
      expect(ban.expiresAt).toBeNull();
      const [row] = await db
        .select()
        .from(riskEvents)
        .where(eq(riskEvents.id, parseRiskRef(refused.ref!)!));
      expect(row).toMatchObject({ event: "register_blocked", action: "deny", ip });
      expect(JSON.parse(row.detail!).ref).toBe(refused.ref);

      // The did is banned now, so the next try is banned_device with the ban's text.
      const again = await assessSignup(fakeReq(ip), ctx);
      expect(again.signals).toEqual(["banned_device"]);
      // Whoever is on the browser reads it, so never the staff's words.
      expect(again.message).toBe(DERIVED_BAN_REASON);
      expect(ban.reason).toBe(DERIVED_BAN_REASON);
    } finally {
      await setRiskMode("log", "test");
      await db.delete(hardwareBans).where(eq(hardwareBans.fingerprint, `did:${ctx.did}`));
      await dropSeeded();
      await cleanupIp(ip);
    }
  });

  test("same machine and network: linked on a home ISP, nothing on a school", async () => {
    withProxycheck();
    const home = testIp();
    const school = testIp();
    try {
      await setRiskMode("log", "test");
      for (const [ip, type, expectLinks] of [
        [home, "isp", true],
        [school, "education", false],
      ] as const) {
        answer(pc(ip, { asnType: type, asn: asnNo() }));
        await checkIpIntelligence(ip);
        const ctx = device();
        const banned = await seedUser({ banned: true });
        await seen(banned, [`hw:${ctx.hw}`], [ip]);
        const v = await assessSignup(fakeReq(ip), ctx);
        const linked = v.signals.filter((s) => s.startsWith("linked_"));
        if (expectLinks) {
          expect(v.links.map((l) => l.kind)).toContain("hw_net");
          expect(v).toMatchObject({ action: "watch", enforced: false });
        } else {
          expect(v.netClass).toBe("school");
          expect(v.links).toEqual([]);
          expect(linked).toEqual([]);
          expect(v.action).toBe("allow");
        }
      }
    } finally {
      await dropSeeded();
      await cleanupIp(home);
      await cleanupIp(school);
    }
  });

  test("a VPN is refused with a ref, in log mode too", async () => {
    withProxycheck();
    const ip = testIp();
    try {
      await setRiskMode("log", "test");
      answer(pc(ip, { privacy: { vpn: true, hosting: true }, asnType: "hosting" }));
      const v = await assessSignup(fakeReq(ip), device());
      expect(v).toMatchObject({ action: "deny", enforced: true });
      expect(v.signals).toContain("vpn");
      expect(v.message).toBe(`${IP_BLOCK_MESSAGE} (ref ${v.ref})`);
      const blocked = await db.select().from(blockedSignups).where(eq(blockedSignups.ip, ip));
      expect(blocked).toHaveLength(1);
    } finally {
      await cleanupIp(ip);
    }
  });

  test("browser signals, relay, and the per-network cap", async () => {
    withProxycheck();
    const ip = testIp();
    try {
      await setRiskMode("log", "test");
      answer(pc(ip, { privacy: { relay: true }, timezone: "Asia/Tokyo" }));
      const odd = device({
        didMinted: true,
        payload: payload({ x: 0b100, f: { t0: 0, t1: 300, kd: 0, pc: 0, fc: 0, pm: 0, it: 0 } }),
      });
      const v = await assessSignup(fakeReq(ip), odd);
      expect(v.signals).toEqual(expect.arrayContaining(["relay", "did_missing", "tamper", "no_input"]));
      // Relay egress zones say nothing about the user's.
      expect(v.signals).not.toContain("tz_mismatch");
      expect(v).toMatchObject({ action: "allow", score: 45 });
      // Software GL is school VDI and policy-disabled GPUs, not tampering.
      const vdi = await assessSignup(fakeReq(ip), device({ payload: payload({ x: 0b10000 }) }));
      expect(vdi.signals).not.toContain("tamper");

      const at = new Date().toISOString();
      for (let i = 0; i < 5; i++) await recordRiskEvent({ event: "register", action: "allow", ip, at });
      const capped = await assessSignup(fakeReq(ip), device());
      expect(capped.signals).toContain("signup_cap");
      expect(capped.message).toBe(`${SIGNUP_CAP_MESSAGE} (ref ${capped.ref})`);
    } finally {
      await cleanupIp(ip);
    }
  });

  test("a signup without GPU acceleration is watched in enforce mode and logged in log mode", async () => {
    withProxycheck();
    const ip = testIp();
    try {
      answer(pc(ip));
      const oldDid = () => Bun.randomUUIDv7("hex", Date.now() - 3_600_000);
      const softCtx = device({ did: oldDid(), payload: payload({ ctx: { tz: "America/New_York", gpu: "llvmpipe, or similar" } }) });
      const noGlCtx = device({ did: oldDid(), payload: payload({ ctx: { tz: "America/New_York" }, e: ["gpu"] }) });
      const hwCtx = device({ did: oldDid(), payload: payload({ ctx: { tz: "America/New_York", gpu: "ANGLE (Intel, Intel(R) UHD Graphics 620)" } }) });

      await setRiskMode("log", "test");
      const logged = await assessSignup(fakeReq(ip), softCtx);
      expect(logged).toMatchObject({ action: "watch", enforced: false, score: 50 });
      expect(logged.signals).toContain("no_gpu_accel");
      const loggedUser = await seedUser();
      await finalizeSignup(fakeReq(ip), { id: loggedUser, username: softCtx.username }, softCtx, logged);
      const [loggedRow] = await db.select().from(users).where(eq(users.id, loggedUser));
      expect(loggedRow.watchedUntil).toBeNull();

      await setRiskMode("enforce", "test");
      for (const ctx of [softCtx, noGlCtx]) {
        const v = await assessSignup(fakeReq(ip), ctx);
        expect(v).toMatchObject({ action: "watch", enforced: true, score: 50, message: null });
        expect(v.signals).toContain("no_gpu_accel");
        const uid = await seedUser();
        await finalizeSignup(fakeReq(ip), { id: uid, username: ctx.username }, ctx, v);
        const [row] = await db.select().from(users).where(eq(users.id, uid));
        expect(row.watchedUntil).not.toBeNull();
        expect(JSON.parse(row.watchReason!)).toMatchObject({
          label: "Signed up without GPU acceleration",
          signals: expect.arrayContaining(["no_gpu_accel"]),
        });
      }

      const ok = await assessSignup(fakeReq(ip), hwCtx);
      expect(ok.action).toBe("allow");
      expect(ok.signals).not.toContain("no_gpu_accel");
    } finally {
      await setRiskMode("log", "test");
      await dropSeeded();
      await cleanupIp(ip);
    }
  });
});

describe("closing an evader's network", () => {
  const HOUR = 3_600_000;
  const hoursLeft = async (ip: string) => {
    const until = await activeIpBan(ip);
    return until ? Math.round((Date.parse(until) - Date.now()) / HOUR) : null;
  };
  const banned = async (ip: string, ageDays = 0) => {
    const id = await seedUser({ banned: true, ageDays });
    await seen(id, [], [ip]);
    return id;
  };
  const cleanupIp = async (ip: string) => {
    await db.delete(riskEvents).where(eq(riskEvents.ip, ip));
    await db.delete(blockedSignups).where(eq(blockedSignups.ip, ip));
    await invalidateIpCache(ip);
  };

  test("a young account banned beside another closes it, longer each time, until that ban is lifted", async () => {
    const ip = testIp();
    try {
      await setRiskMode("enforce", "test");
      // Alone on the network, or an account a month old, closes nothing.
      expect(await closeEvaderNetworks(await banned(ip, 30))).toEqual([]);
      const second = await banned(ip);
      expect(await closeEvaderNetworks(second)).toEqual([ip]);
      expect(await hoursLeft(ip)).toBe(24);
      expect(await closeEvaderNetworks(await banned(ip, 30))).toEqual([]);

      const v = await assessSignup(fakeReq(ip), {
        did: Bun.randomUUIDv7(),
        didMinted: false,
        didToken: null,
        hw: "",
        fp: null,
        payload: null,
        username: "evader",
      });
      expect(v).toMatchObject({ action: "deny", signals: ["ip_banned"] });
      expect(v.message).toBe(`${IP_BAN_MESSAGE} (ref ${v.ref})`);

      // Unbanning the account that closed it opens it again.
      await db.update(users).set({ chatBannedUntil: null }).where(eq(users.id, second));
      expect(await activeIpBan(ip)).toBeNull();
      await db.update(users).set({ chatBannedUntil: "9999-12-31T00:00:00.000Z" }).where(eq(users.id, second));

      // Four banned accounts on it now (two old, two young): a week.
      expect(await closeEvaderNetworks(await banned(ip))).toEqual([ip]);
      expect(await hoursLeft(ip)).toBe(7 * 24);
      expect(await activeIpBan("198.51.100.250")).toBeNull();
    } finally {
      await setRiskMode("log", "test");
      await dropSeeded();
      await cleanupIp(ip);
    }
  });

  test("never a school or allowlisted network, and only recorded in log mode", async () => {
    const ip = testIp();
    const logged = testIp();
    const id = crypto.randomUUID();
    try {
      await setRiskMode("enforce", "test");
      await banned(ip);
      await closeEvaderNetworks(await banned(ip));
      expect(await activeIpBan(ip)).not.toBeNull();
      await db.insert(ipAllowlist).values({ id, ip, addedBy: "test", createdAt: new Date().toISOString() });
      await invalidateIpCache(ip);
      expect(await activeIpBan(ip)).toBeNull();
      expect(await closeEvaderNetworks(await banned(ip))).toEqual([]);

      await setRiskMode("log", "test");
      await banned(logged);
      expect(await closeEvaderNetworks(await banned(logged))).toEqual([logged]);
      const [row] = await db.select().from(riskEvents).where(eq(riskEvents.ip, logged));
      expect(row).toMatchObject({ event: "ip_ban", enforced: false });
      expect(await activeIpBan(logged)).toBeNull();
    } finally {
      await setRiskMode("log", "test");
      await db.delete(ipAllowlist).where(eq(ipAllowlist.id, id));
      await dropSeeded();
      await cleanupIp(ip);
      await cleanupIp(logged);
    }
  });

  test("school or shared network: closes only the dominated (net, hw) pair and watches burst signups", async () => {
    const schoolIp = testIp();
    const otherIp = testIp();
    const allowId = crypto.randomUUID();
    const badHw = `hw-evade-${crypto.randomUUID().slice(0, 8)}`;
    const goodHw = `hw-innocent-${crypto.randomUUID().slice(0, 8)}`;
    const freshHw = `hw-fresh-${crypto.randomUUID().slice(0, 8)}`;
    const freshCtx = (hw: string) => ({
      did: Bun.randomUUIDv7(),
      didMinted: false,
      didToken: null,
      hw,
      fp: null,
      payload: null,
      username: `ev_${crypto.randomUUID().slice(0, 8)}`,
    });
    try {
      await setRiskMode("enforce", "test");
      await db.insert(ipAllowlist).values({ id: allowId, ip: schoolIp, addedBy: "test", createdAt: new Date().toISOString() });
      await invalidateIpCache(schoolIp);
      expect(await networkClass(schoolIp)).toBe("school");

      // Innocent classmate on a different hw hash on the same school IP.
      const innocent = await seedUser();
      await seen(innocent, [`hw:${goodHw}`], [schoolIp]);

      // Three banned young accounts on (schoolIp, badHw) trigger ip_hw_ban.
      const b1 = await seedUser({ banned: true });
      const b2 = await seedUser({ banned: true });
      const b3 = await seedUser({ banned: true });
      for (const u of [b1, b2, b3]) await seen(u, [`hw:${badHw}`], [schoolIp]);
      expect(await closeEvaderNetworks(b3)).toEqual([`${schoolIp}#${badHw}`]);
      expect(await activeIpBan(schoolIp)).toBeNull();
      expect(await activeIpHwBan(schoolIp, badHw)).not.toBeNull();
      expect(await activeIpHwBan(schoolIp, goodHw)).toBeNull();
      expect(await activeIpHwBan(otherIp, badHw)).toBeNull();

      // New signup from (schoolIp, badHw) is refused; another hw on schoolIp or same hw on another IP is allowed.
      const denied = await assessSignup(fakeReq(schoolIp), freshCtx(badHw));
      expect(denied).toMatchObject({ action: "deny", enforced: true, signals: ["ip_hw_banned"] });
      const okOtherHw = await assessSignup(fakeReq(schoolIp), freshCtx(goodHw));
      expect(okOtherHw.action).toBe("allow");
      const okOtherIp = await assessSignup(fakeReq(otherIp), freshCtx(badHw));
      expect(okOtherIp.action).toBe("allow");

      // Pre-created unbanned throwaway on (schoolIp, badHw) is blocked from posting too.
      const sleeper = await seedUser();
      await seen(sleeper, [`hw:${badHw}`], [schoolIp]);
      expect(await activeDeviceNetBlock(schoolIp, sleeper)).toMatchObject({ signal: "ip_hw_banned" });
      expect(await activeDeviceNetBlock(schoolIp, innocent)).toBeNull();

      // Fourth banned young account in 24h triggers network_ban_burst auto-watch even on a brand-new hw hash.
      const b4 = await seedUser({ banned: true });
      await seen(b4, [`hw:${badHw}`], [schoolIp]);
      const watchedFresh = await assessSignup(fakeReq(schoolIp), freshCtx(freshHw));
      expect(watchedFresh).toMatchObject({ action: "watch", enforced: true });
      expect(watchedFresh.signals).toContain("network_ban_burst");

      // Lifting the source ban clears the automatic (net, hw) closure.
      await db.update(users).set({ chatBannedUntil: null }).where(eq(users.id, b3));
      expect(await activeIpHwBan(schoolIp, badHw)).toBeNull();
    } finally {
      await setRiskMode("log", "test");
      await db.delete(ipAllowlist).where(eq(ipAllowlist.id, allowId));
      await dropSeeded();
      await cleanupIp(schoolIp);
      await cleanupIp(otherIp);
    }
  });

  test("manual hw ban on a crowded fleet hash still refuses where banned accounts dominate (net, hw)", async () => {
    const evaderIp = testIp();
    const innocentIp = testIp();
    const hw = `hw-fleet-man-${crypto.randomUUID().slice(0, 8)}`;
    const freshCtx = () => ({
      did: Bun.randomUUIDv7(),
      didMinted: false,
      didToken: null,
      hw,
      fp: null,
      payload: null,
      username: `ev_${crypto.randomUUID().slice(0, 8)}`,
    });
    try {
      await setRiskMode("enforce", "test");
      // Make hw crowded (> HW_MAX_ACCOUNTS = 3) with innocent accounts on innocentIp
      // and banned accounts dominating evaderIp.
      for (let i = 0; i < 4; i++) {
        const clean = await seedUser();
        await seen(clean, [`hw:${hw}`], [innocentIp]);
      }
      for (let i = 0; i < 4; i++) {
        const bad = await seedUser({ banned: true });
        await seen(bad, [`hw:${hw}`], [evaderIp]);
      }
      const oneGoodOnEvader = await seedUser();
      await seen(oneGoodOnEvader, [`hw:${hw}`], [evaderIp]);

      await db.insert(hardwareBans).values({
        id: crypto.randomUUID(),
        fingerprint: `hw:${hw}`,
        reason: "Troll and evasion",
        bannedBy: "test",
        createdAt: new Date().toISOString(),
        expiresAt: null,
        sourceUserId: null,
      });

      // On evaderIp (4/5 = 80% banned), manual hw ban refuses permanently.
      const denied = await assessSignup(fakeReq(evaderIp), freshCtx());
      expect(denied).toMatchObject({ action: "deny", enforced: true, signals: ["banned_device"], message: "Troll and evasion" });
      expect(await activeDeviceNetBlock(evaderIp, oneGoodOnEvader)).toMatchObject({ signal: "banned_device" });

      // On innocentIp (0/4 = 0% banned), the same crowded fleet hash is untouched.
      const allowed = await assessSignup(fakeReq(innocentIp), freshCtx());
      expect(allowed.action).toBe("allow");
      expect(allowed.signals).not.toContain("banned_device");
    } finally {
      await setRiskMode("log", "test");
      await db.delete(hardwareBans).where(eq(hardwareBans.fingerprint, `hw:${hw}`));
      await dropSeeded();
      await cleanupIp(evaderIp);
      await cleanupIp(innocentIp);
    }
  });
});

describe("hardware and shared browsers", () => {
  const payload = (): DevicePayloadV2 => ({
    v: 2, did: "", lg: "", hw: "", s: 15, ua: "test", ctx: { tz: "America/New_York" }, c: {}, hm: "", hb: "", hp: "",
    x: 0, e: [], f: { t0: 900, t1: 4000, kd: 12, pc: 2, fc: 2, pm: 30, it: 1 }, tm: 40,
  });
  const device = (over: Partial<DeviceContext> = {}): DeviceContext & { username: string } => ({
    did: Bun.randomUUIDv7(),
    didMinted: false,
    didToken: null,
    hw: `t${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`,
    fp: null,
    payload: payload(),
    username: `new_${crypto.randomUUID().slice(0, 8)}`,
    ...over,
  });
  const cleanup = async (ips: string[], keys: string[]) => {
    await setRiskMode("log", "test");
    await db.delete(hardwareBans).where(inArray(hardwareBans.fingerprint, ["-", ...keys]));
    await dropSeeded();
    for (const ip of ips) {
      await db.delete(riskEvents).where(eq(riskEvents.ip, ip));
      await db.delete(blockedSignups).where(eq(blockedSignups.ip, ip));
      await invalidateIpCache(ip);
    }
  };
  const autoBan = (fingerprint: string, sourceUserId: string | null) =>
    db.insert(hardwareBans).values({
      id: crypto.randomUUID(),
      fingerprint,
      reason: "x",
      bannedBy: "test",
      createdAt: new Date().toISOString(),
      expiresAt: null,
      sourceUserId,
    });

  test("a fresh browser on a banned account's computer signs up, watched, in enforce mode", async () => {
    withProxycheck();
    const ip = testIp();
    const ctx = device();
    try {
      answer(pc(ip));
      const banned = await seedUser({ banned: true });
      await seen(banned, [`hw:${ctx.hw}`], []);
      await autoBan(`hw:${ctx.hw}`, banned);
      await setRiskMode("enforce", "test");
      const v = await assessSignup(fakeReq(ip), ctx);
      expect(v).toMatchObject({ action: "watch", enforced: true, message: null });
      expect(v.signals).toContain("banned_hw");
      expect(v.signals).not.toContain("banned_device");

      // Staff placing the ban by hand, after the crowd check, still refuses.
      await db.update(hardwareBans).set({ sourceUserId: null }).where(eq(hardwareBans.fingerprint, `hw:${ctx.hw}`));
      const refused = await assessSignup(fakeReq(ip), ctx);
      expect(refused).toMatchObject({ action: "deny", enforced: true });
      expect(refused.signals).toContain("banned_device");
    } finally {
      await cleanup([ip], [`hw:${ctx.hw}`]);
    }
  });

  test("a browser four accounts share is a possible match: no refusal, no watch", async () => {
    withProxycheck();
    const ip = testIp();
    const ctx = device();
    try {
      answer(pc(ip));
      const banned = await seedUser({ banned: true });
      await seen(banned, [`did:${ctx.did}`], []);
      for (let i = 0; i < 3; i++) await seen(await seedUser(), [`did:${ctx.did}`], []);
      await setRiskMode("enforce", "test");
      const v = await assessSignup(fakeReq(ip), ctx);
      expect(v.action).toBe("allow");
      expect(v.signals).toContain("linked_shared_did");
      expect(v.signals).not.toContain("linked_banned_did");
      expect(await db.select().from(hardwareBans).where(eq(hardwareBans.fingerprint, `did:${ctx.did}`))).toEqual([]);
    } finally {
      await cleanup([ip], [`did:${ctx.did}`]);
    }
  });

  test("a browser a banned account shares with a live one is watched, not refused, and not banned", async () => {
    withProxycheck();
    const ip = testIp();
    const ctx = device();
    try {
      answer(pc(ip));
      const banned = await seedUser({ banned: true });
      const sibling = await seedUser();
      await seen(banned, [`did:${ctx.did}`], []);
      await seen(sibling, [`did:${ctx.did}`], []);
      await setRiskMode("enforce", "test");
      const v = await assessSignup(fakeReq(ip), ctx);
      expect(v).toMatchObject({ action: "watch", enforced: true });
      expect(v.signals).toContain("linked_live_did");
      expect(v.signals).not.toContain("linked_banned_did");
      expect(await db.select().from(hardwareBans).where(eq(hardwareBans.fingerprint, `did:${ctx.did}`))).toEqual([]);
    } finally {
      await cleanup([ip], [`did:${ctx.did}`]);
    }
  });

  test("signing in on a banned computer watches the account, and never refuses", async () => {
    const ip = testIp();
    const ctx = device();
    try {
      const user = await seedUser();
      const banned = await seedUser({ banned: true });
      await seen(user, [`hw:${ctx.hw}`, `did:${ctx.did}`], [ip]);
      await autoBan(`hw:${ctx.hw}`, banned);
      await setRiskMode("enforce", "test");
      await assessLogin(fakeReq(ip), { id: user, username: "u" }, ctx, "login");
      const [row] = await db.select().from(users).where(eq(users.id, user));
      expect(row.watchedUntil).not.toBeNull();
      expect(JSON.parse(row.watchReason!).signals).toContain("banned_hw");
    } finally {
      await cleanup([ip], [`hw:${ctx.hw}`]);
    }
  });

  test("an account staff exempted is not watched for signing in on a banned browser", async () => {
    const ip = testIp();
    const ctx = device();
    try {
      const user = await seedUser({ exempt: true });
      await seen(user, [`did:${ctx.did}`], [ip]);
      await autoBan(`did:${ctx.did}`, null);
      await setRiskMode("enforce", "test");
      await assessLogin(fakeReq(ip), { id: user, username: "u" }, ctx, "login");
      const [row] = await db.select().from(users).where(eq(users.id, user));
      expect(row.watchedUntil).toBeNull();
      // Staff's own call still holds.
      await watchAccount(user, { label: "staff", linkedUserIds: [], signals: [] }, 3, { definitive: true });
      const [after] = await db.select().from(users).where(eq(users.id, user));
      expect(after.watchedUntil).not.toBeNull();
    } finally {
      await cleanup([ip], [`did:${ctx.did}`]);
    }
  });
});

/** The addresses a batch request asked about. */
const batchIps = (opts?: RequestInit) => (new URLSearchParams(String(opts?.body)).get("ips") ?? "").split(",");

describe("ipBackfill", () => {
  test("banned accounts' addresses go in one batch", async () => {
    withProxycheck();
    const a = `192.0.2.${(ipSeq++ % 250) + 1}`;
    const b = `192.0.2.${(ipSeq++ % 250) + 1}`;
    try {
      const banned = await seedUser({ banned: true });
      await seen(banned, [], [a, b, "2001:0db8:0000:0000::/64", "10.0.0.1"]);
      const sent: { url: string; body: string[] }[] = [];
      globalThis.fetch = (async (url: string, opts?: RequestInit) => {
        const body = batchIps(opts);
        sent.push({ url, body });
        // Only ours: other rows in the shared dev database stay uncached.
        const out: Record<string, unknown> = { status: "ok" };
        for (const ip of body) if (ip === a || ip === b) out[ip] = pcRecord({ asnType: ip === a ? "education" : "isp" });
        return new Response(JSON.stringify(out), { headers: { "content-type": "application/json" } });
      }) as typeof fetch;
      const run = ipBackfill({ days: 1 });
      await expect(ipBackfill({ days: 1 })).rejects.toThrow("already running");
      const result = await run;
      expect(result.looked).toBe(2);
      expect(sent[0].url).toBe("https://proxycheck.io/v3/?key=test-key");
      expect(sent[0].body.slice(0, 2).sort()).toEqual([a, b].sort());
      expect(sent.flatMap((x) => x.body)).not.toContain("10.0.0.1");
      expect(sent.flatMap((x) => x.body).some((ip) => ip.includes("/"))).toBe(false);
      expect((await cachedIpVerdict(a))?.school).toBe(true);
    } finally {
      await dropSeeded();
      await invalidateIpCache(a);
      await invalidateIpCache(b);
    }
  });

  test("unchecked: only the addresses signups met unanswered, and those signups get their re-check", async () => {
    withProxycheck();
    const vpnIp = `192.0.2.${(ipSeq++ % 250) + 1}`;
    const homeIp = `192.0.2.${(ipSeq++ % 250) + 1}`;
    const laterIp = `192.0.2.${(ipSeq++ % 250) + 1}`;
    const bannedIp = `192.0.2.${(ipSeq++ % 250) + 1}`;
    try {
      await setRiskMode("log", "test");
      for (const ip of [vpnIp, homeIp, laterIp, bannedIp]) await invalidateIpCache(ip);
      const onVpn = await seedUser();
      const atHome = await seedUser();
      const banned = await seedUser({ banned: true });
      await seen(onVpn, [], [vpnIp, laterIp]);
      for (const [userId, ip] of [[onVpn, vpnIp], [atHome, homeIp], [banned, bannedIp]])
        await recordRiskEvent({ event: "register", action: "allow", userId, username: "t", ip, signals: ["ip_unchecked"] });
      const sent: string[] = [];
      globalThis.fetch = (async (_url: string, opts?: RequestInit) => {
        const body = batchIps(opts);
        sent.push(...body);
        const out: Record<string, unknown> = { status: "ok" };
        for (const ip of body)
          if (ip === vpnIp || ip === bannedIp) out[ip] = pcRecord({ privacy: { vpn: true, hosting: true }, asnType: "hosting" });
          else if (ip === homeIp) out[ip] = pcRecord();
        return new Response(JSON.stringify(out), { headers: { "content-type": "application/json" } });
      }) as typeof fetch;
      const result = await ipBackfill({ days: 1, unchecked: true });
      expect(sent).toEqual(expect.arrayContaining([vpnIp, homeIp, bannedIp]));
      expect(sent).not.toContain(laterIp);
      expect(result.watched).toBe(1);
      const watches = await db.select().from(riskEvents).where(and(eq(riskEvents.event, "watch"), inArray(riskEvents.userId, [onVpn, atHome, banned])));
      expect(watches.map((w) => w.userId)).toEqual([onVpn]);
      expect(JSON.parse(watches[0].signals)).toEqual(["vpn"]);
    } finally {
      await dropSeeded();
      for (const ip of [vpnIp, homeIp, laterIp, bannedIp]) await invalidateIpCache(ip);
    }
  });

  test("refuses without a key", async () => {
    process.env.IP_INTELLIGENCE_ENABLED = "true";
    delete process.env.PROXYCHECK_KEY;
    await expect(ipBackfill()).rejects.toThrow("PROXYCHECK_KEY");
  });

  // readDbCache throws older providers' rows away, so one of those counted as
  // fresh here would never be looked up at all.
  test("a fresh row an older provider wrote is looked up again; a fresh proxycheck row is not", async () => {
    withProxycheck();
    const legacy = `192.0.2.${(ipSeq++ % 250) + 1}`;
    const old = `192.0.2.${(ipSeq++ % 250) + 1}`;
    const current = `192.0.2.${(ipSeq++ % 250) + 1}`;
    const cacheRow = (ip: string, provider: string | null) => ({
      ip,
      blocked: false,
      score: 0,
      reasons: "[]",
      asn: "AS64500",
      checkedAt: new Date().toISOString(),
      provider,
    });
    try {
      for (const ip of [legacy, old, current]) await invalidateIpCache(ip);
      await db
        .insert(ipIntelligenceCache)
        .values([cacheRow(legacy, null), cacheRow(old, "ipinfo"), cacheRow(current, "proxycheck")]);
      const banned = await seedUser({ banned: true });
      await seen(banned, [], [legacy, old, current]);
      const sent: string[] = [];
      globalThis.fetch = (async (_url: string, opts?: RequestInit) => {
        const body = batchIps(opts);
        sent.push(...body);
        const out: Record<string, unknown> = { status: "ok" };
        for (const ip of body) if (ip === legacy || ip === old || ip === current) out[ip] = pcRecord();
        return new Response(JSON.stringify(out), { headers: { "content-type": "application/json" } });
      }) as typeof fetch;
      await ipBackfill({ days: 1 });
      expect(sent).toContain(legacy);
      expect(sent).toContain(old);
      expect(sent).not.toContain(current);
    } finally {
      await dropSeeded();
      for (const ip of [legacy, old, current]) await invalidateIpCache(ip);
    }
  });
});

// Prod's school-hours peak is about 435 sign-ups an hour, some 72 in ten
// minutes; a page that fires every day is a page nobody reads.
test("the sign-up burst page sits well above the normal school-hours peak", () => {
  expect(SIGNUP_BURST_ALERT).toBeGreaterThanOrEqual(200);
});

describe("cached verdicts", () => {
  const seed = async (ip: string, row: Partial<typeof ipIntelligenceCache.$inferInsert>) => {
    await db.delete(ipIntelligenceCache).where(eq(ipIntelligenceCache.ip, ip));
    await db.insert(ipIntelligenceCache).values({
      ip,
      blocked: true,
      score: 80,
      reasons: JSON.stringify(["datacenter"]),
      asn: "AS20940",
      asnName: "Akamai",
      checkedAt: new Date().toISOString(),
      asnType: "hosting",
      companyType: "hosting",
      privacy: JSON.stringify({ vpn: false, proxy: false, tor: false, relay: true, hosting: true, service: "Apple Private Relay" }),
      ...row,
    });
  };

  test("a cached row is scored again with today's rules, so Private Relay blocked by an older scorer gets through", async () => {
    withProxycheck();
    const ip = testIp();
    try {
      await invalidateIpCache(ip);
      await seed(ip, { provider: "proxycheck", freshUntil: new Date(Date.now() + 60_000).toISOString() });
      const calls = answer({}, { status: 500 });
      const v = await checkIpIntelligence(ip);
      expect(calls.length).toBe(0);
      expect(v.source).toBe("cache");
      expect(v.blocked).toBe(false);
      expect(v.reasons).toContain("relay_ignored");
    } finally {
      await invalidateIpCache(ip);
    }
  });

  test("a row an older provider wrote is not reused", async () => {
    withProxycheck();
    const ip = testIp();
    try {
      await invalidateIpCache(ip);
      await seed(ip, { provider: "ipinfo", blocked: false, score: 0, reasons: "[]", asnType: "isp", companyType: "isp", privacy: null });
      const calls = answer(pc(ip, { privacy: { vpn: true, hosting: true }, asnType: "hosting" }));
      const v = await checkIpIntelligence(ip);
      expect(calls.length).toBe(1);
      expect(v.source).toBe("live");
      expect(v.blocked).toBe(true);
    } finally {
      await invalidateIpCache(ip);
    }
  });
});

describe("freshness (proxycheck's caching guidance)", () => {
  const minutesLeft = (v: { freshUntil: string | null }) => (Date.parse(v.freshUntil ?? "") - Date.now()) / 60_000;

  test("clean for an hour, listed until its delist time or 15 minutes", async () => {
    withProxycheck();
    const [clean, listed, delisting] = [testIp(), testIp(), testIp()];
    try {
      answer(pc(clean));
      expect(minutesLeft(await checkIpIntelligence(clean))).toBeCloseTo(60, 0);
      answer(pc(listed, { privacy: { vpn: true, hosting: true }, asnType: "hosting" }));
      expect(minutesLeft(await checkIpIntelligence(listed))).toBeCloseTo(15, 0);
      const delist = new Date(Date.now() + 90 * 60_000).toISOString();
      answer(pc(delisting, { privacy: { vpn: true, hosting: true }, asnType: "hosting", delist }));
      expect((await checkIpIntelligence(delisting)).freshUntil).toBe(delist);
    } finally {
      for (const ip of [clean, listed, delisting]) await invalidateIpCache(ip);
    }
  });

  test("a signup asks again once a verdict is stale; a background lookup and the facts readers do not", async () => {
    withProxycheck();
    const ip = testIp();
    try {
      await invalidateIpCache(ip);
      await db.insert(ipIntelligenceCache).values({
        ip,
        blocked: false,
        score: 0,
        reasons: "[]",
        asn: "AS64500",
        asnName: "Test School District",
        asnType: "education",
        checkedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
        privacy: JSON.stringify({ vpn: false, proxy: false, tor: false, relay: false, hosting: false, service: "" }),
        provider: "proxycheck",
        freshUntil: new Date(Date.now() - 3_600_000).toISOString(),
      });
      const calls = answer(pc(ip, { asnType: "education" }));
      expect((await checkIpIntelligence(ip, undefined, { background: true })).source).toBe("cache");
      expect((await cachedIpVerdict(ip))?.school).toBe(true);
      expect(calls.length).toBe(0);
      expect((await checkIpIntelligence(ip)).source).toBe("live");
      expect(calls.length).toBe(1);
    } finally {
      await invalidateIpCache(ip);
    }
  });

  test("a failed lookup over a known school keeps it a school, and is not retried at once", async () => {
    withProxycheck();
    const ip = testIp();
    try {
      answer(pc(ip, { asnType: "education" }));
      await checkIpIntelligence(ip);
      // Stale for the gate, so the next signup asks, and proxycheck is down.
      const [row] = await db.select().from(ipIntelligenceCache).where(eq(ipIntelligenceCache.ip, ip));
      await invalidateIpCache(ip);
      await db.insert(ipIntelligenceCache).values({ ...row, freshUntil: new Date(Date.now() - 1_000).toISOString() });
      const calls = answer({ error: "down" }, { status: 503 });
      expect((await checkIpIntelligence(ip)).source).toBe("error");
      expect((await checkIpIntelligence(ip)).source).toBe("error");
      expect(calls.length).toBe(1);
      expect(await networkClass(ip)).toBe("school");
    } finally {
      await invalidateIpCache(ip);
    }
  });
});

describe("same browser as a banned account and a live one", () => {
  test("is a watch in enforce mode, never a refusal, and only recorded in log mode", () => {
    expect(decide(["linked_live_did"], "enforce")).toMatchObject({ action: "watch", enforced: true });
    expect(decide(["linked_live_did"], "log")).toMatchObject({ action: "watch", enforced: false });
    expect(decide(["linked_banned_did"], "enforce")).toMatchObject({ action: "deny", enforced: true });
  });
});
