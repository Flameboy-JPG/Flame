/**
 * Signup and login risk: IP intelligence, network classes, the risk policy,
 * risk events and watched accounts.
 *
 * Anonymous exits (VPNs, proxies, Tor, rented boxes) are how a raid gets made
 * cheap: ban the account, they rotate the IP and register again. This scores
 * the client IP against an external reputation provider and refuses signup
 * above a threshold, alongside the device ban checks. On top of that it links
 * a new account to banned ones and marks it watched, so its messages are
 * checked before anyone sees them (lib/chatAccess.ts).
 *
 * Rules that govern everything below:
 *  - It fails open. A provider outage must never mean nobody can register, so
 *    every failure path returns "allowed" and logs.
 *  - The IP gate is off by default. IP_INTELLIGENCE_ENABLED gates it, so it
 *    can be switched off from .env without a deploy when it misfires.
 *  - False positives are the worst outcome. School and shared networks never
 *    count against anyone, a fleet hardware hash never links, and in "log"
 *    mode (site_settings.risk_mode) links and watches are only recorded.
 */
import { randomUUID } from "crypto";
import type { Database } from "bun:sqlite";
import type { FastifyBaseLogger, FastifyRequest } from "fastify";
import { desc, eq } from "drizzle-orm";
import { db, sqlite } from "../data/db";
import {
  blockedSignups,
  deletedAccounts,
  hardwareBans,
  ipAllowlist,
  ipIntelligenceCache,
  riskEvents,
  users,
} from "../data/schema";
import {
  IP_INTELLIGENCE_BLOCK_DATACENTER,
  IP_INTELLIGENCE_BLOCK_ICLOUD_RELAY,
  IP_INTELLIGENCE_BLOCK_THRESHOLD,
  IP_INTELLIGENCE_CACHE_TTL_HOURS,
  IP_INTELLIGENCE_TIMEOUT_MS,
  PROXYCHECK_BASE_URL,
  PROXYCHECK_USAGE_URL,
  ipIntelligenceEnabled,
  proxycheckKey,
} from "../config/constants";
import { didAgeMs } from "./auth";
import { CHERRIBOT_USERNAME } from "./cherribot";
import { alertOps } from "./errors";
import { DERIVED_BAN_REASON, activeHardwareBan, activeHardwareBanAny, keysOthersUse } from "./hardwareBans";
import { LEVEL, moderationLevel } from "./moderationHierarchy";
import { getEffectivePermissions } from "./permissions";
import { ipMatchesRule, ipNetKey, isNonRoutableIp, realClientIp } from "./request-ip";
import {
  SIGNUPS_PAUSED_MESSAGE,
  getLockdown,
  setLockdown,
  signupsPaused,
  type RiskMode,
} from "./siteSettings";
import { expiredThrough } from "./userActivity";
import { invalidateUser, LruCache } from "./userCache";
import type { DeviceContext, DevicePayloadV2 } from "./devicePayload";
import {
  findBannedLinks,
  hwDominatedOnNet,
  hwUsable,
  isLegacyFp,
  userHardwareKeys,
  type BannedLink,
  type LinkKind,
} from "./userDevices";

/** Shown verbatim to the user — src/pages/Login.tsx renders whatever string
 * comes back in `error`. Deliberately says nothing about which signal fired. */
export const IP_BLOCK_MESSAGE =
  "You have been blocked for using a datacenter or VPN IP. If you're on a school or work network, contact a moderator.";
/** Today's text for a banned device, used when the ban row has no reason. */
export const DEVICE_BAN_MESSAGE = "This device is banned from this site.";
export const SIGNUP_CAP_MESSAGE =
  "Too many accounts have been made on this network in the last hour. Please try again later.";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const iso = (ms: number) => new Date(ms).toISOString();

/* ------------------------------------------------------------- verdicts -- */

export type IpPrivacy = {
  vpn: boolean;
  proxy: boolean;
  tor: boolean;
  relay: boolean;
  hosting: boolean;
  service: string;
};

export type IpVerdict = {
  ip: string;
  blocked: boolean;
  /** 0-100. Higher is worse. */
  score: number;
  /** Flag names behind the score, for the mod log — never shown to the user. */
  reasons: string[];
  asn: string | null;
  asnName: string | null;
  source: "disabled" | "skip" | "allowlist" | "cache" | "live" | "error";
  /** isp | mobile | business | hosting | education (proxycheck's network
   * type, with education worked out from the name). Rows ipinfo wrote also
   * carry government. */
  asnType: string | null;
  companyType: string | null;
  country: string | null;
  region: string | null;
  city: string | null;
  timezone: string | null;
  route: string | null;
  privacy: IpPrivacy | null;
  /** An education network: never a datacenter, never an IP link. */
  school: boolean;
  /** Until when a signup may take this verdict without asking again
   * (proxycheck's caching guidance). The network's facts keep for the cache
   * TTL. Null when it did not come from proxycheck. */
  freshUntil: string | null;
};

/** One address in a proxycheck.io v3 reply. */
type ProxycheckRecord = {
  network?: {
    asn?: unknown;
    range?: unknown;
    hostname?: unknown;
    provider?: unknown;
    organisation?: unknown;
    type?: unknown;
  } | null;
  location?: {
    country_code?: unknown;
    region_name?: unknown;
    city_name?: unknown;
    timezone?: unknown;
  } | null;
  detections?: Partial<Record<"proxy" | "vpn" | "tor" | "hosting" | "anonymous", unknown>> | null;
  detection_history?: { delist_datetime?: unknown } | null;
  operator?: { name?: unknown } | null;
};

function allow(ip: string, source: IpVerdict["source"]): IpVerdict {
  return {
    ip,
    blocked: false,
    score: 0,
    reasons: [],
    asn: null,
    asnName: null,
    source,
    asnType: null,
    companyType: null,
    country: null,
    region: null,
    city: null,
    timezone: null,
    route: null,
    privacy: null,
    school: false,
    freshUntil: null,
  };
}

function str(v: unknown, max = 128): string | null {
  return typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
}

// Web filters schools route every student's traffic through. Their exits
// are typed business or hosting (and ipinfo flagged them vpn), so a whole
// school behind one looked like a VPN user. Matched on the network's name,
// because the vendors run many ASNs and add more.
const SCHOOL_FILTER_NETWORKS =
  /\b(iboss|zscaler|securly|lightspeed systems|goguardian|contentkeeper|linewize|smoothwall|netskope|forcepoint|opendns|cisco umbrella|blocksi|deledao)\b/i;

// proxycheck has no education type: a school district comes back as
// Business. So a school is found by the provider's or organisation's name:
// on prod's cache this matched 333 of the 345 networks ipinfo had typed
// education, and its only non-school hit was a hospital. A school it misses
// still becomes a shared network once enough accounts use it.
const SCHOOL_NAMES =
  /\b(schools?|\w{0,4}(isd|usd|vsd)|unified|k-?12|k-?20|educ|educat(ion|ional)|educa(cao|cion)|scolaire|board of (ed|regents)|regents|universit(y|ies|e|a|at|aet)|colleges?|academy|polytechnic|institute of technology|intermediate unit|iu ?\d+|boces|esa|education service|service cooperatives?|computer (services )?(association|organization|cooperative)|area computer|technology consortium|supercomputer|for learning|cenic|cenet|merit network|morenet|network nebraska|internet2|nysernet|oarnet|oshean|njedge|kinber|kanren|onenet|wiscnet|mcnc|jisc|janet|sikt|risq|cybera|renater|garr|aarnet|canarie|bcnet|edu)\b/i;

// Commodity cloud and VPS providers: where a self-hosted proxy or VPN lives.
// Providers type regional ISPs and managed-service providers that carry
// whole school districts as hosting (ipinfo did so for United Data
// Technologies in Knoxville, 748 accounts, and OnShore in Chicago), so the
// datacenter flag is kept to these networks. Refused outright are the three
// big clouds and the hosts whose addresses are VPN exits and little else; the
// rest are let in and marked, because a phone on a carrier's or a workplace's
// gateway comes out of them often enough.
const REFUSED_ASNS = new Set([
  "AS16509", "AS14618", "AS8987", // Amazon
  "AS15169", "AS396982", // Google Cloud
  "AS8075", // Microsoft
  "AS60068", "AS212238", // Datacamp / CDN77
  "AS9009", // M247
  "AS136787", // Tefincom (NordVPN)
  "AS39351", // 31173 Services (Mullvad)
]);
const CLOUD_ASNS = new Set([
  ...REFUSED_ASNS,
  "AS14061", // DigitalOcean
  "AS16276", // OVH
  "AS24940", "AS213230", // Hetzner
  "AS63949", // Linode / Akamai Connected Cloud
  "AS20473", // Vultr / Choopa
  "AS31898", // Oracle Cloud
  "AS51167", "AS141995", // Contabo
  "AS60781", "AS28753", "AS16265", "AS59253", // Leaseweb
  "AS12876", // Scaleway
  "AS47583", // Hostinger
  "AS45102", "AS37963", // Alibaba Cloud
  "AS132203", "AS45090", // Tencent Cloud
  "AS8560", // IONOS
  "AS40676", // Psychz
  "AS8100", // QuadraNet
  "AS36352", // ColoCrossing
  "AS53667", // FranTech / BuyVM
  "AS54290", // Hostwinds
  "AS21859", // Zenlayer
  "AS11878", // tzulo
  "AS62240", // Clouvider
]);

/** Whether an ASN is one whose hosting is refused outright. */
export const isRefusedAsn = (asn: string | null | undefined): boolean => !!asn && REFUSED_ASNS.has(asn.toUpperCase());

/** Whether a network's names (provider, organisation, hostname) are a
 * school's or a school web filter's. */
export const schoolByName = (names: string): boolean => SCHOOL_NAMES.test(names) || SCHOOL_FILTER_NETWORKS.test(names);

/** A school network: typed education, or a school web filter. */
export function isSchoolNetwork(asnType: string | null, companyType: string | null, asnName: string | null): boolean {
  return asnType === "education" || companyType === "education" || (!!asnName && SCHOOL_FILTER_NETWORKS.test(asnName));
}

/**
 * Education beats hosting because school web filters (Zscaler, Securly)
 * egress through hosting networks; it never beats tor. Relay beats a vpn flag
 * and hosting while relay is allowed: proxycheck calls every Private Relay
 * egress a hosted VPN.
 */
function scoreVerdict(
  p: IpPrivacy,
  asnType: string | null,
  school: boolean,
  asn: string | null,
): { score: number; reasons: string[] } {
  const reasons: string[] = [];
  let score = 0;
  const flag = (on: boolean, weight: number, name: string) => {
    if (!on) return;
    reasons.push(name);
    score = Math.max(score, weight);
  };
  const onHosting = p.hosting || asnType === "hosting";
  flag(p.tor, 100, "tor");
  // A vpn or proxy flag off a hosting network was mostly school districts,
  // web filters and business lines with ipinfo (27 of the first 29 on prod),
  // so it refuses on a hosting network, or for a vpn whose operator
  // proxycheck can name (NordVPN's residential exits). Elsewhere it is
  // recorded and nothing more.
  if (p.vpn && !p.relay) {
    if ((onHosting || !!p.service) && !school) flag(true, 100, "vpn");
    else reasons.push("vpn_unconfirmed");
  }
  if (p.proxy) {
    if (onHosting && !school) flag(true, 100, "proxy");
    else reasons.push("proxy_unconfirmed");
  }
  if (onHosting) {
    if (school) reasons.push("datacenter_education");
    else if (p.relay && !IP_INTELLIGENCE_BLOCK_ICLOUD_RELAY) reasons.push("datacenter_relay");
    else if (!asn || !CLOUD_ASNS.has(asn.toUpperCase())) reasons.push("datacenter_unconfirmed");
    else if (!REFUSED_ASNS.has(asn.toUpperCase())) reasons.push("datacenter_flagged");
    else if (IP_INTELLIGENCE_BLOCK_DATACENTER) flag(true, 80, "datacenter");
    else reasons.push("datacenter_ignored");
  }
  if (p.relay) {
    if (IP_INTELLIGENCE_BLOCK_ICLOUD_RELAY) flag(true, 100, "icloud_relay");
    else reasons.push("relay_ignored");
  }
  return { score, reasons };
}

// proxycheck's caching guidance: a clean answer for at most an hour, a
// positive one until its listing's delist time, or 15 minutes without one.
// Kept longer, an address that has stopped being a VPN exit stays refused.
const CLEAN_FRESH_MS = HOUR_MS;
const LISTED_FRESH_MS = 15 * 60_000;

const NETWORK_TYPES: Record<string, string> = {
  residential: "isp",
  // A carrier's addresses are shared by everyone behind its NAT, so a mobile
  // line is never a home network that links two accounts.
  wireless: "mobile",
  business: "business",
  hosting: "hosting",
};

/** One proxycheck record. Null when it has no detections block: nothing to
 * judge on. */
function parseProxycheck(ip: string, rec: ProxycheckRecord): IpVerdict | null {
  const d = rec?.detections;
  if (!d || typeof d !== "object") return null;
  const net = rec.network ?? {};
  const loc = rec.location ?? {};
  const org = str(net.organisation);
  const asnName = str(net.provider) ?? org;
  const operator = str(rec.operator?.name, 64);
  const type = str(net.type, 32)?.toLowerCase() ?? "";
  // The reverse hostname too: a district on a carrier's line shows up only as
  // *.k12.<state>.us, and Securly's exits on AWS only as *.securly.com, with
  // Amazon for provider and organisation. Typed education, so the cache keeps
  // it a school.
  const names = `${asnName ?? ""} | ${org ?? ""} | ${str(net.hostname, 255) ?? ""}`;
  const asnType =
    SCHOOL_NAMES.test(names) || SCHOOL_FILTER_NETWORKS.test(names) ? "education" : (NETWORK_TYPES[type] ?? null);
  const privacy: IpPrivacy = {
    vpn: d.vpn === true,
    proxy: d.proxy === true,
    tor: d.tor === true,
    // Its operator is "iCloud", its organisation "iCloud Private Relay".
    relay: /^icloud\b/i.test(operator ?? "") || /icloud private relay/i.test(org ?? ""),
    hosting: d.hosting === true,
    service: operator ?? "",
  };
  const asn = str(net.asn, 32);
  const school = isSchoolNetwork(asnType, null, asnName);
  const { score, reasons } = scoreVerdict(privacy, asnType, school, asn);
  const now = Date.now();
  const listed = privacy.vpn || privacy.proxy || privacy.tor || d.anonymous === true;
  const delist = Date.parse(String(rec.detection_history?.delist_datetime ?? ""));
  const freshMs = !listed ? CLEAN_FRESH_MS : delist > now ? Math.min(delist - now, cacheTtlMs()) : LISTED_FRESH_MS;
  return {
    ip,
    blocked: score >= IP_INTELLIGENCE_BLOCK_THRESHOLD,
    score,
    reasons,
    asn,
    asnName,
    source: "live",
    asnType,
    companyType: null,
    country: str(loc.country_code, 8),
    region: str(loc.region_name),
    city: str(loc.city_name),
    timezone: str(loc.timezone, 64),
    route: str(net.range, 64),
    privacy,
    school,
    freshUntil: iso(now + freshMs),
  };
}

/* ---------------------------------------------------------------- caching -- */

const CACHE_MAX = 5_000;
const ERROR_TTL_MS = 60_000;
// `failedUntil`: a lookup for this address just failed, so the gate fails
// open without asking again, while what was known stays readable.
const memoryCache = new Map<string, { verdict: IpVerdict; expires: number; failedUntil: number }>();

function cacheTtlMs(): number {
  return Math.max(1, IP_INTELLIGENCE_CACHE_TTL_HOURS) * HOUR_MS;
}

function readMemory(ip: string): { verdict: IpVerdict; failedUntil: number } | null {
  const hit = memoryCache.get(ip);
  if (!hit) return null;
  if (hit.expires <= Date.now()) {
    memoryCache.delete(ip);
    return null;
  }
  return {
    verdict: { ...hit.verdict, source: hit.verdict.source === "error" ? "error" : "cache" },
    failedUntil: hit.failedUntil,
  };
}

function writeMemory(ip: string, verdict: IpVerdict, ttlMs: number, failedUntil = 0) {
  memoryCache.set(ip, { verdict, expires: Date.now() + ttlMs, failedUntil });
  // Bounded: one entry per distinct client IP would otherwise grow without
  // limit on a server that stays up for months.
  if (memoryCache.size > CACHE_MAX) {
    const now = Date.now();
    for (const [k, v] of memoryCache) if (v.expires <= now) memoryCache.delete(k);
    if (memoryCache.size > CACHE_MAX) {
      const excess = memoryCache.size - CACHE_MAX;
      let i = 0;
      for (const k of memoryCache.keys()) {
        if (i++ >= excess) break;
        memoryCache.delete(k);
      }
    }
  }
}

/** Drops an IP from both cache layers, and the allowlist rules. Called when
 * a mod allowlists an IP, CIDR or ASN so the change takes effect on the next
 * attempt rather than in a week. */
export async function invalidateIpCache(ip: string): Promise<void> {
  memoryCache.delete(ip);
  sharedSingleCache.delete(ip);
  sharedSingleCache.delete(ipNetKey(ip));
  allowRulesCache = null;
  try {
    await db.delete(ipIntelligenceCache).where(eq(ipIntelligenceCache.ip, ip));
  } catch {
    // Cache eviction is best-effort; the TTL cleans up regardless.
  }
}

function parsePrivacy(raw: string | null): IpPrivacy | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw);
    if (!p || typeof p !== "object") return null;
    return {
      vpn: p.vpn === true,
      proxy: p.proxy === true,
      tor: p.tor === true,
      relay: p.relay === true,
      hosting: p.hosting === true,
      service: typeof p.service === "string" ? p.service : "",
    };
  } catch {
    return null;
  }
}

async function readDbCache(ip: string): Promise<IpVerdict | null> {
  const [row] = await db
    .select()
    .from(ipIntelligenceCache)
    .where(eq(ipIntelligenceCache.ip, ip))
    .limit(1);
  if (!row) return null;

  const age = Date.now() - new Date(row.checkedAt).getTime();
  if (!Number.isFinite(age) || age > cacheTtlMs()) return null;
  // Rows ipinfo and the provider before it wrote, judged by other rules.
  if (row.provider !== PROVIDER) return null;

  let reasons: string[] = [];
  try {
    const parsed = JSON.parse(row.reasons);
    if (Array.isArray(parsed)) reasons = parsed.map(String);
  } catch {
    // A malformed row loses its reasons, not its verdict.
  }

  const privacy = parsePrivacy(row.privacy);
  const school = isSchoolNetwork(row.asnType, row.companyType, row.asnName);
  // A row keeps the provider's raw answer, so its verdict is worked out again
  // with today's rules: a scoring fix (iCloud Private Relay is not a
  // datacenter) reaches every cached address at once, not as each row expires.
  const rescored = privacy ? scoreVerdict(privacy, row.asnType, school, row.asn) : null;
  return {
    ip,
    blocked: rescored ? rescored.score >= IP_INTELLIGENCE_BLOCK_THRESHOLD : !!row.blocked,
    score: rescored ? rescored.score : row.score,
    reasons: rescored ? rescored.reasons : reasons,
    asn: row.asn,
    asnName: row.asnName,
    source: "cache",
    asnType: row.asnType,
    companyType: row.companyType,
    country: row.country,
    region: row.region,
    city: row.city,
    timezone: row.timezone,
    route: row.route,
    privacy,
    school,
    freshUntil: row.freshUntil ?? null,
  };
}

function cacheRow(verdict: IpVerdict, checkedAt = new Date().toISOString()) {
  return {
    ip: verdict.ip,
    blocked: verdict.blocked,
    score: verdict.score,
    reasons: JSON.stringify(verdict.reasons),
    asn: verdict.asn,
    asnName: verdict.asnName,
    checkedAt,
    asnType: verdict.asnType,
    companyType: verdict.companyType,
    country: verdict.country,
    region: verdict.region,
    city: verdict.city,
    timezone: verdict.timezone,
    route: verdict.route,
    privacy: verdict.privacy ? JSON.stringify(verdict.privacy) : null,
    provider: PROVIDER,
    freshUntil: verdict.freshUntil,
  };
}

async function writeDbCache(verdict: IpVerdict): Promise<void> {
  const row = cacheRow(verdict);
  await db.insert(ipIntelligenceCache).values(row).onConflictDoUpdate({
    target: ipIntelligenceCache.ip,
    set: row,
  });
}

/** What is already known about an IP, without asking the provider. Never
 * throws. The staff dossier and networkClass read it. */
export async function cachedIpVerdict(ip: string): Promise<IpVerdict | null> {
  const hit = readMemory(ip)?.verdict;
  if (hit) return hit.source === "error" ? null : hit;
  try {
    const stored = await readDbCache(ip);
    if (stored) writeMemory(ip, stored, cacheTtlMs());
    return stored;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------ rate guard -- */

// The plan is 80k lookups a day. Background lookups (logins, new IP rows) are
// metered, stop once the day's usage nears the limit so the rest is left for
// registration, and stop while proxycheck is refusing.
const BACKOFF_MIN_MS = 5 * 60_000;
const BACKOFF_MAX_MS = HOUR_MS;
const BACKGROUND_PER_MIN = 30;
let backoffMs = 0;
let backoffUntil = 0;
let bgTokens = BACKGROUND_PER_MIN;
let bgAt = Date.now();

function noteRateLimited(status: number, log?: FastifyBaseLogger) {
  backoffMs = Math.min(BACKOFF_MAX_MS, backoffMs ? backoffMs * 2 : BACKOFF_MIN_MS);
  backoffUntil = Date.now() + backoffMs;
  log?.warn({ status, backoffMs }, "ip intelligence: rate limited, background lookups paused");
  opsAlert(
    "ip-rate-limited",
    "IP lookups rate limited",
    `proxycheck answered ${status}. Background lookups are paused for ${Math.round(backoffMs / 60_000)} min; registration still looks up.`,
  );
}

function takeBackgroundLookup(now = Date.now()): boolean {
  if (now < backoffUntil) return false;
  if (quota?.limit && quota.today !== null && quota.today >= quota.limit * QUOTA_BACKGROUND_SHARE) return false;
  bgTokens = Math.min(BACKGROUND_PER_MIN, bgTokens + ((now - bgAt) / 60_000) * BACKGROUND_PER_MIN);
  bgAt = now;
  if (bgTokens < 1) return false;
  bgTokens -= 1;
  return true;
}

// alertOps has its own cap; this one keeps a repeating condition (a raid on
// one ASN, a provider stuck at 429) to one page an hour.
const OPS_ALERT_EVERY_MS = HOUR_MS;
const opsAlertedAt = new Map<string, number>();
function opsAlert(key: string, title: string, body: string) {
  const now = Date.now();
  if (now - (opsAlertedAt.get(key) ?? 0) < OPS_ALERT_EVERY_MS) return;
  if (opsAlertedAt.size > 1_000) opsAlertedAt.clear();
  opsAlertedAt.set(key, now);
  alertOps(title, body);
}

// When to page the owner about signups. alertOps caps the webhook; opsAlert
// keeps each condition to one page an hour.
const ALERT_WINDOW_MS = 10 * 60_000;
// Prod's school-hours peak (2026-10-15) is about 435 sign-ups an hour, some
// 72 in ten minutes, so the old 20 paged all day. A burst is well past that.
export const SIGNUP_BURST_ALERT = 200;
const ALERT_ASN_BLOCKS = 8;
const ALERT_UNCHECKED_SHARE = 0.2;
const UNCHECKED_SAMPLE = 50;
const alertHits = new Map<string, number[]>();
const uncheckedSample: boolean[] = [];

/** Events under `key` in the last `windowMs`, this one included. */
function countRecent(key: string, windowMs: number, now = Date.now()): number {
  const list = (alertHits.get(key) ?? []).filter((t) => now - t < windowMs);
  list.push(now);
  if (alertHits.size > 1_000) alertHits.clear();
  alertHits.set(key, list);
  return list.length;
}

/** Called once per signup lookup: pages when more than a fifth of the last
 * fifty went unanswered, since every one of those skipped the VPN check. */
function noteLookup(unchecked: boolean) {
  uncheckedSample.push(unchecked);
  if (uncheckedSample.length > UNCHECKED_SAMPLE) uncheckedSample.shift();
  const missed = uncheckedSample.filter(Boolean).length;
  if (uncheckedSample.length >= 20 && missed / uncheckedSample.length > ALERT_UNCHECKED_SHARE)
    opsAlert(
      "ip-unchecked",
      "IP checks are failing",
      `${missed} of the last ${uncheckedSample.length} signups went through without an IP check (provider slow or down).`,
    );
}

/* --------------------------------------------------------------- provider -- */

const PROVIDER = "proxycheck";

/** A reply that refuses the key (out of queries, too many a second, a bad
 * key) says so in `status`, whatever the HTTP code. */
const isDenied = (res: Response, data: { status?: unknown } | null) =>
  res.status === 429 || res.status === 401 || res.status === 403 || data?.status === "denied";

async function fetchVerdict(
  ip: string,
  log: FastifyBaseLogger | undefined,
  timeoutMs: number,
): Promise<IpVerdict> {
  const url = `${PROXYCHECK_BASE_URL}/${encodeURIComponent(ip)}?key=${encodeURIComponent(proxycheckKey())}`;
  try {
    const res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
    const contentType = res.headers.get("content-type") ?? "";
    const data = contentType.includes("json")
      ? ((await res.json()) as Record<string, unknown> & { status?: unknown })
      : null;
    if (isDenied(res, data)) noteRateLimited(res.status, log);
    if (!res.ok || !data || (data.status !== "ok" && data.status !== "warning")) {
      log?.warn({ ip, status: res.status, answer: data?.status }, "ip intelligence: unusable response");
      return allow(ip, "error");
    }

    // Keyed by the address as proxycheck writes it, which for IPv6 need not
    // be the spelling sent.
    const rec = (data[ip] ?? Object.values(data).find((v) => !!v && typeof v === "object")) as ProxycheckRecord;
    const verdict = rec ? parseProxycheck(ip, rec) : null;
    if (!verdict) {
      log?.warn({ ip }, "ip intelligence: response had no detections block");
      return allow(ip, "error");
    }
    backoffMs = 0;
    backoffUntil = 0;
    return verdict;
  } catch (err) {
    // Timeouts, DNS failures, malformed JSON. Signup must survive all of them.
    log?.warn({ ip, err: String(err) }, "ip intelligence: lookup failed, allowing");
    return allow(ip, "error");
  }
}

/* -------------------------------------------------------------- allowlist -- */

// Read on every signup and every network class; a mod edit drops it through
// invalidateIpCache, so the TTL only bounds an edit made some other way.
const ALLOW_RULES_TTL_MS = 30_000;
let allowRulesCache: { at: number; rules: string[] } | null = null;
const ASN_RULE = /^AS\d+$/i;

async function allowRules(): Promise<string[]> {
  if (allowRulesCache && Date.now() - allowRulesCache.at < ALLOW_RULES_TTL_MS)
    return allowRulesCache.rules;
  const rows = await db.select({ ip: ipAllowlist.ip }).from(ipAllowlist);
  const rules = rows.map((r) => r.ip.trim()).filter(Boolean);
  allowRulesCache = { at: Date.now(), rules };
  return rules;
}

// Every reason a verdict blocks on besides the datacenter flag: what an ASN
// rule never lifts.
const ANONYMISER_REASONS = new Set(["tor", "vpn", "proxy", "icloud_relay"]);

// ipMatchesRule (request-ip.ts) knows addresses and CIDRs only; an "AS123"
// row needs the ASN, which only the provider or the cache can supply.
function matchesAllowRule(ip: string, asn: string | null | undefined, rule: string): boolean {
  if (ASN_RULE.test(rule)) return !!asn && asn.toUpperCase() === rule.toUpperCase();
  return ipMatchesRule(ip, rule);
}

/** Whether `ip` is on the allowlist by address, CIDR or (when `asn` is
 * known) "AS<number>" row. */
export async function isAllowlisted(ip: string, asn?: string | null): Promise<boolean> {
  const rules = await allowRules();
  return rules.some((rule) => matchesAllowRule(ip, asn, rule));
}

/* ------------------------------------------------------------------ gate -- */

/**
 * Scores a single IP, consulting the allowlist and both cache layers first.
 * Never throws. A signup or a mod's ip-check asks again once the verdict is
 * past its freshUntil; `background` lookups (anything else) only need the
 * network's facts, so they take any cached verdict, are metered, and stop
 * while the provider is rate limiting.
 */
export async function checkIpIntelligence(
  ip: string,
  log?: FastifyBaseLogger,
  opts: { background?: boolean; timeoutMs?: number } = {},
): Promise<IpVerdict> {
  if (!ipIntelligenceEnabled() || !proxycheckKey()) return allow(ip, "disabled");
  // Loopback in dev, private ranges behind the proxy, CGNAT: nothing a
  // reputation API can say anything useful about.
  if (isNonRoutableIp(ip)) return allow(ip, "skip");

  let rules: string[];
  try {
    rules = await allowRules();
    if (rules.some((rule) => matchesAllowRule(ip, null, rule))) return allow(ip, "allowlist");
  } catch (err) {
    // If the allowlist can't be read we must not block on stale intelligence,
    // since the allowlist is the only escape hatch from a bad verdict.
    log?.warn({ ip, err: String(err) }, "ip intelligence: allowlist read failed, allowing");
    return allow(ip, "error");
  }
  // The ASN only exists once something has been looked up, so an ASN rule is
  // applied to the cached or live verdict rather than up front. It is for a
  // school whose filter egresses through a host, so it lifts that flag and
  // nothing else: a VPN on the same ASN is still a VPN.
  const byAsn = (v: IpVerdict): IpVerdict =>
    v.asn && rules.some((rule) => matchesAllowRule(ip, v.asn, rule))
      ? {
          ...v,
          blocked: v.blocked && v.reasons.some((r) => ANONYMISER_REASONS.has(r)),
          reasons: v.reasons.map((r) => (r === "datacenter" ? "datacenter_allowlisted" : r)),
          source: "allowlist",
        }
      : v;

  const now = Date.now();
  const usable = (v: IpVerdict) => !!opts.background || (!!v.freshUntil && Date.parse(v.freshUntil) > now);
  const mem = readMemory(ip);
  // A remembered failure stays a failure, so the signup that meets it still
  // gets ip_unchecked and its re-check.
  if (mem && (mem.failedUntil > now || mem.verdict.source === "error")) return allow(ip, "error");
  let stored = mem?.verdict ?? null;
  if (!stored) {
    try {
      stored = await readDbCache(ip);
      if (stored) writeMemory(ip, stored, cacheTtlMs());
    } catch (err) {
      log?.warn({ ip, err: String(err) }, "ip intelligence: cache read failed");
    }
  }
  if (stored && usable(stored)) return byAsn(stored);

  if (opts.background && !takeBackgroundLookup()) return allow(ip, "skip");

  const verdict = await fetchVerdict(ip, log, opts.timeoutMs ?? IP_INTELLIGENCE_TIMEOUT_MS);

  if (verdict.source === "error") {
    // Short negative TTL only: a remembered failure would otherwise pin an
    // allow-verdict on a bad IP long after the provider recovered. What was
    // known stays, so a school keeps its class through an outage.
    writeMemory(ip, stored ?? verdict, stored ? cacheTtlMs() : ERROR_TTL_MS, now + ERROR_TTL_MS);
    return verdict;
  }

  writeMemory(ip, verdict, cacheTtlMs());
  try {
    await writeDbCache(verdict);
  } catch (err) {
    log?.warn({ ip, err: String(err) }, "ip intelligence: cache write failed");
  }
  return byAsn(verdict);
}

/**
 * The original single-shot gate: a user-visible reason string when the signup
 * should be refused, or null to let it through. The register route uses
 * assessSignup below; this stays for anything that only wants the old rule.
 */
export async function gateSignup(
  req: FastifyRequest,
  opts: { username?: string; fingerprint?: string | null } = {},
): Promise<string | null> {
  const ip = realClientIp(req);
  const fingerprint = opts.fingerprint || null;

  // Raid control. In its own try, ahead of the one below: that catch fails
  // open by returning null, which here would skip the ban checks as well. Not
  // recorded as a block either, since a paused sign-up says nothing about the
  // person making it.
  try {
    if (signupsPaused((await getLockdown()).signupsPausedUntil))
      return SIGNUPS_PAUSED_MESSAGE;
  } catch (err) {
    req.log.warn({ err: String(err) }, "signup gate: pause lookup failed, allowing");
  }

  try {
    // Registration never checked this before, so a banned user could simply
    // make a new account from the same device and be back in seconds.
    if (fingerprint) {
      const hwBan = await activeHardwareBan(fingerprint);
      if (hwBan) {
        await recordBlock(ip, opts.username, fingerprint, ["hardware_ban"], 100, req.log);
        return hwBan.reason || DEVICE_BAN_MESSAGE;
      }
    }
  } catch (err) {
    // Same fail-open rule as the provider call: a DB hiccup here must not take
    // registration offline.
    req.log.warn({ ip, err: String(err) }, "signup gate: ban lookup failed, allowing");
    return null;
  }

  const verdict = await checkIpIntelligence(ip, req.log);
  if (!verdict.blocked) return null;

  await recordBlock(ip, opts.username, fingerprint, verdict.reasons, verdict.score, req.log);
  return IP_BLOCK_MESSAGE;
}

async function recordBlock(
  ip: string,
  username: string | undefined,
  fingerprint: string | null,
  reasons: string[],
  score: number,
  log?: FastifyBaseLogger,
): Promise<void> {
  log?.info({ ip, username, reasons, score }, "signup blocked");
  try {
    await db.insert(blockedSignups).values({
      id: randomUUID(),
      ip,
      username: username ? username.slice(0, 64) : null,
      fingerprint: fingerprint ? fingerprint.slice(0, 128) : null,
      reasons: JSON.stringify(reasons),
      score,
      createdAt: new Date().toISOString(),
    });
  } catch (err) {
    // Logging a refusal must never turn into a 500 on the register route.
    log?.warn({ ip, err: String(err) }, "signup gate: failed to record blocked signup");
  }
}

/** Recent refusals, newest first — powers GET /api/mod/blocked-signups. */
export async function recentBlockedSignups(limit = 100) {
  const capped = Math.max(1, Math.min(500, limit));
  return db
    .select()
    .from(blockedSignups)
    .orderBy(desc(blockedSignups.createdAt))
    .limit(capped);
}

/* ---------------------------------------------------------- network class -- */

export type NetworkClass = "school" | "shared" | "normal";

// A school or a library behind one address: many unrelated people, each on
// their own browser. Both numbers have to hold, so one person with ten
// accounts on one browser never makes their home connection "shared".
export const SHARED_MIN_ACCOUNTS = 10;
export const SHARED_MIN_DEVICES = 6;
export const SHARED_WINDOW_DAYS = 14;

let sharedNets = new Set<string>();
let sharedNetsReady = false;
let sharedRunning = false;
// Before the first full recomputeSharedNetworks sweep finishes (2 min after
// boot, or in a process that does not run startRiskTimers), answer per-IP from
// an indexed lookup so shared school NATs never briefly flip to "normal".
const sharedSingleCache = new LruCache<boolean>("shared-net-single", 5_000, 5 * 60_000, Date.now, false);

const isV6 = (ip: string) => ip.includes(":");

function inSharedSet(ip: string): boolean {
  return sharedNets.has(ip) || (isV6(ip) && sharedNets.has(ipNetKey(ip) ?? ip));
}

function checkSingleSharedNet(ip: string, now = Date.now()): boolean {
  try {
    const net = isV6(ip) ? ipNetKey(ip) : ip;
    const cutoff = iso(now - SHARED_WINDOW_DAYS * DAY_MS);
    const nowIso = iso(now);
    // Indexed on user_ips(ip); capped so a giant school NAT still proves >=10
    // live accounts in a fraction of a millisecond.
    const rows = sqlite
      .query(
        `SELECT DISTINCT ui.user_id AS id
         FROM user_ips ui
         JOIN users u ON u.id = ui.user_id
         WHERE ui.ip = ? AND ui.last_seen >= ?
           AND (u.chat_banned_until IS NULL OR u.chat_banned_until <= ?)
         LIMIT 200`,
      )
      .all(net, cutoff, nowIso) as { id: string }[];
    if (rows.length < SHARED_MIN_ACCOUNTS) return false;
    return deviceKeyCount(rows.map((r) => r.id), cutoff, SHARED_MIN_DEVICES) >= SHARED_MIN_DEVICES;
  } catch {
    return false;
  }
}

/**
 * school: an education network or school web filter, or on the allowlist (address,
 * CIDR or ASN). shared: recomputed hourly (recomputeSharedNetworks), or checked
 * per-IP on demand before the first sweep finishes so restarts never create a
 * window where a school NAT counts as "normal". Either one means no IP links,
 * no IP score and no whole-IP punishment. Memory first, then at most one
 * primary-key read of the cache. Never throws.
 */
export async function networkClass(ip: string, known?: IpVerdict | null): Promise<NetworkClass> {
  try {
    const rules = await allowRules();
    if (rules.some((rule) => matchesAllowRule(ip, null, rule))) return "school";
    const v = known && known.source !== "error" && known.source !== "skip" ? known : await cachedIpVerdict(ip);
    if (v?.school) return "school";
    if (v?.asn && rules.some((rule) => matchesAllowRule(ip, v.asn, rule))) return "school";
  } catch {
    // Unreadable allowlist or cache: fall through to the shared set.
  }
  if (sharedNetsReady) return inSharedSet(ip) ? "shared" : "normal";
  const net = isV6(ip) ? ipNetKey(ip) : ip;
  let shared = sharedSingleCache.get(net);
  if (shared === undefined) {
    shared = checkSingleSharedNet(net);
    sharedSingleCache.set(net, shared);
  }
  return shared ? "shared" : "normal";
}

const SCAN_SLICE = 5_000;
const yieldToRequests = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Every user_ips row seen since `cutoff`, read in rowid slices with a yield
 * between them: the table has no last_seen index, and one full scan would
 * hold every socket and timer for its whole length. */
async function scanRecentUserIps(cutoff: string, fn: (userId: string, ip: string) => void) {
  const q = sqlite.query(
    "SELECT rowid AS r, user_id AS u, ip, last_seen AS s FROM user_ips WHERE rowid > ? ORDER BY rowid LIMIT ?",
  );
  let after = 0;
  for (;;) {
    const rows = q.all(after, SCAN_SLICE) as { r: number; u: string; ip: string; s: string }[];
    for (const row of rows) if (row.s >= cutoff) fn(row.u, row.ip);
    if (rows.length < SCAN_SLICE) return;
    after = rows[rows.length - 1].r;
    await yieldToRequests();
  }
}

function bannedUserIds(now: number): Set<string> {
  const nowIso = iso(now);
  const rows = sqlite
    .query(
      `SELECT id FROM users WHERE chat_banned_until IS NOT NULL AND chat_banned_until > ?
       UNION
       SELECT user_id AS id FROM deleted_accounts WHERE chat_banned_until IS NOT NULL AND chat_banned_until > ?`,
    )
    .all(nowIso, nowIso) as { id: string }[];
  return new Set(rows.map((r) => r.id));
}

function excludedFromSharedNet(now: number): Set<string> {
  // Banned accounts and deleted accounts never turn a home IP into a "shared"
  // network — otherwise cycling and deleting accounts from one IP would exempt
  // it from IP-based alt linking and network closures.
  const rows = sqlite
    .query(
      `SELECT id FROM users WHERE chat_banned_until IS NOT NULL AND chat_banned_until > ?
       UNION
       SELECT user_id AS id FROM deleted_accounts`,
    )
    .all(iso(now)) as { id: string }[];
  return new Set(rows.map((r) => r.id));
}

/** Distinct did: and legacy keys these accounts used since `cutoff`, counted
 * up to `enough` (no need to know the rest). */
function deviceKeyCount(userIds: string[], cutoff: string, enough: number): number {
  const keys = new Set<string>();
  for (let i = 0; i < userIds.length && keys.size < enough; i += 500) {
    const chunk = userIds.slice(i, i + 500);
    const rows = sqlite
      .query(
        `SELECT DISTINCT fingerprint AS k FROM user_devices WHERE user_id IN (${chunk.map(() => "?").join(",")}) AND last_seen >= ?`,
      )
      .all(...chunk, cutoff) as { k: string }[];
    for (const { k } of rows) if (k.startsWith("did:") || isLegacyFp(k)) keys.add(k);
  }
  return keys.size;
}

/** Rebuilds the shared-network set from the last 14 days of user_ips. Runs
 * hourly from startRiskTimers; returns how many networks qualified. */
export async function recomputeSharedNetworks(now = Date.now()): Promise<number> {
  if (sharedRunning) return sharedNets.size;
  sharedRunning = true;
  try {
    const cutoff = iso(now - SHARED_WINDOW_DAYS * DAY_MS);
    const byNet = new Map<string, Set<string>>();
    await scanRecentUserIps(cutoff, (userId, ip) => {
      let ids = byNet.get(ip);
      if (!ids) byNet.set(ip, (ids = new Set()));
      ids.add(userId);
    });
    const excluded = excludedFromSharedNet(now);
    const next = new Set<string>();
    for (const [net, ids] of byNet) {
      if (ids.size < SHARED_MIN_ACCOUNTS) continue;
      const live = [...ids].filter((id) => !excluded.has(id));
      if (live.length < SHARED_MIN_ACCOUNTS) continue;
      if (deviceKeyCount(live, cutoff, SHARED_MIN_DEVICES) >= SHARED_MIN_DEVICES) next.add(net);
      await yieldToRequests();
    }
    sharedNets = next;
    sharedNetsReady = true;
    sharedSingleCache.clear();
    return next.size;
  } finally {
    sharedRunning = false;
  }
}

/* ---------------------------------------------------------- network bans -- */

// A banned person back on a fresh account from the same home connection: the
// browser is new each time, so only the address ties the accounts together.
// When a young account is banned on a network another banned account used
// lately, the network is closed to new accounts for a while: no sign-ups, and
// no posting by an account still on probation or watched (screening.ts).
// Older accounts there keep posting, since a sibling is not the evader. Never
// a school or shared network, and never for good: IP bans were dropped once
// for taking out bystanders while the target switched to mobile data. An
// allowlist entry, or lifting the ban that closed it, opens it again.
export const IP_BAN_EVADER_DAYS = 7;
export const IP_BAN_LOOKBACK_DAYS = 30;
/** How long a network stays closed with 2, 3, or 4 or more banned accounts on it. */
export const IP_BAN_HOURS = [24, 72, 7 * 24];
export const IP_BAN_MESSAGE = "New accounts can't sign up or post from this network right now.";

// On a school or shared network we never close the whole IP, because hundreds
// of unrelated students sit behind it. Instead, when young accounts sharing
// BOTH the network AND the same hardware hash keep getting banned (and make up
// at least half of recent signups on that (net, hw) pair), we close just that
// (net, hw) pair to new signups and probation/watched posts. Existing accounts
// and other devices on the same network are untouched.
export const IP_HW_BAN_MIN_ACCOUNTS = 3;
export const IP_HW_BAN_LOOKBACK_DAYS = 7;
export const IP_HW_BAN_HOURS = [24, 72, 7 * 24, 30 * 24];
/** How many young accounts banned on a school/shared network in 24h turns on
 * automatic watches for new signups on that network (even on a fresh hw hash). */
export const NETWORK_BAN_BURST_24H = 4;

/** Closes the networks a just-banned young account used in the last day (see
 * above) and returns them. On normal networks it closes the whole network
 * (`ip_ban`); on school or shared networks it closes only the `(net, hw)`
 * pairs dominated by recent banned young accounts (`ip_hw_ban`, returned as
 * `net#hw`). banAccount calls it once the account ban is written, so the
 * account counts itself. In log mode a closure is only recorded. Never throws. */
export async function closeEvaderNetworks(userId: string, now = Date.now()): Promise<string[]> {
  try {
    const user = sqlite.query("SELECT username, created_at AS createdAt FROM users WHERE id = ?").get(userId) as {
      username: string;
      createdAt: string;
    } | null;
    if (!user || !(now - Date.parse(user.createdAt) < IP_BAN_EVADER_DAYS * DAY_MS)) return [];
    // Addresses only: user_ips also keeps each IPv6 /64, which ipNetKey gives back.
    const ips = sqlite
      .query("SELECT ip FROM user_ips WHERE user_id = ? AND last_seen >= ? AND ip NOT LIKE '%/%' LIMIT 20")
      .all(userId, iso(now - DAY_MS)) as { ip: string }[];
    const enforced = (await getRiskMode()) === "enforce";
    const closed: string[] = [];
    const seenNets = new Set<string>();
    let hws: string[] | null = null;
    for (const { ip } of ips) {
      const net = ipNetKey(ip);
      if (seenNets.has(net) || isNonRoutableIp(ip)) continue;
      seenNets.add(net);
      const cls = await networkClass(ip);
      if (cls === "normal") {
        const { n } = sqlite
          .query(
            `SELECT COUNT(DISTINCT ui.user_id) AS n
             FROM user_ips ui
             LEFT JOIN users u ON u.id = ui.user_id
             LEFT JOIN deleted_accounts da ON da.user_id = ui.user_id
             WHERE ui.ip = ? AND ui.last_seen >= ? AND COALESCE(u.chat_banned_until, da.chat_banned_until) > ?`,
          )
          .get(net, iso(now - IP_BAN_LOOKBACK_DAYS * DAY_MS), iso(now)) as { n: number };
        if (n < 2) continue;
        const hours = IP_BAN_HOURS[Math.min(n - 2, IP_BAN_HOURS.length - 1)];
        await recordRiskEvent({
          event: "ip_ban",
          action: "ban",
          enforced,
          userId,
          username: user.username,
          ip: net,
          signals: ["ip_banned"],
          detail: { until: iso(now + hours * HOUR_MS), hours, accounts: n },
          at: iso(now),
        });
        closed.push(net);
        continue;
      }
      // School or shared network: scope closure strictly to (net, hw).
      hws ??= userHardwareKeys(userId);
      const since = iso(now - IP_HW_BAN_LOOKBACK_DAYS * DAY_MS);
      const nowIso = iso(now);
      for (const hw of hws) {
        const counts = sqlite
          .query(
            `SELECT COUNT(DISTINCT ud.user_id) AS total,
                    COUNT(DISTINCT CASE WHEN COALESCE(u.chat_banned_until, da.chat_banned_until) > ? THEN ud.user_id END) AS banned
             FROM user_ips ui
             JOIN user_devices ud ON ud.user_id = ui.user_id AND ud.fingerprint IN (?, ?)
             LEFT JOIN users u ON u.id = ud.user_id
             LEFT JOIN deleted_accounts da ON da.user_id = ud.user_id
             WHERE ui.ip = ? AND (u.id IS NOT NULL OR da.user_id IS NOT NULL) AND COALESCE(u.created_at, da.created_at) >= ?`,
          )
          .get(nowIso, `hw:${hw}`, hw, net, since) as { total: number; banned: number } | null;
        const total = Number(counts?.total ?? 0);
        const banned = Number(counts?.banned ?? 0);
        if (banned < IP_HW_BAN_MIN_ACCOUNTS || banned * 2 < total) continue;
        const hours = IP_HW_BAN_HOURS[Math.min(banned - IP_HW_BAN_MIN_ACCOUNTS, IP_HW_BAN_HOURS.length - 1)];
        await recordRiskEvent({
          event: "ip_hw_ban",
          action: "ban",
          enforced,
          userId,
          username: user.username,
          ip: net,
          hw,
          signals: ["ip_hw_banned"],
          detail: { until: iso(now + hours * HOUR_MS), hours, accounts: banned, total },
          at: nowIso,
        });
        closed.push(`${net}#${hw}`);
      }
    }
    return closed;
  } catch (err) {
    console.error("[risk] network not closed", err);
    return [];
  }
}

/** When the closure on this address's network ends, or null when there is
 * none. One whose account has been unbanned since, or whose network has been
 * allowlisted, is over. Never throws. */
export async function activeIpBan(ip: string | null | undefined, now = Date.now()): Promise<string | null> {
  try {
    if (!ip) return null;
    const rows = sqlite
      .query(
        "SELECT user_id AS userId, detail FROM risk_events WHERE ip = ? AND at >= ? AND event = 'ip_ban' AND enforced = 1 ORDER BY at DESC LIMIT 20",
      )
      .all(ipNetKey(ip), iso(now - IP_BAN_HOURS[IP_BAN_HOURS.length - 1] * HOUR_MS)) as {
      userId: string | null;
      detail: string | null;
    }[];
    for (const row of rows) {
      const until = (JSON.parse(row.detail ?? "{}") as { until?: string }).until;
      if (!until || until <= iso(now) || !row.userId) continue;
      const src =
        (sqlite.query("SELECT chat_banned_until AS b FROM users WHERE id = ?").get(row.userId) as {
          b: string | null;
        } | null) ??
        (sqlite.query("SELECT chat_banned_until AS b FROM deleted_accounts WHERE user_id = ?").get(row.userId) as {
          b: string | null;
        } | null);
      if (!src?.b || src.b <= iso(now)) continue;
      return (await networkClass(ip)) === "normal" ? until : null;
    }
    return null;
  } catch {
    return null;
  }
}

/** When a scoped `(net, hw)` closure on this address + hardware hash ends, or
 * null when there is none. Applies on school and shared networks too, because
 * it only targets one hardware hash on that network. Lifts when its source
 * account is unbanned (rows with null `userId` are manual closures). Never
 * throws. */
export async function activeIpHwBan(
  ip: string | null | undefined,
  hw: string | null | undefined,
  now = Date.now(),
): Promise<string | null> {
  try {
    if (!ip || !hw) return null;
    const bare = hw.startsWith("hw:") ? hw.slice(3) : hw;
    const nowIso = iso(now);
    const rows = sqlite
      .query(
        "SELECT user_id AS userId, hw, detail FROM risk_events WHERE ip = ? AND at >= ? AND event = 'ip_hw_ban' AND enforced = 1 ORDER BY at DESC LIMIT 20",
      )
      .all(ipNetKey(ip), iso(now - IP_HW_BAN_HOURS[IP_HW_BAN_HOURS.length - 1] * HOUR_MS)) as {
      userId: string | null;
      hw: string | null;
      detail: string | null;
    }[];
    for (const row of rows) {
      if (row.hw !== bare) continue;
      const until = (JSON.parse(row.detail ?? "{}") as { until?: string }).until;
      if (!until || until <= nowIso) continue;
      if (row.userId) {
        const src =
          (sqlite.query("SELECT chat_banned_until AS b FROM users WHERE id = ?").get(row.userId) as {
            b: string | null;
          } | null) ??
          (sqlite.query("SELECT chat_banned_until AS b FROM deleted_accounts WHERE user_id = ?").get(row.userId) as {
            b: string | null;
          } | null);
        if (!src?.b || src.b <= nowIso) continue;
      }
      return until;
    }
    return null;
  } catch {
    return null;
  }
}

/** Checks whether a probation/watched account posting from `ip` is blocked by
 * either an active `(net, hw)` closure or a manual hardware ban on a `(net, hw)`
 * pair dominated by banned accounts. Never throws. */
export async function activeDeviceNetBlock(
  ip: string | null | undefined,
  userId: string,
  now = Date.now(),
): Promise<{ until: string; signal: "ip_hw_banned" | "banned_device" } | null> {
  try {
    if (!ip || isNonRoutableIp(ip)) return null;
    const hws = userHardwareKeys(userId);
    if (!hws.length) return null;
    const net = ipNetKey(ip);
    for (const hw of hws) {
      const closed = await activeIpHwBan(ip, hw, now);
      if (closed) return { until: closed, signal: "ip_hw_banned" };
    }
    const ban = await activeHardwareBanAny(hws.flatMap((hw) => [`hw:${hw}`, hw]));
    if (ban && !ban.sourceUserId) {
      const bare = ban.fingerprint.startsWith("hw:") ? ban.fingerprint.slice(3) : ban.fingerprint;
      if (hwDominatedOnNet(bare, net, now).dominated) {
        return { until: ban.expiresAt ?? "9999-12-31T00:00:00.000Z", signal: "banned_device" };
      }
    }
    return null;
  } catch {
    return null;
  }
}

/** Young accounts (< IP_BAN_EVADER_DAYS old) seen on `ip` in the last 24h that
 * are currently banned. Used to put new signups on a besieged school/shared
 * network on automatic watch even when the evader changes hardware hashes. */
function recentBannedYoungOnNet(ip: string, now = Date.now()): number {
  try {
    const net = ipNetKey(ip);
    const nowIso = iso(now);
    const row = sqlite
      .query(
        `SELECT COUNT(DISTINCT ui.user_id) AS n
         FROM user_ips ui
         LEFT JOIN users u ON u.id = ui.user_id
         LEFT JOIN deleted_accounts da ON da.user_id = ui.user_id
         WHERE ui.ip = ? AND ui.last_seen >= ?
           AND COALESCE(u.created_at, da.created_at) >= ?
           AND COALESCE(u.chat_banned_until, da.chat_banned_until) > ?`,
      )
      .get(net, iso(now - DAY_MS), iso(now - IP_BAN_EVADER_DAYS * DAY_MS), nowIso) as { n: number } | null;
    return Number(row?.n ?? 0);
  } catch {
    return 0;
  }
}

/* ------------------------------------------------------------ risk policy -- */

/**
 * Signal weights. Tuned in log mode: change them from what risk_events shows
 * over real traffic, never from a guess. Every signal's exact definition is
 * where it is raised (assessSignup / assessLogin); a weight here never
 * widens what a signal means.
 */
export const RISK_WEIGHTS = {
  // Always enforced: today's rules.
  banned_device: 100,
  vpn: 100,
  proxy: 100,
  tor: 100,
  hosting: 100,
  /** Any other reason the provider's verdict blocks (relay when relay
   * blocking is on). */
  ip_reputation: 100,
  /** Too many signups from one network this hour (5, or 60 for school/shared). */
  signup_cap: 100,
  /** A network closed after ban evasion (closeEvaderNetworks); enforce mode only. */
  ip_banned: 100,
  /** A (network, hardware hash) pair closed after repeat ban evasion on a school/shared network. */
  ip_hw_banned: 100,
  // Links to a banned account (findBannedLinks: banned now, or within its
  // RECENT_BAN_DAYS through the same browser). linked_banned_did is the same
  // browser as an account banned right now; the same browser as one whose ban
  // has since ended is linked_past_did, a watch: that person already served
  // the ban. linked_shared_did is a browser more than SHARED_DID_ACCOUNTS
  // accounts used (a family or library PC), which says little on its own.
  linked_banned_did: 100,
  linked_past_did: 50,
  // The same browser as a banned account, but another account that is not
  // banned uses it too (a sibling, a friend's profile): a watch, never a
  // refusal, because the browser is theirs as much as the banned one's.
  linked_live_did: 50,
  linked_shared_did: 20,
  linked_banned_fp: 50,
  linked_banned_hw_net: 60,
  /** A usable hardware hash under a ban banDevicesOf placed. Never a refusal:
   * "usable" is a guess, and a new fleet (a new Chromebook model, a popular
   * phone) can pass it for a while. A ban staff placed by hand refuses. */
  banned_hw: 60,
  // Score only: a provider, or an address, is not a person. Low enough that
  // an address plus one weak browser signal (a time zone) stays under the
  // watch line; it takes something about the device to get there.
  linked_banned_hw_asn: 40,
  linked_banned_net: 25,
  // Velocity, counted from risk_events register rows including this signup.
  multi_account_did: 30,
  high_activity_hw: 30,
  high_activity_ip: 20,
  username_like_banned: 20,
  tz_mismatch: 15,
  relay: 15,
  /** A cloud or VPS provider that is not on the refused list. On
   * its own it is a watch: let in, and in front of staff. */
  cloud_hosting: 50,
  /** A school or shared network currently seeing a burst of young-account bans:
   * new signups are automatically watched even on a fresh hardware hash. */
  network_ban_burst: 50,
  /** Software WebGL renderer (SwiftShader, llvmpipe, Basic Render Driver...)
   * or WebGL unavailable when signals ran: no hardware GPU acceleration.
   * Watches the signup in enforce mode without blocking it. */
  no_gpu_accel: 50,
  did_missing: 10,
  fresh_did: 5,
  tamper: 10,
  no_input: 10,
  // From the browser check (lib/check.ts). The same fingerprint and the same
  // set of extensions as a banned account, on a profile that has extensions
  // of its own: score only, like the provider link, because a profile is a
  // hash and not a person. no_check is a sign-up that came without a pass
  // while passes are not yet required.
  linked_banned_ext: 40,
  /** The check's fingerprint and GPU without the extensions: one model and
   * setup of machine, which siblings and classmates share. Written down for
   * staff, worth nothing on its own. */
  linked_banned_tm: 0,
  no_check: 10,
  /** The provider did not answer in time; re-checked after the reply. */
  ip_unchecked: 0,
} as const;

export type Signal = keyof typeof RISK_WEIGHTS;
export type RiskAction = "allow" | "watch" | "deny";

export const WATCH_SCORE = 50;
export const WATCH_DAYS = 14;
export const MULTI_ACCOUNT_DID_PER_DAY = 3;
export const HIGH_ACTIVITY_HW_PER_DAY = 3;
export const HIGH_ACTIVITY_IP_PER_HOUR = 5;
export const SIGNUP_CAP_NORMAL_PER_HOUR = 5;
export const SIGNUP_CAP_SHARED_PER_HOUR = 60;
export const SIGNUP_ALERT_PER_HOUR = 30;
export const FRESH_DID_MS = 10 * 60_000;
/** Tamper bits b1-b3 (lib/signals.ts): chrome-object mismatch, patched
 * getters, webdriver/zero size. b0, b5 and b6 happen on real browsers often
 * enough to stay out, and b4 (software GL or GPU vs OS) stays out of tamper
 * because no-GPU-accel sign-ups have their own `no_gpu_accel` signal. */
export const TAMPER_MASK = 0b01110;

// Software WebGL renderers used when hardware GPU acceleration is off,
// unavailable, or running inside a headless/VM browser without a real GPU.
const SOFTWARE_GPU_RE =
  /\b(swiftshader|llvmpipe|lavapipe|softpipe|swrast|osmesa|basic render driver|mesa offscreen|software (renderer|rasterizer)|warp)\b/i;

/** Whether a completed device payload reports no hardware GPU acceleration:
 * either a software WebGL renderer, or WebGL failing to initialise ("gpu" or
 * "webGlBasics" recorded in `e`). Returns false when the payload is missing
 * or its signal collector timed out ("signals" in `e`). */
export function noGpuAccel(p: DevicePayloadV2 | null | undefined): boolean {
  if (!p || p.e.includes("signals")) return false;
  const gpu = p.ctx.gpu?.trim() ?? "";
  if (gpu) return SOFTWARE_GPU_RE.test(gpu);
  return p.e.includes("gpu") || p.e.includes("webGlBasics");
}

// Enforced in both modes: these were enforced before risk_mode existed.
const ALWAYS_DENY = new Set<Signal>([
  "banned_device",
  "vpn",
  "proxy",
  "tor",
  "hosting",
  "ip_reputation",
  "signup_cap",
  // Newer, but only ever raised in enforce mode.
  "ip_banned",
  "ip_hw_banned",
]);
const WATCH_LINKS = new Set<Signal>([
  "linked_past_did",
  "linked_live_did",
  "linked_banned_fp",
  "linked_banned_hw_net",
  "banned_hw",
]);

/**
 * The whole policy, pure. Log mode never enforces anything new: a same-did
 * link, which would refuse the signup in enforce, is recorded as an
 * unenforced watch, and every watch is recorded but not set.
 */
export function decide(
  signals: Signal[],
  mode: RiskMode,
): { action: RiskAction; enforced: boolean; score: number } {
  const unique = [...new Set(signals)];
  const score = Math.min(100, unique.reduce((sum, s) => sum + (RISK_WEIGHTS[s] ?? 0), 0));
  const enforce = mode === "enforce";
  if (unique.some((s) => ALWAYS_DENY.has(s))) return { action: "deny", enforced: true, score };
  if (unique.includes("linked_banned_did"))
    return enforce ? { action: "deny", enforced: true, score } : { action: "watch", enforced: false, score };
  if (unique.some((s) => WATCH_LINKS.has(s)) || score >= WATCH_SCORE)
    return { action: "watch", enforced: enforce, score };
  return { action: "allow", enforced: true, score };
}

/** Never throws; anything unreadable is log mode. */
export async function getRiskMode(): Promise<RiskMode> {
  try {
    return (await getLockdown()).riskMode;
  } catch {
    return "log";
  }
}

export async function setRiskMode(mode: RiskMode, by: string): Promise<RiskMode> {
  return (await setLockdown({ riskMode: mode === "enforce" ? "enforce" : "log" }, by)).riskMode;
}

/** UTC offset in minutes of a zone at `at`, or null for a zone the runtime
 * does not know. */
export function tzOffsetMinutes(tz: string, at = Date.now()): number | null {
  try {
    const name = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "longOffset" })
      .formatToParts(at)
      .find((p) => p.type === "timeZoneName")?.value;
    if (name === "GMT") return 0;
    const m = name ? /^GMT([+-])(\d{2}):(\d{2})$/.exec(name) : null;
    if (!m) return null;
    return (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
  } catch {
    return null;
  }
}

/** The browser's zone and the network's disagree on the clock right now.
 * Compared by offset, not name: America/Detroit and America/New_York are the
 * same place to a clock. */
export function tzMismatch(browserTz: unknown, ipTz: unknown, at = Date.now()): boolean {
  if (typeof browserTz !== "string" || typeof ipTz !== "string" || !browserTz || !ipTz) return false;
  const a = tzOffsetMinutes(browserTz, at);
  const b = tzOffsetMinutes(ipTz, at);
  return a !== null && b !== null && a !== b;
}

/** Lowercased, digits and "_" removed, or null when fewer than 4 letters
 * are left (too short to say anything). */
export function normalizeForLikeness(username: string): string | null {
  const s = username.toLowerCase().replace(/[\d_]/g, "");
  return s.length >= 4 ? s : null;
}

let bannedNames = new Set<string>();
let bannedNamesAt = 0;
const BANNED_NAMES_EVERY_MS = 10 * 60_000;

/** Rebuilds the normalized names of currently banned accounts. */
export async function rebuildBannedNames(now = Date.now()): Promise<number> {
  const nowIso = iso(now);
  const rows = sqlite
    .query(
      `SELECT username FROM users WHERE chat_banned_until IS NOT NULL AND chat_banned_until > ?
       UNION
       SELECT username FROM deleted_accounts WHERE chat_banned_until IS NOT NULL AND chat_banned_until > ?`,
    )
    .all(nowIso, nowIso) as { username: string }[];
  const next = new Set<string>();
  for (const { username } of rows) {
    const n = normalizeForLikeness(username);
    if (n) next.add(n);
  }
  bannedNames = next;
  bannedNamesAt = now;
  return next.size;
}

/* ------------------------------------------------------------ risk events -- */

export type RiskEventKind =
  | "register"
  | "register_blocked"
  | "login"
  | "device"
  | "text_block"
  | "text_flag"
  | "autoban"
  | "watch"
  | "unwatch"
  | "autoban_undone"
  | "ip_ban"
  | "ip_hw_ban"
  | "coin_block"
  | "chess_flag";
export type RiskEventAction = "allow" | "watch" | "deny" | "block" | "ban" | "log";

export type RiskEventInput = {
  event: RiskEventKind;
  action: RiskEventAction;
  userId?: string | null;
  username?: string | null;
  did?: string | null;
  hw?: string | null;
  fp?: string | null;
  ip?: string | null;
  asn?: string | null;
  score?: number;
  enforced?: boolean;
  signals?: string[];
  detail?: unknown;
  at?: string;
};

const MAX_DETAIL_CHARS = 4_000;
const cut = (v: string | null | undefined, max: number) => (v ? String(v).slice(0, max) : null);

/** Writes one risk_events row and returns its id, or null when it could not.
 * Never throws: a failed audit row must not fail a signup or a message. */
export async function recordRiskEvent(row: RiskEventInput): Promise<number | null> {
  try {
    let detail: string | null = null;
    if (row.detail !== undefined && row.detail !== null) {
      detail = JSON.stringify(row.detail);
      // Cut JSON is not JSON; keep a parseable marker with the head instead.
      if (detail.length > MAX_DETAIL_CHARS)
        detail = JSON.stringify({ truncated: true, head: detail.slice(0, MAX_DETAIL_CHARS - 100) });
    }
    const [inserted] = await db
      .insert(riskEvents)
      .values({
        at: row.at ?? new Date().toISOString(),
        event: row.event,
        userId: cut(row.userId, 64),
        username: cut(row.username, 64),
        did: cut(row.did, 64),
        hw: cut(row.hw, 128),
        fp: cut(row.fp, 128),
        ip: cut(row.ip, 64),
        asn: cut(row.asn, 32),
        score: Math.max(0, Math.min(100, Math.round(row.score ?? 0))),
        action: row.action,
        enforced: row.enforced ?? true,
        signals: JSON.stringify((row.signals ?? []).slice(0, 40).map((s) => String(s).slice(0, 64))),
        detail,
      })
      .returning({ id: riskEvents.id });
    return inserted?.id ?? null;
  } catch (err) {
    console.error("[risk] event not recorded", err);
    return null;
  }
}

/** The ref a refused user quotes to staff: the event id in base 32, so
 * staff can find the row (and allow the network) without seeing the IP. */
export function riskRef(id: number): string {
  return id.toString(32).toUpperCase().padStart(6, "0").slice(0, 6);
}

export function parseRiskRef(ref: string): number | null {
  const n = Number.parseInt(ref.trim(), 32);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export const RISK_EVENTS_RETENTION_DAYS = 180;
const PRUNE_BATCH = 5_000;

/** Deletes rows older than 180 days, oldest first in batches by id, with a
 * yield between batches (the pruneUserActivity pattern). `conn` and `batch`
 * are for the test, which must not prune the shared dev database. */
export async function pruneRiskEvents(
  now = Date.now(),
  conn: Database = sqlite,
  batch = PRUNE_BATCH,
): Promise<number> {
  const cutoff = iso(now - RISK_EVENTS_RETENTION_DAYS * DAY_MS);
  const oldest = conn.query("SELECT id, at FROM risk_events ORDER BY id LIMIT ?");
  const remove = conn.query("DELETE FROM risk_events WHERE id <= ?");
  let removed = 0;
  for (;;) {
    const rows = oldest.all(batch) as { id: number; at: string }[];
    const through = expiredThrough(rows, cutoff);
    if (through === null) return removed;
    removed += Number(remove.run(through).changes ?? 0);
    if (through !== rows[rows.length - 1].id) return removed;
    await yieldToRequests();
  }
}

/* ---------------------------------------------------------------- watches -- */

/** `since` is when the watch began, or was last renewed by a new linked
 * account. A watch written before it existed has none. Screening no longer
 * reads it (it once started a model window there); it stays as a record. */
export type WatchReason = { label: string; linkedUserIds: string[]; signals: string[]; since?: string };

export function isWatched(watchedUntil: string | null | undefined, now = Date.now()): boolean {
  if (!watchedUntil) return false;
  const at = new Date(watchedUntil).getTime();
  return Number.isFinite(at) && at > now;
}

export function parseWatchReason(raw: string | null): WatchReason | null {
  if (!raw) return null;
  try {
    const r = JSON.parse(raw);
    return {
      label: typeof r?.label === "string" ? r.label : "",
      linkedUserIds: Array.isArray(r?.linkedUserIds) ? r.linkedUserIds.map(String) : [],
      signals: Array.isArray(r?.signals) ? r.signals.map(String) : [],
      ...(typeof r?.since === "string" ? { since: r.since } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Marks an account watched until max(current, now + days): its messages are
 * checked before broadcast. Staff, accounts staff exempted from device bans
 * and accounts with a trust grant are left alone. `sameBrowser` (on the same
 * browser profile as a banned account) holds over a trust grant and a staff
 * role, never over an exemption: staff said this person is not who the
 * device is about. `definitive` is a staff member's own call and holds over
 * everything. Callers check risk_mode first; this always acts. Never throws.
 */
export async function watchAccount(
  userId: string,
  reason: WatchReason,
  days = WATCH_DAYS,
  opts: { definitive?: boolean; sameBrowser?: boolean } = {},
): Promise<void> {
  try {
    const [user] = await db
      .select({
        username: users.username,
        badges: users.badges,
        watchedUntil: users.watchedUntil,
        watchReason: users.watchReason,
        exempt: users.deviceBanExempt,
        trust: users.trustOverride,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!user) return;
    if (!opts.definitive && user.exempt) return;
    if (!opts.definitive && !opts.sameBrowser) {
      if (user.trust === "granted") return;
      const permissions = await getEffectivePermissions({ id: userId, badges: user.badges });
      if (moderationLevel({ id: userId, username: user.username, badges: user.badges, permissions }) >= LEVEL.STAFF)
        return;
    }
    const now = Date.now();
    const target = iso(now + Math.max(1, days) * DAY_MS);
    const current = isWatched(user.watchedUntil, now) ? user.watchedUntil : null;
    const until = current && current > target ? current : target;
    // A renewal keeps what earlier links found: the dossier shows every reason.
    const prev = current ? parseWatchReason(user.watchReason) : null;
    // `since` restarts for a new watch, a new linked account or staff's own
    // call. Not for a renewal that repeats what the watch already knew: the
    // daily sign-in on the same device would otherwise reset it every day.
    const fresh =
      !current || opts.definitive || reason.linkedUserIds.some((id) => !prev?.linkedUserIds.includes(id));
    const since = fresh ? iso(now) : prev?.since;
    const merged: WatchReason = {
      label: reason.label.slice(0, 200),
      linkedUserIds: [...new Set([...(prev?.linkedUserIds ?? []), ...reason.linkedUserIds])].slice(0, 20),
      signals: [...new Set([...(prev?.signals ?? []), ...reason.signals])].slice(0, 20),
      ...(since ? { since } : {}),
    };
    await db
      .update(users)
      .set({ watchedUntil: until, watchReason: JSON.stringify(merged) })
      .where(eq(users.id, userId));
    invalidateUser(userId);
    await recordRiskEvent({
      event: "watch",
      action: "watch",
      userId,
      username: user.username,
      signals: reason.signals,
      // One id per account: callers pass one per link (same browser, same
      // computer and network...), which staff would read as several accounts.
      detail: { label: merged.label, linkedUserIds: [...new Set(reason.linkedUserIds)], signals: reason.signals, days },
    });
  } catch (err) {
    console.error("[risk] watch not set", err);
  }
}

/** Ends a watch. `by` is the staff username, `exempt` whether they also
 * exempted the account (recorded for the dossier; the route sets the flag). */
export async function clearWatch(userId: string, by: string | null = null, exempt = false): Promise<void> {
  const [user] = await db
    .select({ username: users.username })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  await db.update(users).set({ watchedUntil: null, watchReason: null }).where(eq(users.id, userId));
  invalidateUser(userId);
  await recordRiskEvent({
    event: "unwatch",
    action: "allow",
    userId,
    username: user?.username ?? null,
    detail: { by, exempt },
  });
}

/* ---------------------------------------------------------- assess signup -- */

export type RiskVerdict = {
  action: RiskAction;
  enforced: boolean;
  score: number;
  signals: Signal[];
  mode: RiskMode;
  /** Set only when the signup is refused: what to show the user. */
  message: string | null;
  /** risk_events ref for a refusal (riskRef). */
  ref: string | null;
  ip: string;
  ipVerdict: IpVerdict | null;
  netClass: NetworkClass;
  links: BannedLink[];
  /** hwUsable(ctx.hw): the hardware hash identifies one machine, not a fleet. */
  hwUsable: boolean;
};

const LINK_SIGNALS: Record<LinkKind, Signal> = {
  did: "linked_banned_did",
  fp: "linked_banned_fp",
  hw_net: "linked_banned_hw_net",
  hw_asn: "linked_banned_hw_asn",
  net: "linked_banned_net",
  ext: "linked_banned_ext",
  tm: "linked_banned_tm",
};

const linkSignal = (l: BannedLink): Signal => {
  if (l.kind !== "did") return LINK_SIGNALS[l.kind];
  if (l.strength === "medium") return "linked_shared_did";
  return l.current ? "linked_banned_did" : "linked_past_did";
};

/** findBannedLinks for this request. On a school or shared network it makes
 * no network links at all; it fails to empty. */
function bannedLinks(
  device: DeviceContext,
  ip: string,
  netClass: NetworkClass,
  asn: string | null | undefined,
  excludeUserId?: string,
): Promise<BannedLink[]> {
  return findBannedLinks({
    did: device.did,
    hw: device.hw,
    fp: device.fp,
    ip,
    asn: asn ?? null,
    excludeUserId: excludeUserId ?? null,
    school: netClass !== "normal",
    platform: device.payload?.ctx.plat ?? null,
  });
}

// Prepared on use, not at import: a fresh database has no risk_events until
// runMigrations() runs at boot. bun caches the statement by its text.
const countByDid = () =>
  sqlite.query("SELECT COUNT(*) AS n FROM risk_events WHERE did = ? AND at >= ? AND event = 'register'");
const countByHw = () =>
  sqlite.query("SELECT COUNT(*) AS n FROM risk_events WHERE hw = ? AND at >= ? AND event = 'register'");
const countByIp = () =>
  sqlite.query("SELECT COUNT(*) AS n FROM risk_events WHERE ip = ? AND at >= ? AND event = 'register'");

/** Accounts registered from this network (the address, or its /64 for
 * IPv6) since `since`. IPv6 text is not prefix-comparable once compressed,
 * so the index is range-scanned on the leading groups and the /64 matched
 * here; Cloudflare hands over canonical lowercase text, so the range holds. */
export function networkSignupsSince(ip: string, since: string): number {
  if (!isV6(ip)) return (countByIp().get(ip, since) as { n: number }).n;
  const head = ip.toLowerCase().split("::")[0].split(":").slice(0, 2).join(":");
  if (!head) return (countByIp().get(ip, since) as { n: number }).n;
  const key = ipNetKey(ip);
  const rows = sqlite
    .query(
      "SELECT ip FROM risk_events WHERE ip >= ? AND ip < ? AND at >= ? AND event = 'register' LIMIT 2000",
    )
    .all(`${head}:`, `${head};`, since) as { ip: string }[];
  return rows.filter((r) => r.ip === ip || ipNetKey(r.ip) === key).length;
}

function ipDenySignals(v: IpVerdict): Signal[] {
  const out: Signal[] = [];
  for (const r of ["vpn", "proxy", "tor"] as const) if (v.reasons.includes(r)) out.push(r);
  if (v.reasons.includes("datacenter")) out.push("hosting");
  return out.length ? out : ["ip_reputation"];
}

function payloadSignals(device: DeviceContext, netClass: NetworkClass, ipv: IpVerdict | null, now: number): Signal[] {
  const out: Signal[] = [];
  if (!device.did || device.didMinted) out.push("did_missing");
  else {
    const age = didAgeMs(device.did);
    if (age !== null && age >= 0 && age < FRESH_DID_MS) out.push("fresh_did");
  }
  const p = device.payload;
  if (p) {
    if (typeof p.x === "number" && (p.x & TAMPER_MASK) !== 0) out.push("tamper");
    if (p.f && p.f.kd === 0 && p.f.pc === 0 && p.f.it === 0) out.push("no_input");
    if (noGpuAccel(p)) out.push("no_gpu_accel");
    // Relay picks an egress by region, not by the user's zone, so a relay IP's
    // zone is no evidence either way.
    if (netClass !== "school" && !ipv?.privacy?.relay && tzMismatch(p.ctx.tz, ipv?.timezone, now))
      out.push("tz_mismatch");
  }
  return out;
}

/** risk_events.detail for register and register_blocked. `ref` is filled
 * in on a refusal once the row has an id. */
function eventDetail(v: RiskVerdict, device: DeviceContext) {
  const p = device.payload;
  const ipv = v.ipVerdict;
  return {
    netClass: v.netClass,
    ipVerdict: ipv
      ? {
          score: ipv.score,
          reasons: ipv.reasons,
          asnType: ipv.asnType,
          companyType: ipv.companyType,
          country: ipv.country,
          region: ipv.region,
          city: ipv.city,
          timezone: ipv.timezone,
          privacy: ipv.privacy,
          source: ipv.source,
        }
      : null,
    payload: p
      ? {
          s: p.s,
          x: p.x,
          f: p.f ?? null,
          tm: p.tm,
          ctx: {
            plat: p.ctx.plat ?? null,
            tz: p.ctx.tz ?? null,
            gpu: p.ctx.gpu ?? null,
            fr: p.ctx.fr ?? null,
          },
        }
      : null,
    links: v.links.map((l) => ({ userId: l.userId, strength: l.strength, kind: l.kind, current: l.current })),
    ref: null,
  };
}

/** Bans the did a refused signup carried, for as long as the banned account
 * it matches stays banned, so the next attempt meets banned_device. Never
 * replaces a ban already on it, and never bans one another live account
 * still uses (keysOthersUse): the refusal is for this sign-up, not for them. */
async function banLinkedDid(did: string, sourceUserId: string): Promise<void> {
  const [liveSrc] = await db
    .select({ until: users.chatBannedUntil, noAppeal: users.banNoAppeal })
    .from(users)
    .where(eq(users.id, sourceUserId))
    .limit(1);
  const src =
    liveSrc ??
    (
      await db
        .select({ until: deletedAccounts.chatBannedUntil, noAppeal: deletedAccounts.banNoAppeal })
        .from(deletedAccounts)
        .where(eq(deletedAccounts.userId, sourceUserId))
        .limit(1)
    )[0];
  if (!src?.until) return;
  if ((await keysOthersUse([`did:${did}`], sourceUserId)).size) return;
  await db
    .insert(hardwareBans)
    .values({
      id: randomUUID(),
      fingerprint: `did:${did}`,
      reason: DERIVED_BAN_REASON,
      bannedBy: CHERRIBOT_USERNAME,
      noAppeal: src.noAppeal,
      createdAt: new Date().toISOString(),
      // banAccount writes a permanent ban as year 9999.
      expiresAt: src.until.startsWith("9999") ? null : src.until,
      sourceUserId,
    })
    .onConflictDoNothing();
}

/**
 * Every check before an account is created, cheapest first. Returns the
 * decision; the route refuses with `message` when it is set, and otherwise
 * creates the account and calls finalizeSignup. A refusal is recorded here
 * (risk_events and blocked_signups). Never throws.
 */
export async function assessSignup(
  req: FastifyRequest,
  ctx: DeviceContext & { username: string; email?: string | null; extra?: Signal[] },
): Promise<RiskVerdict> {
  const ip = realClientIp(req);
  const mode = await getRiskMode();
  const now = Date.now();
  const verdict: RiskVerdict = {
    action: "allow",
    enforced: true,
    score: 0,
    signals: [],
    mode,
    message: null,
    ref: null,
    ip,
    ipVerdict: null,
    netClass: "normal",
    links: [],
    hwUsable: false,
  };
  const signals = new Set<Signal>();

  const refuse = async (add: Signal[], message: string, withRef: boolean): Promise<RiskVerdict> => {
    for (const s of add) signals.add(s);
    const d = decide([...signals], mode);
    Object.assign(verdict, { ...d, action: "deny", enforced: true, signals: [...signals] });
    const id = await recordRiskEvent({
      event: "register_blocked",
      action: "deny",
      username: ctx.username,
      did: ctx.did,
      hw: ctx.hw,
      fp: ctx.fp,
      ip,
      asn: verdict.ipVerdict?.asn,
      score: d.score,
      signals: verdict.signals,
      detail: eventDetail(verdict, ctx),
    });
    verdict.ref = id ? riskRef(id) : null;
    const asn = verdict.ipVerdict?.asn;
    if (asn && countRecent(`blocks:${asn}`, ALERT_WINDOW_MS) > ALERT_ASN_BLOCKS)
      opsAlert(`blocks:${asn}`, "Refused signups from one network", `More than ${ALERT_ASN_BLOCKS} refusals from ${asn} in 10 minutes.`);
    if (id) {
      try {
        sqlite
          .query("UPDATE risk_events SET detail = json_set(COALESCE(detail, '{}'), '$.ref', ?) WHERE id = ?")
          .run(verdict.ref, id);
      } catch {
        // The ref is still the id in base 32; only the copy in detail is lost.
      }
    }
    verdict.message = withRef && verdict.ref ? `${message} (ref ${verdict.ref})` : message;
    await recordBlock(
      ip,
      ctx.username,
      ctx.fp ?? null,
      [...new Set([...verdict.signals, ...(verdict.ipVerdict?.reasons ?? [])])],
      d.score,
      req.log,
    );
    return verdict;
  };

  try {
    // 1. Raid control. Not recorded: a paused sign-up says nothing about the
    // person making it.
    try {
      if (signupsPaused((await getLockdown()).signupsPausedUntil)) {
        return { ...verdict, action: "deny", message: SIGNUPS_PAUSED_MESSAGE };
      }
    } catch (err) {
      req.log.warn({ err: String(err) }, "signup risk: pause lookup failed, allowing");
    }

    // 2. Device bans. The browser and the salted fingerprint refuse. A
    // hardware hash refuses under a ban staff placed by hand: globally when
    // hwUsable says it stands for one machine, or scoped to this network when
    // banned accounts dominate this (net, hw) pair (so a repeat evader cannot
    // outrun a manual hardware ban by churning past HW_MAX_ACCOUNTS or hiding
    // behind a school NAT). An automatic ban (banDevicesOf) is only a watch
    // signal on a usable hash.
    try {
      const plat = ctx.payload?.ctx.plat;
      verdict.hwUsable = await hwUsable(ctx.hw, plat);
      // Without storage the client sends the bare hardware hash as `fp`.
      const fpIsHw = !!ctx.fp && !isLegacyFp(ctx.fp);
      const ban = await activeHardwareBanAny([ctx.did ? `did:${ctx.did}` : null, fpIsHw ? null : ctx.fp]);
      if (ban) return await refuse(["banned_device"], ban.reason || DEVICE_BAN_MESSAGE, false);
      const rawHwKeys = [ctx.hw ? `hw:${ctx.hw}` : null, fpIsHw ? ctx.fp : null].filter((k): k is string => !!k);
      const hwBans: { ban: NonNullable<Awaited<ReturnType<typeof activeHardwareBan>>>; hw: string; usable: boolean }[] = [];
      for (const key of rawHwKeys) {
        const b = await activeHardwareBan(key);
        if (!b) continue;
        const bare = key.startsWith("hw:") ? key.slice(3) : key;
        const u = key === `hw:${ctx.hw}` ? verdict.hwUsable : await hwUsable(bare, plat);
        hwBans.push({ ban: b, hw: bare, usable: u });
      }
      const net = ipNetKey(ip);
      const byHand = hwBans.find((h) => !h.ban.sourceUserId && (h.usable || hwDominatedOnNet(h.hw, net, now).dominated));
      if (byHand) return await refuse(["banned_device"], byHand.ban.reason || DEVICE_BAN_MESSAGE, false);
      if (hwBans.some((h) => h.usable)) signals.add("banned_hw");
    } catch (err) {
      req.log.warn({ err: String(err) }, "signup risk: ban lookup failed, allowing");
    }

    // 2b. A network (or a (network, hardware hash) pair on a school/shared
    // network) closed after ban evasion. Its own refusal, with a ref so staff
    // can find it.
    if (mode === "enforce" && (await activeIpBan(ip))) return await refuse(["ip_banned"], IP_BAN_MESSAGE, true);
    const hwForNet = ctx.hw || (ctx.fp && !isLegacyFp(ctx.fp) ? ctx.fp : null);
    if (mode === "enforce" && hwForNet && (await activeIpHwBan(ip, hwForNet, now)))
      return await refuse(["ip_hw_banned"], IP_BAN_MESSAGE, true);

    // 3. IP reputation, bounded by IP_INTELLIGENCE_TIMEOUT_MS; a miss lets
    // the signup through and finalizeSignup re-checks it after the reply.
    const ipv = await checkIpIntelligence(ip, req.log);
    verdict.ipVerdict = ipv;
    noteLookup(ipv.source === "error");
    if (ipv.source === "error") signals.add("ip_unchecked");
    if (ipv.blocked) return await refuse(ipDenySignals(ipv), IP_BLOCK_MESSAGE, true);
    if (ipv.privacy?.relay) signals.add("relay");
    if (ipv.reasons.includes("datacenter_flagged")) signals.add("cloud_hosting");

    // 4. Per-network cap. Counted from accounts actually created, so failed
    // attempts on a busy school network don't use up its hour. Loopback and
    // private addresses are our own probes and dev, which the global rate
    // limiter exempts too.
    verdict.netClass = await networkClass(ip, ipv);
    const netCount = isNonRoutableIp(ip) ? 0 : networkSignupsSince(ip, iso(now - HOUR_MS)) + 1;
    if (netCount >= SIGNUP_ALERT_PER_HOUR)
      opsAlert(
        `signups-net:${ipv.asn ?? (isV6(ip) ? ipNetKey(ip) : ip)}`,
        "Signup burst on one network",
        `${netCount} accounts in the last hour on one ${verdict.netClass} network (${ipv.asn ?? "unknown ASN"} ${ipv.asnName ?? ""}).`,
      );
    const cap = verdict.netClass === "normal" ? SIGNUP_CAP_NORMAL_PER_HOUR : SIGNUP_CAP_SHARED_PER_HOUR;
    if (netCount > cap) return await refuse(["signup_cap"], SIGNUP_CAP_MESSAGE, true);
    if (verdict.netClass === "normal" && netCount >= HIGH_ACTIVITY_IP_PER_HOUR) signals.add("high_activity_ip");
    if (verdict.netClass !== "normal" && !isNonRoutableIp(ip) && recentBannedYoungOnNet(ip, now) >= NETWORK_BAN_BURST_24H)
      signals.add("network_ban_burst");

    // 5. Links to banned accounts.
    verdict.links = await bannedLinks(ctx, ip, verdict.netClass, ipv.asn);
    for (const l of verdict.links) signals.add(linkSignal(l));
    // A refusal for the same browser is only for a browser the banned account
    // had to itself. One a live account also uses is watched instead, the
    // same rule banDevicesOf follows when it decides what to ban.
    if (signals.has("linked_banned_did") && ctx.did) {
      const owners = verdict.links.filter((l) => l.kind === "did" && l.current).map((l) => l.userId);
      const shared = await Promise.all(owners.map((o) => keysOthersUse([`did:${ctx.did}`], o)));
      if (shared.every((keys) => keys.size > 0)) {
        signals.delete("linked_banned_did");
        signals.add("linked_live_did");
      }
    }

    // 6. Velocity, including this signup.
    const day = iso(now - DAY_MS);
    if (ctx.did && (countByDid().get(ctx.did, day) as { n: number }).n + 1 >= MULTI_ACCOUNT_DID_PER_DAY)
      signals.add("multi_account_did");
    if (
      verdict.hwUsable &&
      ctx.hw &&
      (countByHw().get(ctx.hw, day) as { n: number }).n + 1 >= HIGH_ACTIVITY_HW_PER_DAY
    )
      signals.add("high_activity_hw");

    // 7. Same name as a banned account once digits and "_" are gone. Equal
    // only: an edit distance would catch every "alex".
    if (!bannedNamesAt) await rebuildBannedNames(now).catch(() => 0);
    const likeness = normalizeForLikeness(ctx.username);
    if (likeness && bannedNames.has(likeness)) signals.add("username_like_banned");

    // 8. What the browser itself reported, and what its browser check found.
    for (const s of payloadSignals(ctx, verdict.netClass, ipv, now)) signals.add(s);
    for (const s of ctx.extra ?? []) signals.add(s);

    // 9.
    verdict.signals = [...signals];
    Object.assign(verdict, decide(verdict.signals, mode));
    if (verdict.action === "deny" && verdict.enforced) {
      const did = verdict.links.find((l) => l.kind === "did" && l.current);
      if (did && ctx.did) {
        try {
          await banLinkedDid(ctx.did, did.userId);
        } catch (err) {
          req.log.warn({ err: String(err) }, "signup risk: linked did ban failed");
        }
      }
      return await refuse([], DEVICE_BAN_MESSAGE, false);
    }
    return verdict;
  } catch (err) {
    // Same fail-open rule as the provider: a bug here must not take
    // registration offline.
    req.log.warn({ ip, err: String(err) }, "signup risk: assessment failed, allowing");
    return { ...verdict, action: "allow", enforced: true, signals: [...signals] };
  }
}

function watchLabel(v: RiskVerdict): string {
  if (v.links.length) return "Linked to a banned account";
  if (v.signals.includes("banned_hw")) return "Signed up on a banned device";
  if (v.signals.includes("no_gpu_accel")) return "Signed up without GPU acceleration";
  return "High risk score at sign-up";
}

/**
 * After the account exists: records the register event, sets the watch the
 * verdict asked for (enforce mode only), and re-checks an IP the provider
 * did not answer for in time. Never throws.
 */
export async function finalizeSignup(
  req: FastifyRequest,
  user: { id: string; username: string },
  ctx: DeviceContext,
  verdict: RiskVerdict,
): Promise<void> {
  try {
    await recordRiskEvent({
      event: "register",
      action: verdict.action,
      enforced: verdict.enforced,
      userId: user.id,
      username: user.username,
      did: ctx.did,
      hw: ctx.hw,
      fp: ctx.fp,
      ip: verdict.ip,
      asn: verdict.ipVerdict?.asn,
      score: verdict.score,
      signals: verdict.signals,
      detail: eventDetail(verdict, ctx),
    });
    if (countRecent("signups", ALERT_WINDOW_MS) > SIGNUP_BURST_ALERT)
      opsAlert("signups", "Signup burst", `More than ${SIGNUP_BURST_ALERT} accounts made in 10 minutes.`);
    if (verdict.action === "watch" && verdict.enforced) {
      await watchAccount(
        user.id,
        {
          label: watchLabel(verdict),
          linkedUserIds: verdict.links.map((l) => l.userId),
          signals: verdict.signals,
        },
        WATCH_DAYS,
        { sameBrowser: verdict.links.some((l) => l.strength === "definitive") },
      );
    }
    if (verdict.signals.includes("ip_unchecked")) {
      const t = setTimeout(() => void recheckSignupIp(user, verdict.ip, req.log), 2_000);
      t.unref?.();
    }
  } catch (err) {
    req.log.warn({ err: String(err) }, "signup risk: finalize failed");
  }
}

const RECHECK_TIMEOUT_MS = 8_000;

async function recheckSignupIp(
  user: { id: string; username: string },
  ip: string,
  log?: FastifyBaseLogger,
): Promise<void> {
  try {
    // The failure is remembered for a minute; this is the retry it stands in for.
    memoryCache.delete(ip);
    const v = await checkIpIntelligence(ip, log, { timeoutMs: RECHECK_TIMEOUT_MS });
    if (v.source === "error") return;
    await watchIfAnonymous(user, ip, v);
  } catch (err) {
    log?.warn({ err: String(err) }, "signup risk: ip re-check failed");
  }
}

/** What a re-checked signup gets when its address turns out to be a VPN,
 * proxy or Tor exit: a watch (only written down in log mode). True when it
 * was one. */
async function watchIfAnonymous(
  user: { id: string; username: string },
  ip: string,
  v: IpVerdict,
): Promise<boolean> {
  const hits = (["vpn", "proxy", "tor"] as const).filter((r) => v.reasons.includes(r));
  if (!hits.length) return false;
  const label = "Signed up through a VPN or proxy";
  if ((await getRiskMode()) === "enforce") {
    await watchAccount(user.id, { label, linkedUserIds: [], signals: hits }, WATCH_DAYS);
  } else {
    await recordRiskEvent({
      event: "watch",
      action: "watch",
      enforced: false,
      userId: user.id,
      username: user.username,
      ip,
      asn: v.asn,
      signals: hits,
      detail: { label, linkedUserIds: [], signals: hits, days: WATCH_DAYS },
    });
  }
  return true;
}

/* ----------------------------------------------------------- assess login -- */

// One row per account per day unless something is new: a login is not news.
const LOGIN_LOG_EVERY_MS = DAY_MS;
const NEW_ROW_MS = 5 * 60_000;
const loginLoggedAt = new Map<string, number>();

/** first_seen of an identity row, read by primary key. Recent means the
 * route's recordIdentity / recordIp just made it. */
function seenSince(table: "user_devices" | "user_ips", userId: string, key: string, since: string): boolean {
  const col = table === "user_devices" ? "fingerprint" : "ip";
  const row = sqlite
    .query(`SELECT first_seen AS f FROM ${table} WHERE user_id = ? AND ${col} = ?`)
    .get(userId, key) as { f: string } | null;
  return !row || row.f >= since;
}

/**
 * After a login or a device report (called with `void`, after the reply):
 * records a new browser or machine on the account, links it to banned
 * accounts, and watches it on a strong link, a banned did or a banned usable
 * hardware hash. Never denies, never throws.
 */
export async function assessLogin(
  req: FastifyRequest,
  user: { id: string; username: string },
  ctx: DeviceContext,
  event: "login" | "device",
): Promise<void> {
  try {
    const ip = realClientIp(req);
    const now = Date.now();
    const since = iso(now - NEW_ROW_MS);
    if (seenSince("user_ips", user.id, ip, since)) void enrichIp(ip, req.log);

    const newDid = !!ctx.did && seenSince("user_devices", user.id, `did:${ctx.did}`, since);
    const newHw = !!ctx.hw && seenSince("user_devices", user.id, `hw:${ctx.hw}`, since);
    if (!newDid && !newHw && now - (loginLoggedAt.get(user.id) ?? 0) < LOGIN_LOG_EVERY_MS) return;
    // ponytail: dropping the whole throttle at 50k keys costs one extra row
    // per active user, which beats an LRU for this.
    if (loginLoggedAt.size > 50_000) loginLoggedAt.clear();
    loginLoggedAt.set(user.id, now);

    const mode = await getRiskMode();
    const cached = await cachedIpVerdict(ip);
    const netClass = await networkClass(ip, cached);
    const links = await bannedLinks(ctx, ip, netClass, cached?.asn, user.id);
    const bannedDid = ctx.did ? await activeHardwareBanAny([`did:${ctx.did}`]) : null;
    const bannedHw =
      ctx.hw && (await hwUsable(ctx.hw, ctx.payload?.ctx.plat)) ? await activeHardwareBan(`hw:${ctx.hw}`) : null;
    const signals = new Set<Signal>(links.map(linkSignal));
    if (bannedDid) signals.add("banned_device");
    if (bannedHw) signals.add("banned_hw");

    const strong = links.filter((l) => l.strength !== "medium");
    const wantWatch = !!bannedDid || !!bannedHw || strong.length > 0;
    const enforced = mode === "enforce";
    await recordRiskEvent({
      event,
      action: wantWatch ? "watch" : "allow",
      enforced: wantWatch ? enforced : true,
      userId: user.id,
      username: user.username,
      did: ctx.did,
      hw: ctx.hw,
      fp: ctx.fp,
      ip,
      asn: cached?.asn,
      score: decide([...signals], mode).score,
      signals: [...signals],
      detail: {
        netClass,
        newDid,
        newHw,
        links: links.map((l) => ({ userId: l.userId, strength: l.strength, kind: l.kind, current: l.current })),
      },
    });
    if (wantWatch && enforced) {
      await watchAccount(
        user.id,
        {
          label: bannedDid || bannedHw ? "Signed in on a banned device" : "Linked to a banned account",
          linkedUserIds: strong.map((l) => l.userId),
          signals: [...signals],
        },
        WATCH_DAYS,
        { sameBrowser: !!bannedDid || strong.some((l) => l.strength === "definitive") },
      );
    }
  } catch (err) {
    req.log.warn({ err: String(err) }, "login risk: assessment failed");
  }
}

/** Looks up an IP in the background if nothing is cached for it yet. */
async function enrichIp(ip: string, log?: FastifyBaseLogger): Promise<void> {
  if (!ipIntelligenceEnabled() || isNonRoutableIp(ip)) return;
  if (await cachedIpVerdict(ip)) return;
  await checkIpIntelligence(ip, log, { background: true });
}

/* ----------------------------------------------------------------- quota -- */

type ProxycheckQuota = {
  limit: number | null;
  today: number | null;
  burstTokens: number | null;
  checkedAt: string;
};
let quota: ProxycheckQuota | null = null;
/** Background lookups stop at this share of the day's limit. */
const QUOTA_BACKGROUND_SHARE = 0.9;

/** Reads proxycheck's usage export, which lags by a few minutes and costs no
 * query. Never throws; the last good reading stays. */
export async function checkProxycheckQuota(): Promise<ProxycheckQuota | null> {
  const key = proxycheckKey();
  if (!key) return null;
  try {
    const res = await fetch(`${PROXYCHECK_USAGE_URL}?key=${encodeURIComponent(key)}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return quota;
    const r = (await res.json()) as Record<string, unknown>;
    // The export has sent these both as numbers and as strings.
    const n = (v: unknown) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
    quota = {
      limit: n(r["Daily Limit"]),
      today: n(r["Queries Today"]),
      burstTokens: n(r["Burst Tokens Available"]),
      checkedAt: new Date().toISOString(),
    };
  } catch {
    // Informational; the last good reading stays.
  }
  return quota;
}

/* --------------------------------------------------------------- backfill -- */

// proxycheck takes up to 1,000 addresses a request.
const BATCH_SIZE = 1_000;
const BATCH_TIMEOUT_MS = 90_000;
let backfilling = false;

/**
 * Fills ip_intelligence_cache for addresses accounts used in the last
 * `days`: banned accounts' first, then accounts under 30 days old, then the
 * rest, up to `max` lookups. With `unchecked`, the addresses are instead those
 * of signups in the last `days` that met no answer (ip_unchecked), and each
 * of those signups then gets the re-check it missed (watchIfAnonymous) unless
 * the account is banned. Owner-triggered (POST /api/mod/risk/ip-backfill).
 * Throws when no key is set or a run is already going, so the route can say
 * which.
 */
export async function ipBackfill(
  opts: { days?: number; max?: number; unchecked?: boolean } = {},
): Promise<{ looked: number; skipped: number; watched: number }> {
  const key = proxycheckKey();
  if (!key) throw new Error("PROXYCHECK_KEY is not set");
  if (backfilling) throw new Error("A backfill is already running");
  backfilling = true;
  try {
    const days = Math.max(1, Math.min(180, Math.round(opts.days ?? 30)));
    const max = Math.max(1, Math.min(100_000, Math.round(opts.max ?? 5_000)));
    const now = Date.now();
    const banned = bannedUserIds(now);
    const recent = new Set(
      (sqlite.query("SELECT id FROM users WHERE created_at >= ?").all(iso(now - 30 * DAY_MS)) as {
        id: string;
      }[]).map((r) => r.id),
    );
    const priority = new Map<string, number>();
    let skipped = 0;
    // The signup itself is the row to act on: its address, not the account's
    // later ones, is the one that went unchecked.
    const missed = opts.unchecked
      ? (sqlite
          .query(
            `SELECT user_id AS userId, username, ip FROM risk_events
             WHERE event = 'register' AND at >= ? AND user_id IS NOT NULL AND ip IS NOT NULL AND signals LIKE '%"ip_unchecked"%'`,
          )
          .all(iso(now - days * DAY_MS)) as { userId: string; username: string; ip: string }[])
      : [];
    if (opts.unchecked) for (const m of missed) priority.set(m.ip, banned.has(m.userId) ? 0 : 1);
    else
      await scanRecentUserIps(iso(now - days * DAY_MS), (userId, ip) => {
        const p = banned.has(userId) ? 2 : recent.has(userId) ? 1 : 0;
        if ((priority.get(ip) ?? -1) < p) priority.set(ip, p);
      });
    for (const ip of priority.keys()) {
      // /64 rows are keys, not addresses.
      if (ip.includes("/") || isNonRoutableIp(ip)) {
        priority.delete(ip);
        skipped++;
      }
    }
    const fresh = iso(now - cacheTtlMs());
    const all = [...priority.keys()];
    for (let i = 0; i < all.length; i += 500) {
      const chunk = all.slice(i, i + 500);
      const rows = sqlite
        .query(
          // Only this provider's rows: readDbCache drops the others, so one of
          // those counted as fresh would never be looked up.
          `SELECT ip FROM ip_intelligence_cache WHERE ip IN (${chunk.map(() => "?").join(",")}) AND checked_at >= ? AND provider = ?`,
        )
        .all(...chunk, fresh, PROVIDER) as { ip: string }[];
      for (const { ip } of rows) {
        priority.delete(ip);
        skipped++;
      }
    }
    const order = [...priority].sort((a, b) => b[1] - a[1]).map(([ip]) => ip);
    skipped += Math.max(0, order.length - max);
    const todo = order.slice(0, max);

    let looked = 0;
    for (let i = 0; i < todo.length; i += BATCH_SIZE) {
      const chunk = todo.slice(i, i + BATCH_SIZE);
      const res = await fetch(`${PROXYCHECK_BASE_URL}/?key=${encodeURIComponent(key)}`, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ ips: chunk.join(",") }),
        signal: AbortSignal.timeout(BATCH_TIMEOUT_MS),
      });
      const data = (res.headers.get("content-type") ?? "").includes("json")
        ? ((await res.json()) as Record<string, unknown> & { status?: unknown })
        : null;
      if (isDenied(res, data)) {
        noteRateLimited(res.status);
        skipped += todo.length - i;
        break;
      }
      if (!res.ok || !data || (data.status !== "ok" && data.status !== "warning"))
        throw new Error(`proxycheck batch answered ${res.status} ${String(data?.status ?? "")}`);
      const verdicts: IpVerdict[] = [];
      for (const ip of chunk) {
        const rec = data[ip];
        const v = rec && typeof rec === "object" ? parseProxycheck(ip, rec as ProxycheckRecord) : null;
        if (v) verdicts.push(v);
        else skipped++;
      }
      const checkedAt = new Date().toISOString();
      sqlite.transaction(() => {
        for (const v of verdicts) {
          const row = cacheRow(v, checkedAt);
          db.insert(ipIntelligenceCache)
            .values(row)
            .onConflictDoUpdate({ target: ipIntelligenceCache.ip, set: row })
            .run();
        }
      })();
      for (const v of verdicts) memoryCache.delete(v.ip);
      looked += verdicts.length;
    }
    let watched = 0;
    for (const [i, m] of missed.entries()) {
      // Tens of thousands of cache reads on the chat process: let sockets in.
      if (i % 500 === 499) await yieldToRequests();
      if (banned.has(m.userId)) continue;
      const v = await cachedIpVerdict(m.ip);
      if (v && (await watchIfAnonymous({ id: m.userId, username: m.username }, m.ip, v))) watched++;
    }
    return { looked, skipped, watched };
  } finally {
    backfilling = false;
  }
}

/* ------------------------------------------------------------ stats/timers -- */

/** Diagnostic sizes for /api/system/memory and the staff stats. */
export function intelligenceStats() {
  const ipQuota = proxycheckKey()
    ? {
        limit: quota?.limit ?? null,
        today: quota?.today ?? null,
        burstTokens: quota?.burstTokens ?? null,
        checkedAt: quota?.checkedAt ?? null,
        backoffUntil: backoffUntil > Date.now() ? iso(backoffUntil) : null,
      }
    : null;
  return {
    memoryCache: memoryCache.size,
    provider: proxycheckKey() ? PROVIDER : null,
    sharedNetworks: sharedNets.size,
    bannedNames: bannedNames.size,
    ipQuota,
  };
}

/** The risk engine's background work. Chat process only (index.ts), and
 * every timer is unref'd so none holds a shutdown open. */
export function startRiskTimers(): void {
  const run = (name: string, fn: () => Promise<unknown>) => () =>
    void fn().catch((err) => console.error(`[risk] ${name} failed`, err));
  const shared = run("shared networks", () => recomputeSharedNetworks());
  const names = run("banned names", () => rebuildBannedNames());
  const prune = run("prune", () => pruneRiskEvents());
  const quotaCheck = run("proxycheck quota", checkProxycheckQuota);
  // The shared scan reads all of user_ips; not at boot, when every client
  // reconnects at once.
  setTimeout(shared, 2 * 60_000).unref?.();
  setInterval(shared, HOUR_MS).unref?.();
  names();
  setInterval(names, BANNED_NAMES_EVERY_MS).unref?.();
  setInterval(prune, DAY_MS).unref?.();
  quotaCheck();
  // Often enough that background lookups stop soon after the day's usage
  // nears the limit.
  setInterval(quotaCheck, 15 * 60_000).unref?.();
}
