import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { eq, inArray } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import { db } from "../data/db";
import { roles, userRoles, users } from "../data/schema";
import { createAccessToken } from "./auth";
import { PERMISSIONS } from "./permissions";
import { requireActor } from "./requireActor";
import { invalidateUser } from "./userCache";

const tag = randomBytes(6).toString("hex");
const member = { id: `actor-test-member-${tag}`, username: `atm_${tag}` };
const mod = { id: `actor-test-mod-${tag}`, username: `ato_${tag}` };
const owner = { id: `actor-test-owner-${tag}`, username: `atw_${tag}` };
const roleIds: number[] = [];

const requestAs = (who?: { id: string; username: string }) =>
  ({ headers: who ? { authorization: `Bearer ${createAccessToken(who.id, who.username)}` } : {} }) as FastifyRequest;
/** Records what the gate sent, the way a handler's caller would see it. */
function replyRecorder() {
  const sent: { status?: number; body?: unknown } = {};
  const reply = {
    status(code: number) {
      sent.status = code;
      return reply;
    },
    send(body: unknown) {
      sent.body = body;
      return reply;
    },
  };
  return { reply: reply as unknown as FastifyReply, sent };
}
const gate = async (who: typeof member | undefined, opts?: Parameters<typeof requireActor>[2]) => {
  const { reply, sent } = replyRecorder();
  return { me: await requireActor(requestAs(who), reply, opts), sent };
};

beforeAll(async () => {
  const now = new Date().toISOString();
  for (const u of [member, mod, owner])
    await db.insert(users).values({ id: u.id, username: u.username, passwordHash: "x", display: u.username, pfp: "", badges: "[]", createdAt: now, updatedAt: now });
  const grant = async (userId: string, permissions: number) => {
    const [role] = await db
      .insert(roles)
      .values({ name: `actor-test ${permissions} ${tag}`, permissions, createdAt: now })
      .returning({ id: roles.id });
    roleIds.push(role.id);
    await db.insert(userRoles).values({ userId, roleId: role.id });
  };
  await grant(mod.id, PERMISSIONS.MUTE_MEMBERS);
  await grant(owner.id, PERMISSIONS.ADMINISTRATOR);
});

afterAll(async () => {
  const ids = [member.id, mod.id, owner.id];
  await db.delete(userRoles).where(inArray(userRoles.userId, ids));
  for (const id of roleIds) await db.delete(roles).where(eq(roles.id, id));
  await db.delete(users).where(inArray(users.id, ids));
  ids.forEach(invalidateUser);
});

test("no token is a 401 and nothing else is asked", async () => {
  const out = await gate(undefined, { perm: PERMISSIONS.MUTE_MEMBERS });
  expect(out.me).toBeNull();
  expect(out.sent).toEqual({ status: 401, body: { error: "Unauthorized" } });
});

test("any signed-in user passes a gate that names no permission", async () => {
  const out = await gate(member);
  expect(out.me?.id).toBe(member.id);
  expect(out.sent).toEqual({});
});

test("a permission gate lets holders through and answers 403 to the rest", async () => {
  const denied = await gate(member, { perm: PERMISSIONS.MUTE_MEMBERS });
  expect(denied.me).toBeNull();
  expect(denied.sent).toEqual({ status: 403, body: { error: "Missing permission" } });

  const allowed = await gate(mod, { perm: PERMISSIONS.MUTE_MEMBERS });
  expect(allowed.me?.id).toBe(mod.id);
  expect(allowed.sent).toEqual({});
  // Any one of several bits is enough, and an owner holds them all.
  expect((await gate(mod, { perm: PERMISSIONS.BAN_MEMBERS | PERMISSIONS.MUTE_MEMBERS })).me?.id).toBe(mod.id);
  expect((await gate(mod, { perm: PERMISSIONS.BAN_MEMBERS })).me).toBeNull();
  expect((await gate(owner, { perm: PERMISSIONS.BAN_MEMBERS })).me?.id).toBe(owner.id);
});

test("an owner gate ignores ordinary permissions", async () => {
  const denied = await gate(mod, { owner: true, perm: PERMISSIONS.MUTE_MEMBERS });
  expect(denied.me).toBeNull();
  expect(denied.sent).toEqual({ status: 403, body: { error: "Owner only" } });
  expect((await gate(owner, { owner: true })).me?.id).toBe(owner.id);
});
