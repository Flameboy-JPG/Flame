import { randomUUID } from "crypto";
import { and, eq, gt, gte, inArray, isNull, lte, ne, or, sql } from "drizzle-orm";
import { db } from "../data/db";
import { deletedAccounts, hardwareBans, userDevices, users } from "../data/schema";
import { isDid } from "./auth";
import {
  CROWDED_DEVICE_ACCOUNTS,
  cleanDeviceKey,
  deviceBanWarranted,
  hwUsable,
  isLegacyFp,
} from "./userDevices";

type HwBanRow = typeof hardwareBans.$inferSelect;

/** Null `expiresAt` is permanent. */
export function hwBanExpired(row: { expiresAt: string | null }, now = Date.now()): boolean {
  return !!row.expiresAt && new Date(row.expiresAt).getTime() <= now;
}

/** `days` 0 (or less) is permanent, same convention as account bans. */
export function hwBanExpiry(days: number, now = Date.now()): string | null {
  return days > 0 ? new Date(now + days * 86_400_000).toISOString() : null;
}

/** SQL for "not expired", for list queries. */
export function hwBanLive(nowIso = new Date().toISOString()) {
  return or(isNull(hardwareBans.expiresAt), gt(hardwareBans.expiresAt, nowIso));
}

/**
 * The ban on this device, or null when there is none or it has run out.
 * An expired row is deleted on the way past, so every reader gets the same
 * answer and the table does not need a sweeper.
 */
export async function activeHardwareBan(fingerprint: string): Promise<HwBanRow | null> {
  const [row] = await db
    .select()
    .from(hardwareBans)
    .where(eq(hardwareBans.fingerprint, fingerprint))
    .limit(1);
  if (!row) return null;
  if (!hwBanExpired(row)) return row;
  await db.delete(hardwareBans).where(eq(hardwareBans.id, row.id));
  return null;
}

/** activeHardwareBan over several keys in one query (a did:, an hw: and a
 * legacy key, say): the live ban on the first of them that has one. */
export async function activeHardwareBanAny(keys: (string | null | undefined)[]): Promise<HwBanRow | null> {
  const list = [...new Set(keys.filter((k): k is string => !!k))];
  if (!list.length) return null;
  const rows = await db.select().from(hardwareBans).where(inArray(hardwareBans.fingerprint, list));
  const now = Date.now();
  const expired = rows.filter((r) => hwBanExpired(r, now));
  if (expired.length)
    await db.delete(hardwareBans).where(inArray(hardwareBans.id, expired.map((r) => r.id)));
  const live = rows.filter((r) => !hwBanExpired(r, now));
  live.sort((a, b) => list.indexOf(a.fingerprint) - list.indexOf(b.fingerprint));
  return live[0] ?? null;
}

/** Whether this ban keeps people out. A browser's or a salted fingerprint's
 * always does. A hardware hash (hw:, or the bare visitor id a client without
 * storage sends) is shared by a fleet of identical machines, so only a ban
 * staff placed on one blocks; one an account's ban placed is a sign-up
 * signal and no more (assessSignup). */
export function hwBanBlocks(row: { fingerprint: string; sourceUserId: string | null }): boolean {
  return row.fingerprint.startsWith("did:") || isLegacyFp(row.fingerprint) || !row.sourceUserId;
}

/** The later of two expiries, where null (permanent) beats any date. */
export function laterExpiry(a: string | null, b: string | null): string | null {
  if (a === null || b === null) return null;
  return a >= b ? a : b;
}

/**
 * Bans a device. With `extendOnly` an existing ban's length is never
 * shortened: the automatic device ban that follows a short account ban must
 * not cut a permanent hand-placed one down to a few days.
 *
 * `sourceUserId` is the account whose ban this one follows from; leaving it
 * out marks the ban as placed by hand, which liftDeviceBansFor never lifts.
 */
export async function upsertHardwareBan(opts: {
  fingerprint: string;
  reason: string | null;
  bannedBy: string;
  expiresAt: string | null;
  noAppeal?: boolean;
  extendOnly?: boolean;
  sourceUserId?: string | null;
}): Promise<void> {
  const existing = opts.extendOnly ? await activeHardwareBan(opts.fingerprint) : null;
  const expiresAt = existing ? laterExpiry(existing.expiresAt, opts.expiresAt) : opts.expiresAt;
  const noAppeal = opts.noAppeal ?? false;
  // A ban a moderator placed stays theirs when an automatic one lands on the
  // same key, or lifting the account ban behind that one would lift theirs.
  const sourceUserId = existing && !existing.sourceUserId ? null : (opts.sourceUserId ?? null);
  await db
    .insert(hardwareBans)
    .values({
      id: randomUUID(),
      fingerprint: opts.fingerprint,
      reason: opts.reason,
      bannedBy: opts.bannedBy,
      noAppeal,
      createdAt: new Date().toISOString(),
      expiresAt,
      sourceUserId,
    })
    .onConflictDoUpdate({
      target: hardwareBans.fingerprint,
      set: { reason: opts.reason, bannedBy: opts.bannedBy, noAppeal, expiresAt, sourceUserId },
    });
}

/**
 * The ban to place on a device's new fingerprint for one it already carried,
 * or null. Fingerprints used to be the library's bare visitor id, which a
 * fleet of identical laptops shares, and are now salted per install, so a
 * ban placed on the old id would stop matching the device that earned it.
 * It is carried over only when the old id was not crowded: a ban on an id
 * shared by a classroom hit strangers, and carrying it would ban each of
 * their devices one by one.
 */
export function carriedBan(
  ban: HwBanRow | null,
  accountsOnLegacy: number,
): Omit<Parameters<typeof upsertHardwareBan>[0], "fingerprint"> | null {
  if (!ban || accountsOnLegacy > CROWDED_DEVICE_ACCOUNTS) return null;
  return {
    // A ban some account's ban placed may still carry staff's words about
    // that account, and the device it lands on can be someone else's.
    reason: ban.sourceUserId ? DERIVED_BAN_REASON : ban.reason,
    bannedBy: ban.bannedBy,
    expiresAt: ban.expiresAt,
    noAppeal: ban.noAppeal,
    extendOnly: true,
    sourceUserId: ban.sourceUserId,
  };
}

async function carry(from: string, to: string): Promise<boolean> {
  const ban = await activeHardwareBan(from);
  if (!ban) return false;
  // A bare key that is not a salted fingerprint is a hardware hash, which a
  // classroom shares well under the legacy crowd limit. Only staff's own ban
  // on one is carried: an automatic one is a guess about whose machine it
  // is, and carried onto a salted fingerprint or a browser it would become a
  // ban that blocks.
  if (!isLegacyFp(from) && (ban.sourceUserId || !(await hwUsable(from)))) return false;
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)` })
    .from(userDevices)
    .where(eq(userDevices.fingerprint, from));
  const carried = carriedBan(ban, Number(n));
  if (carried) await upsertHardwareBan({ fingerprint: to, ...carried });
  return !!carried;
}

/** carriedBan over the tables, for a sign-in that sent both ids. With a
 * device id, the same rule also carries a ban on the legacy fingerprint (or
 * `olderFp`, the one the browser held before this page load) onto the
 * device id, so a ban from before device ids existed keeps the browser that
 * earned it. */
export async function carryLegacyBan(
  legacy: string | null | undefined,
  fingerprint: string | null | undefined,
  did?: string | null,
  olderFp?: string | null,
): Promise<void> {
  if (legacy && fingerprint && legacy !== fingerprint) await carry(legacy, fingerprint);
  if (!isDid(did)) return;
  for (const key of new Set([fingerprint, olderFp]))
    if (key && (await carry(key, `did:${did}`))) return;
}

// What banDevicesOf weighs. A device id is one browser profile, so it follows
// the account's ban; those used in the last DERIVED_DID_DAYS are the ones the
// person may still be on. A hardware hash that passes hwUsable can still be
// two siblings' shared laptop, so its ban never outlasts MAX_HW_BAN_DAYS.
export const DERIVED_DID_DAYS = 30;
export const MAX_HW_BAN_DAYS = 30;

/** The reason on every ban that follows from an account's. Whoever is on the
 * device next reads it, and the account's own reason is staff's words about
 * someone else. */
export const DERIVED_BAN_REASON = "This browser is linked to an account that was banned.";

/** Of these device keys, the ones another account used in the last
 * DERIVED_DID_DAYS that is neither banned nor exempt: a family's or a
 * library's browser. Banning one would lock that person out; watching them
 * is what the link rules are for. An exempt account passes device bans
 * anyway (chatBlockFor). */
export async function keysOthersUse(keys: string[], userId: string, now = Date.now()): Promise<Set<string>> {
  if (!keys.length) return new Set();
  const nowIso = new Date(now).toISOString();
  const rows = await db
    .select({ key: userDevices.fingerprint })
    .from(userDevices)
    .innerJoin(users, eq(users.id, userDevices.userId))
    .where(
      and(
        inArray(userDevices.fingerprint, keys),
        ne(userDevices.userId, userId),
        gte(userDevices.lastSeen, new Date(now - DERIVED_DID_DAYS * 86_400_000).toISOString()),
        eq(users.deviceBanExempt, false),
        or(isNull(users.chatBannedUntil), lte(users.chatBannedUntil, nowIso)),
      ),
    );
  return new Set(rows.map((r) => r.key));
}

/** Every account that used this legacy fingerprint: the set
 * deviceBanWarranted weighs. */
export async function accountsOnDevice(fingerprint: string): Promise<{ chatBannedUntil: string | null }[]> {
  const onDevice = db
    .select({ id: userDevices.userId })
    .from(userDevices)
    .where(eq(userDevices.fingerprint, fingerprint));
  const [live, deleted] = await Promise.all([
    db
      .select({ chatBannedUntil: users.chatBannedUntil })
      .from(users)
      .where(or(eq(users.lastFingerprint, fingerprint), inArray(users.id, onDevice))),
    db
      .select({ chatBannedUntil: deletedAccounts.chatBannedUntil })
      .from(deletedAccounts)
      .where(inArray(deletedAccounts.userId, onDevice)),
  ]);
  return [...live, ...deleted];
}

/**
 * The device bans that follow an account ban (`days` 0 is permanent): its
 * device ids from the last DERIVED_DID_DAYS that no other live account used
 * then (keysOthersUse), its hardware hashes that pass hwUsable (at most
 * MAX_HW_BAN_DAYS; sign-up only weighs these, see assessSignup), and its last
 * legacy fingerprint when deviceBanWarranted says that device is the
 * offender's and no other live account used it then either. Never IPs. Each
 * carries DERIVED_BAN_REASON.
 *
 * Each ban records this account as its source, so lifting the account ban
 * lifts exactly these. A live ban a moderator placed is left as it is, and so
 * is one another account's ban already holds for at least as long. An account
 * staff exempted from device bans passes none on. Returns the keys written.
 */
export async function banDevicesOf(
  userId: string,
  opts: { days: number; noAppeal: boolean; bannedBy: string },
): Promise<string[]> {
  const [user] = await db
    .select({ exempt: users.deviceBanExempt, lastFingerprint: users.lastFingerprint })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!user || user.exempt) return [];
  const now = Date.now();
  const didSince = new Date(now - DERIVED_DID_DAYS * 86_400_000).toISOString();
  const rows = await db
    .select({ key: userDevices.fingerprint, lastSeen: userDevices.lastSeen })
    .from(userDevices)
    .where(eq(userDevices.userId, userId))
    .limit(500);

  const plan = new Map<string, string | null>();
  const dids = rows.filter((r) => r.key.startsWith("did:") && r.lastSeen >= didSince).map((r) => r.key);
  const shared = await keysOthersUse(dids, userId, now);
  for (const key of dids) if (!shared.has(key)) plan.set(key, hwBanExpiry(opts.days, now));
  const hwDays = opts.days > 0 ? Math.min(opts.days, MAX_HW_BAN_DAYS) : MAX_HW_BAN_DAYS;
  for (const r of rows)
    if (r.key.startsWith("hw:") && (await hwUsable(r.key.slice(3)))) plan.set(r.key, hwBanExpiry(hwDays, now));
  // The legacy fingerprint follows the did rule too: banned brothers can be
  // most of a family PC's accounts while their sister still uses it.
  const legacy = cleanDeviceKey(user.lastFingerprint);
  if (
    isLegacyFp(legacy) &&
    deviceBanWarranted(await accountsOnDevice(legacy), new Date(now).toISOString()) &&
    !(await keysOthersUse([legacy], userId, now)).size
  )
    plan.set(legacy, hwBanExpiry(opts.days, now));
  if (!plan.size) return [];

  const existing = new Map(
    (await db.select().from(hardwareBans).where(inArray(hardwareBans.fingerprint, [...plan.keys()]))).map(
      (r) => [r.fingerprint, r],
    ),
  );
  const banned: string[] = [];
  for (const [key, expiresAt] of plan) {
    const had = existing.get(key);
    if (had && !hwBanExpired(had, now)) {
      if (!had.sourceUserId) continue;
      if (laterExpiry(had.expiresAt, expiresAt) === had.expiresAt) continue;
    }
    await upsertHardwareBan({
      fingerprint: key,
      reason: DERIVED_BAN_REASON,
      bannedBy: opts.bannedBy,
      noAppeal: opts.noAppeal,
      expiresAt,
      extendOnly: true,
      sourceUserId: userId,
    });
    banned.push(key);
  }
  return banned;
}

/** How far a ban staff place by hand on an account's devices reaches, safest
 * first. See planHwBan. */
export const HW_BAN_LEVELS = ["browser", "device", "all"] as const;
export type HwBanLevel = (typeof HW_BAN_LEVELS)[number];
export const isHwBanLevel = (value: unknown): value is HwBanLevel =>
  HW_BAN_LEVELS.includes(value as HwBanLevel);

/** A hardware hash: hw:<id>, or the bare id a client without storage sends as
 * its fingerprint. */
export const isHardwareKey = (key: string): boolean =>
  key.startsWith("hw:") || (!key.startsWith("did:") && !isLegacyFp(key));

/** Both spellings a hardware hash is recorded under (loadHwFacts reads both
 * too); any other key is only itself. Whether someone else uses a machine
 * has to ask under both, or a sibling on a client without storage is missed. */
export function hwKeyAliases(key: string): string[] {
  if (!isHardwareKey(key)) return [key];
  return key.startsWith("hw:") ? [key, key.slice(3)] : [key, `hw:${key}`];
}

/** One of an account's device keys, with what planHwBan weighs. */
export interface DeviceKeyFact {
  key: string;
  /** When this account last used it; null for a last fingerprint with no device row. */
  lastSeen: string | null;
  /** Another live account used it lately (keysOthersUse), under either spelling. */
  othersUse: boolean;
  /** A hardware hash that passes hwUsable. Ignored for any other key. */
  usable: boolean;
}

/**
 * The bans one level places on an account's keys, as key to expiry (`days` 0
 * is permanent). Pure; deviceKeyFacts gathers the facts.
 *
 * | browser | its device ids from the last DERIVED_DID_DAYS no other live account used: never reaches anyone else |
 * | device  | browser, plus its hardware hashes that pass hwUsable and its legacy fingerprints, none used by another live account; a hash's ban at most MAX_HW_BAN_DAYS |
 * | all     | every key it was ever seen with, shared and fleet ones too, for `days` |
 */
export function planHwBan(
  facts: DeviceKeyFact[],
  level: HwBanLevel,
  days: number,
  now = Date.now(),
): Map<string, string | null> {
  const expiry = hwBanExpiry(days, now);
  const hwExpiry = hwBanExpiry(days > 0 ? Math.min(days, MAX_HW_BAN_DAYS) : MAX_HW_BAN_DAYS, now);
  const didSince = new Date(now - DERIVED_DID_DAYS * 86_400_000).toISOString();
  const plan = new Map<string, string | null>();
  for (const f of facts) {
    if (level === "all") plan.set(f.key, expiry);
    else if (f.othersUse) continue;
    else if (f.key.startsWith("did:")) {
      if (f.lastSeen && f.lastSeen >= didSince) plan.set(f.key, expiry);
    } else if (level === "device") {
      if (isLegacyFp(f.key)) plan.set(f.key, expiry);
      // A hash that passes hwUsable can still be two siblings' laptop.
      else if (f.usable) plan.set(f.key, hwExpiry);
    }
  }
  return plan;
}

/** The facts planHwBan weighs, for every key the account was seen with and
 * its last fingerprint (the set userDeviceKeys returns). */
export async function deviceKeyFacts(
  userId: string,
  lastFingerprint: string | null | undefined,
  now = Date.now(),
): Promise<DeviceKeyFact[]> {
  const rows = await db
    .select({ key: userDevices.fingerprint, lastSeen: userDevices.lastSeen })
    .from(userDevices)
    .where(eq(userDevices.userId, userId))
    .limit(500);
  const seen = new Map<string, string | null>(rows.map((r) => [r.key, r.lastSeen]));
  if (lastFingerprint && !seen.has(lastFingerprint)) seen.set(lastFingerprint, null);
  const shared = await keysOthersUse([...seen.keys()].flatMap(hwKeyAliases), userId, now);
  const facts: DeviceKeyFact[] = [];
  for (const [key, lastSeen] of seen)
    facts.push({
      key,
      lastSeen,
      othersUse: hwKeyAliases(key).some((k) => shared.has(k)),
      usable: isHardwareKey(key) && (await hwUsable(key.startsWith("hw:") ? key.slice(3) : key)),
    });
  return facts;
}

/** Lifts the device bans banDevicesOf placed for this account, and only
 * those: never one a moderator placed by hand. Returns how many. */
export async function liftDeviceBansFor(userId: string): Promise<number> {
  const lifted = await db
    .delete(hardwareBans)
    .where(eq(hardwareBans.sourceUserId, userId))
    .returning({ id: hardwareBans.id });
  return lifted.length;
}
