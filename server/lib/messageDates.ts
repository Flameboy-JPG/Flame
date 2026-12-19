import { asc, gte, sql } from "drizzle-orm";
import { db } from "../data/db";
import { messages } from "../data/schema";

type Row = { id: number; sentAt: string };

/**
 * The lowest id from which every message was sent at or after `iso`, found by
 * binary search: ids rise with send time, so a date filter becomes an id
 * range the primary key can serve. `firstAtOrAfter(id)` returns the first row
 * whose id is at least `id` (ids have gaps from deletes), or null past the
 * end. Returns `hi` when every message is earlier.
 */
export async function firstIdAtOrAfter(
  firstAtOrAfter: (id: number) => Promise<Row | null> | Row | null,
  lo: number,
  hi: number,
  iso: string,
): Promise<number> {
  // Invariant: every id below lo was sent before iso; every id from hi up was not.
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const row = await firstAtOrAfter(mid);
    if (!row || row.sentAt >= iso) hi = mid;
    else lo = row.id + 1;
  }
  return lo;
}

// ponytail: about 21 primary-key reads per bound instead of a sent_at index
// on a 1.25M-row table; add the index if dates get searched constantly.
export async function messageIdBound(iso: string): Promise<number> {
  const [top] = await db.select({ maxId: sql<number | null>`max(${messages.id})` }).from(messages);
  return firstIdAtOrAfter(
    async (id) =>
      (
        await db
          .select({ id: messages.id, sentAt: messages.sentAt })
          .from(messages)
          .where(gte(messages.id, id))
          .orderBy(asc(messages.id))
          .limit(1)
      )[0] ?? null,
    0,
    (top?.maxId ?? 0) + 1,
    iso,
  );
}
