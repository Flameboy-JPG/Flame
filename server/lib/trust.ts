import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { db } from "../data/db";
import { users, warnings } from "../data/schema";
import { activeInfractionWhere } from "./infractions";
import { MODERATOR_PERMISSIONS, PERMISSIONS, can } from "./permissions";
import { LruCache } from "./userCache";

// Who has earned the right to send images and to post in the channels that are
// read-only for newer accounts. A new account that breaks a rule can otherwise
// just do it somewhere else, so the quieter places want an account with a
// history. The shape (a verified-email path and a stricter unverified one, only
// real channel messages counting, any recent infraction resets it) follows the
// DM trust plan; the verified path is dormant until email verification ships,
// since nothing sets users.email_verified_at yet.
export const TRUST_VERIFIED = { messages: 500, ageDays: 7, infractionDays: 14 } as const;
export const TRUST_UNVERIFIED = { messages: 750, ageDays: 14, infractionDays: 30 } as const;

export type TrustTier = "trusted" | "limited" | "locked";

export interface TrustInput {
  emailVerified: boolean;
  /** Messages in channels only, so DMs and bot commands cannot count. */
  channelMessageCount: number;
  accountAgeDays: number;
  /** Infractions inside `trustThresholds(emailVerified).infractionDays` that
   * still count: see countInfractionsSince. */
  infractionsInWindow: number;
}

export interface TrustProgress {
  messages: { have: number; need: number; met: boolean };
  ageDays: { have: number; need: number; met: boolean };
  /** Days of clean record needed, and whether there is one right now. */
  clean: { ok: boolean; days: number };
}

export function trustThresholds(emailVerified: boolean) {
  return emailVerified ? TRUST_VERIFIED : TRUST_UNVERIFIED;
}

export function computeTrust(input: TrustInput): { tier: TrustTier; progress: TrustProgress } {
  const t = trustThresholds(input.emailVerified);
  const progress: TrustProgress = {
    messages: {
      have: input.channelMessageCount,
      need: t.messages,
      met: input.channelMessageCount >= t.messages,
    },
    ageDays: {
      have: Math.floor(input.accountAgeDays),
      need: t.ageDays,
      // Strictly past the line, as the plan has it.
      met: input.accountAgeDays > t.ageDays,
    },
    clean: { ok: input.infractionsInWindow === 0, days: t.infractionDays },
  };
  const earned = progress.messages.met && progress.ageDays.met && progress.clean.ok;
  return { tier: earned ? "trusted" : input.emailVerified ? "limited" : "locked", progress };
}

/** One sentence on what is still missing, for the error a member sees. */
export function trustHint(progress: TrustProgress): string {
  const missing: string[] = [];
  if (!progress.messages.met)
    missing.push(`${progress.messages.need - progress.messages.have} more messages`);
  if (!progress.ageDays.met)
    missing.push(`an account older than ${progress.ageDays.need} days`);
  if (!progress.clean.ok) missing.push(`${progress.clean.days} days without an infraction`);
  return missing.length ? `You'll get there with ${missing.join(", ")}.` : "";
}

export type TrustOverride = "granted" | "revoked";

export function parseTrustOverride(raw: unknown): TrustOverride | null | undefined {
  if (raw === null) return null;
  return raw === "granted" || raw === "revoked" ? raw : undefined;
}

export interface TrustStatus {
  trusted: boolean;
  tier: TrustTier;
  override: TrustOverride | null;
  /** Why trusted, when it is not simply earned. */
  via: "staff" | "granted" | "earned" | null;
  progress: TrustProgress;
}

// A message count is the expensive part; a few minutes stale only delays
// someone's unlock by a few minutes.
const COUNT_TTL_MS = 5 * 60_000;
const counts = new Map<string, { at: number; n: number }>();

async function channelMessageCount(userId: string, now: number): Promise<number> {
  const hit = counts.get(userId);
  if (hit && now - hit.at < COUNT_TTL_MS) return hit.n;
  // Channel rooms only, like the profile's message count: DMs share the table. Not match
  // threads either: they are deleted after a week, which would quietly take trust away.
  const [{ n }] = await db.all<{ n: number }>(sql`
    SELECT COUNT(*) AS n FROM messages
    WHERE from_user_id = ${userId} AND room IN (SELECT name FROM channels WHERE kind != 'match')
  `);
  counts.set(userId, { at: now, n: Number(n) });
  if (counts.size > 5000) counts.clear();
  return Number(n);
}

export function invalidateTrust(userId: string): void {
  counts.delete(userId);
  cappedCounts.delete(userId);
}

/** Infractions inside `days`, for the trust window, that are also still
 * active by their own kind's window and not excused, so a warning that
 * expired at 15 days does not hold trust back for the rest of a 30-day
 * window. */
export async function countInfractionsSince(userId: string, days: number, now = Date.now()): Promise<number> {
  const since = new Date(now - days * 86_400_000).toISOString();
  const [row] = await db
    .select({ n: sql<number>`count(*)` })
    .from(warnings)
    .where(and(eq(warnings.userId, userId), gte(warnings.createdAt, since), activeInfractionWhere(now)));
  return Number(row?.n) || 0;
}

export async function getTrust(userId: string, perms: number, now = Date.now()): Promise<TrustStatus> {
  const [u] = await db
    .select({
      createdAt: users.createdAt,
      verifiedAt: users.emailVerifiedAt,
      override: users.trustOverride,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const emailVerified = !!u?.verifiedAt;
  const t = trustThresholds(emailVerified);
  const earned = computeTrust({
    emailVerified,
    channelMessageCount: await channelMessageCount(userId, now),
    accountAgeDays: u?.createdAt ? (now - new Date(u.createdAt).getTime()) / 86_400_000 : 0,
    infractionsInWindow: await countInfractionsSince(userId, t.infractionDays, now),
  });
  const override = u?.override === "granted" || u?.override === "revoked" ? u.override : null;
  const via = trustVia(perms, override, earned.tier === "trusted");
  return { trusted: via !== null, tier: earned.tier, override, via, progress: earned.progress };
}

/** The tier DMs act on. `tier` is only what was earned, so staff and a
 * hand grant must count as trusted, and a revocation must not leave an
 * earned "trusted" in place. */
export function dmTier(trust: Pick<TrustStatus, "trusted" | "tier" | "override">): TrustTier {
  if (trust.trusted) return "trusted";
  if (trust.override === "revoked") return "locked";
  return trust.tier;
}

/** An account's first hours, when its text is screened (screening.ts). */
export const PROBATION_HOURS = 72;

/** Under PROBATION_HOURS old, not staff and not trusted by hand. A missing
 * or unreadable creation date is not probation: screening must never land on
 * an old account because its row is odd. */
export function isProbation(
  createdAt: string | null | undefined,
  perms: number,
  trustOverride: string | null | undefined,
  now = Date.now(),
): boolean {
  if (can(perms, MODERATOR_PERMISSIONS) || trustOverride === "granted") return false;
  const at = createdAt ? new Date(createdAt).getTime() : NaN;
  return Number.isFinite(at) && now - at < PROBATION_HOURS * 3_600_000;
}

// Staff are trusted by the job; a revocation beats an earned status but
// never takes it from staff, who could undo it anyway.
function trustVia(perms: number, override: string | null, earned: boolean): TrustStatus["via"] {
  if (can(perms, MODERATOR_PERMISSIONS)) return "staff";
  if (override === "revoked") return null;
  if (override === "granted") return "granted";
  return earned ? "earned" : null;
}

// Nobody needs more messages than this, so the count below stops here.
const COUNT_CAP = Math.max(TRUST_VERIFIED.messages, TRUST_UNVERIFIED.messages);
const WIDEST_INFRACTION_DAYS = Math.max(TRUST_VERIFIED.infractionDays, TRUST_UNVERIFIED.infractionDays);
// Not user-keyed: a role edit empties every user-keyed cache at once, and
// says nothing about how many messages anyone has sent.
const cappedCounts = new LruCache<number>("trustCounts", 20_000, COUNT_TTL_MS, Date.now, false);

/**
 * Who among `ids` (at most one IN list) getTrust() would call trusted, for
 * the checkmark beside a name. `roleBits` is each user's roles OR-ed together.
 *
 * Its own path because the member list asks about thousands of people at
 * once: three statements for all of them rather than three each, the message
 * count stops at the threshold instead of walking everything a heavy chatter
 * ever sent, and it is skipped for anyone it cannot change the answer for.
 */
export async function trustedIn(
  ids: string[],
  roleBits: Map<string, number>,
  now = Date.now(),
): Promise<string[]> {
  if (!ids.length) return [];
  const daysAgo = (days: number) => new Date(now - days * 86_400_000).toISOString();
  const rows = await db
    .select({
      id: users.id,
      createdAt: users.createdAt,
      verifiedAt: users.emailVerifiedAt,
      override: users.trustOverride,
      activityBlocked: users.activityBlocked,
    })
    .from(users)
    .where(inArray(users.id, ids));
  // The newest infraction that still counts: if any counting one is inside
  // someone's window, this one is too.
  const lastInfraction = new Map(
    (
      await db
        .select({ userId: warnings.userId, at: sql<string>`max(${warnings.createdAt})` })
        .from(warnings)
        .where(
          and(
            inArray(warnings.userId, ids),
            gte(warnings.createdAt, daysAgo(WIDEST_INFRACTION_DAYS)),
            activeInfractionWhere(now),
          ),
        )
        .groupBy(warnings.userId)
    ).map((r) => [r.userId, r.at]),
  );

  const trusted: string[] = [];
  const undecided: { id: string; input: TrustInput }[] = [];
  for (const r of rows) {
    const emailVerified = !!r.verifiedAt;
    const last = lastInfraction.get(r.id);
    const input: TrustInput = {
      emailVerified,
      channelMessageCount: COUNT_CAP,
      accountAgeDays: r.createdAt ? (now - new Date(r.createdAt).getTime()) / 86_400_000 : 0,
      infractionsInWindow:
        last && last >= daysAgo(trustThresholds(emailVerified).infractionDays) ? 1 : 0,
    };
    // The bits as getEffectivePermissions leaves them for this purpose: the
    // activity block is the one thing that takes a staff bit away.
    const bits = (roleBits.get(r.id) ?? 0) & (r.activityBlocked ? ~PERMISSIONS.VIEW_ACTIVITY : ~0);
    // With the messages assumed to be there. Only "earned" hangs on the count.
    const via = trustVia(bits, r.override, computeTrust(input).tier === "trusted");
    if (via === "earned") undecided.push({ id: r.id, input });
    else if (via) trusted.push(r.id);
  }

  const have = new Map<string, number>();
  const uncounted: string[] = [];
  for (const { id } of undecided) {
    const hit = cappedCounts.get(id);
    if (hit === undefined) uncounted.push(id);
    else have.set(id, hit);
  }
  if (uncounted.length) {
    // Channel rooms only, as in channelMessageCount above.
    const counted = await db.all<{ id: string; n: number }>(sql`
      SELECT u.id AS id, (
        SELECT COUNT(*) FROM (
          SELECT 1 FROM messages m
          WHERE m.from_user_id = u.id AND m.room IN (SELECT name FROM channels WHERE kind != 'match')
          LIMIT ${COUNT_CAP}
        )
      ) AS n
      FROM users u WHERE u.id IN (${sql.join(uncounted.map((id) => sql`${id}`), sql`, `)})
    `);
    for (const c of counted) {
      cappedCounts.set(c.id, Number(c.n));
      have.set(c.id, Number(c.n));
    }
  }
  for (const u of undecided) {
    const channelMessageCount = have.get(u.id) ?? 0;
    if (computeTrust({ ...u.input, channelMessageCount }).tier === "trusted") trusted.push(u.id);
  }
  return trusted;
}
