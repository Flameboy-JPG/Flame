import { and, desc, eq, gt, gte, inArray, lt, sql } from "drizzle-orm";
import { db, sqlite } from "../data/db";
import { deletedAccounts, ipIntelligenceCache, userDevices, userIps, users, warnings } from "../data/schema";
import { isDid } from "./auth";
import type { CheckGroup } from "./check";
import { NOT_EXCUSED } from "./infractions";
import { ipNetKey } from "./request-ip";
import { LruCache } from "./userCache";

// Fingerprints are client-supplied; anything longer is not one we issued.
export const MAX_FINGERPRINT_LENGTH = 200;

const TYPED_KEY = /^(did|hw):/;

// The salted fingerprint is a sha256 in hex. Anything else stored bare is the
// hardware hash itself (a client without storage sends its visitor id, or the
// fb_ fallback, as the fingerprint), and is weighed as hardware.
export const LEGACY_FP = /^[0-9a-f]{64}$/;
export const isLegacyFp = (key: string | null | undefined): key is string => !!key && LEGACY_FP.test(key);

/** A device id as the client sent it, trimmed, or null. The did: and hw:
 * prefixes are the server's to write: a client that could send one could
 * claim another browser's key, and a ban on its own account would then land
 * on that browser. */
export function cleanDeviceKey(value: unknown): string | null {
  const key = typeof value === "string" ? value.trim() : "";
  return key && key.length <= MAX_FINGERPRINT_LENGTH && !TYPED_KEY.test(key) ? key : null;
}

async function upsertDevices(userId: string, keys: string[]): Promise<void> {
  if (!keys.length) return;
  // One more account on a hardware hash can make it crowded, and a ban placed
  // in the next ten minutes must not still read it as one machine.
  for (const k of keys)
    if (k.startsWith("hw:")) hwFactsCache.delete(k.slice(3));
    else if (!k.startsWith("did:") && !isLegacyFp(k)) hwFactsCache.delete(k);
  const now = new Date().toISOString();
  try {
    await db
      .insert(userDevices)
      .values(keys.map((fingerprint) => ({ userId, fingerprint, firstSeen: now, lastSeen: now })))
      .onConflictDoUpdate({
        target: [userDevices.userId, userDevices.fingerprint],
        set: { lastSeen: sql`excluded.last_seen` },
      });
  } catch (err) {
    console.error("[devices] not recorded", err);
  }
}

/** Notes that this account used this device. Never fails the login: the
 * device list is a moderation aid, not part of signing in. */
export async function recordDevice(userId: string, fingerprint: unknown): Promise<void> {
  const fp = cleanDeviceKey(fingerprint);
  if (fp) await upsertDevices(userId, [fp]);
}

/** recordDevice for every id a sign-in carries: the device id as did:<uuid>,
 * the hardware hash as hw:<id>, and the legacy fingerprint bare, as before. */
export async function recordIdentity(
  userId: string,
  ids: { did?: string | null; hw?: string | null; fp?: string | null },
): Promise<void> {
  const hw = cleanDeviceKey(ids.hw);
  const fp = cleanDeviceKey(ids.fp);
  const keys = [isDid(ids.did) ? `did:${ids.did}` : null, hw ? `hw:${hw}` : null, fp];
  await upsertDevices(userId, keys.filter((k): k is string => !!k));
}

// Every /api/auth/me would otherwise be a write; an hour is plenty for a
// history that only feeds ban suggestions.
const IP_RECORD_INTERVAL_MS = 60 * 60_000;
const ipRecordedAt = new Map<string, number>();

/** Notes that this account used this IP, and for IPv6 its /64 (ipNetKey).
 * Same contract as recordDevice. */
export async function recordIp(userId: string, ip: string | null | undefined): Promise<void> {
  if (!ip) return;
  const key = `${userId}|${ip}`;
  const nowMs = Date.now();
  if (nowMs - (ipRecordedAt.get(key) ?? 0) < IP_RECORD_INTERVAL_MS) return;
  // ponytail: dropping the whole throttle at 50k keys costs one extra write
  // per active user, which beats an LRU for this.
  if (ipRecordedAt.size > 50_000) ipRecordedAt.clear();
  ipRecordedAt.set(key, nowMs);
  const now = new Date(nowMs).toISOString();
  const net = ipNetKey(ip);
  try {
    await db
      .insert(userIps)
      .values((net === ip ? [ip] : [ip, net]).map((value) => ({ userId, ip: value, firstSeen: now, lastSeen: now })))
      .onConflictDoUpdate({
        target: [userIps.userId, userIps.ip],
        set: { lastSeen: sql`excluded.last_seen` },
      });
  } catch (err) {
    console.error("[ips] not recorded", err);
  }
}

// Identical school laptops share a fingerprint, so one fingerprint can sit
// on dozens of unrelated accounts. Past this many it is flagged as a weak
// signal instead of being presented as an alt.
export const CROWDED_DEVICE_ACCOUNTS = 10;
export const MAX_ALTS = 50;

// An account ban used to ban its device on the spot, and a shared
// fingerprint then chat-banned every stranger on that machine. The device
// is banned only once it looks like one person's: at least two banned
// accounts on it, and banned accounts are at least half of everyone who
// used it. /api/mod/hw-ban still bans a device by hand.
export const DEVICE_BAN_MIN_BANNED = 2;

/** Whether an account ban should also ban the device, given every account
 * that used it (the one just banned included). */
export function deviceBanWarranted(
  accounts: { chatBannedUntil: string | null }[],
  nowIso: string,
): boolean {
  const banned = accounts.filter((a) => a.chatBannedUntil && a.chatBannedUntil > nowIso).length;
  return banned >= DEVICE_BAN_MIN_BANNED && banned * 2 >= accounts.length;
}

export interface AltMatch {
  userId: string;
  /** How many of the target's devices this account also used. */
  sharedDevices: number;
  /** How many of those are crowded (shared by many accounts). */
  crowdedDevices: number;
  lastSeen: string;
}

/** Other accounts that used any of `targetId`'s devices, strongest first:
 * more uncrowded shared devices, then more shared devices, then most
 * recent. */
export function summarizeAlts(
  targetId: string,
  rows: { userId: string; fingerprint: string; lastSeen: string }[],
  accountsPerDevice: Map<string, number>,
): AltMatch[] {
  const byUser = new Map<string, AltMatch>();
  for (const row of rows) {
    if (row.userId === targetId) continue;
    const crowded = (accountsPerDevice.get(row.fingerprint) ?? 0) > CROWDED_DEVICE_ACCOUNTS ? 1 : 0;
    const match = byUser.get(row.userId);
    if (!match) {
      byUser.set(row.userId, {
        userId: row.userId,
        sharedDevices: 1,
        crowdedDevices: crowded,
        lastSeen: row.lastSeen,
      });
      continue;
    }
    match.sharedDevices += 1;
    match.crowdedDevices += crowded;
    if (row.lastSeen > match.lastSeen) match.lastSeen = row.lastSeen;
  }
  const strength = (m: AltMatch) => m.sharedDevices - m.crowdedDevices;
  return [...byUser.values()]
    .sort(
      (a, b) =>
        strength(b) - strength(a) ||
        b.sharedDevices - a.sharedDevices ||
        (a.lastSeen < b.lastSeen ? 1 : -1),
    )
    .slice(0, MAX_ALTS);
}

// A school or family network puts several accounts behind one IP. Past this
// many it says nothing about who is behind an account.
export const CROWDED_IP_ACCOUNTS = 5;
export const MAX_ALT_SUGGESTIONS = 10;

/** Accounts worth offering in the ban dialog: they share a device that few
 * accounts use AND a network that few accounts use with `targetId`. Either
 * alone is too weak (identical Chromebooks, a school's NAT); together they
 * are almost always the same person. */
export function strongAlts(
  targetId: string,
  deviceRows: { userId: string; fingerprint: string }[],
  accountsPerDevice: Map<string, number>,
  ipRows: { userId: string; ip: string }[],
  accountsPerIp: Map<string, number>,
): string[] {
  const onDevice = new Set(
    deviceRows
      .filter(
        (r) =>
          r.userId !== targetId &&
          (accountsPerDevice.get(r.fingerprint) ?? 0) <= CROWDED_DEVICE_ACCOUNTS,
      )
      .map((r) => r.userId),
  );
  const both = new Set(
    ipRows
      .filter(
        (r) => onDevice.has(r.userId) && (accountsPerIp.get(r.ip) ?? 0) <= CROWDED_IP_ACCOUNTS,
      )
      .map((r) => r.userId),
  );
  return [...both].slice(0, MAX_ALT_SUGGESTIONS);
}

const countBy = <T>(rows: T[], key: (r: T) => string) => {
  const out = new Map<string, number>();
  for (const r of rows) out.set(key(r), (out.get(key(r)) ?? 0) + 1);
  return out;
};

/** strongAlts over the device and IP history tables. */
export async function findStrongAlts(targetId: string): Promise<string[]> {
  const [fps, ips] = await Promise.all([
    db.select({ fp: userDevices.fingerprint }).from(userDevices).where(eq(userDevices.userId, targetId)),
    db.select({ ip: userIps.ip }).from(userIps).where(eq(userIps.userId, targetId)),
  ]);
  if (!fps.length || !ips.length) return [];
  // Capped like the alt list: a crowded device or network is disqualified
  // well before the cap, so a truncated count still reads as crowded.
  const [deviceRows, ipRows] = await Promise.all([
    db
      .select({ userId: userDevices.userId, fingerprint: userDevices.fingerprint })
      .from(userDevices)
      .where(inArray(userDevices.fingerprint, fps.map((r) => r.fp)))
      .limit(5000),
    db
      .select({ userId: userIps.userId, ip: userIps.ip })
      .from(userIps)
      .where(inArray(userIps.ip, ips.map((r) => r.ip)))
      .limit(5000),
  ]);
  return strongAlts(
    targetId,
    deviceRows,
    countBy(deviceRows, (r) => r.fingerprint),
    ipRows,
    countBy(ipRows, (r) => r.ip),
  );
}

const DAY_MS = 86_400_000;
const isoAgo = (now: number, days: number) => new Date(now - days * DAY_MS).toISOString();

// --- Hardware hashes ---------------------------------------------------------

// A FingerprintJS hash names a machine only while few accounts share it:
// identical school laptops share one (263 accounts on one on prod). These are
// the limits past which a hash links, scores and bans nothing.
export const HW_MAX_ACCOUNTS = 3;
export const HW_MAX_ASNS = 2;
// A fleet: many browser profiles on one hash, across networks or on ChromeOS.
export const FLEET_DIDS = 8;
export const FLEET_IPS = 3;
const CHROMEOS = /chrome ?os|cros/i;

export interface HwFacts {
  /** Accounts that used it, at most HW_MAX_ACCOUNTS + 1. */
  accounts: string[];
  crowded: boolean;
  /** Any of those accounts was ever seen on a school network. */
  education: boolean;
  asns: number;
  dids: number;
  ips: number;
}

const hwFactsCache = new LruCache<HwFacts>("hw-usable", 5_000, 10 * 60_000, Date.now, false);

type NetFacts = { asn: string | null; asnType: string | null; companyType: string | null };
const NO_FACTS: NetFacts = { asn: null, asnType: null, companyType: null };
const isEducation = (f: NetFacts) => f.asnType === "education" || f.companyType === "education";
// A residential line ("isp"), and only when the provider said so: an address
// it has not typed may be a school's or a library's, and a mobile carrier's is
// shared by everyone behind its NAT.
const isHomeIsp = (f: NetFacts) => f.asnType === "isp";

// ponytail: the networks are those of the accounts, not of the hash itself
// (user_ips does not say which device an address was used from), so an
// account's phone on mobile data counts against its laptop's hash. That errs
// toward "not usable". Once risk_events has months of (hw, ip) pairs from
// sign-ins, count those instead.
async function loadHwFacts(hw: string): Promise<HwFacts> {
  // Both spellings: hw:<id> from the device report, and the bare id a client
  // without storage sends as its fingerprint.
  const accounts = (
    await db
      .selectDistinct({ userId: userDevices.userId })
      .from(userDevices)
      .where(inArray(userDevices.fingerprint, [`hw:${hw}`, hw]))
      .limit(HW_MAX_ACCOUNTS + 1)
  ).map((r) => r.userId);
  const crowded = accounts.length > HW_MAX_ACCOUNTS;
  if (!accounts.length || crowded) return { accounts, crowded, education: false, asns: 0, dids: 0, ips: 0 };
  const ipRows = await db
    .select({
      ip: userIps.ip,
      asn: ipIntelligenceCache.asn,
      asnType: ipIntelligenceCache.asnType,
      companyType: ipIntelligenceCache.companyType,
    })
    .from(userIps)
    .leftJoin(ipIntelligenceCache, eq(ipIntelligenceCache.ip, userIps.ip))
    .where(inArray(userIps.userId, accounts))
    .limit(2_000);
  const [didCount] = await db
    .select({ n: sql<number>`count(distinct ${userDevices.fingerprint})` })
    .from(userDevices)
    .where(
      and(
        inArray(userDevices.userId, accounts),
        gte(userDevices.fingerprint, "did:"),
        lt(userDevices.fingerprint, "did;"),
      ),
    );
  const addresses = ipRows.filter((r) => !r.ip.includes("/"));
  return {
    accounts,
    crowded,
    education: ipRows.some(isEducation),
    asns: new Set(addresses.flatMap((r) => (r.asn ? [r.asn] : []))).size,
    dids: Number(didCount?.n ?? 0),
    ips: new Set(addresses.map((r) => r.ip)).size,
  };
}

/** hwUsable over facts already gathered. */
export function hwVerdict(f: HwFacts, platformHint?: string | null): boolean {
  if (f.crowded || f.education || f.asns > HW_MAX_ASNS) return false;
  const fleet = f.dids >= FLEET_DIDS && (f.ips >= FLEET_IPS || CHROMEOS.test(platformHint ?? ""));
  return !fleet;
}

/** The platform the newest sign-up on this hash reported (d.ctx.plat), or
 * null. Only a sign-up's detail carries the browser's report, and only the
 * last 200 rows on the hash are read, so a fleet's thousands of logins are not. */
export function hwPlatform(hw: string): string | null {
  try {
    const row = sqlite
      .query(
        `SELECT json_extract(detail, '$.payload.ctx.plat') AS p FROM
           (SELECT detail, event, at FROM risk_events WHERE hw = ? ORDER BY at DESC LIMIT 200)
         WHERE event IN ('register', 'register_blocked') AND json_extract(detail, '$.payload.ctx.plat') IS NOT NULL
         ORDER BY at DESC LIMIT 1`,
      )
      .get(hw) as { p: unknown } | null;
    return typeof row?.p === "string" && row.p ? row.p.slice(0, 40) : null;
  } catch {
    return null;
  }
}

// Only the fleet half of the test reads the platform, so most hashes never
// cost the lookup.
function usable(hw: string, f: HwFacts, hint?: string | null): boolean {
  return hwVerdict(f, hint || (f.dids >= FLEET_DIDS ? hwPlatform(hw) : null));
}

async function hwFactsOf(hw: string): Promise<HwFacts | null> {
  try {
    return await hwFactsCache.getOrLoad(hw, () => loadHwFacts(hw));
  } catch (err) {
    console.error("[devices] hardware check failed", err);
    return null;
  }
}

/** Whether a hardware hash (the bare visitor id) can stand for one machine:
 * HW_MAX_ACCOUNTS accounts or fewer, never on a school network, on
 * HW_MAX_ASNS providers or fewer, and not a fleet. `platformHint` is the
 * client's platform, for the ChromeOS half of the fleet test; left out, the
 * one its last sign-up reported (hwPlatform) is used. Cached ten minutes;
 * false when unsure. */
export async function hwUsable(hw: string | null | undefined, platformHint?: string | null): Promise<boolean> {
  if (!hw) return false;
  const facts = await hwFactsOf(hw);
  return !!facts && usable(hw, facts, platformHint);
}

// A hardware hash can be crowded globally (shared across a school district's
// fleet of identical iPads or Chromebooks) while still being overwhelmingly
// one evader on a specific network. Past both thresholds, a manual ban on that
// hardware hash applies to that network without touching innocent fleets on
// other networks or other hardware hashes on the same network.
export const HW_NET_DOMINATED_MIN_BANNED = 3;

/** Counts distinct accounts seen on BOTH `net` (ipNetKey) and `hw` (under
 * either `hw:<id>` or bare `<id>`), and how many of them are banned right now.
 * Bounded by `user_ips_ip_idx` -> primary-key probes on `user_devices` and
 * `users`. Never throws; returns `{ total: 0, banned: 0, dominated: false }`
 * when either key is empty or unreadable. */
export function hwDominatedOnNet(
  hw: string | null | undefined,
  net: string | null | undefined,
  now = Date.now(),
): { total: number; banned: number; dominated: boolean } {
  if (!hw || !net) return { total: 0, banned: 0, dominated: false };
  try {
    const bare = hw.startsWith("hw:") ? hw.slice(3) : hw;
    const nowIso = new Date(now).toISOString();
    const row = sqlite
      .query(
        `SELECT COUNT(DISTINCT ud.user_id) AS total,
                COUNT(DISTINCT CASE WHEN COALESCE(u.chat_banned_until, da.chat_banned_until) > ? THEN ud.user_id END) AS banned
         FROM user_ips ui
         JOIN user_devices ud ON ud.user_id = ui.user_id AND ud.fingerprint IN (?, ?)
         LEFT JOIN users u ON u.id = ud.user_id
         LEFT JOIN deleted_accounts da ON da.user_id = ud.user_id
         WHERE ui.ip = ? AND (u.id IS NOT NULL OR da.user_id IS NOT NULL)`,
      )
      .get(nowIso, `hw:${bare}`, bare, net) as { total: number; banned: number } | null;
    const total = Number(row?.total ?? 0);
    const banned = Number(row?.banned ?? 0);
    return { total, banned, dominated: banned >= HW_NET_DOMINATED_MIN_BANNED && banned * 2 >= total };
  } catch (err) {
    console.error("[devices] hw/net dominance check failed", err);
    return { total: 0, banned: 0, dominated: false };
  }
}

/** Bare hardware hashes recorded for `userId` (from `hw:` keys or bare
 * non-legacy visitor ids), capped at 50 rows. */
export function userHardwareKeys(userId: string): string[] {
  try {
    const rows = sqlite
      .query("SELECT fingerprint AS k FROM user_devices WHERE user_id = ? LIMIT 50")
      .all(userId) as { k: string }[];
    const out = new Set<string>();
    for (const { k } of rows) {
      if (k.startsWith("hw:")) out.add(k.slice(3));
      else if (!k.startsWith("did:") && !isLegacyFp(k)) out.add(k);
    }
    return [...out];
  } catch {
    return [];
  }
}

// --- Links -------------------------------------------------------------------

export type LinkStrength = "definitive" | "strong" | "medium";
export type LinkKind = "did" | "fp" | "hw_net" | "hw_asn" | "net" | "ext" | "tm";
export interface Link {
  userId: string;
  strength: LinkStrength;
  kind: LinkKind;
  lastSeen: string;
}

type Seen = { userId: string; lastSeen: string };

/** What the link rules weigh, gathered per identifier. */
export interface LinkCandidates {
  /** Per device id: its accounts, and how many there are in all. */
  did: { accounts: number; seen: Seen[] }[];
  /** Per legacy fingerprint: its accounts, and how many there are in all. */
  fp: { accounts: number; seen: Seen[] }[];
  /** Per hardware hash: whether it stands for one machine, and its accounts'
   * visits to the same network (IP or /64) and to the same ASN. */
  hw: { usable: boolean; net: (Seen & { school: boolean })[]; asn: (Seen & { school: boolean })[] }[];
  /** Per network (IP or /64): its accounts, how many in all, what it is. */
  net: { accounts: number; school: boolean; homeIsp: boolean; seen: Seen[] }[];
  /** From the browser check (lib/check.ts), crowded ones left out: per
   * distinctive browser profile (fingerprint plus its extension set), and per
   * fingerprint and GPU whatever the extensions. `fleet` is one seen on
   * ChromeOS or from a school's network. */
  ext?: CheckCandidate[];
  tm?: CheckCandidate[];
}
type CheckCandidate = { accounts: number; fleet: boolean; seen: Seen[] };

export const HW_LINK_DAYS = 30;
export const NET_LINK_DAYS = 7;
// One browser profile is one person, or a family or a library PC. Past this
// many accounts it is the latter, and only a possible match.
export const SHARED_DID_ACCOUNTS = 3;
const RANK: Record<LinkStrength, number> = { definitive: 0, strong: 1, medium: 2 };

/**
 * The link rules, pure. One row per account and kind, strongest first.
 *
 * | definitive | did    | same device id on SHARED_DID_ACCOUNTS accounts or fewer |
 * | medium     | did    | same device id on more (a family or library PC) |
 * | strong     | fp     | same legacy fingerprint on CROWDED_DEVICE_ACCOUNTS accounts or fewer |
 * | strong     | hw_net | usable hardware + same IP or /64 within HW_LINK_DAYS, not a school or shared network |
 * | medium     | hw_asn | usable hardware + same ASN within HW_LINK_DAYS, not a school |
 * | medium     | net    | home ISP address on CROWDED_IP_ACCOUNTS accounts or fewer within NET_LINK_DAYS, not school or shared |
 * | strong     | ext    | same distinctive browser profile (check) on SHARED_DID_ACCOUNTS accounts or fewer, never a fleet |
 * | medium     | ext    | the same on more, or a fleet image, up to the check's crowding limit |
 * | medium     | tm     | same check fingerprint and GPU on HW_MAX_ACCOUNTS accounts or fewer, never a fleet |
 *
 * A device id the browser check saw counts as one the device report did
 * (gatherCandidates merges them). Nothing links through a crowded or fleet
 * hash, a school or shared network, or an address alone that many accounts
 * use: those are where strangers meet.
 */
export function classifyLinks(
  c: LinkCandidates,
  opts: { excludeUserId?: string | null; now?: number } = {},
): Link[] {
  const now = opts.now ?? Date.now();
  const hwSince = isoAgo(now, HW_LINK_DAYS);
  const netSince = isoAgo(now, NET_LINK_DAYS);
  const out = new Map<string, Link>();
  const add = (s: Seen, strength: LinkStrength, kind: LinkKind) => {
    if (s.userId === opts.excludeUserId) return;
    const had = out.get(`${s.userId}|${kind}`);
    if (!had || s.lastSeen > had.lastSeen)
      out.set(`${s.userId}|${kind}`, { userId: s.userId, strength, kind, lastSeen: s.lastSeen });
  };
  for (const g of c.did)
    for (const s of g.seen) add(s, g.accounts > SHARED_DID_ACCOUNTS ? "medium" : "definitive", "did");
  for (const g of c.fp) if (g.accounts <= CROWDED_DEVICE_ACCOUNTS) for (const s of g.seen) add(s, "strong", "fp");
  for (const g of c.hw) {
    if (!g.usable) continue;
    for (const s of g.net) if (!s.school && s.lastSeen >= hwSince) add(s, "strong", "hw_net");
    for (const s of g.asn) if (!s.school && s.lastSeen >= hwSince) add(s, "medium", "hw_asn");
  }
  for (const g of c.net) {
    if (g.school || !g.homeIsp || g.accounts > CROWDED_IP_ACCOUNTS) continue;
    for (const s of g.seen) if (s.lastSeen >= netSince) add(s, "medium", "net");
  }
  // A school's managed laptops can share one image and one forced set of
  // extensions, so a profile seen on ChromeOS or at a school is only possible.
  for (const g of c.ext ?? []) {
    const strength = g.fleet || g.accounts > SHARED_DID_ACCOUNTS ? "medium" : "strong";
    for (const s of g.seen) add(s, strength, "ext");
  }
  // Without the extensions this is one model and setup of machine: a sibling's
  // identical laptop as often as an alt, so only possible, and only while few
  // accounts share it, as with a hardware hash.
  for (const g of c.tm ?? []) if (!g.fleet && g.accounts <= HW_MAX_ACCOUNTS) for (const s of g.seen) add(s, "medium", "tm");
  return [...out.values()].sort(
    (a, b) => RANK[a.strength] - RANK[b.strength] || b.lastSeen.localeCompare(a.lastSeen),
  );
}

interface Probe {
  dids: string[];
  fps: string[];
  hws: string[];
  platform?: string | null;
  nets: { key: string; school: boolean; homeIsp: boolean }[];
  /** Non-school ASNs. */
  asns: string[];
  now: number;
  /** What the browser check's store is asked about: an account's history,
   * or the browser behind a request. */
  checks?: { userId: string } | { bind: string };
}

const seenAt = (accounts: { userId: string; at: number }[]): Seen[] =>
  accounts.map((a) => ({ userId: a.userId, lastSeen: new Date(a.at).toISOString() }));

// Every query below is an index lookup with a LIMIT: this runs on register
// and login, and bun:sqlite holds the whole process while it does.
const MAX_DID_ACCOUNTS = 200;
async function gatherCandidates(p: Probe): Promise<LinkCandidates> {
  // Imported here: check.ts imports intelligence.ts, which imports this file.
  const related = p.checks ? (await import("./check")).checkRelated(p.checks) : null;
  // A device id the check saw is the same signed id the device report sends,
  // so its accounts join that id's: one rule for both.
  const checkDids = new Map(
    (related?.binds ?? []).flatMap((b) => (isDid(b.bind.slice(4)) ? [[b.bind.slice(4), b.accounts] as const] : [])),
  );
  const did = [];
  for (const d of new Set([...p.dids, ...checkDids.keys()])) {
    const seen: Seen[] = await db
      .select({ userId: userDevices.userId, lastSeen: userDevices.lastSeen })
      .from(userDevices)
      .where(eq(userDevices.fingerprint, `did:${d}`))
      .limit(MAX_DID_ACCOUNTS);
    for (const s of seenAt(checkDids.get(d) ?? [])) if (!seen.some((r) => r.userId === s.userId)) seen.push(s);
    did.push({ accounts: seen.length, seen });
  }
  const fromCheck = (groups: CheckGroup[]) =>
    groups.filter((g) => !g.crowded).map((g) => ({ accounts: g.accounts.length, fleet: g.fleet, seen: seenAt(g.accounts) }));
  // One past the crowding limit is enough to know it is crowded.
  const fp = [];
  for (const key of p.fps) {
    const seen = await db
      .select({ userId: userDevices.userId, lastSeen: userDevices.lastSeen })
      .from(userDevices)
      .where(eq(userDevices.fingerprint, key))
      .limit(CROWDED_DEVICE_ACCOUNTS + 1);
    fp.push({ accounts: seen.length, seen });
  }
  const net = [];
  for (const n of p.nets) {
    const seen = await db
      .select({ userId: userIps.userId, lastSeen: userIps.lastSeen })
      .from(userIps)
      .where(eq(userIps.ip, n.key))
      .limit(CROWDED_IP_ACCOUNTS + 1);
    net.push({ accounts: seen.length, school: n.school, homeIsp: n.homeIsp, seen });
  }
  const school = new Map(p.nets.map((n) => [n.key, n.school]));
  const asns = new Set(p.asns);
  const hw = [];
  for (const key of p.hws) {
    const facts = await hwFactsOf(key);
    if (!facts || !usable(key, facts, p.platform)) {
      hw.push({ usable: false, net: [], asn: [] });
      continue;
    }
    // At most HW_MAX_ACCOUNTS accounts, so this is a handful of rows.
    const rows = await db
      .select({
        userId: userIps.userId,
        ip: userIps.ip,
        lastSeen: userIps.lastSeen,
        asn: ipIntelligenceCache.asn,
        asnType: ipIntelligenceCache.asnType,
        companyType: ipIntelligenceCache.companyType,
      })
      .from(userIps)
      .leftJoin(ipIntelligenceCache, eq(ipIntelligenceCache.ip, userIps.ip))
      .where(and(inArray(userIps.userId, facts.accounts), gte(userIps.lastSeen, isoAgo(p.now, HW_LINK_DAYS))))
      .limit(2_000);
    hw.push({
      usable: true,
      net: rows.flatMap((r) =>
        school.has(r.ip) ? [{ userId: r.userId, lastSeen: r.lastSeen, school: school.get(r.ip)! }] : [],
      ),
      asn: rows.flatMap((r) =>
        r.asn && asns.has(r.asn) ? [{ userId: r.userId, lastSeen: r.lastSeen, school: isEducation(r) }] : [],
      ),
    });
  }
  return { did, fp, hw, net, ext: fromCheck(related?.profiles ?? []), tm: fromCheck(related?.devices ?? []) };
}

async function netFactsOf(ip: string): Promise<NetFacts> {
  const [row] = await db
    .select({
      asn: ipIntelligenceCache.asn,
      asnType: ipIntelligenceCache.asnType,
      companyType: ipIntelligenceCache.companyType,
    })
    .from(ipIntelligenceCache)
    .where(eq(ipIntelligenceCache.ip, ip))
    .limit(1);
  return row ?? NO_FACTS;
}

export interface LinkInput {
  /** Raw device id. */
  did?: string | null;
  /** Bare hardware hash (no hw: prefix). */
  hw?: string | null;
  /** Bare legacy fingerprint. */
  fp?: string | null;
  ip?: string | null;
  /** ipNetKey(ip); worked out from `ip` when left out. */
  netKey?: string | null;
  asn?: string | null;
  /** The account asking, left out of its own links. `userId` is the same. */
  excludeUserId?: string | null;
  userId?: string | null;
  /** The request's network is a school or shared one (networkClass). Left
   * out, only an "education" network type marks one: the caller then has to drop
   * network links on its own shared networks. */
  school?: boolean;
  now?: number;
  /** The client's platform (d.ctx.plat), for the fleet test. */
  platform?: string | null;
}

/** Accounts linked to this device and network, banned or not: the staff
 * dossier and the ban dialog. Empty when the lookup fails. */
export async function findLinks(input: LinkInput): Promise<Link[]> {
  try {
    const now = input.now ?? Date.now();
    const ip = input.ip || null;
    const facts = ip ? await netFactsOf(ip) : NO_FACTS;
    const school = !!input.school || isEducation(facts);
    const excludeUserId = input.excludeUserId ?? input.userId;
    const asn = input.asn || facts.asn;
    const nets = [...new Set([ip, input.netKey ?? (ip ? ipNetKey(ip) : null)])].filter(
      (k): k is string => !!k,
    );
    const fp = cleanDeviceKey(input.fp);
    const hw = cleanDeviceKey(input.hw);
    const candidates = await gatherCandidates({
      dids: isDid(input.did) ? [input.did] : [],
      fps: isLegacyFp(fp) ? [fp] : [],
      hws: [...new Set([hw, isLegacyFp(fp) ? null : fp])].filter((k): k is string => !!k),
      platform: input.platform,
      nets: nets.map((key) => ({ key, school, homeIsp: isHomeIsp(facts) })),
      asns: asn && !school ? [asn] : [],
      now,
      checks: isDid(input.did) ? { bind: `did:${input.did}` } : undefined,
    });
    return classifyLinks(candidates, { excludeUserId, now });
  } catch (err) {
    console.error("[devices] link lookup failed", err);
    return [];
  }
}

// A ban this recent still counts against whoever comes back on the same
// device. Temporary bans leave a "ban" infraction (lib/infractions.ts); a
// permanent one is still in force, so chat_banned_until covers it.
export const RECENT_BAN_DAYS = 180;

export interface BannedLink extends Link {
  /** Banned right now, rather than within RECENT_BAN_DAYS. */
  current: boolean;
}

/** findLinks, kept to accounts banned now, or within RECENT_BAN_DAYS through
 * the same browser only: a ban that ended early may have been a mistake, and
 * nothing short of the same browser profile is worth weighing against it.
 * Runs on register and login. A lifted permanent ban leaves no trace and does
 * not count, and neither does an excused temporary one. */
export async function findBannedLinks(input: LinkInput): Promise<BannedLink[]> {
  const links = await findLinks(input);
  if (!links.length) return [];
  try {
    const now = input.now ?? Date.now();
    const ids = [...new Set(links.map((l) => l.userId))];
    const nowIso = new Date(now).toISOString();
    const [current, deletedBanned, recent] = await Promise.all([
      db
        .select({ id: users.id })
        .from(users)
        .where(and(inArray(users.id, ids), gt(users.chatBannedUntil, nowIso))),
      db
        .select({ id: deletedAccounts.userId })
        .from(deletedAccounts)
        .where(and(inArray(deletedAccounts.userId, ids), gt(deletedAccounts.chatBannedUntil, nowIso))),
      db
        .select({ id: warnings.userId })
        .from(warnings)
        .where(
          and(
            inArray(warnings.userId, ids),
            eq(warnings.kind, "ban"),
            gte(warnings.createdAt, isoAgo(now, RECENT_BAN_DAYS)),
            NOT_EXCUSED,
          ),
        ),
    ]);
    const bannedNow = new Set([...current.map((r) => r.id), ...deletedBanned.map((r) => r.id)]);
    const past = new Set(recent.map((r) => r.id));
    return links
      .filter((l) => bannedNow.has(l.userId) || (l.kind === "did" && past.has(l.userId)))
      .map((l) => ({ ...l, current: bannedNow.has(l.userId) }));
  } catch (err) {
    console.error("[devices] banned link lookup failed", err);
    return [];
  }
}

const WHY: Record<LinkKind, string> = {
  did: "same browser",
  fp: "same legacy device id",
  hw_net: "same computer + same network",
  hw_asn: "same computer + same provider",
  net: "same home network",
  ext: "same browser profile and extensions",
  tm: "same browser fingerprint and graphics",
};

export interface AltLink {
  id: string;
  strength: LinkStrength;
  why: string[];
  kinds: LinkKind[];
}

// How much of an account's own history is weighed: its most recent keys.
export const MAX_TARGET_KEYS = 50;

/** Every device key the account was seen with: did:, hw: and bare. */
export async function deviceKeysOf(userId: string): Promise<string[]> {
  const rows = await db
    .select({ key: userDevices.fingerprint })
    .from(userDevices)
    .where(eq(userDevices.userId, userId))
    .limit(500);
  return rows.map((r) => r.key);
}

/** Accounts linked to `targetId` through its own device and network history,
 * strongest first, with the reasons in words. Each address is classed as the
 * sign-up gate classes it (networkClass), so a school behind an untyped NAT
 * or on the allowlist links nobody here either. */
export async function findStrongAltLinks(targetId: string): Promise<AltLink[]> {
  try {
    // Imported here: intelligence.ts imports this file.
    const { networkClass } = await import("./intelligence");
    const now = Date.now();
    const [devices, ips] = await Promise.all([
      db
        .select({ key: userDevices.fingerprint })
        .from(userDevices)
        .where(eq(userDevices.userId, targetId))
        .orderBy(desc(userDevices.lastSeen))
        .limit(MAX_TARGET_KEYS),
      db
        .select({
          ip: userIps.ip,
          lastSeen: userIps.lastSeen,
          asn: ipIntelligenceCache.asn,
          asnType: ipIntelligenceCache.asnType,
          companyType: ipIntelligenceCache.companyType,
        })
        .from(userIps)
        .leftJoin(ipIntelligenceCache, eq(ipIntelligenceCache.ip, userIps.ip))
        .where(eq(userIps.userId, targetId))
        .orderBy(desc(userIps.lastSeen))
        .limit(MAX_TARGET_KEYS),
    ]);
    // A /64 row has no cache row of its own: it reads the facts of an
    // address of the target's inside it.
    const facts = new Map<string, NetFacts>();
    for (const r of ips)
      if (!r.ip.includes("/")) {
        facts.set(r.ip, r);
        if (!facts.has(ipNetKey(r.ip))) facts.set(ipNetKey(r.ip), r);
      }
    // A /64 is as shared as any address of the target's inside it.
    const shared = new Set<string>();
    for (const r of ips)
      if ((await networkClass(r.ip)) !== "normal") {
        shared.add(r.ip);
        if (!r.ip.includes("/")) shared.add(ipNetKey(r.ip));
      }
    const school = (ip: string) => shared.has(ip) || isEducation(facts.get(ip) ?? NO_FACTS);
    const hwSince = isoAgo(now, HW_LINK_DAYS);
    const asns = new Set(
      ips.flatMap((r) => (r.asn && !school(r.ip) && r.lastSeen >= hwSince ? [r.asn] : [])),
    );
    const typed = (prefix: string) =>
      devices.flatMap((d) => (d.key.startsWith(prefix) ? [d.key.slice(prefix.length)] : []));
    const bare = devices.flatMap((d) => (cleanDeviceKey(d.key) ? [d.key] : []));
    const candidates = await gatherCandidates({
      dids: typed("did:").filter(isDid),
      hws: [...new Set([...typed("hw:"), ...bare.filter((k) => !isLegacyFp(k))])],
      fps: bare.filter(isLegacyFp),
      nets: ips.map((r) => ({ key: r.ip, school: school(r.ip), homeIsp: isHomeIsp(facts.get(r.ip) ?? NO_FACTS) })),
      asns: [...asns],
      now,
      checks: { userId: targetId },
    });
    const byUser = new Map<string, AltLink>();
    for (const link of classifyLinks(candidates, { excludeUserId: targetId, now })) {
      const alt = byUser.get(link.userId);
      // Links come strongest first, so the first one sets the strength.
      if (!alt) byUser.set(link.userId, { id: link.userId, strength: link.strength, why: [WHY[link.kind]], kinds: [link.kind] });
      else if (!alt.kinds.includes(link.kind)) {
        alt.kinds.push(link.kind);
        alt.why.push(WHY[link.kind]);
      }
    }
    return [...byUser.values()].sort((a, b) => RANK[a.strength] - RANK[b.strength]).slice(0, MAX_ALTS);
  } catch (err) {
    console.error("[devices] alt lookup failed", err);
    return [];
  }
}
