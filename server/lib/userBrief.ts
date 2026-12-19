import { eq, inArray, sql } from "drizzle-orm";
import { db } from "../data/db";
import {
  customBadges,
  roleCustomBadges,
  roles,
  userCustomBadges,
  userRoles,
  users,
} from "../data/schema";
import {
  capCustomTags,
  isPlusUser,
  parseBadges,
  stripeGrantIsLive,
  wearsManagerBadge,
  type BadgeEntry,
} from "./permissions";
import { trustedIn } from "./trust";
import { LruCache } from "./userCache";

/**
 * The public shape of a user as chat and the member list render it. Badges
 * are the merged view (own tags, top role's tags, custom tags, synthetic
 * TRUSTED, PLUS and MANAGER) that getEffectiveBadges builds per user — computed here
 * for many users in three queries instead of four per user.
 *
 * One implementation on purpose: this used to live inline in /api/users/list
 * (and its Hono mirror) while /api/members built its own, simpler badge list,
 * and the two disagreed about role badges and custom tags.
 */
export type BriefUser = {
  id: string;
  username: string;
  display: string;
  pfp: string;
  badges: BadgeEntry[];
};

export type BadgeSourceRow = {
  id: string;
  badges: string | null;
  plusUntil: string | null;
  stripeStatus: string | null;
  stripePeriodEnd: string | null;
};

export type BadgeMaps = {
  topRoleBadges: Map<string, string>;
  customBadgeMap: Map<string, BadgeEntry[]>;
  roleBits: Map<string, number>;
  trusted: Set<string>;
};

// Bun's SQLite binding wraps the bound-parameter count at 65,536, so an IN
// list past that fails ("expected 1185 values, received 66721"). The member
// directory passes every user id, and the user count crossed it 2026-10-06.
const ID_CHUNK = 10_000;

/** Runs `query` over `ids` in IN-list-sized slices and concatenates the rows. */
export async function inIdChunks<T>(ids: string[], query: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += ID_CHUNK)
    for (const row of await query(ids.slice(i, i + ID_CHUNK))) out.push(row);
  return out;
}

/**
 * Role and custom-badge inputs for a set of user ids: three queries per 10k
 * ids. `null` means every user, and runs each join once with no WHERE: the
 * member directory used to bind all 66k ids, in slices, to read two tables it
 * was going to read in full anyway.
 */
export async function loadBadgeMaps(ids: string[] | null): Promise<BadgeMaps> {
  const topRoleBadges = new Map<string, string>();
  const topRoleIdByUser = new Map<string, number>();
  const customBadgeMap = new Map<string, BadgeEntry[]>();
  const roleBits = new Map<string, number>();
  const trusted = new Set<string>();
  if (ids && !ids.length) return { topRoleBadges, customBadgeMap, roleBits, trusted };

  // Role-granted badges only come from each user's single highest-position
  // role (mirrors /api/roles/colors' "top role wins") — holding both
  // Moderator and Jr Mod shows only Moderator's badges, not both.
  const roleRows = (chunk: string[] | null) =>
    db
      .select({
        userId: userRoles.userId,
        roleId: roles.id,
        badges: roles.badges,
        position: roles.position,
        permissions: roles.permissions,
      })
      .from(userRoles)
      .innerJoin(roles, eq(roles.id, userRoles.roleId))
      .where(chunk ? inArray(userRoles.userId, chunk) : undefined);
  const rows = ids ? await inIdChunks(ids, roleRows) : await roleRows(null);
  const topPosition = new Map<string, number>();
  for (const r of rows) {
    roleBits.set(r.userId, (roleBits.get(r.userId) ?? 0) | r.permissions);
    const cur = topPosition.get(r.userId);
    if (cur === undefined || r.position > cur) {
      topPosition.set(r.userId, r.position);
      topRoleBadges.set(r.userId, r.badges);
      topRoleIdByUser.set(r.userId, r.roleId);
    }
  }

  const topRoleIds = [...new Set(topRoleIdByUser.values())];
  if (topRoleIds.length) {
    const customRows = await db
      .select({
        roleId: roleCustomBadges.roleId,
        id: customBadges.id,
        title: customBadges.title,
        icon: customBadges.icon,
        color: customBadges.color,
      })
      .from(roleCustomBadges)
      .innerJoin(customBadges, eq(customBadges.id, roleCustomBadges.badgeId))
      .where(inArray(roleCustomBadges.roleId, topRoleIds));
    const byRole = new Map<number, BadgeEntry[]>();
    for (const c of customRows) {
      const cur = byRole.get(c.roleId) ?? [];
      cur.push({ custom: true, id: c.id, title: c.title, icon: c.icon, color: c.color });
      byRole.set(c.roleId, cur);
    }
    for (const [userId, roleId] of topRoleIdByUser)
      customBadgeMap.set(userId, byRole.get(roleId) ?? []);
  }

  // Custom badges granted directly to a user, not via a role. Outside the
  // topRoleIds block on purpose: a direct grant does not depend on the user
  // having any role at all.
  const customRowsFor = (chunk: string[] | null) =>
    db
      .select({
        userId: userCustomBadges.userId,
        id: customBadges.id,
        title: customBadges.title,
        icon: customBadges.icon,
        color: customBadges.color,
      })
      .from(userCustomBadges)
      .innerJoin(customBadges, eq(customBadges.id, userCustomBadges.badgeId))
      .where(chunk ? inArray(userCustomBadges.userId, chunk) : undefined);
  const userCustomRows = ids ? await inIdChunks(ids, customRowsFor) : await customRowsFor(null);
  for (const c of userCustomRows) {
    const cur = customBadgeMap.get(c.userId) ?? [];
    // A badge held both directly and through the top role should render once.
    if (!cur.some((b) => typeof b !== "string" && b.id === c.id))
      cur.push({ custom: true, id: c.id, title: c.title, icon: c.icon, color: c.color });
    customBadgeMap.set(c.userId, cur);
  }

  // Not for every user: that is a message count per account, 66k of them, for
  // the legacy whole-directory download and the `badge:` filter. A page of
  // the directory, chat and the member list all name their ids and get it.
  if (ids) for (const id of await inIdChunks(ids, (chunk) => trustedIn(chunk, roleBits))) trusted.add(id);
  return { topRoleBadges, customBadgeMap, roleBits, trusted };
}

/** Pure merge of one user's badge sources, in the order chat renders them. */
export function mergeBadges(row: BadgeSourceRow, maps: BadgeMaps, now = Date.now()): BadgeEntry[] {
  const seen = new Set<string>();
  const merged: BadgeEntry[] = [];
  for (const b of [...parseBadges(row.badges), ...parseBadges(maps.topRoleBadges.get(row.id))]) {
    const k = b.trim().toUpperCase();
    if (k && !seen.has(k)) {
      seen.add(k);
      merged.push(k);
    }
  }
  // First in the list: it draws as a checkmark and belongs against the name.
  if (maps.trusted.has(row.id) && !seen.has("TRUSTED")) merged.unshift("TRUSTED");
  // A live day-pass or Stripe subscription surfaces as a synthetic PLUS badge
  // so every client-side "is this user Plus?" check treats subscribers the
  // same as permanently-badged users.
  const plusLive =
    (row.plusUntil && new Date(row.plusUntil).getTime() > now) ||
    stripeGrantIsLive({ stripeStatus: row.stripeStatus, stripePeriodEnd: row.stripePeriodEnd });
  if (plusLive && !seen.has("PLUS")) {
    seen.add("PLUS");
    merged.push("PLUS");
  }
  merged.push(...capCustomTags(maps.customBadgeMap.get(row.id) ?? []));
  // After the custom badges, which is what lets an owner's own "Manager"
  // badge take the default's place.
  if (wearsManagerBadge(maps.roleBits.get(row.id) ?? 0, merged)) merged.push("MANAGER");
  return merged;
}

/** Replaces each row's raw badge column with the merged list. `everyUser`
 * is for a caller whose rows are the whole users table. */
export async function withMergedBadges<T extends BadgeSourceRow>(
  rows: T[],
  everyUser = false,
): Promise<(Omit<T, "badges"> & { badges: BadgeEntry[] })[]> {
  const maps = await loadBadgeMaps(everyUser ? null : rows.map((r) => r.id));
  const now = Date.now();
  return rows.map((row) => ({ ...row, badges: mergeBadges(row, maps, now) }));
}

export type BadgeHolder = { id: string; names: string[]; plus: boolean };

// Not user-keyed, so it expires by age only, like the directory it serves:
// the owner accepted a 60 s lag there, and one profile edit must not make the
// next `badge:` search re-read the table.
const holdersCache = new LruCache<BadgeHolder[]>("badgeHolders", 1, undefined, Date.now, false);

/**
 * Everyone whose merged badge list is not empty, for the member directory's
 * `badge:` and `is:plus` filters. The merge (top role, custom tags, synthetic
 * PLUS and MANAGER) is not something SQL can express, but most accounts have
 * no badge source at all, so this merges the few that do, once a minute, and
 * the search becomes a set of ids. The WHERE only has to be a superset: a
 * user it lets through with nothing to show is dropped after the merge.
 */
export function badgeHolders(): Promise<BadgeHolder[]> {
  return holdersCache.getOrLoad("all", async () => {
    const rows = await db
      .select({
        id: users.id,
        badges: users.badges,
        plusUntil: users.plusUntil,
        stripeStatus: users.stripeStatus,
        stripePeriodEnd: users.stripePeriodEnd,
      })
      .from(users)
      .where(
        sql`${users.badges} NOT IN ('', '[]') OR ${users.plusUntil} IS NOT NULL OR ${users.stripeStatus} IS NOT NULL
          OR ${users.id} IN (SELECT user_id FROM user_roles) OR ${users.id} IN (SELECT user_id FROM user_custom_badges)`,
      );
    return (await withMergedBadges(rows, true))
      .filter((r) => r.badges.length > 0)
      .map((r) => ({
        id: r.id,
        names: r.badges.map((b) => (typeof b === "string" ? b : b.title).toLowerCase()),
        plus: isPlusUser(r.badges.filter((b): b is string => typeof b === "string")),
      }));
  });
}

export const BRIEF_MAX_IDS = 200;

// One new speaker or reactor makes every chat tab in the room ask for the same
// row within a second, and each ask was three or four queries. bun:sqlite is
// synchronous, so the first request fills this and the rest are hits. It is
// user-keyed, so invalidateUser()/invalidateAll() drop it on the same writes
// that drop the badge cache.
const briefCache = new LruCache<BriefUser>("brief");

/** Serves what the cache holds and loads only the ids it does not. */
export async function cachedBriefs(
  ids: string[],
  load: (missing: string[]) => Promise<BriefUser[]>,
  cache: LruCache<BriefUser> = briefCache,
): Promise<BriefUser[]> {
  const out: BriefUser[] = [];
  const missing: string[] = [];
  for (const id of ids) {
    const hit = cache.get(id);
    if (hit) out.push(hit);
    else missing.push(id);
  }
  if (missing.length) {
    for (const user of await load(missing)) {
      cache.set(user.id, user);
      out.push(user);
    }
  }
  return out;
}

async function loadBriefs(ids: string[]): Promise<BriefUser[]> {
  const rows = await inIdChunks(ids, (chunk) =>
    db
      .select({
        id: users.id,
        username: users.username,
        display: users.display,
        pfp: users.pfp,
        badges: users.badges,
        plusUntil: users.plusUntil,
        stripeStatus: users.stripeStatus,
        stripePeriodEnd: users.stripePeriodEnd,
      })
      .from(users)
      .where(inArray(users.id, chunk)),
  );
  const merged = await withMergedBadges(rows);
  return merged.map(({ id, username, display, pfp, badges }) => ({ id, username, display, pfp, badges }));
}

/**
 * The public shape for up to `max` users, in no particular order. The default
 * cap is for id lists that come from a request. A server-side caller with its
 * own bound passes it, so the ids the cache does not hold are loaded by one
 * set of queries: slicing the list into 200s outside ran the set once per
 * slice that had a miss, and entries expire at different moments.
 */
export async function briefUsers(ids: string[], max = BRIEF_MAX_IDS): Promise<BriefUser[]> {
  const wanted = [...new Set(ids)].slice(0, max);
  if (!wanted.length) return [];
  return cachedBriefs(wanted, loadBriefs);
}
