import { and, desc, eq, inArray, lt, type SQL } from "drizzle-orm";
import { db } from "../data/db";
import { users, viewAsLog } from "../data/schema";
import { getTokenFromHeader, viewAsClaims } from "./auth";

export const VIEW_AS_LOG_PAGE = 100;

export function recordViewAs(ownerId: string, userId: string, action: string, status: number | null): void {
  try {
    db.insert(viewAsLog).values({ at: new Date().toISOString(), ownerId, userId, action, status }).run();
  } catch (err) {
    console.error("[view-as] not logged", err);
  }
}

/** For the server's onResponse hook: a request a view-as window sent that was
 * not a read, as "POST /api/chat/channels/general/messages" and its status.
 * The query string is left out, as a token can ride in it. */
export function logViewAsRequest(
  req: { method: string; url: string; headers: { authorization?: string } },
  status: number,
): void {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return;
  const claims = viewAsClaims(getTokenFromHeader(req.headers.authorization));
  if (claims) recordViewAs(claims.owner, claims.user, `${req.method} ${req.url.split("?")[0]}`, status);
}

type Person = { id: string; username: string | null };
export type ViewAsEntry = {
  id: number;
  at: string;
  action: string;
  status: number | null;
  owner: Person;
  user: Person;
};

/** Newest first, a page at a time: `before` is the last id of the page above. */
export async function listViewAs(opts: { userId?: string; before?: number }): Promise<ViewAsEntry[]> {
  const where: SQL[] = [];
  if (opts.userId) where.push(eq(viewAsLog.userId, opts.userId));
  if (opts.before) where.push(lt(viewAsLog.id, opts.before));
  const rows = await db
    .select()
    .from(viewAsLog)
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(viewAsLog.id))
    .limit(VIEW_AS_LOG_PAGE);
  const ids = [...new Set(rows.flatMap((r) => [r.ownerId, r.userId]))];
  const names = new Map(
    ids.length
      ? (await db.select({ id: users.id, username: users.username }).from(users).where(inArray(users.id, ids))).map(
          (u) => [u.id, u.username] as const,
        )
      : [],
  );
  const person = (id: string): Person => ({ id, username: names.get(id) ?? null });
  return rows.map((r) => ({
    id: r.id,
    at: r.at,
    action: r.action,
    status: r.status,
    owner: person(r.ownerId),
    user: person(r.userId),
  }));
}
