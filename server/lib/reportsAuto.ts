import { and, count, eq, gt, inArray, isNull, ne, or } from "drizzle-orm";
import { db } from "../data/db";
import { filterHits, messageReports, users } from "../data/schema";
import { writeAuditEvent } from "./auditLog";
import { CHERRIBOT_ID, CHERRIBOT_USERNAME } from "./cherribot";

/** Dismissed reports after which someone can no longer file new ones. */
export const REPORT_BLOCK_AFTER_DISMISSED = 10;

/** Reports nobody may be locked out of filing, or have closed by a machine. */
const NEVER_AUTOMATIC = "child_safety";

export function reportingBlocked(dismissed: number): boolean {
  return dismissed >= REPORT_BLOCK_AFTER_DISMISSED;
}

/**
 * Dismissed-report counts per reporter, as they stand against the limit.
 * Dismissed child-safety reports are not counted (the one report that must
 * never be discouraged), and a staff reset starts the count again from then.
 */
export async function dismissedCounts(reporterIds: string[]): Promise<Map<string, number>> {
  if (!reporterIds.length) return new Map();
  const rows = await db
    .select({ id: messageReports.reporterId, n: count() })
    .from(messageReports)
    .innerJoin(users, eq(users.id, messageReports.reporterId))
    .where(
      and(
        inArray(messageReports.reporterId, reporterIds),
        eq(messageReports.status, "dismissed"),
        ne(messageReports.category, NEVER_AUTOMATIC),
        or(isNull(users.reportsResetAt), gt(messageReports.resolvedAt, users.reportsResetAt)),
      ),
    )
    .groupBy(messageReports.reporterId);
  return new Map(rows.map((r) => [r.id, Number(r.n)]));
}

export async function isReportingBlocked(reporterId: string): Promise<boolean> {
  return reportingBlocked((await dismissedCounts([reporterId])).get(reporterId) ?? 0);
}

/**
 * Closes the open reports against someone who has just been punished: the
 * punishment is what the reports were asking for, so they would only sit in
 * the queue. Child-safety reports stay for a human. One audit entry says how
 * many, rather than one per report.
 */
export async function autoResolveReportsAgainst(userId: string, outcome: string): Promise<number> {
  try {
    const closed = await db
      .update(messageReports)
      .set({
        status: "resolved",
        resolvedBy: CHERRIBOT_USERNAME,
        resolvedAt: new Date().toISOString(),
      })
      .where(
        and(
          eq(messageReports.reportedUserId, userId),
          eq(messageReports.status, "pending"),
          ne(messageReports.category, NEVER_AUTOMATIC),
        ),
      )
      .returning({ id: messageReports.id });
    if (!closed.length) return 0;
    const [u] = await db
      .select({ username: users.username })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    await writeAuditEvent({
      type: "report.auto_resolved",
      actor: { id: CHERRIBOT_ID, username: CHERRIBOT_USERNAME },
      target: { id: userId, username: u?.username },
      count: closed.length,
      note: outcome,
      at: new Date().toISOString(),
    });
    return closed.length;
  } catch (err) {
    // The punishment is already applied; a failed tidy-up must not undo it.
    console.error("[reports] auto-resolve failed", err);
    return 0;
  }
}


/**
 * The same for word filter attempts: a punishment is what reviewing them was
 * for, so they would only sit in the queue. Only the pending ones; a dismissed
 * attempt was a false positive and punishing the person later does not change
 * that.
 */
export async function autoResolveFilterHitsAgainst(userId: string, outcome: string): Promise<number> {
  try {
    const closed = await db
      .update(filterHits)
      .set({
        status: "resolved",
        resolvedBy: CHERRIBOT_USERNAME,
        resolvedAt: new Date().toISOString(),
      })
      .where(and(eq(filterHits.userId, userId), eq(filterHits.status, "pending")))
      .returning({ id: filterHits.id });
    if (!closed.length) return 0;
    const [u] = await db
      .select({ username: users.username })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    await writeAuditEvent({
      type: "filter.auto_resolved",
      actor: { id: CHERRIBOT_ID, username: CHERRIBOT_USERNAME },
      target: { id: userId, username: u?.username },
      count: closed.length,
      note: outcome,
      at: new Date().toISOString(),
    });
    return closed.length;
  } catch (err) {
    // The punishment is already applied; a failed tidy-up must not undo it.
    console.error("[filter] auto-resolve failed", err);
    return 0;
  }
}

/** What a warning, timeout or ban closes: the open reports and filter attempts. */
export async function autoResolveAgainst(userId: string, outcome: string): Promise<void> {
  await autoResolveReportsAgainst(userId, outcome);
  await autoResolveFilterHitsAgainst(userId, outcome);
}
