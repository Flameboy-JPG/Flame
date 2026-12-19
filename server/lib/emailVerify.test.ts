import { afterAll, beforeEach, expect, test } from "bun:test";
import cookie from "@fastify/cookie";
import { randomBytes } from "crypto";
import { eq, inArray } from "drizzle-orm";
import Fastify from "fastify";
import { db } from "../data/db";
import { emailVerifications, users } from "../data/schema";
import { authRoutes } from "../routes/auth";
import { createAccessToken } from "./auth";
import { pruneEmailVerifications } from "./sessionSweep";
import { invalidateUser } from "./userCache";
import { hashToken } from "./auth";
import {
  isVerifyLive,
  newVerifyToken,
  refundVerifySend,
  resetVerifySends,
  takeVerifySend,
  verifyExpiry,
} from "./emailVerify";

beforeEach(resetVerifySends);

test("the stored value is the sha256 of the mailed token", () => {
  const a = newVerifyToken();
  expect(a.token).toHaveLength(64);
  expect(a.tokenHash).toBe(hashToken(a.token));
  expect(a.tokenHash).not.toBe(a.token);
  expect(newVerifyToken().token).not.toBe(a.token);
});

test("a token is live until it expires or is used", () => {
  const now = Date.now();
  const future = verifyExpiry(now);
  expect(isVerifyLive({ expiresAt: future, usedAt: null }, now)).toBe(true);
  expect(isVerifyLive({ expiresAt: future, usedAt: new Date().toISOString() }, now)).toBe(false);
  expect(isVerifyLive({ expiresAt: future, usedAt: null }, now + 25 * 3_600_000)).toBe(false);
});

test("three sends an hour per user, then the window slides", () => {
  const t = 1_000_000;
  expect(takeVerifySend("u", t)).toBe(true);
  expect(takeVerifySend("u", t + 1)).toBe(true);
  expect(takeVerifySend("u", t + 2)).toBe(true);
  expect(takeVerifySend("u", t + 3)).toBe(false);
  expect(takeVerifySend("other", t + 3)).toBe(true);
  expect(takeVerifySend("u", t + 3_600_001)).toBe(true);
});

test("a refunded send frees a slot", () => {
  const t = 5;
  for (let i = 0; i < 3; i++) takeVerifySend("u", t);
  refundVerifySend("u");
  expect(takeVerifySend("u", t)).toBe(true);
});

// --- confirm: one mailbox verifies one account ------------------------------
const tag = randomBytes(6).toString("hex");
const mailbox = `shared-${tag}@example.com`;
const first = { id: `ev-a-${tag}`, username: `eva_${tag}` };
const second = { id: `ev-b-${tag}`, username: `evb_${tag}` };

async function confirmSetup() {
  const app = Fastify();
  await app.register(cookie, { secret: "ev-test" });
  await app.register(authRoutes);
  await app.ready();
  const now = new Date().toISOString();
  await db.insert(users).values([
    { ...first, email: mailbox, emailVerifiedAt: now, passwordHash: "x", display: first.username, pfp: "", badges: "[]", createdAt: now, updatedAt: now },
    { ...second, email: mailbox.toUpperCase(), passwordHash: "x", display: second.username, pfp: "", badges: "[]", createdAt: now, updatedAt: now },
  ]);
  return app;
}

afterAll(async () => {
  await db.delete(emailVerifications).where(inArray(emailVerifications.userId, [first.id, second.id]));
  await db.delete(users).where(inArray(users.id, [first.id, second.id]));
  invalidateUser(first.id);
  invalidateUser(second.id);
});

test("confirm is refused with 409 when another account already verified that mailbox (case-insensitive)", async () => {
  const app = await confirmSetup();
  const { token, tokenHash } = newVerifyToken();
  const now = new Date().toISOString();
  await db.insert(emailVerifications).values({
    tokenHash, userId: second.id, email: mailbox.toUpperCase(), expiresAt: verifyExpiry(), usedAt: null, createdAt: now,
  });
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/verify-email/confirm",
    headers: { authorization: `Bearer ${createAccessToken(second.id, second.username)}` },
    payload: { token },
  });
  expect(res.statusCode).toBe(409);
  expect(JSON.parse(res.body).error).toBe("That email is already verified on another account.");
  const [row] = await db.select({ v: users.emailVerifiedAt }).from(users).where(eq(users.id, second.id));
  expect(row.v).toBeNull();
  await app.close();
});

test("pruning removes used or expired verification rows older than 7 days and keeps the rest", async () => {
  const old = new Date(Date.now() - 10 * 86_400_000).toISOString();
  const past = new Date(Date.now() - 9 * 86_400_000).toISOString();
  const future = new Date(Date.now() + 86_400_000).toISOString();
  const mkRow = (n: string, o: { expiresAt: string; usedAt: string | null; createdAt: string }) => ({
    tokenHash: `ev-${n}-${tag}`, userId: first.id, email: mailbox, ...o,
  });
  await db.insert(emailVerifications).values([
    mkRow("expired", { expiresAt: past, usedAt: null, createdAt: old }),
    mkRow("used", { expiresAt: future, usedAt: old, createdAt: old }),
    mkRow("live", { expiresAt: future, usedAt: null, createdAt: old }),
    mkRow("recent", { expiresAt: past, usedAt: past, createdAt: new Date().toISOString() }),
  ]);
  pruneEmailVerifications();
  const left = (await db.select({ h: emailVerifications.tokenHash }).from(emailVerifications).where(eq(emailVerifications.userId, first.id))).map((r) => r.h);
  expect(left.sort()).toEqual([`ev-live-${tag}`, `ev-recent-${tag}`]);
});
