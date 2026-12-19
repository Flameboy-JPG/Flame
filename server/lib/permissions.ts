import { eq } from "drizzle-orm";
import { trustedIn } from "./trust";
import { LruCache } from "./userCache";
import { db } from "../data/db";
import {
  customBadges,
  roleCustomBadges,
  roles,
  userCustomBadges,
  userRoles,
  users,
} from "../data/schema";


export const PERMISSIONS = {
  ADMINISTRATOR: 1 << 0,
  MANAGE_ROLES: 1 << 1,
  MANAGE_CHANNELS: 1 << 2,
  MANAGE_MESSAGES: 1 << 3,
  KICK_MEMBERS: 1 << 4,
  BAN_MEMBERS: 1 << 5,
  MUTE_MEMBERS: 1 << 6,
  MENTION_EVERYONE: 1 << 7,
  WARN_MEMBERS: 1 << 8,
  MANAGE_REPORTS: 1 << 9,
  CREATE_POLLS: 1 << 10,
  MANAGE_POLLS: 1 << 11,
  /** Read and resolve ban appeals. Split out of BAN_MEMBERS so appeals can be
   * handled by someone who does not also hold the ban hammer. Note that
   * approving an appeal *is* an unban — that is the point of the role, but it
   * does mean this permission can reverse a ban it could not have issued. */
  VIEW_APPEALS: 1 << 12,
  /** Read the staff audit log (staff_log, kind "audit") in the mod panel.
   * Separate from who can see the #logs channel, which is its own view-role
   * setting. The legacy audit_logs table is unrelated and unread. */
  VIEW_AUDIT_LOG: 1 << 13,
  /** Bulk delete via /purge. Split out of MANAGE_MESSAGES so a trial mod can
   * remove one message without being able to wipe a hundred. */
  PURGE_MESSAGES: 1 << 14,
  /** Set a channel's slowmode without MANAGE_CHANNELS, which also creates and
   * deletes channels. Holders are exempt from slowmode themselves, since they
   * could lift it anyway. */
  SET_SLOWMODE: 1 << 15,
  /** Lock and unlock channels, and keep posting in a locked one. A lock used
   * to be ADMINISTRATOR-only; this is what lets a manager lock chat down
   * during a raid without holding every other permission. */
  LOCKDOWN: 1 << 16,
  /** Create, edit and retire shop name tags. */
  MANAGE_SHOP: 1 << 17,
  /** Rename a user and delete an account, subject to the moderation
   * hierarchy. Split off ADMINISTRATOR so the staff guide's Admin tier can
   * hold it without also holding password resets. */
  MANAGE_ACCOUNTS: 1 << 18,
  /** Edit the custom word filter. */
  MANAGE_FILTER: 1 << 19,
  /** Use @staff to page every staff member, e.g. for an announcement. */
  PING_STAFF: 1 << 20,
  /** Force a rename (display or @ name), reset an avatar, and see which
   * accounts share a device. The staff guide's Admin tier: moderator and
   * admin roles hold nearly the same bits, and MANAGE_ACCOUNTS also deletes
   * accounts, so this is the one bit that tells them apart. */
  MANAGE_PROFILES: 1 << 21,
  /** The activity console (cherri://activity) and the last-seen line on
   * profiles. Split off MANAGE_PROFILES so it can be taken from one admin
   * without their profile tools; an owner can also block one person from it
   * whatever their roles grant (users.activity_blocked). */
  VIEW_ACTIVITY: 1 << 22,
  /** See which accounts share a device with someone (the alts lookup). Anyone
   * who can ban holds it whatever their role says (withImpliedPermissions):
   * banning without it just leaves the ban dodgeable. */
  VIEW_ALTS: 1 << 23,
  /** The risk dossier: devices, networks and linked accounts behind an
   * account. What each tier sees of it is decided in one place,
   * shapeDossier() in riskView.ts, never per route. Managers hold it
   * implicitly and may hand it to a role: a holder below them reads the
   * Admin tier, where IPs and device ids are masked refs, so delegating it
   * cannot spread the raw values (those stay owner-only in shapeDossier). */
  VIEW_RISK: 1 << 24,
  /** Grant, revoke or reset someone's trusted status (images, GIFs,
   * trusted-only channels). Split out of BAN_MEMBERS so a role can manage
   * trust without the ban hammer, or ban without deciding trust. */
  MANAGE_TRUST: 1 << 25,
  /** Give and remove custom badges on one user. Split out of MANAGE_ROLES so
   * the Admin tier can tag people without editing roles; managers hold it
   * implicitly. */
  MANAGE_BADGES: 1 << 26,
  /** The standalone device and network tools: hardware bans and their
   * exemptions, the IP allowlist, IP checks and blocked sign-ups. Split out
   * of BAN_MEMBERS; an account ban still takes its devices with it. */
  MANAGE_NETWORK_BANS: 1 << 27,
  /** Set someone's password. Whoever holds it can sign in as that account,
   * so managers hold it implicitly and only an owner can put it on a role.
   * Bits stop at 30: the masks are 32-bit signed ints. */
  RESET_PASSWORDS: 1 << 28,
  /** Open the flagged-DM queue and read the excerpts the word filter kept
   * from a direct message. Reading a flag is not reading the conversation:
   * only the flagged lines are kept. */
  VIEW_DM_FLAGS: 1 << 29,
  /** Read any direct or group chat, not just flagged lines. Managers hold it
   * implicitly, and only an owner can put it on a role: a role holder
   * below the manager tier must not be able to read private conversations. */
  VIEW_CONVERSATIONS: 1 << 30,
} as const;

export type PermissionName = keyof typeof PERMISSIONS;

// Any of these makes someone staff. Defined here, not beside moderationLevel()
// which reads it: trust.ts needs it and this file needs trust.ts, and a
// constant built from PERMISSIONS in a third module is read before
// PERMISSIONS exists when this one loads first.
export const MODERATOR_PERMISSIONS =
  PERMISSIONS.MANAGE_ROLES |
  PERMISSIONS.MANAGE_CHANNELS |
  PERMISSIONS.MANAGE_MESSAGES |
  PERMISSIONS.KICK_MEMBERS |
  PERMISSIONS.BAN_MEMBERS |
  PERMISSIONS.MUTE_MEMBERS |
  PERMISSIONS.WARN_MEMBERS |
  PERMISSIONS.MANAGE_REPORTS |
  PERMISSIONS.MANAGE_POLLS |
  PERMISSIONS.VIEW_APPEALS |
  PERMISSIONS.PURGE_MESSAGES |
  PERMISSIONS.SET_SLOWMODE |
  PERMISSIONS.LOCKDOWN |
  PERMISSIONS.MANAGE_ACCOUNTS |
  PERMISSIONS.MANAGE_FILTER |
  PERMISSIONS.MANAGE_PROFILES |
  PERMISSIONS.VIEW_ACTIVITY |
  PERMISSIONS.VIEW_ALTS |
  PERMISSIONS.VIEW_RISK |
  PERMISSIONS.MANAGE_TRUST |
  PERMISSIONS.MANAGE_BADGES |
  PERMISSIONS.MANAGE_NETWORK_BANS |
  PERMISSIONS.RESET_PASSWORDS |
  PERMISSIONS.VIEW_DM_FLAGS |
  PERMISSIONS.VIEW_CONVERSATIONS;

// Everything a manager gets for free by being a manager. These are tier
// powers, not role toggles: MANAGE_ROLES marks the tier (see moderationLevel),
// so folding them in here means no role needs editing when one is added, and
// a manager cannot end up without them.
export const MANAGER_IMPLIED =
  PERMISSIONS.MANAGE_SHOP |
  PERMISSIONS.MANAGE_ACCOUNTS |
  PERMISSIONS.MANAGE_FILTER |
  PERMISSIONS.PING_STAFF |
  PERMISSIONS.MANAGE_PROFILES |
  PERMISSIONS.VIEW_ACTIVITY |
  PERMISSIONS.VIEW_RISK |
  PERMISSIONS.MANAGE_BADGES |
  PERMISSIONS.RESET_PASSWORDS |
  PERMISSIONS.VIEW_DM_FLAGS |
  PERMISSIONS.VIEW_CONVERSATIONS;

export const ALL_PERMISSIONS = Object.values(PERMISSIONS).reduce(
  (a, b) => a | b,
  0,
);


export const ASSIGNABLE_BADGES = [
  "ADMIN",
  "MODERATOR",
  "STAFF",
  "SUPPORT",
  "DEVELOPER",
  "DEV",
  "VERIFIED",
  "PREMIUM",
  "PLUS",
  "CHERRI+",
  "BETA",
  "VIP",
] as const;

// Badges that grant Cherri Plus perks (image uploads, screen share, animated
// pfps, etc). Badges are otherwise cosmetic — this is the one place that
// treats a badge as an entitlement, so keep every Plus-gated feature reading
// from here instead of re-deriving its own badge list.
export const PLUS_BADGES = new Set(["PREMIUM", "PLUS", "CHERRI+", "OWNER"]);

export function isPlusUser(badges: string | string[] | null | undefined): boolean {
  const list = Array.isArray(badges) ? badges : parseBadges(badges);
  return list.some(
    (badge) => typeof badge === "string" && PLUS_BADGES.has(badge.trim().toUpperCase()),
  );
}

// Unlike getEffectiveBadges (which only surfaces badges from a user's single
// highest-position role, for cosmetic display), Plus entitlement checks every
// role a user holds — a Plus role shouldn't stop granting perks just because
// the user also has a higher-ranked Admin/Mod role.
const STRIPE_ACTIVE_STATUSES = new Set(["active", "trialing"]);

// A live Stripe subscription counts the same as a day-pass: status must be
// active/trialing AND the current period must not have ended. When a sub is
// canceled the period end simply stops moving forward, so perks lapse on
// their own without a cleanup job.
//
// The status is the primary gate — Stripe sends customer.subscription.updated
// /.deleted the moment a sub stops being active, so a lapsed sub fails on
// status alone. The period end is only a backstop for a webhook we never
// received. That means a missing period end must NOT deny a subscriber whose
// status still says active: the stored shape of current_period_end has moved
// between Stripe API versions, and reading it as "expired" silently billed
// people while withholding every perk. Absent a period end, trust the status.
export function stripeGrantIsLive(row?: {
  stripeStatus: string | null;
  stripePeriodEnd: string | null;
} | null): boolean {
  if (!row?.stripeStatus || !STRIPE_ACTIVE_STATUSES.has(row.stripeStatus)) return false;
  if (!row.stripePeriodEnd) return true;
  return new Date(row.stripePeriodEnd).getTime() > Date.now();
}

// Every Cherri Plus perk is free for everyone, so the entitlement funnel now
// grants unconditionally. isPlusUser() above stays an honest badge check --
// the member list, presence payloads and the moderation search filter
// (is:plus / is:free) still need to report who actually holds the badge.
//
// Set this to false to restore badge / day-pass / Stripe gating; the original
// lookups below are untouched and resume working as soon as it is.
const PLUS_PERKS_ARE_FREE = true;

export async function hasPlusEntitlement(user: {
  id: string;
  badges?: string | null;
}): Promise<boolean> {
  if (PLUS_PERKS_ARE_FREE) return true;
  if (isPlusUser(user.badges)) return true;

  // Purchased day-passes count too — plusUntil is a timestamp on users.
  const [row] = await db
    .select({
      plusUntil: users.plusUntil,
      stripeStatus: users.stripeStatus,
      stripePeriodEnd: users.stripePeriodEnd,
    })
    .from(users)
    .where(eq(users.id, user.id))
    .limit(1);
  if (row?.plusUntil && new Date(row.plusUntil).getTime() > Date.now())
    return true;
  if (stripeGrantIsLive(row)) return true;

  const roleRows = await db
    .select({ badges: roles.badges })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(eq(userRoles.userId, user.id));

  return roleRows.some((r) => isPlusUser(r.badges));
}


// Keep in sync with BADGE_ICON_OPTIONS in src/components/Badges.tsx — the
// stored value is a lucide-react icon name, resolved to a component client-side.
export const ALLOWED_BADGE_ICONS = new Set([
  "Sparkles", "Star", "Crown", "Trophy", "Award", "Gem", "Rocket", "Zap",
  "Flame", "Heart", "ShieldCheck", "Wrench", "Code2", "TestTube", "Bug",
  "Ghost", "PartyPopper", "BadgeCheck",
]);

export const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export type CustomBadgeRef = {
  custom: true;
  id: number;
  title: string;
  icon: string | null;
  color: string | null;
};
export type BadgeEntry = string | CustomBadgeRef;

// Custom tags (given by staff or carried by a role) and shop name tags share
// this many places beside a name. Role chips (Admin, Plus) are not counted.
export const MAX_NAME_TAGS = 2;

/**
 * Drops custom tags past MAX_NAME_TAGS, keeping the ones made first. Both
 * badge merges end with this, so no way of handing tags out (a direct grant,
 * a role's badges, a row written by hand) can put more on a name. Lowest id
 * rather than list order because the two merges list them differently.
 */
export function capCustomTags(list: BadgeEntry[]): BadgeEntry[] {
  const ids = new Set(list.flatMap((b) => (typeof b === "string" ? [] : [b.id])));
  const keep = new Set([...ids].sort((x, y) => x - y).slice(0, MAX_NAME_TAGS));
  // delete() is true once per id, so a tag held directly and through the role
  // also draws once.
  return list.filter((b) => typeof b === "string" || keep.delete(b.id));
}

export function parseBadges(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
}


export function sanitizeRoleBadges(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const allowed = new Set<string>(ASSIGNABLE_BADGES);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input) {
    const b = String(raw).trim().toUpperCase();
    if (allowed.has(b) && !seen.has(b)) {
      seen.add(b);
      out.push(b);
    }
  }
  return out;
}


// The manager tier is whoever holds MANAGE_ROLES (see moderationLevel), so its
// tag is derived from that bit rather than ticked on a role: it can't drift
// from the tier, and like OWNER it stays out of ASSIGNABLE_BADGES, so no role
// can hand out the tag without the power. `roleBits` is every role the user
// holds OR-ed together, as the tier is, not just the top one.
//
// Owners are skipped, since they already wear OWNER. And it is only a default:
// a custom badge titled "Manager" is the owner choosing their own icon and
// color, and showing both would read as two ranks.
//
// Shared because badges are built in two places that must agree: below, and
// the bulk /api/users/list in routes/, which is what chat messages and the
// member list actually read.
export function wearsManagerBadge(roleBits: number, badges: BadgeEntry[]): boolean {
  if ((roleBits & PERMISSIONS.MANAGE_ROLES) === 0) return false;
  if ((roleBits & PERMISSIONS.ADMINISTRATOR) !== 0) return false;
  return !badges.some(
    (b) => typeof b !== "string" && b.title.trim().toUpperCase() === "MANAGER",
  );
}


// Badges are purely cosmetic tags — they never grant permissions. Permissions
// come exclusively from a user's assigned roles (see getEffectivePermissions).
//
// Role-granted badges only come from the user's single HIGHEST-position role
// (mirrors the existing "top role wins" behavior for username color in
// /api/roles/colors) — e.g. if you hold both Moderator and Jr Mod, only
// Moderator's badges show, not both stacked. Badges set directly on the user
// (users.badges — OWNER, BANNED, manually-granted tags) always show regardless.
// Four queries per call, called on every send and every /api/auth/me. Cached
// per user; every write to badges, roles, custom badges or entitlements goes
// through invalidateUser()/invalidateAll() in userCache.ts.
const badgesCache = new LruCache<BadgeEntry[]>("badges");

export function getEffectiveBadges(user: {
  id: string;
  badges?: string | null;
}): Promise<BadgeEntry[]> {
  return badgesCache.getOrLoad(user.id, () => loadEffectiveBadges(user));
}

async function loadEffectiveBadges(user: {
  id: string;
  badges?: string | null;
}): Promise<BadgeEntry[]> {
  const seen = new Set<string>();
  let out: BadgeEntry[] = [];
  const add = (b: string) => {
    const k = b.trim().toUpperCase();
    if (k && !seen.has(k)) {
      seen.add(k);
      out.push(k);
    }
  };
  for (const b of parseBadges(user.badges)) add(b);

  // A live day-pass or Stripe subscription surfaces as a synthetic PLUS badge
  // so every client-side "is this user Plus?" check (which reads badges)
  // treats subscribers the same as permanently-badged users.
  const [row] = await db
    .select({
      plusUntil: users.plusUntil,
      stripeStatus: users.stripeStatus,
      stripePeriodEnd: users.stripePeriodEnd,
    })
    .from(users)
    .where(eq(users.id, user.id))
    .limit(1);
  if (row?.plusUntil && new Date(row.plusUntil).getTime() > Date.now()) {
    add("PLUS");
  }
  if (stripeGrantIsLive(row)) {
    add("PLUS");
  }

  // Custom badges granted directly to this user (not via a role) always show,
  // same as the manual string badges above — see userCustomBadges.
  const userCustomRows = await db
    .select({
      id: customBadges.id,
      title: customBadges.title,
      icon: customBadges.icon,
      color: customBadges.color,
    })
    .from(userCustomBadges)
    .innerJoin(customBadges, eq(customBadges.id, userCustomBadges.badgeId))
    .where(eq(userCustomBadges.userId, user.id));
  for (const c of userCustomRows)
    out.push({ custom: true, id: c.id, title: c.title, icon: c.icon, color: c.color });

  const roleRows = await db
    .select({
      id: roles.id,
      badges: roles.badges,
      position: roles.position,
      permissions: roles.permissions,
    })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(eq(userRoles.userId, user.id));

  let roleBits = 0;
  for (const r of roleRows) roleBits |= r.permissions;

  // First in the list: it draws as a checkmark and belongs against the name.
  const [trusted] = await trustedIn([user.id], new Map([[user.id, roleBits]]));
  if (trusted && !seen.has("TRUSTED")) out.unshift("TRUSTED");

  let topRole: (typeof roleRows)[number] | null = null;
  for (const r of roleRows) if (!topRole || r.position > topRole.position) topRole = r;
  if (!topRole) return capCustomTags(out);

  for (const b of parseBadges(topRole.badges)) add(b);

  const customRows = await db
    .select({
      id: customBadges.id,
      title: customBadges.title,
      icon: customBadges.icon,
      color: customBadges.color,
    })
    .from(roleCustomBadges)
    .innerJoin(customBadges, eq(customBadges.id, roleCustomBadges.badgeId))
    .where(eq(roleCustomBadges.roleId, topRole.id));
  for (const c of customRows)
    out.push({ custom: true, id: c.id, title: c.title, icon: c.icon, color: c.color });

  // Before the Manager check: a custom "Manager" tag the cap drops must not
  // also hide the default one.
  out = capCustomTags(out);
  if (wearsManagerBadge(roleBits, out)) add("MANAGER");

  return out;
}


const permissionsCache = new LruCache<number>("permissions");

export function getEffectivePermissions(user: {
  id: string;
  badges?: string | null;
}): Promise<number> {
  return permissionsCache.getOrLoad(user.id, () => loadEffectivePermissions(user));
}

async function loadEffectivePermissions(user: {
  id: string;
  badges?: string | null;
}): Promise<number> {
  let bits = 0;
  const rows = await db
    .select({ perms: roles.permissions })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(eq(userRoles.userId, user.id));
  for (const r of rows) bits |= r.perms;

  if (bits & PERMISSIONS.ADMINISTRATOR) return ALL_PERMISSIONS;
  bits = withImpliedPermissions(bits);
  if (bits & PERMISSIONS.VIEW_ACTIVITY) {
    // Roles only add bits, so taking the console from one admin who shares a
    // role with others needs a per-person switch. Applied here, it reaches
    // every server check and the client's own copy of its permissions.
    const [row] = await db
      .select({ blocked: users.activityBlocked })
      .from(users)
      .where(eq(users.id, user.id))
      .limit(1);
    if (row?.blocked) bits &= ~PERMISSIONS.VIEW_ACTIVITY;
  }
  return bits;
}

export function withImpliedPermissions(bits: number): number {
  if ((bits & PERMISSIONS.MANAGE_ROLES) !== 0) bits |= MANAGER_IMPLIED;
  if ((bits & PERMISSIONS.BAN_MEMBERS) !== 0) bits |= PERMISSIONS.VIEW_ALTS;
  return bits;
}


export function can(bits: number, perm: number): boolean {
  return (bits & PERMISSIONS.ADMINISTRATOR) !== 0 || (bits & perm) !== 0;
}

// Whether a channel's post/view roles are waived for these bits. Not
// MANAGE_CHANNELS: that is an ordinary staff bit, so keying on it let every
// admin into a channel set to managers only. Only the manager tier and above
// sit over the roles a channel names.
export function bypassesChannelRoles(bits: number): boolean {
  return (bits & (PERMISSIONS.ADMINISTRATOR | PERMISSIONS.MANAGE_ROLES)) !== 0;
}


// Bits only an owner may put on a role. These are the manager tier's own
// powers: a manager able to hand out MANAGE_ROLES would be minting managers,
// and ADMINISTRATOR on a role is a new owner.
//
// MANAGE_ACCOUNTS is deliberately not here: a manager holds it implicitly and
// is the one who decides which Admin roles get it too.
export const OWNER_GRANT_ONLY =
  PERMISSIONS.ADMINISTRATOR |
  PERMISSIONS.MANAGE_ROLES |
  PERMISSIONS.MENTION_EVERYONE |
  PERMISSIONS.LOCKDOWN |
  PERMISSIONS.MANAGE_SHOP |
  PERMISSIONS.MANAGE_FILTER |
  PERMISSIONS.PING_STAFF |
  PERMISSIONS.RESET_PASSWORDS |
  PERMISSIONS.VIEW_CONVERSATIONS;

// What `myBits` may create, edit, delete or assign on a role. Without this a
// MANAGE_ROLES holder could mint a role carrying any bit, ADMINISTRATOR
// included, and hand it to a second account.
export function grantableBits(myBits: number): number {
  return (myBits & PERMISSIONS.ADMINISTRATOR) !== 0
    ? ALL_PERMISSIONS
    : myBits & ~OWNER_GRANT_ONLY;
}


// What `myBits` may assign to someone, as opposed to put on a role. Handing a
// person a role the owner already made mints no power: the staff tiers' bits
// live on their roles, and a manager's own role is lean, so asking the
// manager to hold every bit of a Trial Mod role locked them out of granting
// it. The owner-only bits stay out of reach, as for any other grant.
export function assignableBits(myBits: number): number {
  if ((myBits & PERMISSIONS.ADMINISTRATOR) !== 0) return ALL_PERMISSIONS;
  return (myBits & PERMISSIONS.MANAGE_ROLES) !== 0
    ? ALL_PERMISSIONS & ~OWNER_GRANT_ONLY
    : grantableBits(myBits);
}


// "Owner-only" actions (coin adjustments, the bulk account routes) are
// gated on the ADMINISTRATOR bit rather than a new role concept — this system
// has no separate owner flag, and ADMINISTRATOR already means unrestricted
// authority (see getEffectivePermissions/getUserRank).
export async function isOwner(user: {
  id: string;
  badges?: string | null;
}): Promise<boolean> {
  return can(await getEffectivePermissions(user), PERMISSIONS.ADMINISTRATOR);
}


export async function getUserRank(user: {
  id: string;
  badges?: string | null;
}): Promise<number> {
  if (can(await getEffectivePermissions(user), PERMISSIONS.ADMINISTRATOR))
    return Number.POSITIVE_INFINITY;
  const rows = await db
    .select({ position: roles.position })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(eq(userRoles.userId, user.id));
  let max = Number.NEGATIVE_INFINITY;
  for (const r of rows) if (r.position > max) max = r.position;
  return max;
}
