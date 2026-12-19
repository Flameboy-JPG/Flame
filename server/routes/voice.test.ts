import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash, randomBytes } from "crypto";
import { eq, inArray } from "drizzle-orm";
import Fastify from "fastify";
import { AccessToken } from "livekit-server-sdk";
import { db } from "../data/db";
import { channels, roles, userRoles, users } from "../data/schema";
import { createAccessToken, revokeAllSessions } from "../lib/auth";
import { PERMISSIONS } from "../lib/permissions";
import { invalidateUser } from "../lib/userCache";
import { voiceRoutes } from "./voice";

const KEY = "webhook-test-key";
const SECRET = "webhook-test-secret-that-is-long-enough";
const saved = {
  key: process.env.LIVEKIT_API_KEY,
  secret: process.env.LIVEKIT_API_SECRET,
};
const app = Fastify();
const userId = `voice-test-${randomBytes(6).toString("hex")}`;
const managerId = `voice-test-mgr-${randomBytes(6).toString("hex")}`;
const lockedRoom = `vt-locked-${randomBytes(6).toString("hex")}`;
let roleId = 0;

beforeAll(async () => {
  process.env.LIVEKIT_API_KEY = KEY;
  process.env.LIVEKIT_API_SECRET = SECRET;
  await app.register(voiceRoutes);
  await app.ready();
  const now = new Date().toISOString();
  await db.insert(users).values({
    id: userId,
    username: `vt_${randomBytes(6).toString("hex")}`,
    passwordHash: "unused",
    display: "Voice Test User",
    pfp: "",
    badges: "[]",
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(users).values({
    id: managerId,
    username: `vtm_${randomBytes(6).toString("hex")}`,
    passwordHash: "unused",
    display: "Voice Test Manager",
    pfp: "",
    badges: "[]",
    createdAt: now,
    updatedAt: now,
  });
  [{ id: roleId }] = await db
    .insert(roles)
    .values({ name: `voice-test ${managerId}`, permissions: PERMISSIONS.LOCKDOWN, createdAt: now })
    .returning({ id: roles.id });
  await db.insert(userRoles).values({ userId: managerId, roleId });
  await db
    .insert(channels)
    .values({ name: lockedRoom, kind: "voice", locked: true, createdBy: managerId, createdAt: now });
});

afterAll(async () => {
  await db.delete(channels).where(eq(channels.name, lockedRoom));
  await db.delete(userRoles).where(eq(userRoles.roleId, roleId));
  await db.delete(roles).where(eq(roles.id, roleId));
  await db.delete(users).where(inArray(users.id, [userId, managerId]));
  invalidateUser(userId);
  invalidateUser(managerId);
  await app.close();
  // Assigning undefined would store the string "undefined".
  if (saved.key === undefined) delete process.env.LIVEKIT_API_KEY;
  else process.env.LIVEKIT_API_KEY = saved.key;
  if (saved.secret === undefined) delete process.env.LIVEKIT_API_SECRET;
  else process.env.LIVEKIT_API_SECRET = saved.secret;
});

// Signed the way livekit-server signs a webhook: a JWT carrying the body's sha256.
async function post(event: object, sign = true) {
  const payload = JSON.stringify(event);
  const at = new AccessToken(KEY, SECRET);
  at.sha256 = createHash("sha256").update(payload).digest("base64");
  return app.inject({
    method: "POST",
    url: "/api/voice/webhook",
    headers: {
      "content-type": "application/webhook+json",
      ...(sign ? { authorization: await at.toJwt() } : {}),
    },
    payload,
  });
}

const joined = (identity: string, iat: number, room = "v3-channel-general") => ({
  event: "participant_joined",
  room: { name: room },
  participant: { identity, metadata: JSON.stringify({ pfp: "", iat }) },
});
const nowSec = () => Math.floor(Date.now() / 1000);

test("refuses an unsigned webhook", async () => {
  expect((await post(joined(userId, nowSec()), false)).statusCode).toBe(401);
});

test("a locked voice channel gives tokens to managers only", async () => {
  const token = (id: string) =>
    app.inject({
      method: "POST",
      url: "/api/voice/token",
      headers: { authorization: `Bearer ${createAccessToken(id, id)}` },
      payload: { room: lockedRoom },
    });
  const refused = await token(userId);
  expect(refused.statusCode).toBe(403);
  expect((refused.json() as { error: string }).error).toBe("Only managers can join this voice channel.");
  expect((await token(managerId)).statusCode).toBe(200);
});

test("removes joins it would no longer mint a token for", async () => {
  const removed = async (event: object) => {
    const res = await post(event);
    expect(res.statusCode).toBe(200);
    return (res.json() as { removed: boolean }).removed;
  };
  expect(await removed(joined("no-such-user", nowSec()))).toBe(true);
  expect(await removed(joined(userId, nowSec()))).toBe(false);
  // cherri-v2 shares the instance; its rooms are left alone.
  expect(await removed(joined("no-such-user", nowSec(), "general"))).toBe(false);

  // A token minted before the channel was locked still connects; the
  // webhook is what keeps the member out.
  expect(await removed(joined(userId, nowSec(), `v3-channel-${lockedRoom}`))).toBe(true);
  expect(await removed(joined(managerId, nowSec(), `v3-channel-${lockedRoom}`))).toBe(false);

  const iat = nowSec();
  await revokeAllSessions(userId);
  expect(await removed(joined(userId, iat))).toBe(true);
});
