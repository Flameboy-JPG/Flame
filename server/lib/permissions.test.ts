import { expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { eq, inArray } from "drizzle-orm";
import { db } from "../data/db";
import { roles, userRoles, users } from "../data/schema";
import {
  ALL_PERMISSIONS,
  MANAGER_IMPLIED,
  MODERATOR_PERMISSIONS,
  OWNER_GRANT_ONLY,
  PERMISSIONS,
  assignableBits,
  can,
  getEffectivePermissions,
  grantableBits,
  wearsManagerBadge,
  withImpliedPermissions,
} from "./permissions";

const manager =
  PERMISSIONS.MANAGE_ROLES |
  PERMISSIONS.MENTION_EVERYONE |
  PERMISSIONS.BAN_MEMBERS |
  PERMISSIONS.MUTE_MEMBERS;

test("an owner can grant every permission", () => {
  expect(grantableBits(PERMISSIONS.ADMINISTRATOR)).toBe(ALL_PERMISSIONS);
  // getEffectivePermissions hands owners ALL_PERMISSIONS, not the bare bit.
  expect(grantableBits(ALL_PERMISSIONS)).toBe(ALL_PERMISSIONS);
});

test("everyone else grants only what they hold, minus the owner-only bits", () => {
  expect(grantableBits(manager)).toBe(
    PERMISSIONS.BAN_MEMBERS | PERMISSIONS.MUTE_MEMBERS,
  );
  expect(grantableBits(manager) & OWNER_GRANT_ONLY).toBe(0);
  expect(grantableBits(0)).toBe(0);
});

test("the role routes' mask catches a role a manager must not touch", () => {
  const blocked = (rolePerms: number) =>
    (rolePerms & ~grantableBits(manager)) !== 0;
  expect(blocked(PERMISSIONS.ADMINISTRATOR)).toBe(true);
  expect(blocked(PERMISSIONS.MANAGE_ROLES)).toBe(true);
  // Even a manager who holds LOCKDOWN can't pass it on.
  expect(blocked(PERMISSIONS.LOCKDOWN)).toBe(true);
  expect(grantableBits(manager | PERMISSIONS.LOCKDOWN) & PERMISSIONS.LOCKDOWN).toBe(0);
  expect(blocked(PERMISSIONS.KICK_MEMBERS)).toBe(true);
  expect(blocked(PERMISSIONS.BAN_MEMBERS)).toBe(false);
  // What `permissions: -1` masks down to in POST /api/roles: every bit.
  expect(blocked(-1 & ALL_PERMISSIONS)).toBe(true);
});

test("the manager tag follows MANAGE_ROLES, skips owners, and yields to a custom one", () => {
  expect(wearsManagerBadge(manager, [])).toBe(true);
  expect(wearsManagerBadge(manager, ["ADMIN"])).toBe(true);
  expect(wearsManagerBadge(PERMISSIONS.BAN_MEMBERS, [])).toBe(false);
  expect(wearsManagerBadge(0, [])).toBe(false);
  // Owners resolve to every bit, MANAGE_ROLES included, and already wear OWNER.
  expect(wearsManagerBadge(ALL_PERMISSIONS, [])).toBe(false);
  const custom = (title: string) => ({ custom: true as const, id: 1, title, icon: null, color: null });
  expect(wearsManagerBadge(manager, [custom(" manager ")])).toBe(false);
  expect(wearsManagerBadge(manager, [custom("Femboy")])).toBe(true);
});

test("managers hold Manage Profiles and can hand it to the Admin tier", () => {
  const effective = withImpliedPermissions(manager);
  expect(effective & PERMISSIONS.MANAGE_PROFILES).toBe(PERMISSIONS.MANAGE_PROFILES);
  expect(grantableBits(effective) & PERMISSIONS.MANAGE_PROFILES).toBe(PERMISSIONS.MANAGE_PROFILES);
  expect(withImpliedPermissions(PERMISSIONS.BAN_MEMBERS) & PERMISSIONS.MANAGE_PROFILES).toBe(0);
});

test("managers get the activity console without it being on a role", () => {
  expect(withImpliedPermissions(PERMISSIONS.MANAGE_ROLES) & PERMISSIONS.VIEW_ACTIVITY).toBeTruthy();
});

test("an owner's block takes the console from one person but never from an owner", async () => {
  const now = new Date().toISOString();
  const [admin] = await db
    .insert(roles)
    .values({ name: "perm-test admin", permissions: PERMISSIONS.MANAGE_PROFILES | PERMISSIONS.VIEW_ACTIVITY, createdAt: now })
    .returning({ id: roles.id });
  const [owner] = await db
    .insert(roles)
    .values({ name: "perm-test owner", permissions: PERMISSIONS.ADMINISTRATOR, createdAt: now })
    .returning({ id: roles.id });
  const make = async (roleId: number, activityBlocked: boolean) => {
    const id = `perm-test-${randomBytes(6).toString("hex")}`;
    await db.insert(users).values({
      id,
      username: `pt_${randomBytes(6).toString("hex")}`,
      passwordHash: "unused",
      display: "Permission Test",
      pfp: "",
      badges: "[]",
      activityBlocked,
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(userRoles).values({ userId: id, roleId });
    return id;
  };
  const open = await make(admin.id, false);
  const blocked = await make(admin.id, true);
  const blockedOwner = await make(owner.id, true);
  try {
    const perms = async (id: string) => getEffectivePermissions({ id });
    expect(can(await perms(open), PERMISSIONS.VIEW_ACTIVITY)).toBe(true);
    expect(can(await perms(blocked), PERMISSIONS.VIEW_ACTIVITY)).toBe(false);
    // The block only touches the console; the rest of the role still applies.
    expect(can(await perms(blocked), PERMISSIONS.MANAGE_PROFILES)).toBe(true);
    expect(can(await perms(blockedOwner), PERMISSIONS.VIEW_ACTIVITY)).toBe(true);
  } finally {
    // The database does not enforce foreign keys, so deleting the users
    // leaves their role assignments behind unless they are deleted too.
    await db.delete(userRoles).where(inArray(userRoles.userId, [open, blocked, blockedOwner]));
    await db.delete(users).where(inArray(users.id, [open, blocked, blockedOwner]));
    await db.delete(roles).where(eq(roles.id, admin.id));
    await db.delete(roles).where(eq(roles.id, owner.id));
  }
});

test("anyone who can ban also gets the alts lookup, whatever the role says", () => {
  expect(withImpliedPermissions(PERMISSIONS.BAN_MEMBERS) & PERMISSIONS.VIEW_ALTS).toBe(PERMISSIONS.VIEW_ALTS);
  expect(withImpliedPermissions(PERMISSIONS.MUTE_MEMBERS) & PERMISSIONS.VIEW_ALTS).toBe(0);
  // Still a toggle for roles that don't ban.
  expect(withImpliedPermissions(PERMISSIONS.VIEW_ALTS) & PERMISSIONS.VIEW_ALTS).toBe(PERMISSIONS.VIEW_ALTS);
});

test("the risk dossier is a staff bit, implied for managers, who can grant it", () => {
  expect(PERMISSIONS.VIEW_RISK).toBe(1 << 24);
  expect(MODERATOR_PERMISSIONS & PERMISSIONS.VIEW_RISK).toBe(PERMISSIONS.VIEW_RISK);
  expect(MANAGER_IMPLIED & PERMISSIONS.VIEW_RISK).toBe(PERMISSIONS.VIEW_RISK);
  expect(withImpliedPermissions(PERMISSIONS.MANAGE_ROLES) & PERMISSIONS.VIEW_RISK).toBe(PERMISSIONS.VIEW_RISK);
  // Banning does not open the dossier, unlike the alts lookup.
  expect(withImpliedPermissions(PERMISSIONS.BAN_MEMBERS) & PERMISSIONS.VIEW_RISK).toBe(0);
  // A manager hands it to roles: with it owner-only, no manager could assign
  // or edit any staff role that carried it.
  expect(OWNER_GRANT_ONLY & PERMISSIONS.VIEW_RISK).toBe(0);
  expect(grantableBits(withImpliedPermissions(manager)) & PERMISSIONS.VIEW_RISK).toBe(PERMISSIONS.VIEW_RISK);
  // A staffer who holds it without the manager tier still can't hand roles out at all.
  expect(can(PERMISSIONS.VIEW_RISK, PERMISSIONS.MANAGE_ROLES)).toBe(false);
  expect(grantableBits(PERMISSIONS.ADMINISTRATOR) & PERMISSIONS.VIEW_RISK).toBe(PERMISSIONS.VIEW_RISK);
  expect(ALL_PERMISSIONS & PERMISSIONS.VIEW_RISK).toBe(PERMISSIONS.VIEW_RISK);
});

test("DM oversight: flag review is a staff bit; reading conversations is manager-implied and owner-grant-only", () => {
  expect(PERMISSIONS.VIEW_DM_FLAGS).toBe(1 << 29);
  expect(PERMISSIONS.VIEW_CONVERSATIONS).toBe(1 << 30);
  expect(MODERATOR_PERMISSIONS & PERMISSIONS.VIEW_DM_FLAGS).toBe(PERMISSIONS.VIEW_DM_FLAGS);
  expect(MODERATOR_PERMISSIONS & PERMISSIONS.VIEW_CONVERSATIONS).toBe(PERMISSIONS.VIEW_CONVERSATIONS);
  // Flag review is for a moderator's role to grant; it is not implied for managers.
  expect(MANAGER_IMPLIED & PERMISSIONS.VIEW_DM_FLAGS).toBe(PERMISSIONS.VIEW_DM_FLAGS);
  expect(MANAGER_IMPLIED & PERMISSIONS.VIEW_CONVERSATIONS).toBe(PERMISSIONS.VIEW_CONVERSATIONS);
  expect(withImpliedPermissions(PERMISSIONS.MANAGE_ROLES) & PERMISSIONS.VIEW_CONVERSATIONS).toBe(PERMISSIONS.VIEW_CONVERSATIONS);
  expect(withImpliedPermissions(PERMISSIONS.BAN_MEMBERS) & PERMISSIONS.VIEW_CONVERSATIONS).toBe(0);
  expect(OWNER_GRANT_ONLY & PERMISSIONS.VIEW_CONVERSATIONS).toBe(PERMISSIONS.VIEW_CONVERSATIONS);
  expect(OWNER_GRANT_ONLY & PERMISSIONS.VIEW_DM_FLAGS).toBe(0);
  // A manager cannot put reading conversations on a role, even holding it.
  expect(grantableBits(manager | PERMISSIONS.VIEW_CONVERSATIONS) & PERMISSIONS.VIEW_CONVERSATIONS).toBe(0);
  expect(grantableBits(manager | PERMISSIONS.VIEW_DM_FLAGS) & PERMISSIONS.VIEW_DM_FLAGS).toBe(PERMISSIONS.VIEW_DM_FLAGS);
  expect(grantableBits(PERMISSIONS.ADMINISTRATOR) & PERMISSIONS.VIEW_CONVERSATIONS).toBe(PERMISSIONS.VIEW_CONVERSATIONS);
  expect(ALL_PERMISSIONS & PERMISSIONS.VIEW_CONVERSATIONS).toBe(PERMISSIONS.VIEW_CONVERSATIONS);
});

test("the client carries the same bits, and a Roles-tab row with text for each", async () => {
  const client = await import("../../src/lib/permissions");
  expect(client.PERMISSIONS).toEqual(PERMISSIONS);
  expect(client.MODERATOR_PERMISSIONS).toBe(MODERATOR_PERMISSIONS);
  expect(client.PERMISSION_LIST.map((p) => p.key as string).sort()).toEqual(Object.keys(PERMISSIONS).sort());
  for (const p of client.PERMISSION_LIST) {
    expect(p.label).toBeTruthy();
    expect(p.desc).toBeTruthy();
  }
  const risk = client.PERMISSION_LIST.find((p) => p.key === "VIEW_RISK");
  expect(risk?.label).toBe("View risk data");
  expect(risk?.desc).toContain("risk dossier");
});

test("trust and device bans are their own bits, kept apart from banning", () => {
  expect(PERMISSIONS.MANAGE_TRUST).toBe(1 << 25);
  expect(PERMISSIONS.MANAGE_NETWORK_BANS).toBe(1 << 27);
  // Neither rides along with BAN_MEMBERS: the boot backfill put them on roles
  // once, so an owner can take them back off.
  expect(withImpliedPermissions(PERMISSIONS.BAN_MEMBERS) & PERMISSIONS.MANAGE_TRUST).toBe(0);
  expect(withImpliedPermissions(PERMISSIONS.BAN_MEMBERS) & PERMISSIONS.MANAGE_NETWORK_BANS).toBe(0);
  expect(can(PERMISSIONS.MANAGE_TRUST, PERMISSIONS.BAN_MEMBERS)).toBe(false);
  for (const bit of [PERMISSIONS.MANAGE_TRUST, PERMISSIONS.MANAGE_NETWORK_BANS]) {
    expect(MODERATOR_PERMISSIONS & bit).toBe(bit);
    expect(OWNER_GRANT_ONLY & bit).toBe(0);
    // A manager who holds one can hand it on.
    expect(grantableBits(manager | bit) & bit).toBe(bit);
  }
});

test("badges and password resets come off Manage Roles but stay with managers", () => {
  expect(PERMISSIONS.MANAGE_BADGES).toBe(1 << 26);
  expect(PERMISSIONS.RESET_PASSWORDS).toBe(1 << 28);
  for (const bit of [PERMISSIONS.MANAGE_BADGES, PERMISSIONS.RESET_PASSWORDS]) {
    expect(MODERATOR_PERMISSIONS & bit).toBe(bit);
    expect(withImpliedPermissions(PERMISSIONS.MANAGE_ROLES) & bit).toBe(bit);
    // On its own it is not the manager tier.
    expect(withImpliedPermissions(bit) & PERMISSIONS.MANAGE_ROLES).toBe(0);
  }
  // Badges can go to the Admin tier from a manager; password resets only from an owner.
  expect(grantableBits(withImpliedPermissions(manager)) & PERMISSIONS.MANAGE_BADGES).toBe(PERMISSIONS.MANAGE_BADGES);
  expect(OWNER_GRANT_ONLY & PERMISSIONS.RESET_PASSWORDS).toBe(PERMISSIONS.RESET_PASSWORDS);
  expect(grantableBits(withImpliedPermissions(manager)) & PERMISSIONS.RESET_PASSWORDS).toBe(0);
  expect(grantableBits(PERMISSIONS.ADMINISTRATOR) & PERMISSIONS.RESET_PASSWORDS).toBe(PERMISSIONS.RESET_PASSWORDS);
});

test("a manager may assign any role without the owner-only bits, whatever their own role holds", () => {
  const lean = PERMISSIONS.MANAGE_ROLES;
  expect(assignableBits(lean)).toBe(ALL_PERMISSIONS & ~OWNER_GRANT_ONLY);
  expect(assignableBits(lean) & PERMISSIONS.MUTE_MEMBERS).toBe(PERMISSIONS.MUTE_MEMBERS);
  expect(assignableBits(lean) & OWNER_GRANT_ONLY).toBe(0);
  // Creating and editing a role is still held-bits only.
  expect(grantableBits(lean) & PERMISSIONS.MUTE_MEMBERS).toBe(0);
  expect(assignableBits(PERMISSIONS.ADMINISTRATOR)).toBe(ALL_PERMISSIONS);
  // Without Manage Roles it falls back to what they hold.
  expect(assignableBits(PERMISSIONS.MUTE_MEMBERS)).toBe(PERMISSIONS.MUTE_MEMBERS);
});

test("a manager may assign any role without the owner-only bits, whatever their own role holds", () => {
  const lean = PERMISSIONS.MANAGE_ROLES;
  expect(assignableBits(lean)).toBe(ALL_PERMISSIONS & ~OWNER_GRANT_ONLY);
  expect(assignableBits(lean) & PERMISSIONS.MUTE_MEMBERS).toBe(PERMISSIONS.MUTE_MEMBERS);
  expect(assignableBits(lean) & OWNER_GRANT_ONLY).toBe(0);
  // Creating and editing a role is still held-bits only.
  expect(grantableBits(lean) & PERMISSIONS.MUTE_MEMBERS).toBe(0);
  expect(assignableBits(PERMISSIONS.ADMINISTRATOR)).toBe(ALL_PERMISSIONS);
  // Without Manage Roles it falls back to what they hold.
  expect(assignableBits(PERMISSIONS.MUTE_MEMBERS)).toBe(PERMISSIONS.MUTE_MEMBERS);
});

test("every bit fits a 32-bit signed mask", () => {
  for (const bit of Object.values(PERMISSIONS)) expect(bit).toBeLessThanOrEqual(1 << 30);
  expect(ALL_PERMISSIONS).toBeGreaterThan(0);
});

test("the boot backfill copies the same bits", async () => {
  const { SPLIT_PERMISSIONS } = await import("../db/migrate");
  expect(SPLIT_PERMISSIONS.BAN_MEMBERS).toBe(PERMISSIONS.BAN_MEMBERS);
  expect(SPLIT_PERMISSIONS.MANAGE_TRUST).toBe(PERMISSIONS.MANAGE_TRUST);
  expect(SPLIT_PERMISSIONS.MANAGE_NETWORK_BANS).toBe(PERMISSIONS.MANAGE_NETWORK_BANS);
});
