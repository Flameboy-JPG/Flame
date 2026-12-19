import { expect, test } from "bun:test";
import { PERMISSIONS } from "./permissions";
import {
  LEVEL,
  MODERATOR_PERMISSIONS,
  canModerateSubject,
  moderationLevel,
} from "./moderationHierarchy";

const member = { id: "member", username: "member", badges: "[]", permissions: 0 };
const moderator = {
  id: "mod",
  username: "mod",
  badges: "[]",
  permissions: PERMISSIONS.BAN_MEMBERS,
};
const trialMod = {
  id: "trial",
  username: "trial",
  badges: "[]",
  permissions: PERMISSIONS.WARN_MEMBERS | PERMISSIONS.MUTE_MEMBERS,
};
// The staff guide's "Admin": experienced staff, but no ADMINISTRATOR bit.
const adminTier = {
  id: "admin-tier",
  username: "admin-tier",
  badges: "[]",
  permissions:
    PERMISSIONS.BAN_MEMBERS |
    PERMISSIONS.VIEW_APPEALS |
    PERMISSIONS.MANAGE_CHANNELS,
};
const manager = {
  id: "manager",
  username: "manager",
  badges: "[]",
  permissions: PERMISSIONS.MANAGE_ROLES | PERMISSIONS.BAN_MEMBERS,
};
const otherManager = { ...manager, id: "manager-2", username: "manager-2" };
const administrator = {
  id: "admin",
  username: "admin",
  badges: "[]",
  permissions: PERMISSIONS.ADMINISTRATOR,
};
const otherAdministrator = { ...administrator, id: "admin-2", username: "admin-2" };
const rah = {
  id: "rah",
  username: "rah",
  badges: "[]",
  permissions: PERMISSIONS.ADMINISTRATOR,
};

test("orders members, moderators, administrators, and the site owner", () => {
  expect(moderationLevel(member)).toBe(LEVEL.MEMBER);
  expect(moderationLevel(moderator)).toBe(LEVEL.STAFF);
  expect(moderationLevel(manager)).toBe(LEVEL.MANAGER);
  expect(moderationLevel(administrator)).toBe(LEVEL.ADMINISTRATOR);
  expect(moderationLevel(rah)).toBe(LEVEL.SITE_OWNER);
  expect(moderationLevel({ ...member, badges: '["OWNER"]' })).toBe(LEVEL.SITE_OWNER);
  expect(moderationLevel({ ...member, username: "rah" })).toBe(LEVEL.MEMBER);
  expect(
    [LEVEL.MEMBER, LEVEL.STAFF, LEVEL.MANAGER, LEVEL.ADMINISTRATOR, LEVEL.SITE_OWNER],
  ).toEqual([0, 1, 2, 3, 4]);
});

test("allows moderation only when the actor is strictly above the target", () => {
  expect(canModerateSubject(moderator, member)).toEqual({ allowed: true });
  expect(canModerateSubject(moderator, administrator)).toEqual({
    allowed: false,
    error: "You can't moderate an administrator",
  });
  expect(canModerateSubject(administrator, moderator)).toEqual({ allowed: true });
  expect(canModerateSubject(administrator, otherAdministrator)).toEqual({
    allowed: false,
    error: "You can't moderate an administrator",
  });
  expect(canModerateSubject(administrator, rah)).toEqual({
    allowed: false,
    error: "You can't moderate the site owner",
  });
  expect(canModerateSubject(rah, administrator)).toEqual({ allowed: true });
});

test("puts every staff tier below manager on one level", () => {
  for (const staff of [trialMod, moderator, adminTier])
    expect(moderationLevel(staff)).toBe(LEVEL.STAFF);
  // A role holding nothing but a newer bit is still staff. Left out of the
  // mask, its holders would be members that any trial mod could time out.
  for (const bit of [PERMISSIONS.PURGE_MESSAGES, PERMISSIONS.SET_SLOWMODE, PERMISSIONS.VIEW_DM_FLAGS, PERMISSIONS.VIEW_CONVERSATIONS])
    expect(moderationLevel({ ...member, permissions: bit })).toBe(LEVEL.STAFF);
  expect(canModerateSubject(moderator, trialMod)).toEqual({
    allowed: false,
    error: "You can't moderate a staff member at your level",
  });
  expect(canModerateSubject(adminTier, moderator)).toEqual({
    allowed: false,
    error: "You can't moderate a staff member at your level",
  });
});

test("lets managers act on staff but not on each other or above", () => {
  for (const staff of [trialMod, moderator, adminTier])
    expect(canModerateSubject(manager, staff)).toEqual({ allowed: true });
  expect(canModerateSubject(adminTier, manager)).toEqual({
    allowed: false,
    error: "You can't moderate a manager",
  });
  expect(canModerateSubject(manager, otherManager)).toEqual({
    allowed: false,
    error: "You can't moderate a manager",
  });
  expect(canModerateSubject(manager, administrator)).toEqual({
    allowed: false,
    error: "You can't moderate an administrator",
  });
  expect(canModerateSubject(administrator, manager)).toEqual({ allowed: true });
});

test("rejects self-moderation below the owner", () => {
  for (const subject of [member, trialMod, moderator, adminTier, manager])
    expect(canModerateSubject(subject, subject)).toEqual({
      allowed: false,
      error: "You can't moderate yourself",
    });
});

test("lets owners act on themselves", () => {
  expect(canModerateSubject(administrator, administrator)).toEqual({ allowed: true });
  expect(canModerateSubject(rah, rah)).toEqual({ allowed: true });
  const badged = { ...member, badges: '["OWNER"]' };
  expect(canModerateSubject(badged, badged)).toEqual({ allowed: true });
});

test("the client's staff mask matches the server's", async () => {
  const client = await import("../../src/lib/permissions");
  expect(client.MODERATOR_PERMISSIONS).toBe(MODERATOR_PERMISSIONS);
});
