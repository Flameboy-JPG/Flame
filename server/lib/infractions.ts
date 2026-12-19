import { randomUUID } from "crypto";
import { and, eq, gte, isNull, or, sql } from "drizzle-orm";
import { db } from "../data/db";
import { warnings } from "../data/schema";
import { autoResolveAgainst } from "./reportsAuto";

export type InfractionKind = "warn" | "mute" | "ban";

// Staff policy knobs. An infraction is a warning, a staff-issued timeout or a
// temporary ban; all three live in the warnings table, told apart by `kind`.
// How long each one counts, from the day it was issued (so a ban longer than
// its window stops counting while it is still running).
export const INFRACTION_DAYS: Record<InfractionKind, number> = { warn: 15, mute: 30, ban: 30 };
export const SLOWMODE_AT = 2;
export const AUTO_MUTE_AT = 4;
export const PERSONAL_SLOWMODE_SECONDS = 10;
export const AUTO_MUTE_MINUTES = 60 * 24;

// Marks a timeout the system applied, so removing an infraction can lift it
// again without ever touching a timeout a moderator chose.
export const AUTO_MUTE_REASON_PREFIX = "Automatic:";

// warnings.issued_by for anything automod did. The account standing page
// shows these as automatic; every other issuer stays private to staff.
export const AUTOMOD_ISSUER = "CherriBot";

// Deliberately not exclusive. Someone at the mute threshold whose timeout was
// lifted (an approved appeal, an unban) is still slowed, and their next
// infraction times them out again.
export function barrierFor(activeCount: number): {
  slowmodeSeconds: number;
  autoMute: boolean;
} {
  return {
    slowmodeSeconds: activeCount >= SLOWMODE_AT ? PERSONAL_SLOWMODE_SECONDS : 0,
    autoMute: activeCount >= AUTO_MUTE_AT,
  };
}

// `kind` is free text in the table. A row of a kind this file does not know
// gets the longest window, so nothing expires early by accident.
export function infractionDays(kind: string): number {
  return INFRACTION_DAYS[kind as InfractionKind] ?? Math.max(...Object.values(INFRACTION_DAYS));
}

// created_at is always toISOString(), so ISO strings compare in time order.
export function infractionCutoff(kind: string, now = Date.now()): string {
  return new Date(now - infractionDays(kind) * 86_400_000).toISOString();
}

// An excused infraction stays on the record, marked, and counts for nothing:
// not the barrier, not trust, not the link rules, not an appeal. Anything
// that counts rows or decides from one goes through this, infractionActive
// or activeInfractionWhere, so no reader can count an excused row by mistake.
export const NOT_EXCUSED = isNull(warnings.excusedAt);

// excusedAt is required so a caller cannot forget to select it.
export function infractionActive(
  row: { kind: string; createdAt: string; excusedAt: string | null },
  now = Date.now(),
): boolean {
  return !row.excusedAt && row.createdAt >= infractionCutoff(row.kind, now);
}

/** infractionActive as a WHERE clause on the warnings table. */
export function activeInfractionWhere(now = Date.now()) {
  return and(
    NOT_EXCUSED,
    or(
      ...(Object.keys(INFRACTION_DAYS) as InfractionKind[]).map((kind) =>
        and(eq(warnings.kind, kind), gte(warnings.createdAt, infractionCutoff(kind, now))),
      ),
    ),
  );
}

export function autoMuteReason(activeCount: number): string {
  return `${AUTO_MUTE_REASON_PREFIX} ${activeCount} active infractions`;
}

// Barriers are computed from this count on demand and never stored, so
// excusing an infraction, or one ageing out of the window, lifts them with
// nothing to clean up.
export async function countActiveInfractions(userId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)` })
    .from(warnings)
    .where(and(eq(warnings.userId, userId), activeInfractionWhere()));
  return Number(row?.n) || 0;
}

export async function recordInfraction(input: {
  userId: string;
  kind: InfractionKind;
  reason: string;
  issuedBy: string;
}) {
  const row = {
    id: randomUUID(),
    ...input,
    createdAt: new Date().toISOString(),
  };
  await db.insert(warnings).values(row);
  // Whatever people reported them for, and whatever the filter caught, has now
  // been acted on.
  await autoResolveAgainst(
    input.userId,
    input.kind === "ban" ? "Banned" : input.kind === "mute" ? "Timed out" : "Warned",
  );
  return row;
}
