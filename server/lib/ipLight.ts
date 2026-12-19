// What the browser check learns about a visitor's network on page load.
//
// Every visitor is checked once a day, and proxycheck is paid by the lookup,
// so this path does not ask it about ordinary addresses. It reads what is
// already cached, then a cheaper source (IP_LIGHT_URL: ip-api.com through the
// captcha proxy), and
// spends a proxycheck lookup only on an address that looks like a server on
// a refused network (AWS, Google Cloud, Azure, the VPN hosts), because that
// is the one answer acted on, or when the cheap source does not answer in
// time. Other clouds are let in (the gate gives them a puzzle). Sign-up and
// every other check keep using proxycheck directly.
import type { FastifyBaseLogger } from "fastify";
import { checkFailure } from "./check";
import { cachedIpVerdict, checkIpIntelligence, isRefusedAsn, schoolByName, type IpVerdict } from "./intelligence";
import { isNonRoutableIp } from "./request-ip";
import { LruCache } from "./userCache";

/** Kept with each check (the package stores it as it is given). */
export interface NetFacts {
  asn: string | null;
  provider: string | null;
  /** isp | mobile | business | hosting | education */
  type: string | null;
  school: boolean;
  hosting: boolean;
  vpn: boolean;
  proxy: boolean;
  tor: boolean;
  relay: boolean;
  country: string | null;
  region: string | null;
  city: string | null;
  timezone: string | null;
  source: "proxycheck" | "light";
}

const LIGHT_URL = (process.env.IP_LIGHT_URL ?? "").trim().replace(/\/+$/, "");
// Patient: at 1.5 s, slow answers from ip-api were thrown away and the
// visitor went unclassified. Past this the visit asks proxycheck instead.
export const LIGHT_TIMEOUT_MS = 15_000;
// A network's facts do not change by the hour, and the same school NAT is
// every student in the building.
const LIGHT_TTL_MS = 24 * 60 * 60_000;
// After a failure the cheap source rests for a minute and visits go straight
// to proxycheck: a source that is down must not add its timeout to every
// page load.
const LIGHT_BACKOFF_MS = 60_000;
const light = new LruCache<NetFacts>("ip-light", 50_000, LIGHT_TTL_MS, Date.now, false);
// Remembers confirmed refused cloud/datacenter IPs in memory so GET /api/check/gate
// can return a static educational decoy immediately without ever blocking
// Caddy's 1 s forward_auth timeout.
const blockedIps = new LruCache<NetFacts | true>("ip-blocked", 20_000, LIGHT_TTL_MS, Date.now, false);
let lightDownUntil = 0;

/** Zero-I/O check for whether `visitNetwork` already confirmed this IP as a
 * refused cloud host. Returns null if unknown or allowed. */
export function peekBlockedNetwork(ip: string): { blocked: true; facts: NetFacts | null } | null {
  if (!ip || isNonRoutableIp(ip)) return null;
  const hit = blockedIps.get(ip);
  if (!hit) return null;
  return { blocked: true, facts: hit === true ? null : hit };
}

const text = (v: unknown, max = 128): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" ? (v as Obj) : {});

const LIGHT_TYPES: Record<string, string> = { isp: "isp", mobile: "mobile", business: "business", hosting: "hosting", edu: "education", education: "education" };

/** The proxy's /db2/<ip> answer as facts, or null when it names no network. */
export function parseLight(body: unknown): NetFacts | null {
  const b = obj(body);
  const as = obj(b.as);
  const geo = obj(b.geo);
  const anon = obj(b.anonymous);
  const rawAsn = typeof as.asn === "number" ? String(as.asn) : text(as.asn, 16);
  const asn = rawAsn ? (/^AS/i.test(rawAsn) ? rawAsn.toUpperCase() : `AS${rawAsn}`) : null;
  const provider = text(as.name);
  if (!asn && !provider) return null;
  // By name too, like the proxycheck parser: a school filter's exits are
  // typed hosting, and a district on a carrier's line is typed isp.
  const school = schoolByName(`${provider ?? ""} | ${text(as.domain) ?? ""} | ${text(b.hostname, 255) ?? ""}`);
  const typed = LIGHT_TYPES[(text(as.type, 32) ?? "").toLowerCase()] ?? null;
  return {
    asn,
    provider,
    type: school ? "education" : typed,
    school: school || typed === "education",
    hosting: b.is_hosting === true || typed === "hosting",
    vpn: anon.is_vpn === true,
    proxy: anon.is_proxy === true,
    tor: anon.is_tor === true,
    relay: anon.is_relay === true,
    country: text(geo.country_code, 8) ?? text(geo.country),
    region: text(geo.region),
    city: text(geo.city),
    timezone: text(geo.timezone, 64),
    source: "light",
  };
}

export function factsFromVerdict(v: IpVerdict): NetFacts {
  const p = v.privacy;
  return {
    asn: v.asn,
    provider: v.asnName,
    type: v.asnType,
    school: v.school,
    hosting: !!p?.hosting || v.asnType === "hosting",
    vpn: !!p?.vpn,
    proxy: !!p?.proxy,
    tor: !!p?.tor,
    relay: !!p?.relay,
    country: v.country,
    region: v.region,
    city: v.city,
    timezone: v.timezone,
    source: "proxycheck",
  };
}

/** The cheap source's facts, null when it names no network, undefined when
 * it did not answer (or is resting after it did not). */
async function lightLookup(ip: string): Promise<NetFacts | null | undefined> {
  if (!LIGHT_URL) return null;
  const hit = light.get(ip);
  if (hit) return hit;
  if (Date.now() < lightDownUntil) return undefined;
  try {
    const res = await fetch(`${LIGHT_URL}/${encodeURIComponent(ip)}`, { signal: AbortSignal.timeout(LIGHT_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`answered ${res.status}`);
    const facts = parseLight(await res.json());
    if (facts) light.set(ip, facts);
    return facts;
  } catch (err) {
    lightDownUntil = Date.now() + LIGHT_BACKOFF_MS;
    checkFailure("cheap ip lookup failed, proxycheck for a minute", err);
    return undefined;
  }
}

/** Where visitNetwork asks; the tests give it their own. */
export interface Sources {
  cached: (ip: string) => Promise<IpVerdict | null>;
  light: (ip: string) => Promise<NetFacts | null | undefined>;
  full: (ip: string, log?: FastifyBaseLogger) => Promise<IpVerdict>;
}
const SOURCES: Sources = {
  cached: cachedIpVerdict,
  light: lightLookup,
  full: (ip, log) => checkIpIntelligence(ip, log, { background: true }),
};

export interface VisitNetwork {
  facts: NetFacts | null;
  /** Hosting on a refused network that is not a school's filter and not allowlisted. */
  blocked: boolean;
}

/**
 * The network a page-load check came from, and whether to refuse it. Never
 * throws, and never refuses on the cheap source's word alone: Securly and
 * Cisco Umbrella send whole schools out through AWS, and only the full
 * provider's answer (with the allowlist applied) tells those from a server.
 * A lookup that fails, is over its budget or is switched off refuses nobody.
 */
export async function visitNetwork(ip: string, log?: FastifyBaseLogger, sources: Sources = SOURCES): Promise<VisitNetwork> {
  try {
    if (isNonRoutableIp(ip)) return { facts: null, blocked: false };
    const known = await sources.cached(ip);
    const facts = known ? factsFromVerdict(known) : await sources.light(ip);
    // Metered like every other background lookup, and through the allowlist.
    const full = async (fallback: NetFacts | null) => {
      const v = await sources.full(ip, log);
      const answered = v.source === "live" || v.source === "cache" || v.source === "allowlist";
      const out = { facts: answered && v.asn ? factsFromVerdict(v) : fallback, blocked: v.reasons.includes("datacenter") };
      if (out.blocked) blockedIps.set(ip, out.facts ?? true);
      else blockedIps.delete(ip);
      return out;
    };
    // The cheap source did not answer: the same question to proxycheck.
    if (facts === undefined) return await full(null);
    if (!facts) return { facts: null, blocked: false };
    const cloud = known ? known.reasons.includes("datacenter") : facts.hosting && isRefusedAsn(facts.asn) && !facts.school;
    if (!cloud) {
      blockedIps.delete(ip);
      return { facts, blocked: false };
    }
    return await full(facts);
  } catch (err) {
    checkFailure("page-load network check failed, visitor allowed", err);
    return { facts: null, blocked: false };
  }
}
