import { randomUUID } from "crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, count, desc, eq, gt, gte, inArray, isNotNull, like, lt, lte, sql } from "drizzle-orm";
import { db } from "../data/db";
import {
  chessReviews,
  deletedAccounts,
  hardwareBans,
  ipAllowlist,
  ipIntelligenceCache,
  riskEvents,
  userDevices,
  userIps,
  users,
} from "../data/schema";
import { didAgeMs, isDid } from "../lib/auth";
import { checkFailure, checks, type GateSource } from "../lib/check";
import { writeAuditEvent, type AuditEvent } from "../lib/auditLog";
import { hwBanExpiry, hwBanLive, upsertHardwareBan } from "../lib/hardwareBans";
import {
  WATCH_DAYS,
  clearWatch,
  getRiskMode,
  intelligenceStats,
  invalidateIpCache,
  ipBackfill,
  isWatched,
  networkClass,
  recordRiskEvent,
  setRiskMode,
  watchAccount,
} from "../lib/intelligence";
import { canModerateUser } from "../lib/moderationHierarchy";
import { MAX_BAN_DAYS, auditTarget } from "../lib/modActions";
import { postModNotice } from "../lib/modNotices";
import { PERMISSIONS, can, getEffectivePermissions } from "../lib/permissions";
import { ipNetKey } from "../lib/request-ip";
import { requireActor, type Actor } from "../lib/requireActor";
import {
  allowGate,
  allowKind,
  atLeast,
  deviceKey,
  maskKey,
  maskRef,
  redactIps,
  riskTier,
  shapeAllowValue,
  shapeDossier,
  shapeEvent,
  signalCodes,
  validAllowValue,
  type NetworkPrivacy,
  type RawDevice,
  type RawDossier,
  type RawLink,
  type RawNetwork,
  type RawRiskEvent,
  type RiskTier,
} from "../lib/riskView";
import { RISK_MODES, type RiskMode } from "../lib/siteSettings";
import { getTrust, isProbation } from "../lib/trust";
import { invalidateUser } from "../lib/userCache";
import { CROWDED_DEVICE_ACCOUNTS, cleanDeviceKey, findStrongAltLinks, hwUsable } from "../lib/userDevices";
import { deviceHoldersAccess, isAutobanReason, liftAccountBan } from "./moderation";

// The risk console and dossier (cherri://mod → Risk, and the dossier on a
// profile). What each staff tier may read is decided in lib/riskView.ts, never
// here: every response goes through its shapers.
//
// bun:sqlite holds the whole process while a query runs, so every query below
// is an index lookup with a LIMIT, and counts stop at a cap.

/** Rows per page of the timeline, the sign-up feed and the autobans. */
export const PAGE_MAX = 50;
/** Devices and networks a dossier lists, most recent first. */
export const DOSSIER_ROWS = 50;
export const WATCH_LIST_MAX = 100;
export const LIST_MAX = 500;
export const MAX_WATCH_DAYS = 30;
export const MAX_NOTE_LENGTH = 300;
export const MAX_LIST_VALUE_LENGTH = 200;
/** Accounts per device or network are counted up to this. */
export const COUNT_CAP = 500;
/** A watched account's "checked" counts its messages in the watch up to this. */
export const CHECKED_CAP = 200;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const VIEW_AUDIT_MS = 30 * 60_000;
const STATS_TTL_MS = 60_000;
// Same budget as the activity console: the dossier and the console poll.
const riskLimit = { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } };
/** How far back the scraper list may look, and how many addresses it shows. */
export const SCRAPER_HOURS_MAX = 7 * 24;
export const SCRAPER_ROWS = 100;

const iso = (ms: number) => new Date(ms).toISOString();
const live = (until: string | null, nowIso: string) => !!until && until > nowIso;

function parseJson(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function strings(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.map(String) : [];
}

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** undefined when absent, null when present but not a positive integer. */
function positiveInt(raw: unknown): number | null | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function pageLimit(raw: unknown): number {
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) && n > 0 ? Math.min(n, PAGE_MAX) : PAGE_MAX;
}

type RiskRow = typeof riskEvents.$inferSelect;

function rawEvent(r: RiskRow): RawRiskEvent {
  return {
    id: r.id,
    at: r.at,
    event: r.event,
    action: r.action,
    score: r.score,
    enforced: r.enforced,
    signals: strings(parseJson(r.signals)),
    ip: r.ip,
    did: r.did,
    hw: r.hw,
    fp: r.fp,
    asn: r.asn,
    detail: parseJson(r.detail),
  };
}

function parsePrivacy(raw: string | null): NetworkPrivacy | null {
  const p = parseJson(raw);
  if (!p || typeof p !== "object") return null;
  const o = obj(p);
  return { vpn: !!o.vpn, proxy: !!o.proxy, tor: !!o.tor, relay: !!o.relay, hosting: !!o.hosting };
}

// Index-only: the selected column is a constant, so neither count reads a row.
async function accountsOnKey(key: string): Promise<number> {
  return (
    await db
      .select({ one: sql<number>`1` })
      .from(userDevices)
      .where(eq(userDevices.fingerprint, key))
      .limit(COUNT_CAP)
  ).length;
}

async function accountsOnNet(ip: string): Promise<number> {
  return (
    await db.select({ one: sql<number>`1` }).from(userIps).where(eq(userIps.ip, ip)).limit(COUNT_CAP)
  ).length;
}

async function namesOf(ids: string[]) {
  const unique = [...new Set(ids)];
  if (!unique.length) return new Map<string, { username: string; bannedUntil: string | null }>();
  const rows = await db
    .select({ id: users.id, username: users.username, bannedUntil: users.chatBannedUntil })
    .from(users)
    .where(inArray(users.id, unique));
  const map = new Map(rows.map((r) => [r.id, { username: r.username, bannedUntil: r.bannedUntil }]));
  const missing = unique.filter((id) => !map.has(id));
  if (missing.length) {
    const deleted = await db
      .select({ id: deletedAccounts.userId, username: deletedAccounts.username, bannedUntil: deletedAccounts.chatBannedUntil })
      .from(deletedAccounts)
      .where(inArray(deletedAccounts.userId, missing));
    for (const d of deleted) map.set(d.id, { username: `${d.username} (deleted)`, bannedUntil: d.bannedUntil });
  }
  return map;
}

const isEducation = (f: { asnType: string | null; companyType: string | null }) =>
  f.asnType === "education" || f.companyType === "education";

/**
 * Everything the dossier can say about one account, before any tier is
 * applied: shapeDossier() decides what leaves. Null for an unknown account.
 * `before` pages the event timeline (events older than that id).
 */
export async function buildRawDossier(userId: string, before?: number): Promise<RawDossier | null> {
  const [liveUser] = await db
    .select({
      id: users.id,
      username: users.username,
      badges: users.badges,
      createdAt: users.createdAt,
      bannedUntil: users.chatBannedUntil,
      watchedUntil: users.watchedUntil,
      watchReason: users.watchReason,
      exempt: users.deviceBanExempt,
      email: users.email,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  let u = liveUser;
  let isDeleted = false;
  if (!u) {
    const [del] = await db
      .select({
        id: deletedAccounts.userId,
        username: deletedAccounts.username,
        createdAt: deletedAccounts.createdAt,
        bannedUntil: deletedAccounts.chatBannedUntil,
      })
      .from(deletedAccounts)
      .where(eq(deletedAccounts.userId, userId))
      .limit(1);
    if (!del) return null;
    isDeleted = true;
    u = {
      id: del.id,
      username: `${del.username} (deleted)`,
      badges: "[]",
      createdAt: del.createdAt,
      bannedUntil: del.bannedUntil,
      watchedUntil: null,
      watchReason: null,
      exempt: false,
      email: null,
    };
  }
  const now = Date.now();
  const nowIso = iso(now);

  const [latest] = await db
    .select({ score: riskEvents.score, signals: riskEvents.signals })
    .from(riskEvents)
    .where(and(eq(riskEvents.userId, userId), inArray(riskEvents.event, ["register", "login"])))
    .orderBy(desc(riskEvents.at), desc(riskEvents.id))
    .limit(1);

  const perms = isDeleted ? 0 : await getEffectivePermissions({ id: userId, badges: u.badges });
  const trust = isDeleted ? { via: null, override: null } : await getTrust(userId, perms);
  const probation = isDeleted ? false : isProbation(u.createdAt, perms, trust.override, now);

  // --- devices
  const deviceRows = await db
    .select({ key: userDevices.fingerprint, firstSeen: userDevices.firstSeen, lastSeen: userDevices.lastSeen })
    .from(userDevices)
    .where(eq(userDevices.userId, userId))
    .orderBy(desc(userDevices.lastSeen))
    .limit(DOSSIER_ROWS);
  // Only a sign-up carries the browser's own report (detail.payload.ctx).
  const signupRows = await db
    .select({ did: riskEvents.did, hw: riskEvents.hw, fp: riskEvents.fp, detail: riskEvents.detail })
    .from(riskEvents)
    .where(and(eq(riskEvents.userId, userId), inArray(riskEvents.event, ["register", "register_blocked"])))
    .orderBy(desc(riskEvents.at))
    .limit(10);
  const platforms = new Map<string, string>();
  for (const e of signupRows) {
    const plat = obj(obj(obj(parseJson(e.detail)).payload).ctx).plat;
    if (typeof plat !== "string" || !plat) continue;
    for (const key of [e.did && `did:${e.did}`, e.hw && `hw:${e.hw}`, e.fp])
      if (key && !platforms.has(key)) platforms.set(key, plat.slice(0, 40));
  }
  const keys = deviceRows.map((d) => d.key);
  const banned = new Set(
    keys.length
      ? (
          await db
            .select({ key: hardwareBans.fingerprint })
            .from(hardwareBans)
            .where(and(inArray(hardwareBans.fingerprint, keys), hwBanLive(nowIso)))
        ).map((r) => r.key)
      : [],
  );
  const devices: RawDevice[] = [];
  for (const d of deviceRows) {
    const { kind, value } = deviceKey(d.key);
    const accounts = await accountsOnKey(d.key);
    const platform = platforms.get(d.key) ?? null;
    const usable =
      kind === "hw" ? await hwUsable(value, platform) : kind === "did" || accounts <= CROWDED_DEVICE_ACCOUNTS;
    devices.push({
      kind,
      value,
      firstSeen: d.firstSeen,
      lastSeen: d.lastSeen,
      accounts,
      // ponytail: "fleet" is a hardware hash too crowded to stand for one
      // machine; hwUsable's own fleet test (dids and IPs) is not exported.
      fleet: kind === "hw" && !usable && accounts > CROWDED_DEVICE_ACCOUNTS,
      usable,
      banned: banned.has(d.key),
      ageMs: kind === "did" ? didAgeMs(value, now) : null,
      platform,
      // Nothing stores the user agent yet; the shape has room for it.
      browser: null,
    });
  }

  // --- networks
  const ipRows = await db
    .select({
      ip: userIps.ip,
      firstSeen: userIps.firstSeen,
      lastSeen: userIps.lastSeen,
      asn: ipIntelligenceCache.asn,
      asnName: ipIntelligenceCache.asnName,
      asnType: ipIntelligenceCache.asnType,
      companyType: ipIntelligenceCache.companyType,
      country: ipIntelligenceCache.country,
      region: ipIntelligenceCache.region,
      city: ipIntelligenceCache.city,
      timezone: ipIntelligenceCache.timezone,
      privacy: ipIntelligenceCache.privacy,
    })
    .from(userIps)
    .leftJoin(ipIntelligenceCache, eq(ipIntelligenceCache.ip, userIps.ip))
    .where(eq(userIps.userId, userId))
    .orderBy(desc(userIps.lastSeen))
    .limit(DOSSIER_ROWS);
  // A /64 row is a key, not an address, and has no cache row of its own: it
  // reads the facts of one of the account's addresses inside it.
  const inside = new Map<string, (typeof ipRows)[number]>();
  for (const r of ipRows)
    if (!r.ip.includes("/") && (r.asn || r.asnType || r.country) && !inside.has(ipNetKey(r.ip)))
      inside.set(ipNetKey(r.ip), r);
  const networks: RawNetwork[] = [];
  for (const r of ipRows) {
    const f = r.ip.includes("/") ? (inside.get(r.ip) ?? r) : r;
    const cls = await networkClass(r.ip);
    networks.push({
      ip: r.ip,
      firstSeen: r.firstSeen,
      lastSeen: r.lastSeen,
      accounts: await accountsOnNet(r.ip),
      asn: f.asn,
      asnName: f.asnName,
      asnType: f.asnType,
      companyType: f.companyType,
      country: f.country,
      region: f.region,
      city: f.city,
      timezone: f.timezone,
      privacy: parsePrivacy(f.privacy),
      school: cls === "school" || isEducation(f),
      shared: cls === "shared",
    });
  }

  // --- links: the same graded links the ban dialog offers
  const alts = await findStrongAltLinks(userId);
  const altIds = alts.map((a) => a.id);
  const people = altIds.length
    ? await db
        .select({
          id: users.id,
          username: users.username,
          bannedUntil: users.chatBannedUntil,
          lastSeenAt: users.lastSeenAt,
          exempt: users.deviceBanExempt,
        })
        .from(users)
        .where(inArray(users.id, altIds))
    : [];
  const byId = new Map(people.map((p) => [p.id, p]));
  const missingAlts = altIds.filter((id) => !byId.has(id));
  if (missingAlts.length) {
    const deletedAlts = await db
      .select({
        id: deletedAccounts.userId,
        username: deletedAccounts.username,
        bannedUntil: deletedAccounts.chatBannedUntil,
        deletedAt: deletedAccounts.deletedAt,
      })
      .from(deletedAccounts)
      .where(inArray(deletedAccounts.userId, missingAlts));
    for (const d of deletedAlts) {
      byId.set(d.id, {
        id: d.id,
        username: `${d.username} (deleted)`,
        bannedUntil: d.bannedUntil,
        lastSeenAt: d.deletedAt,
        exempt: false,
      });
    }
  }
  const links: RawLink[] = alts.flatMap((a) => {
    const p = byId.get(a.id);
    if (!p) return [];
    return [
      {
        userId: a.id,
        username: p.username,
        strength: a.strength,
        kinds: a.kinds,
        why: a.why,
        banned: live(p.bannedUntil, nowIso),
        lastSeen: p.lastSeenAt,
        // Staff exempting either side ("not an alt") clears the link; only
        // the owner still sees it.
        cleared: u.exempt || p.exempt,
      },
    ];
  });

  // --- timeline
  const eventRows = await db
    .select()
    .from(riskEvents)
    .where(and(eq(riskEvents.userId, userId), before ? lt(riskEvents.id, before) : undefined))
    .orderBy(desc(riskEvents.at), desc(riskEvents.id))
    .limit(PAGE_MAX);

  const reason = obj(parseJson(u.watchReason));
  return {
    user: {
      id: u.id,
      username: u.username,
      createdAt: u.createdAt,
      banned: live(u.bannedUntil, nowIso),
      bannedUntil: u.bannedUntil,
      watchedUntil: u.watchedUntil,
      watchReason: u.watchReason
        ? {
            label: typeof reason.label === "string" ? reason.label : "",
            linkedUserIds: strings(reason.linkedUserIds),
            signals: strings(reason.signals),
          }
        : null,
      probation,
      trust: trust.via,
    },
    score: latest ? latest.score : null,
    signals: latest ? strings(parseJson(latest.signals)) : [],
    devices,
    networks,
    links,
    events: eventRows.map(rawEvent),
    email: u.email,
  };
}

type Gate = { me: Actor; tier: RiskTier; perms: number };

// Sends the 401 or 403 itself; null means the handler stops. The tier is
// riskTierOf()'s, worked out here because some routes need the bits as well.
async function riskGate(req: FastifyRequest, reply: FastifyReply, min: RiskTier): Promise<Gate | null> {
  const me = await requireActor(req, reply);
  if (!me) return null;
  const perms = await getEffectivePermissions(me);
  const tier = riskTier({ ...me, permissions: perms });
  if (!atLeast(tier, min)) {
    reply.status(403).send({ error: "Missing permission" });
    return null;
  }
  return { me, tier, perms };
}

const audit = (me: Actor, event: Omit<AuditEvent, "actor" | "at">) =>
  writeAuditEvent({ ...event, actor: { id: me.id, username: me.username }, at: new Date().toISOString() });

// Denying a device is a device ban, which the mod panel's own route already
// gives BAN_MEMBERS; choosing one by its value is risk data, so VIEW_RISK too.
const canDeny = (perms: number) => can(perms, PERMISSIONS.BAN_MEMBERS) && can(perms, PERMISSIONS.VIEW_RISK);

type Stats = {
  signups24h: number;
  blocked24h: number;
  watched: number;
  autobans24h: number;
  /** Log mode: the autobans and blocks that were only written down. */
  wouldAutoban24h: number;
  autobansUndone7d: number;
  textBlocks24h: number;
  wouldTextBlock24h: number;
  coinBlocks24h: number;
  mode: RiskMode;
  ipQuota: ReturnType<typeof intelligenceStats>["ipQuota"];
};
let statsCache: { at: number; value: Stats } | null = null;

async function loadStats(): Promise<Stats> {
  const now = Date.now();
  const byEvent = new Map(
    (
      await db
        .select({ event: riskEvents.event, enforced: riskEvents.enforced, n: count() })
        .from(riskEvents)
        .where(
          and(
            gte(riskEvents.at, iso(now - DAY_MS)),
            inArray(riskEvents.event, ["register", "register_blocked", "autoban", "text_block", "coin_block"]),
          ),
        )
        .groupBy(riskEvents.event, riskEvents.enforced)
    ).map((r) => [`${r.event}:${r.enforced ? 1 : 0}`, Number(r.n)]),
  );
  // A sign-up is counted whichever mode it ran in; a ban or a block that was
  // only logged did not happen, and is counted apart.
  const of = (event: string, enforced?: boolean) =>
    (enforced !== false ? (byEvent.get(`${event}:1`) ?? 0) : 0) +
    (enforced !== true ? (byEvent.get(`${event}:0`) ?? 0) : 0);
  const [undone] = await db
    .select({ n: count() })
    .from(riskEvents)
    .where(and(eq(riskEvents.event, "autoban_undone"), gte(riskEvents.at, iso(now - 7 * DAY_MS))));
  const [watched] = await db
    .select({ n: count() })
    .from(users)
    .where(gt(users.watchedUntil, iso(now)));
  return {
    signups24h: of("register"),
    blocked24h: of("register_blocked"),
    watched: Number(watched?.n ?? 0),
    autobans24h: of("autoban", true),
    wouldAutoban24h: of("autoban", false),
    autobansUndone7d: Number(undone?.n ?? 0),
    textBlocks24h: of("text_block", true),
    wouldTextBlock24h: of("text_block", false),
    coinBlocks24h: of("coin_block", true),
    mode: await getRiskMode(),
    ipQuota: intelligenceStats().ipQuota,
  };
}

/** A did or hw named by its value, or by the `dev-`/`hw-` ref a dossier
 * showed for one of `userId`'s devices: nobody below the owner ever sees the
 * value, so the ref is how they name it. The match is against that account's
 * own keys, so a ref cannot be guessed into some other device. */
async function resolveDeviceValue(
  kind: "did" | "hw",
  value: string,
  userId: string,
): Promise<{ key: string } | { status: 400 | 404; error: string }> {
  const prefix = `${kind}:`;
  if (/^(dev|hw)-[a-z2-7]{8}$/.test(value)) {
    if (!userId) return { status: 400, error: "A ref needs the userId it was read from" };
    const rows = await db
      .select({ key: userDevices.fingerprint })
      .from(userDevices)
      .where(eq(userDevices.userId, userId))
      .limit(DOSSIER_ROWS * 10);
    const hit = rows.find((r) => r.key.startsWith(prefix) && maskKey(r.key) === value);
    return hit ? { key: hit.key } : { status: 404, error: "No device with that ref on this account" };
  }
  const bare = value.startsWith(prefix) ? value.slice(prefix.length) : value;
  if (kind === "did") return isDid(bare) ? { key: `did:${bare}` } : { status: 400, error: "Not a device id" };
  const hw = cleanDeviceKey(bare);
  return hw ? { key: `hw:${hw}` } : { status: 400, error: "Not a hardware hash" };
}

/** Deny `days`: omitted or 0 is permanent, anything else a whole number of
 * days, at least one. Null when it is neither. */
function denyDays(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === "" || raw === 0) return 0;
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
  // "12h" arrives as 0.5, which flooring made 0: a permanent ban.
  if (!Number.isFinite(n) || n < 1) return null;
  return Math.min(Math.ceil(n), MAX_BAN_DAYS);
}

/** How far before its autoban row a ban's own effects are dated: the row is
 * written after banAccount, which watches the linked accounts first. */
const AUTOBAN_LEAD_MS = 60_000;

/** Ends the watches an autoban's ban put on the accounts linked to it: their
 * reason names the account, and the watch began with that ban or after it.
 * A watch that was already running for something else stays. Best effort. */
async function clearLinkedWatches(userId: string, banAt: string, by: string): Promise<void> {
  const from = iso(Date.parse(banAt) - AUTOBAN_LEAD_MS);
  // The LIKE only narrows the watched rows (indexed on watched_until); the
  // parsed reason decides.
  const rows = await db
    .select({ id: users.id, reason: users.watchReason })
    .from(users)
    .where(and(gt(users.watchedUntil, iso(Date.now())), like(users.watchReason, `%${JSON.stringify(userId)}%`)))
    .limit(WATCH_LIST_MAX);
  for (const r of rows) {
    if (!strings(obj(parseJson(r.reason)).linkedUserIds).includes(userId)) continue;
    // When this watch began: the oldest watch since the last unwatch.
    const marks = await db
      .select({ event: riskEvents.event, at: riskEvents.at })
      .from(riskEvents)
      .where(
        and(
          eq(riskEvents.userId, r.id),
          inArray(riskEvents.event, ["watch", "unwatch"]),
          eq(riskEvents.enforced, true),
        ),
      )
      .orderBy(desc(riskEvents.at), desc(riskEvents.id))
      .limit(PAGE_MAX);
    let began: string | null = null;
    for (const m of marks) {
      if (m.event === "unwatch") break;
      began = m.at;
    }
    if (began && began >= from) await clearWatch(r.id, by);
  }
}

export async function riskRoutes(fastify: FastifyInstance) {
  // ponytail: one key per staff/target pair opened; trivial at this size.
  const viewed = new Map<string, number>();

  // Audited once per half hour per staff member and account, not per poll.
  const auditView = async (me: Actor, id: string, username: string | undefined, now = Date.now()) => {
    const key = `${me.id}|${id}`;
    if (now - (viewed.get(key) ?? 0) <= VIEW_AUDIT_MS) return;
    viewed.set(key, now);
    await audit(me, { type: "account.risk_viewed", target: { id, username } });
  };

  fastify.get("/api/mod/risk/user/:id", riskLimit, async (req, reply) => {
    const g = await riskGate(req, reply, "mod");
    if (!g) return;
    const { id } = req.params as { id: string };
    const before = positiveInt((req.query as { before?: string }).before);
    if (before === null) return reply.status(400).send({ error: "before is an event id" });
    const access = await canModerateUser(g.me, id);
    if (!access.allowed) {
      const deletedExists =
        access.status === 404 &&
        (await db.select({ id: deletedAccounts.userId }).from(deletedAccounts).where(eq(deletedAccounts.userId, id)).limit(1)).length > 0;
      if (!deletedExists) return reply.status(access.status).send({ error: access.error });
    }
    const raw = await buildRawDossier(id, before);
    if (!raw) return reply.status(404).send({ error: "User not found" });
    const now = Date.now();
    await auditView(g.me, id, raw.user.username, now);
    return reply.send(shapeDossier(raw, g.tier, now));
  });

  // What the browser check stored for an account: its extensions, the check's
  // own fingerprint and bot signals, and who else is on the same browser
  // profile. Owners only, like raw addresses and device ids: an extension list
  // says more about a person than anything else kept here.
  fastify.get("/api/mod/risk/user/:id/check", riskLimit, async (req, reply) => {
    const g = await riskGate(req, reply, "owner");
    if (!g) return;
    const { id } = req.params as { id: string };
    const access = await canModerateUser(g.me, id);
    if (!access.allowed) {
      const deletedExists =
        access.status === 404 &&
        (await db.select({ id: deletedAccounts.userId }).from(deletedAccounts).where(eq(deletedAccounts.userId, id)).limit(1)).length > 0;
      if (!deletedExists) return reply.status(access.status).send({ error: access.error });
    }
    const stored = checks()?.forUser(id) ?? { checks: [], sameProfile: { users: [], crowded: false } };
    const ids = stored.sameProfile.users;
    const nowIso = new Date().toISOString();
    const resolved = await namesOf(ids);
    const sameUsers = ids.flatMap((uid) => {
      const r = resolved.get(uid);
      return r ? [{ id: uid, username: r.username, banned: !!r.bannedUntil && r.bannedUntil > nowIso }] : [];
    });
    // The dossier asks for this beside its own request, which has usually
    // written the audit row already.
    await auditView(g.me, id, undefined);
    return reply.send({
      on: !!checks(),
      checks: stored.checks,
      sameProfile: {
        crowded: stored.sameProfile.crowded,
        users: sameUsers,
      },
    });
  });

  // Addresses whose gate traffic looks scripted (failed or automated checks,
  // refused visits, challenges never answered), from the check's history in
  // ClickHouse. Owners only, like every raw address. Fails open: with no
  // history, or while it does not answer, an empty list and history: false.
  fastify.get("/api/mod/risk/scrapers", riskLimit, async (req, reply) => {
    const me = await requireActor(req, reply, { owner: true });
    if (!me) return;
    const hours = positiveInt((req.query as { hours?: string }).hours);
    if (hours === null || (hours ?? 0) > SCRAPER_HOURS_MAX)
      return reply.status(400).send({ error: `hours is a whole number up to ${SCRAPER_HOURS_MAX}` });
    let sources: GateSource[] | null = null;
    try {
      sources = (await checks()?.gateSources?.(hours ?? 24, SCRAPER_ROWS)) ?? null;
    } catch (err) {
      checkFailure("scraper list not read", err);
    }
    return reply.send({ history: sources !== null, hours: hours ?? 24, sources: sources ?? [] });
  });

  fastify.get("/api/mod/risk/signups", riskLimit, async (req, reply) => {
    const g = await riskGate(req, reply, "admin");
    if (!g) return;
    const q = req.query as { kind?: string; before?: string; limit?: string };
    const kind = q.kind ?? "registered";
    if (kind !== "registered" && kind !== "blocked")
      return reply.status(400).send({ error: "kind is registered or blocked" });
    const before = positiveInt(q.before);
    if (before === null) return reply.status(400).send({ error: "before is an event id" });
    const limit = pageLimit(q.limit);
    const rows = await db
      .select()
      .from(riskEvents)
      .where(
        and(
          eq(riskEvents.event, kind === "blocked" ? "register_blocked" : "register"),
          before ? lt(riskEvents.id, before) : undefined,
        ),
      )
      .orderBy(desc(riskEvents.at), desc(riskEvents.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    // The banned accounts each sign-up linked to, as the check wrote them.
    const linked = page.map((r) => {
      const links = obj(parseJson(r.detail)).links;
      const ids = Array.isArray(links) ? links.map((l) => obj(l).userId) : [];
      return [...new Set(ids.filter((id): id is string => typeof id === "string"))];
    });
    const names = await namesOf(linked.flat());
    return reply.send({
      rows: page.map((r, i) =>
        shapeEvent(
          {
            ...rawEvent(r),
            userId: r.userId,
            username: r.username,
            linkedBanned: linked[i].flatMap((id) => {
              const n = names.get(id);
              return n ? [{ id, username: n.username }] : [];
            }),
          },
          g.tier,
        ),
      ),
      next: rows.length > limit ? page[page.length - 1].id : null,
    });
  });

  // --- watches

  fastify.get("/api/mod/watch", riskLimit, async (req, reply) => {
    const g = await riskGate(req, reply, "mod");
    if (!g) return;
    const status = (req.query as { status?: string }).status ?? "active";
    if (status !== "active" && status !== "expired")
      return reply.status(400).send({ error: "status is active or expired" });
    const now = Date.now();
    const nowIso = iso(now);
    const rows = await db
      .select({ id: users.id, username: users.username, until: users.watchedUntil, reason: users.watchReason })
      .from(users)
      .where(
        status === "active"
          ? gt(users.watchedUntil, nowIso)
          : and(isNotNull(users.watchedUntil), lte(users.watchedUntil, nowIso)),
      )
      .orderBy(desc(users.watchedUntil))
      .limit(WATCH_LIST_MAX);
    if (!rows.length) return reply.send({ rows: [] });
    const ids = rows.map((r) => r.id);

    // When this watch began: the oldest watch since the last unwatch, so a
    // renewal does not restart the count.
    const marks = await db
      .select({ userId: riskEvents.userId, event: riskEvents.event, at: riskEvents.at })
      .from(riskEvents)
      .where(
        and(
          inArray(riskEvents.userId, ids),
          inArray(riskEvents.event, ["watch", "unwatch", "text_block", "autoban"]),
          eq(riskEvents.enforced, true),
        ),
      )
      .orderBy(desc(riskEvents.at))
      .limit(5_000);
    const since = new Map<string, string>();
    const closed = new Set<string>();
    for (const m of marks) {
      if (!m.userId || closed.has(m.userId)) continue;
      if (m.event === "unwatch") closed.add(m.userId);
      else if (m.event === "watch") since.set(m.userId, m.at);
    }

    const reasons = new Map(rows.map((r) => [r.id, obj(parseJson(r.reason))]));
    const linkedIds = new Map(rows.map((r) => [r.id, strings(reasons.get(r.id)!.linkedUserIds)]));
    const names = atLeast(g.tier, "admin") ? await namesOf([...linkedIds.values()].flat()) : null;

    const out = [];
    for (const r of rows) {
      const until = r.until!;
      const from = since.get(r.id) ?? iso(Date.parse(until) - WATCH_DAYS * DAY_MS);
      const to = until < nowIso ? until : nowIso;
      const inWindow = (at: string) => at >= from && at <= to;
      // No ORDER BY: sorting would read every message the account ever sent.
      // An account that sent more than CHECKED_CAP while watched reads CHECKED_CAP.
      const [checked] = await db.all<{ n: number }>(sql`
        SELECT count(*) AS n FROM (
          SELECT 1 FROM messages
          WHERE from_user_id = ${r.id} AND sent_at >= ${from} AND sent_at <= ${to}
          LIMIT ${CHECKED_CAP}
        )`);
      const reason = reasons.get(r.id)!;
      out.push({
        userId: r.id,
        username: r.username,
        watchedUntil: until,
        since: since.get(r.id) ?? null,
        reason: {
          label: typeof reason.label === "string" ? reason.label : "",
          signals: signalCodes(strings(reason.signals), g.tier),
        },
        linked: names
          ? linkedIds.get(r.id)!.flatMap((id) => {
              const n = names.get(id);
              return n ? [{ id, username: n.username, banned: live(n.bannedUntil, nowIso) }] : [];
            })
          : undefined,
        checked: Number(checked?.n ?? 0),
        blocked: marks.filter(
          (m) => m.userId === r.id && (m.event === "text_block" || m.event === "autoban") && inWindow(m.at),
        ).length,
      });
    }
    return reply.send({ rows: out });
  });

  fastify.post("/api/mod/watch", riskLimit, async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.BAN_MEMBERS });
    if (!me) return;
    const body = (req.body ?? {}) as { userId?: unknown; days?: unknown };
    const userId = String(body.userId ?? "").trim();
    if (!userId) return reply.status(400).send({ error: "Missing userId" });
    const days = body.days === undefined || body.days === null ? WATCH_DAYS : Number(body.days);
    if (!Number.isInteger(days) || days < 1 || days > MAX_WATCH_DAYS)
      return reply.status(400).send({ error: `days is a whole number from 1 to ${MAX_WATCH_DAYS}` });
    const access = await canModerateUser(me, userId);
    if (!access.allowed) return reply.status(access.status).send({ error: access.error });
    // Staff's own call, so it holds even on an account exempt from links.
    await watchAccount(userId, { label: "Watched by staff", linkedUserIds: [], signals: [] }, days, {
      definitive: true,
    });
    const [row] = await db
      .select({ until: users.watchedUntil })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!isWatched(row?.until)) return reply.status(500).send({ error: "Couldn't start the watch" });
    await audit(me, { type: "watch.added", target: await auditTarget(userId), duration: `${days} days` });
    return reply.send({ success: true, watchedUntil: row!.until });
  });

  fastify.post("/api/mod/watch/:userId/clear", riskLimit, async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.BAN_MEMBERS });
    if (!me) return;
    const { userId } = req.params as { userId: string };
    const raw = (req.body as { exempt?: unknown } | null)?.exempt;
    if (raw !== undefined && typeof raw !== "boolean")
      return reply.status(400).send({ error: "exempt is true or false" });
    const exempt = raw === true;
    const access = await canModerateUser(me, userId);
    if (!access.allowed) return reply.status(access.status).send({ error: access.error });
    await clearWatch(userId, me.username, exempt);
    if (exempt) {
      // "Never watch or device-ban this account again": watchAccount and
      // banDevicesOf both read this flag.
      await db.update(users).set({ deviceBanExempt: true }).where(eq(users.id, userId));
      invalidateUser(userId);
    }
    const target = await auditTarget(userId);
    await audit(me, { type: "watch.cleared", target });
    if (exempt) await audit(me, { type: "risk.link_cleared", target });
    return reply.send({ success: true, exempt });
  });

  fastify.get("/api/mod/watch/autobans", riskLimit, async (req, reply) => {
    const g = await riskGate(req, reply, "mod");
    if (!g) return;
    const q = req.query as { before?: string; limit?: string };
    const before = positiveInt(q.before);
    if (before === null) return reply.status(400).send({ error: "before is an event id" });
    const limit = pageLimit(q.limit);
    const rows = await db
      .select()
      .from(riskEvents)
      .where(and(eq(riskEvents.event, "autoban"), before ? lt(riskEvents.id, before) : undefined))
      .orderBy(desc(riskEvents.at), desc(riskEvents.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const ids = [...new Set(page.flatMap((r) => (r.userId ? [r.userId] : [])))];
    // Undos, and the watches that led to each ban (for the accounts it was
    // linked to): both survive the watch being cleared, unlike users.watch_reason.
    const history = ids.length
      ? await db
          .select({ userId: riskEvents.userId, event: riskEvents.event, at: riskEvents.at, detail: riskEvents.detail })
          .from(riskEvents)
          .where(and(inArray(riskEvents.userId, ids), inArray(riskEvents.event, ["autoban_undone", "watch"])))
          .orderBy(desc(riskEvents.at))
          .limit(2_000)
      : [];
    const undone = new Set(
      history.flatMap((h) => (h.event === "autoban_undone" ? [Number(obj(parseJson(h.detail)).eventId)] : [])),
    );
    const linkedOf = (r: RiskRow) => {
      const w = history.find((h) => h.event === "watch" && h.userId === r.userId && h.at <= r.at);
      // One entry per link kind was stored before watchAccount deduplicated,
      // so an account linked three ways read as three accounts.
      return [...new Set(strings(obj(parseJson(w?.detail ?? null)).linkedUserIds))];
    };
    const linked = page.map(linkedOf);
    const names = await namesOf(linked.flat());
    const owner = g.tier === "owner";
    return reply.send({
      rows: page.map((r, i) => {
        const d = obj(parseJson(r.detail));
        return {
          eventId: r.id,
          at: r.at,
          userId: r.userId,
          username: r.username,
          // Log mode records what would have been banned; Undo refuses those.
          enforced: r.enforced,
          kind: typeof d.kind === "string" ? d.kind : null,
          reason: typeof d.reason === "string" ? d.reason : null,
          root: typeof d.root === "string" ? d.root : undefined,
          excerpt: atLeast(g.tier, "manager") && typeof d.excerpt === "string" ? d.excerpt : null,
          bans: strings(d.bans).map((key) => (owner ? key : maskKey(key))),
          status: undone.has(r.id) ? "undone" : "active",
          links: linked[i].flatMap((id) => {
            const n = names.get(id);
            return n ? [{ id, username: n.username }] : [];
          }),
        };
      }),
      next: rows.length > limit ? page[page.length - 1].id : null,
    });
  });

  // Coin moves coinGuard refused: who tried, to whom, and why.
  fastify.get("/api/mod/risk/coin-blocks", riskLimit, async (req, reply) => {
    const g = await riskGate(req, reply, "admin");
    if (!g) return;
    const q = req.query as { before?: string; limit?: string };
    const before = positiveInt(q.before);
    if (before === null) return reply.status(400).send({ error: "before is an event id" });
    const limit = pageLimit(q.limit);
    const rows = await db
      .select()
      .from(riskEvents)
      .where(and(eq(riskEvents.event, "coin_block"), before ? lt(riskEvents.id, before) : undefined))
      .orderBy(desc(riskEvents.at), desc(riskEvents.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const details = page.map((r) => obj(parseJson(r.detail)));
    const names = await namesOf(details.flatMap((d) => strings(d.toIds)));
    return reply.send({
      rows: page.map((r, i) => {
        const d = details[i];
        return {
          eventId: r.id,
          at: r.at,
          userId: r.userId,
          username: r.username,
          enforced: r.enforced,
          code: typeof d.code === "string" ? d.code : null,
          move: typeof d.move === "string" ? d.move : null,
          amount: typeof d.amount === "number" ? d.amount : 0,
          to: strings(d.toIds).flatMap((id) => {
            const n = names.get(id);
            return n ? [{ id, username: n.username }] : [];
          }),
        };
      }),
      next: rows.length > limit ? page[page.length - 1].id : null,
    });
  });

  // Who the chess review thinks is playing like an engine, and why. Only ever a list to read
  // for now: nothing happens to anyone on it (docs/chess-fair-play-plan-2026-11-02.md).
  fastify.get("/api/mod/risk/chess", riskLimit, async (req, reply) => {
    const g = await riskGate(req, reply, "admin");
    if (!g) return;
    const q = req.query as { before?: string; limit?: string };
    const before = positiveInt(q.before);
    if (before === null) return reply.status(400).send({ error: "before is an event id" });
    const limit = pageLimit(q.limit);
    // Each flag carries the whole compounded score, so an account's older flags are only
    // earlier snapshots of its latest one: listing them all showed one person as several.
    const latest = sql`NOT EXISTS (SELECT 1 FROM risk_events later WHERE later.event = 'chess_flag' AND later.user_id = ${riskEvents.userId} AND later.id > ${riskEvents.id})`;
    const rows = await db
      .select()
      .from(riskEvents)
      .where(and(eq(riskEvents.event, "chess_flag"), latest, before ? lt(riskEvents.id, before) : undefined))
      .orderBy(desc(riskEvents.at), desc(riskEvents.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const details = page.map((r) => obj(parseJson(r.detail)));
    const names = await namesOf(details.flatMap((d) => strings(d.linkedUserIds)));
    const num = (v: unknown) => (typeof v === "number" ? v : 0);
    return reply.send({
      rows: page.map((r, i) => {
        const d = details[i];
        return {
          eventId: r.id,
          at: r.at,
          userId: r.userId,
          username: r.username,
          enforced: r.enforced,
          score: num(d.score),
          games: num(d.games),
          counted: num(d.counted),
          near: num(d.near),
          slips: num(d.slips),
          t1: num(d.t1),
          t3: num(d.t3),
          acpl: num(d.acpl),
          hardSeen: num(d.hardSeen),
          hardHit: num(d.hardHit),
          blunders: num(d.blunders),
          linked: strings(d.linkedUserIds).flatMap((id) => {
            const n = names.get(id);
            return n ? [{ id, username: n.username }] : [];
          }),
        };
      }),
      next: rows.length > limit ? page[page.length - 1].id : null,
    });
  });

  // The games behind a flag, for someone to read for themselves before deciding anything.
  fastify.get("/api/mod/risk/chess/:userId", riskLimit, async (req, reply) => {
    const g = await riskGate(req, reply, "admin");
    if (!g) return;
    const { userId } = req.params as { userId: string };
    const access = await canModerateUser(g.me, userId);
    if (!access.allowed) return reply.status(access.status).send({ error: access.error });
    const rows = await db
      .select({
        matchId: chessReviews.matchId,
        at: chessReviews.at,
        status: chessReviews.status,
        white: chessReviews.white,
        place: chessReviews.place,
        rating: chessReviews.rating,
        oppRating: chessReviews.oppRating,
        counted: chessReviews.counted,
        near: chessReviews.near,
        slips: chessReviews.slips,
        t1: chessReviews.t1,
        t3: chessReviews.t3,
        acpl: chessReviews.acpl,
        hardSeen: chessReviews.hardSeen,
        hardHit: chessReviews.hardHit,
        blunders: chessReviews.blunders,
        moves: chessReviews.moves,
        spent: chessReviews.spent,
      })
      .from(chessReviews)
      .where(eq(chessReviews.userId, userId))
      .orderBy(desc(chessReviews.at))
      .limit(PAGE_MAX);
    return reply.send({
      games: rows.map((r) => ({ ...r, moves: JSON.parse(r.moves) as string[], spent: r.spent ? (JSON.parse(r.spent) as number[]) : null })),
    });
  });

  // Not one SQL transaction: bun:sqlite only keeps a synchronous callback in
  // one, and the unban path, liftDeviceBansFor and clearWatch are async. Each
  // step is idempotent and the autoban_undone row (what marks it undone) is
  // written last, so an undo that fails part way is finished by running it
  // again.
  fastify.post("/api/mod/watch/autobans/:eventId/undo", riskLimit, async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.BAN_MEMBERS });
    if (!me) return;
    const eventId = positiveInt((req.params as { eventId: string }).eventId);
    if (!eventId) return reply.status(400).send({ error: "Not an event id" });
    const [ev] = await db.select().from(riskEvents).where(eq(riskEvents.id, eventId)).limit(1);
    if (!ev || ev.event !== "autoban" || !ev.userId)
      return reply.status(404).send({ error: "Automatic ban not found" });
    if (!ev.enforced) return reply.status(409).send({ error: "That ban was only logged; there is nothing to undo" });
    const userId = ev.userId;
    const access = await canModerateUser(me, userId);
    if (!access.allowed) return reply.status(access.status).send({ error: access.error });
    const undos = await db
      .select({ detail: riskEvents.detail })
      .from(riskEvents)
      .where(and(eq(riskEvents.userId, userId), eq(riskEvents.event, "autoban_undone")))
      .limit(PAGE_MAX);
    if (undos.some((u) => Number(obj(parseJson(u.detail)).eventId) === eventId))
      return reply.status(409).send({ error: "Already undone" });
    // Undo lifts the ban in force, so it must still be CherriBot's: a ban a
    // person placed since is theirs to lift.
    const [current] = await db
      .select({ until: users.chatBannedUntil, reason: users.banReason })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (live(current?.until ?? null, iso(Date.now())) && !isAutobanReason(current?.reason))
      return reply.status(409).send({ error: "A person has banned this account since" });

    const wasBanned = await liftAccountBan(userId);
    await db.update(users).set({ deviceBanExempt: true }).where(eq(users.id, userId));
    invalidateUser(userId);
    await clearWatch(userId, me.username, true);
    try {
      await clearLinkedWatches(userId, ev.at, me.username);
    } catch (err) {
      req.log.warn({ err: String(err) }, "linked watches not cleared");
    }
    const target = await auditTarget(userId);
    await recordRiskEvent({
      event: "autoban_undone",
      action: "allow",
      userId,
      username: target.username ?? ev.username,
      detail: { by: me.username, eventId },
    });
    await audit(me, { type: "watch.autoban_undone", target });
    // The autoban was announced, so its undoing is too.
    if (wasBanned && target.username) await postModNotice("unbanned", target.username);
    return reply.send({ success: true });
  });

  // --- lists: device bans and the network allowlist

  fastify.get("/api/mod/risk/lists", riskLimit, async (req, reply) => {
    const g = await riskGate(req, reply, "admin");
    if (!g) return;
    const owner = g.tier === "owner";
    const bans = await db
      .select()
      .from(hardwareBans)
      .where(hwBanLive())
      .orderBy(sql`rowid desc`)
      .limit(LIST_MAX);
    const sources = await namesOf(bans.flatMap((b) => (b.sourceUserId ? [b.sourceUserId] : [])));
    const allow = await db.select().from(ipAllowlist).orderBy(sql`rowid desc`).limit(LIST_MAX);
    return reply.send({
      deviceBans: bans.map((b) => {
        const { kind, value } = deviceKey(b.fingerprint);
        return {
          id: b.id,
          key: owner ? value : maskRef(value, kind),
          kind,
          reason: b.reason,
          bannedBy: b.bannedBy,
          createdAt: b.createdAt,
          expiresAt: b.expiresAt,
          sourceUserId: b.sourceUserId,
          sourceUsername: b.sourceUserId ? (sources.get(b.sourceUserId)?.username ?? null) : null,
        };
      }),
      allow: allow.map((a) => ({
        id: a.id,
        value: shapeAllowValue(a.ip, g.tier),
        kind: allowKind(a.ip),
        note: owner || !a.note ? a.note : redactIps(a.note),
        addedBy: a.addedBy,
        createdAt: a.createdAt,
      })),
    });
  });

  fastify.post("/api/mod/risk/lists", riskLimit, async (req, reply) => {
    const g = await riskGate(req, reply, "mod");
    if (!g) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const list = body.list;
    const kind = body.kind;
    const value = String(body.value ?? "").trim();
    const note = String(body.note ?? "").trim();
    if (list !== "allow" && list !== "deny") return reply.status(400).send({ error: "list is allow or deny" });
    const allowKinds = ["ip", "cidr", "asn"] as const;
    const denyKinds = ["did", "hw"] as const;
    if (
      list === "allow"
        ? !allowKinds.includes(kind as (typeof allowKinds)[number])
        : !denyKinds.includes(kind as (typeof denyKinds)[number])
    )
      return reply.status(400).send({ error: list === "allow" ? "kind is ip, cidr or asn" : "kind is did or hw" });
    if (!value || value.length > MAX_LIST_VALUE_LENGTH) return reply.status(400).send({ error: "Missing value" });
    if (note.length > MAX_NOTE_LENGTH)
      return reply.status(400).send({ error: `Note is longer than ${MAX_NOTE_LENGTH} characters` });

    if (list === "allow") {
      const allowAs = kind as (typeof allowKinds)[number];
      const denied = allowGate(allowAs, g.tier);
      if (denied) return reply.status(403).send({ error: denied });
      const clean = validAllowValue(allowAs, value);
      if (!clean) return reply.status(400).send({ error: `Not a valid ${allowAs}` });
      await db
        .insert(ipAllowlist)
        .values({ id: randomUUID(), ip: clean, note: note || null, addedBy: g.me.username, createdAt: iso(Date.now()) })
        .onConflictDoUpdate({ target: ipAllowlist.ip, set: { note: note || null, addedBy: g.me.username } });
      // Drops the cached rules and any cached block verdict, so it applies to
      // the next attempt rather than in a day.
      await invalidateIpCache(clean);
      await audit(g.me, { type: "network.list_added", note: `allow ${allowAs}` });
      return reply.send({ success: true });
    }

    if (!canDeny(g.perms)) return reply.status(403).send({ error: "Missing permission" });
    const days = denyDays(body.days);
    if (days === null) return reply.status(400).send({ error: "days is a number of days, at least 1, or 0 for permanent" });
    const denyAs = kind as (typeof denyKinds)[number];
    const resolved = await resolveDeviceValue(denyAs, value, String(body.userId ?? "").trim());
    if ("error" in resolved) return reply.status(resolved.status).send({ error: resolved.error });
    const key = resolved.key;
    // Identical school laptops share a hardware hash: a ban on one bans the
    // classroom.
    if (denyAs === "hw" && !(await hwUsable(key.slice(3))))
      return reply.status(409).send({
        error: "That hardware hash is shared by many machines. Ban the account or its browser instead.",
      });
    // As with a manual device ban: never a device a staff member above you uses.
    const holders = await db
      .select({ id: userDevices.userId })
      .from(userDevices)
      .where(eq(userDevices.fingerprint, key))
      .limit(CROWDED_DEVICE_ACCOUNTS + 1);
    if (holders.length > CROWDED_DEVICE_ACCOUNTS)
      return reply.status(409).send({ error: "Too many accounts use that device to ban it" });
    for (const h of holders) {
      const access = await canModerateUser(g.me, h.id);
      if (!access.allowed && access.status !== 404) return reply.status(access.status).send({ error: access.error });
    }
    await upsertHardwareBan({
      fingerprint: key,
      reason: note || null,
      bannedBy: g.me.username,
      expiresAt: hwBanExpiry(days),
    });
    await audit(g.me, {
      type: "network.list_added",
      note: `deny ${denyAs}`,
      duration: days > 0 ? `${days} days` : "permanent",
    });
    return reply.send({ success: true });
  });

  fastify.delete("/api/mod/risk/lists/:list/:id", riskLimit, async (req, reply) => {
    const g = await riskGate(req, reply, "mod");
    if (!g) return;
    const { list, id } = req.params as { list: string; id: string };
    if (list === "allow") {
      const [row] = await db.select().from(ipAllowlist).where(eq(ipAllowlist.id, id)).limit(1);
      if (!row) return reply.status(404).send({ error: "Entry not found" });
      const kind = allowKind(row.ip);
      const denied = allowGate(kind, g.tier);
      if (denied) return reply.status(403).send({ error: denied });
      await db.delete(ipAllowlist).where(eq(ipAllowlist.id, id));
      await invalidateIpCache(row.ip);
      await audit(g.me, { type: "network.list_removed", note: `allow ${kind}` });
      return reply.send({ success: true });
    }
    if (list !== "deny") return reply.status(400).send({ error: "list is allow or deny" });
    if (!canDeny(g.perms)) return reply.status(403).send({ error: "Missing permission" });
    const [row] = await db.select().from(hardwareBans).where(eq(hardwareBans.id, id)).limit(1);
    if (!row) return reply.status(404).send({ error: "Entry not found" });
    const access = await deviceHoldersAccess(g.me, row.fingerprint);
    if (!access.allowed) return reply.status(access.status).send({ error: access.error });
    await db.delete(hardwareBans).where(eq(hardwareBans.id, id));
    await audit(g.me, { type: "network.list_removed", note: `deny ${deviceKey(row.fingerprint).kind}` });
    return reply.send({ success: true });
  });

  // --- mode, stats, backfill

  fastify.get("/api/mod/risk/mode", riskLimit, async (req, reply) => {
    const g = await riskGate(req, reply, "mod");
    if (!g) return;
    return reply.send({ mode: await getRiskMode() });
  });

  fastify.post("/api/mod/risk/mode", riskLimit, async (req, reply) => {
    const me = await requireActor(req, reply, { owner: true });
    if (!me) return;
    const mode = (req.body as { mode?: unknown } | null)?.mode;
    if (!RISK_MODES.includes(mode as RiskMode)) return reply.status(400).send({ error: "mode is log or enforce" });
    const previous = await getRiskMode();
    const next = await setRiskMode(mode as RiskMode, me.id);
    statsCache = null;
    if (next !== previous) await audit(me, { type: "risk.mode_changed", changes: `${previous} → ${next}` });
    return reply.send({ mode: next });
  });

  fastify.get("/api/mod/risk/stats", riskLimit, async (req, reply) => {
    const g = await riskGate(req, reply, "admin");
    if (!g) return;
    if (!statsCache || Date.now() - statsCache.at > STATS_TTL_MS)
      statsCache = { at: Date.now(), value: await loadStats() };
    return reply.send(statsCache.value);
  });

  fastify.post("/api/mod/risk/ip-backfill", riskLimit, async (req, reply) => {
    const me = await requireActor(req, reply, { owner: true });
    if (!me) return;
    const body = (req.body ?? {}) as { days?: unknown; max?: unknown; unchecked?: unknown };
    const days = positiveInt(body.days);
    const max = positiveInt(body.max);
    if (days === null || max === null) return reply.status(400).send({ error: "days and max are whole numbers" });
    try {
      return reply.send(await ipBackfill({ days, max, unchecked: body.unchecked === true }));
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      if (message.includes("already running")) return reply.status(409).send({ error: "A backfill is already running" });
      if (message.includes("PROXYCHECK_KEY")) return reply.status(503).send({ error: "IP lookups are not configured" });
      req.log.warn({ err: String(err) }, "ip backfill failed");
      return reply.status(502).send({ error: "The backfill failed" });
    }
  });
}
