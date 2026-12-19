import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { eq, inArray } from "drizzle-orm";
import Fastify from "fastify";
import { db } from "../data/db";
import {
  channelPostRoles,
  channelViewRoles,
  channels,
  roles,
  userEquipped,
  userRoles,
  users,
} from "../data/schema";
import { createAccessToken } from "../lib/auth";
import { PERMISSIONS } from "../lib/permissions";
import { invalidateAll } from "../lib/userCache";
import { canViewChannel, chatRoutes, filterViewableChannels } from "./chat";

// A channel's own post/view roles are the rule. MANAGE_CHANNELS is an ordinary
// staff bit (admins and mods hold it), so it must not be a way around them: a
// "manager only" channel was open to every admin.
const app = Fastify();
const tag = randomBytes(6).toString("hex");
const now = new Date().toISOString();
const postOnly = `roles-post-${tag}`;
const viewOnly = `roles-view-${tag}`;
const tagOnly = `roles-tag-${tag}`;
const fanTag = `tag_cr_fan_${tag}`;

const staffBits =
  PERMISSIONS.MANAGE_CHANNELS | PERMISSIONS.MANAGE_MESSAGES | PERMISSIONS.KICK_MEMBERS;
const people = {
  member: { id: `cr-member-${tag}`, bits: 0 },
  admin: { id: `cr-admin-${tag}`, bits: staffBits },
  manager: { id: `cr-manager-${tag}`, bits: staffBits | PERMISSIONS.MANAGE_ROLES },
  owner: { id: `cr-owner-${tag}`, bits: PERMISSIONS.ADMINISTRATOR },
  holder: { id: `cr-holder-${tag}`, bits: 0 },
};
let gateRoleId = 0;
const roleIds: number[] = [];

const channelsFor = async (who: keyof typeof people) => {
  const p = people[who];
  const res = await app.inject({
    method: "GET",
    url: "/api/chat/channels",
    headers: { authorization: `Bearer ${createAccessToken(p.id, p.id)}` },
  });
  expect(res.statusCode).toBe(200);
  const list = JSON.parse(res.body) as { name: string; canPost: boolean }[];
  return new Map(list.map((c) => [c.name, c]));
};

beforeAll(async () => {
  await app.register(chatRoutes);
  await app.ready();
  for (const [key, p] of Object.entries(people)) {
    await db.insert(users).values({
      id: p.id, username: p.id, passwordHash: "x", display: key, pfp: "", badges: "[]", createdAt: now, updatedAt: now,
    });
    if (p.bits) {
      const [role] = await db
        .insert(roles)
        .values({ name: `cr-${key}-${tag}`, permissions: p.bits, createdAt: now })
        .returning({ id: roles.id });
      roleIds.push(role.id);
      await db.insert(userRoles).values({ userId: p.id, roleId: role.id });
    }
  }
  const [gate] = await db
    .insert(roles)
    .values({ name: `cr-gate-${tag}`, permissions: 0, createdAt: now })
    .returning({ id: roles.id });
  gateRoleId = gate.id;
  roleIds.push(gate.id);
  await db.insert(userRoles).values({ userId: people.holder.id, roleId: gateRoleId });

  await db.insert(channels).values({ name: postOnly, createdBy: people.owner.id, createdAt: now });
  await db.insert(channels).values({ name: viewOnly, createdBy: people.owner.id, createdAt: now });
  await db.insert(channelPostRoles).values({ channelName: postOnly, roleId: gateRoleId });
  await db.insert(channelViewRoles).values({ channelName: viewOnly, roleId: gateRoleId });
  await db
    .insert(channels)
    .values({ name: tagOnly, viewTag: fanTag, createdBy: people.owner.id, createdAt: now });
  await db
    .insert(userEquipped)
    .values({ userId: people.holder.id, slot: "name_tag", itemId: fanTag, equippedAt: now });
  invalidateAll();
});

afterAll(async () => {
  await db.delete(userEquipped).where(eq(userEquipped.itemId, fanTag));
  for (const name of [postOnly, viewOnly, tagOnly]) {
    await db.delete(channelPostRoles).where(eq(channelPostRoles.channelName, name));
    await db.delete(channelViewRoles).where(eq(channelViewRoles.channelName, name));
    await db.delete(channels).where(eq(channels.name, name));
  }
  const ids = Object.values(people).map((p) => p.id);
  await db.delete(userRoles).where(inArray(userRoles.userId, ids));
  await db.delete(roles).where(inArray(roles.id, roleIds));
  await db.delete(users).where(inArray(users.id, ids));
  invalidateAll();
  await app.close();
});

test("an admin with Manage Channels cannot post where only a role may", async () => {
  expect((await channelsFor("admin")).get(postOnly)?.canPost).toBe(false);
  expect((await channelsFor("member")).get(postOnly)?.canPost).toBe(false);
  expect((await channelsFor("holder")).get(postOnly)?.canPost).toBe(true);
});

test("an admin with Manage Channels cannot see a channel limited to a role", async () => {
  expect((await channelsFor("admin")).has(viewOnly)).toBe(false);
  expect((await channelsFor("holder")).has(viewOnly)).toBe(true);
});

test("managers and owners are above the channel roles", async () => {
  for (const who of ["manager", "owner"] as const) {
    const list = await channelsFor(who);
    expect(list.get(postOnly)?.canPost).toBe(true);
    expect(list.has(viewOnly)).toBe(true);
  }
});

test("a channel kept for a tag shows only to those wearing it", async () => {
  expect((await channelsFor("holder")).has(tagOnly)).toBe(true);
  expect((await channelsFor("member")).has(tagOnly)).toBe(false);
  expect((await channelsFor("admin")).has(tagOnly)).toBe(false);
  expect((await channelsFor("owner")).has(tagOnly)).toBe(true);
  expect(await canViewChannel(people.holder.id, 0, tagOnly)).toBe(true);
  expect(await canViewChannel(people.member.id, 0, tagOnly)).toBe(false);
  expect((await filterViewableChannels(people.member.id, 0, [tagOnly, postOnly])).has(tagOnly)).toBe(false);
});
