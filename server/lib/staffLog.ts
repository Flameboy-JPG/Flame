import { and, desc, eq, lt, or, sql, type SQL } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { db } from "../data/db";
import * as schema from "../data/schema";

const { staffLog } = schema;

export type StaffLogKind = "audit" | "chat";

export type StaffLogEntry = {
  kind: StaffLogKind;
  type: string;
  at: string;
  actor?: { id: string; username: string } | null;
  target?: { id?: string; username?: string } | null;
  data: Record<string, unknown>;
};

export type StaffLogQuery = {
  kind: StaffLogKind;
  type?: string;
  /** User id or username, matched without regard to case. */
  actor?: string;
  /** User id or username, matched without regard to case. */
  target?: string;
  /** Substring of the stored JSON, i.e. reason or message content. */
  q?: string;
  before?: number;
  limit?: number;
};

export const STAFF_LOG_PAGE_MAX = 100;
export const STAFF_LOG_QUERY_MAX = 200;

/** The staff_log row for an entry, for a caller that inserts several inside
 * its own transaction instead of going through recordStaffLog. */
export function staffLogRow(entry: StaffLogEntry) {
  return {
    kind: entry.kind,
    type: entry.type,
    actorId: entry.actor?.id ?? null,
    actorUsername: entry.actor?.username ?? null,
    targetId: entry.target?.id ?? null,
    targetUsername: entry.target?.username ?? null,
    data: JSON.stringify(entry.data),
    at: entry.at,
  };
}

export function createStaffLog(database: BunSQLiteDatabase<typeof schema>) {
  const recordStaffLog = async (entry: StaffLogEntry) => {
    await database.insert(staffLog).values(staffLogRow(entry));
  };

  // ponytail: the actor/target/q filters scan the kind index; fine for a
  // staff-only table, add FTS or a username index if it grows past ~1M rows.
  const listStaffLog = async (query: StaffLogQuery) => {
    const limit = Math.min(Math.max(query.limit ?? 50, 1), STAFF_LOG_PAGE_MAX);
    const conditions: SQL[] = [eq(staffLog.kind, query.kind)];
    if (query.type) conditions.push(eq(staffLog.type, query.type));
    if (query.actor) {
      conditions.push(
        or(
          eq(staffLog.actorId, query.actor),
          sql`${staffLog.actorUsername} = ${query.actor} COLLATE NOCASE`,
        )!,
      );
    }
    if (query.target) {
      conditions.push(
        or(
          eq(staffLog.targetId, query.target),
          sql`${staffLog.targetUsername} = ${query.target} COLLATE NOCASE`,
        )!,
      );
    }
    if (query.q) {
      conditions.push(sql`instr(lower(${staffLog.data}), lower(${query.q})) > 0`);
    }
    if (query.before) conditions.push(lt(staffLog.id, query.before));

    const rows = await database
      .select()
      .from(staffLog)
      .where(and(...conditions))
      .orderBy(desc(staffLog.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    return {
      items: page.map((row) => ({
        id: row.id,
        type: row.type,
        at: row.at,
        actor: row.actorId ? { id: row.actorId, username: row.actorUsername ?? "" } : null,
        target: row.targetId || row.targetUsername
          ? { id: row.targetId, username: row.targetUsername }
          : null,
        data: JSON.parse(row.data) as Record<string, unknown>,
      })),
      next: rows.length > limit ? page[page.length - 1].id : null,
    };
  };

  return { recordStaffLog, listStaffLog };
}

export const { recordStaffLog, listStaffLog } = createStaffLog(db);
