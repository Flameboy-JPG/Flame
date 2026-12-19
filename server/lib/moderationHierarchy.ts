import { eq, like, or, sql } from "drizzle-orm";
import { db } from "../data/db";
import { roles, userRoles, users } from "../data/schema";
import {
  MODERATOR_PERMISSIONS,
  PERMISSIONS,
  getEffectivePermissions,
  parseBadges,
} from "./permissions";
import { onInvalidate } from "./userCache";

export type ModerationSubject = {
  id: string;
  username: string;
  badges?: string | null;
  permissions: number;
};

export { MODERATOR_PERMISSIONS };

function isSiteOwner(subject: ModerationSubject) {
  const hasOwnerBadge = parseBadges(subject.badges)
    .some((badge) => badge.toUpperCase() === "OWNER");
  const isRahAdministrator = subject.username.trim().toLowerCase() === "rah" &&
    (subject.permissions & PERMISSIONS.ADMINISTRATOR) !== 0;
  return hasOwnerBadge || isRahAdministrator;
}

export const LEVEL = {
  MEMBER: 0,
  STAFF: 1,
  MANAGER: 2,
  ADMINISTRATOR: 3,
  SITE_OWNER: 4,
} as const;

// Trial mods, mods and admins all land on STAFF, so they cannot act on each
// other: disciplining staff is a manager's job. MANAGE_ROLES is what marks a
// manager. It is owner-grant-only (see grantableBits), so nobody reaches this
// level by being promoted into it.
export function moderationLevel(subject: ModerationSubject): number {
  if (isSiteOwner(subject)) return LEVEL.SITE_OWNER;
  if ((subject.permissions & PERMISSIONS.ADMINISTRATOR) !== 0)
    return LEVEL.ADMINISTRATOR;
  if ((subject.permissions & PERMISSIONS.MANAGE_ROLES) !== 0)
    return LEVEL.MANAGER;
  if ((subject.permissions & MODERATOR_PERMISSIONS) !== 0) return LEVEL.STAFF;
  return LEVEL.MEMBER;
}

export function canModerateSubject(
  actor: ModerationSubject,
  target: ModerationSubject,
): { allowed: true } | { allowed: false; error: string } {
  // Owners (the ADMINISTRATOR bit, as isOwner() and the client read it) may act
  // on their own account: granting themselves credits, testing a timeout.
  // Anyone else acting on themselves would be undoing their own discipline.
  if (actor.id === target.id)
    return moderationLevel(actor) >= LEVEL.ADMINISTRATOR
      ? { allowed: true }
      : { allowed: false, error: "You can't moderate yourself" };

  const targetLevel = moderationLevel(target);
  if (moderationLevel(actor) > targetLevel) return { allowed: true };
  if (targetLevel === LEVEL.SITE_OWNER)
    return { allowed: false, error: "You can't moderate the site owner" };
  if (targetLevel === LEVEL.ADMINISTRATOR)
    return { allowed: false, error: "You can't moderate an administrator" };
  if (targetLevel === LEVEL.MANAGER)
    return { allowed: false, error: "You can't moderate a manager" };
  return { allowed: false, error: "You can't moderate a staff member at your level" };
}

export async function canModerateUser(
  actor: { id: string; username: string; badges?: string | null },
  targetId: string,
): Promise<
  | { allowed: true }
  | { allowed: false; status: 403 | 404; error: string }
> {
  const [target] = await db
    .select({ id: users.id, username: users.username, badges: users.badges })
    .from(users)
    .where(eq(users.id, targetId))
    .limit(1);
  if (!target)
    return { allowed: false, status: 404, error: "User not found" };

  const [actorPermissions, targetPermissions] = await Promise.all([
    getEffectivePermissions(actor),
    getEffectivePermissions(target),
  ]);
  const decision = canModerateSubject(
    { ...actor, permissions: actorPermissions },
    { ...target, permissions: targetPermissions },
  );
  return decision.allowed
    ? decision
    : { ...decision, status: 403 };
}

// Everyone at STAFF level or above: holders of any moderation bit through a
// role, plus anyone wearing the OWNER badge. This is the @staff audience and
// who gets to see what the word filter blocked.
// Full users scan (the OWNER badge lives in a JSON column) on every word
// filter hit and every @staff ping; once a minute is plenty.
const STAFF_TTL_MS = 60_000;
let staffCache: { at: number; ids: string[] } | null = null;

export async function staffUserIds(): Promise<string[]> {
  if (staffCache && Date.now() - staffCache.at < STAFF_TTL_MS) return staffCache.ids;
  const ids = await loadStaffUserIds();
  staffCache = { at: Date.now(), ids };
  return ids;
}

export function invalidateStaffUserIds(): void {
  staffCache = null;
}
// Only a write that can change who is staff drops the list: a role edit
// (invalidateAll) here, and role assign/remove in routes/roles.ts by calling
// invalidateStaffUserIds() directly. Listening to every invalidateUser() meant
// any profile edit forced the full users scan again on the next filter hit.
// Anything else (the OWNER badge is only ever set by a script) waits out the TTL.
onInvalidate((userId) => {
  if (userId === null) invalidateStaffUserIds();
});

async function loadStaffUserIds(): Promise<string[]> {
  const staffBits = MODERATOR_PERMISSIONS | PERMISSIONS.ADMINISTRATOR;
  const viaRoles = await db
    .selectDistinct({ id: userRoles.userId })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(sql`(${roles.permissions} & ${staffBits}) != 0`);
  const owners = await db
    .select({ id: users.id })
    .from(users)
    .where(or(like(users.badges, "%OWNER%"), like(users.badges, "%owner%")));
  return [...new Set([...viaRoles, ...owners].map((r) => r.id))];
}
