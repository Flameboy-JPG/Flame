import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import { randomBytes } from "crypto";
import { eq, inArray } from "drizzle-orm";
import Fastify from "fastify";
import { db } from "../data/db";
import {
  accountDeletions,
  blockedSignups,
  hardwareBans,
  riskEvents,
  sessions,
  userDevices,
  userIps,
  users,
} from "../data/schema";
import { SESSION_COOKIE_NAME } from "../config/constants";
import { runMigrations } from "../db/migrate";
import { TERMS_VERSION, createAccessToken, createViewAsToken, getUserFromTokenString, hashPassword, revokeAllSessions, tokenDid } from "../lib/auth";
import { invalidateUser } from "../lib/userCache";
import { REGISTER_PER_ADDRESS_PER_HOUR, authRoutes } from "./auth";
import { usersRoutes } from "./users";

const app = Fastify();
const id = `auth-route-test-${randomBytes(6).toString("hex")}`;
const username = `ar_${randomBytes(6).toString("hex")}`;
const password = "correct horse battery";

beforeAll(async () => {
  await app.register(cookie, { secret: "auth-route-test-secret" });
  await app.register(authRoutes);
  await app.register(usersRoutes);
  await app.ready();
  const now = new Date().toISOString();
  await db.insert(users).values({
    id,
    username,
    passwordHash: await hashPassword(password),
    display: "Auth Route Test",
    pfp: "",
    badges: "[]",
    createdAt: now,
    updatedAt: now,
  });
});

afterAll(async () => {
  await db.delete(users).where(eq(users.id, id));
  await db.delete(accountDeletions).where(eq(accountDeletions.userId, id));
  invalidateUser(id);
  await app.close();
});

describe("agreeing to the terms", () => {
  const headers = (token: string) => ({ authorization: `Bearer ${token}` });
  const asked = async (token: string) => {
    const res = await app.inject({ method: "GET", url: "/api/auth/me", headers: headers(token) });
    return (JSON.parse(res.body) as { user: { termsRequired: boolean } }).user.termsRequired;
  };
  const stored = async () =>
    (await db.select({ version: users.termsVersion, at: users.termsAcceptedAt }).from(users).where(eq(users.id, id)))[0];
  const setStored = (termsVersion: string | null, termsAcceptedAt: string | null) =>
    db.update(users).set({ termsVersion, termsAcceptedAt }).where(eq(users.id, id));

  test("an account that never agreed is asked until it does", async () => {
    await setStored(null, null);
    const token = createAccessToken(id, username);
    expect(await asked(token)).toBe(true);

    const anon = await app.inject({ method: "POST", url: "/api/auth/accept-terms" });
    expect(anon.statusCode).toBe(401);
    expect((await stored()).version).toBeNull();

    const res = await app.inject({ method: "POST", url: "/api/auth/accept-terms", headers: headers(token) });
    expect(res.statusCode).toBe(200);
    expect((await stored()).version).toBe(TERMS_VERSION);
    expect(await asked(token)).toBe(false);
  });

  test("the first acceptance of a version stands, and a newer version asks again", async () => {
    const token = createAccessToken(id, username);
    const post = () => app.inject({ method: "POST", url: "/api/auth/accept-terms", headers: headers(token) });

    await setStored(TERMS_VERSION, "the first time");
    await post();
    expect((await stored()).at).toBe("the first time");

    await setStored("an older version", "long ago");
    expect(await asked(token)).toBe(true);
    await post();
    expect((await stored()).version).toBe(TERMS_VERSION);
    expect((await stored()).at).not.toBe("long ago");
  });

  test("an owner viewing the account is not asked", async () => {
    await setStored(null, null);
    expect(await asked(createViewAsToken(id, username, "owner-1"))).toBe(false);
  });
});

// verifyPassword() is async. A handler that forgets to await it tests a Promise,
// which is truthy, and accepts any password; the compiler does not flag that.
// So each handler that checks a password is asked to refuse a wrong one.
test("every password check refuses a wrong password", async () => {
  const token = createAccessToken(id, username);
  const auth = { authorization: `Bearer ${token}` };
  const wrong = "not the password";

  const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username, password: wrong } });
  expect(login.statusCode).toBe(401);

  const del = await app.inject({ method: "POST", url: "/api/auth/delete", headers: auth, payload: { password: wrong } });
  expect(del.statusCode).toBe(403);
  expect(await db.select().from(accountDeletions).where(eq(accountDeletions.userId, id))).toHaveLength(0);

  const email = await app.inject({
    method: "POST",
    url: "/api/auth/email",
    headers: auth,
    payload: { email: "someone@example.com", password: wrong },
  });
  expect(email.statusCode).toBe(403);

  const change = await app.inject({
    method: "PATCH",
    url: "/api/users/settings",
    headers: auth,
    payload: { password: "a brand new password", currentPassword: wrong },
  });
  expect(change.statusCode).toBe(401);

  const ok = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username, password } });
  expect(ok.statusCode).toBe(200);
});

// The web client posts logout with headers only. When the refresh cookie is
// missing too (blocked, or the CDN build on another origin) the handler read
// `.refreshToken` of an undefined body and answered 500.
test("logout and refresh with no cookie and no body answer cleanly", async () => {
  const out = await app.inject({ method: "POST", url: "/api/auth/logout" });
  expect(out.statusCode).toBe(200);
  expect(JSON.parse(out.body)).toEqual({ success: true });

  const refresh = await app.inject({ method: "POST", url: "/api/auth/refresh" });
  expect(refresh.statusCode).toBe(401);
  expect(JSON.parse(refresh.body)).toEqual({ error: "Missing refresh token" });
});

// Changing a password is what someone does when another person got in, so it
// has to end that person's session, without signing out the device that made
// the change (which has no way to get a new token).
test("a password change signs out every other session and keeps the caller's", async () => {
  const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username, password } });
  const other = (JSON.parse(login.body) as { token: string }).token;
  // Tokens minted in the same second are the same string, so the caller's
  // comes from the next one.
  await new Promise((resolve) => setTimeout(resolve, 1020 - (Date.now() % 1000)));
  const mine = createAccessToken(id, username);
  expect(mine).not.toBe(other);
  expect(await db.select().from(sessions).where(eq(sessions.userId, id))).not.toHaveLength(0);

  const next = "a brand new password";
  const change = await app.inject({
    method: "PATCH",
    url: "/api/users/settings",
    headers: { authorization: `Bearer ${mine}` },
    payload: { password: next, currentPassword: password },
  });
  expect(change.statusCode).toBe(200);

  expect((await getUserFromTokenString(mine))?.id).toBe(id);
  expect(await getUserFromTokenString(other)).toBeNull();
  expect(await db.select().from(sessions).where(eq(sessions.userId, id))).toHaveLength(0);
  const stillIn = await app.inject({ method: "GET", url: "/api/auth/me", headers: { authorization: `Bearer ${mine}` } });
  expect(JSON.parse(stillIn.body).user?.id).toBe(id);

  // Editing anything else leaves every session alone.
  const bio = await app.inject({
    method: "PATCH",
    url: "/api/users/settings",
    headers: { authorization: `Bearer ${mine}` },
    payload: { bio: "still here" },
  });
  expect(bio.statusCode).toBe(200);
  expect((await getUserFromTokenString(mine))?.id).toBe(id);

  // A kick or a reset afterwards reaches the kept device as well.
  await revokeAllSessions(id);
  expect(await getUserFromTokenString(mine)).toBeNull();

  // Back to how the later tests expect the account.
  await db
    .update(users)
    .set({ passwordHash: await hashPassword(password), tokensValidAfter: 0, bio: "" })
    .where(eq(users.id, id));
  invalidateUser(id);
});

// The account that stayed in voice after deleting itself kept every way back
// in; a request now has to shut all of them while the account itself stays.
test("self-deletion holds the account and locks the person out", async () => {
  const token = createAccessToken(id, username);
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/delete",
    headers: { authorization: `Bearer ${token}` },
    payload: { password },
  });
  expect(res.statusCode).toBe(200);
  expect(JSON.parse(res.body)).toEqual({ success: true });

  const [row] = await db.select({ id: users.id }).from(users).where(eq(users.id, id));
  expect(row?.id).toBe(id);
  expect(await getUserFromTokenString(token)).toBeNull();

  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username, password },
  });
  expect(login.statusCode).toBe(403);
  expect(JSON.parse(login.body)).toEqual({ error: "Your account is scheduled for deletion" });
});

describe("device ids on sign-up and sign-in", () => {
  // Its own account: the deletion test above leaves the shared one held.
  const memberId = `auth-route-did-${randomBytes(6).toString("hex")}`;
  const member = `ad_${randomBytes(6).toString("hex")}`;
  beforeAll(async () => {
    await runMigrations();
    const now = new Date().toISOString();
    await db.insert(users).values({
      id: memberId,
      username: member,
      passwordHash: await hashPassword(password),
      display: "Device Route Test",
      pfp: "",
      badges: "[]",
      createdAt: now,
      updatedAt: now,
    });
    created.push(memberId);
  });

  const sign = (id: string) => app.signCookie(id);
  const d = (didToken: string) =>
    Buffer.from(JSON.stringify({ v: 2, did: didToken, lg: "", hw: "", s: 1, ua: "test", ctx: {}, c: {}, hm: "", hb: "", hp: "", x: 0, e: [], tm: 1 })).toString("base64url");
  const created: string[] = [];
  const names: string[] = [];
  afterAll(async () => {
    // The sign-in checks run on setImmediate, after the reply; let them land first.
    await new Promise((resolve) => setTimeout(resolve, 50));
    created.push(id);
    await db.delete(userDevices).where(inArray(userDevices.userId, ["-", ...created]));
    await db.delete(userIps).where(inArray(userIps.userId, ["-", ...created]));
    await db.delete(sessions).where(inArray(sessions.userId, ["-", ...created]));
    await db.delete(riskEvents).where(inArray(riskEvents.userId, ["-", ...created]));
    await db.delete(riskEvents).where(inArray(riskEvents.username, ["-", ...names]));
    await db.delete(blockedSignups).where(inArray(blockedSignups.username, ["-", ...names]));
    await db.delete(users).where(inArray(users.id, ["-", ...created]));
    for (const userId of created) invalidateUser(userId);
  });

  const didKeysOf = async (userId: string) =>
    (await db.select({ k: userDevices.fingerprint }).from(userDevices).where(eq(userDevices.userId, userId)))
      .map((r) => r.k)
      .filter((k) => k.startsWith("did:"))
      .sort();

  async function register(body: Record<string, unknown>) {
    const name = `dr_${randomBytes(6).toString("hex")}`;
    names.push(name);
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { username: name, password, ...body },
    });
    const json = JSON.parse(res.body) as { token?: string; did?: string; error?: string; user?: { id: string } };
    if (json.user?.id) created.push(json.user.id);
    return { status: res.statusCode, ...json };
  }

  test("a sign-up counts as agreeing to the terms only when the form says so", async () => {
    const version = async (userId?: string) =>
      (await db.select({ v: users.termsVersion }).from(users).where(eq(users.id, userId ?? "-")))[0]?.v;
    expect(await version((await register({ acceptTerms: "1" })).user?.id)).toBe(TERMS_VERSION);
    expect(await version((await register({})).user?.id)).toBeNull();
  });

  test("hello keeps the oldest valid id and mints when it has none", async () => {
    const older = Bun.randomUUIDv7("hex", Date.now() - 86_400_000);
    const newer = Bun.randomUUIDv7();
    const hello = (have: unknown) => app.inject({ method: "POST", url: "/api/device/hello", payload: { have } });

    const kept = await hello([sign(newer), "junk", sign(older)]);
    expect(kept.statusCode).toBe(200);
    expect(JSON.parse(kept.body)).toEqual({ did: sign(older) });

    const minted = JSON.parse((await hello(["junk", `${older}.forged`])).body) as { did: string };
    const fresh = minted.did.split(".")[0];
    expect(fresh).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/);
    expect(minted.did).toBe(sign(fresh));
    expect(fresh).not.toBe(older);

    expect((await hello(["a", "b", "c", "d", "e"])).statusCode).toBe(400);
    expect((await hello("not a list")).statusCode).toBe(400);
  });

  test("sign-up without a device id gets one back, in the reply and the token", async () => {
    const res = await register({ fingerprint: "legacy-fp" });
    expect(res.status).toBe(200);
    const browser = res.did!.split(".")[0];
    expect(res.did).toBe(sign(browser));
    expect(tokenDid(res.token!)).toBe(browser);
    const keys = await db
      .select({ k: userDevices.fingerprint })
      .from(userDevices)
      .where(eq(userDevices.userId, res.user!.id));
    expect(keys.map((r) => r.k).sort()).toEqual([`did:${browser}`, "legacy-fp"]);
  });

  test("sign-up with a device id keeps it and does not hand it back", async () => {
    const browser = Bun.randomUUIDv7();
    const res = await register({ d: d(sign(browser)) });
    expect(res.status).toBe(200);
    expect(res.did).toBeUndefined();
    expect(tokenDid(res.token!)).toBe(browser);
  });

  test("sign-up from a banned browser is refused", async () => {
    const browser = Bun.randomUUIDv7();
    await db.insert(hardwareBans).values({
      id: `auth-route-ban-${randomBytes(6).toString("hex")}`,
      fingerprint: `did:${browser}`,
      reason: "Banned browser",
      bannedBy: "test",
      createdAt: new Date().toISOString(),
      expiresAt: null,
    });
    try {
      const res = await register({ d: d(sign(browser)) });
      expect(res.status).toBe(403);
      expect(res.error).toContain("Banned browser");
      expect(res.token).toBeUndefined();
    } finally {
      await db.delete(hardwareBans).where(eq(hardwareBans.fingerprint, `did:${browser}`));
    }
  });

  test("the sign-in token carries the device id", async () => {
    const browser = Bun.randomUUIDv7();
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: member, password, d: d(sign(browser)) },
    });
    expect(login.statusCode).toBe(200);
    const body = JSON.parse(login.body) as { token: string; did?: string };
    expect(tokenDid(body.token)).toBe(browser);
    expect(body.did).toBeUndefined();

  });

  // A client from before device ids sends neither `d` nor an id, and drops
  // whatever comes back: a new id each sign-in would only pile up on the
  // account and make it read as a fleet.
  test("an old client's sign-in and device report get no device id", async () => {
    const keysBefore = await didKeysOf(memberId);
    const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { username: member, password } });
    expect(login.statusCode).toBe(200);
    const body = JSON.parse(login.body) as { token: string; did?: string };
    expect(body.did).toBeUndefined();
    expect(tokenDid(body.token)).toBeNull();

    const report = await app.inject({
      method: "POST",
      url: "/api/auth/device",
      headers: { authorization: `Bearer ${body.token}` },
      payload: { fingerprint: "old-client-fp" },
    });
    expect(report.statusCode).toBe(200);
    const reported = JSON.parse(report.body) as { did?: string; token?: string };
    expect(reported.did).toBeUndefined();
    expect(reported.token).toBeUndefined();
    expect(await didKeysOf(memberId)).toEqual(keysBefore);
  });

  test("a renewed token takes the device id only from the same account's old token", async () => {
    const browser = Bun.randomUUIDv7();
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: member, password, d: d(sign(browser)) },
    });
    const refresh = login.cookies.find((c) => c.name === SESSION_COOKIE_NAME)!.value;
    const someoneElse = createAccessToken("someone-else", "someone", Bun.randomUUIDv7());
    const renewed = await app.inject({
      method: "POST",
      url: "/api/auth/refresh",
      headers: { authorization: `Bearer ${someoneElse}` },
      cookies: { [SESSION_COOKIE_NAME]: refresh },
    });
    expect(renewed.statusCode).toBe(200);
    const next = JSON.parse(renewed.body) as { token: string };
    expect(tokenDid(next.token)).toBeNull();

    const nextRefresh = renewed.cookies.find((c) => c.name === SESSION_COOKIE_NAME)!.value;
    const own = await app.inject({
      method: "POST",
      url: "/api/auth/refresh",
      headers: { authorization: `Bearer ${createAccessToken(memberId, member, browser)}` },
      cookies: { [SESSION_COOKIE_NAME]: nextRefresh },
    });
    expect(tokenDid((JSON.parse(own.body) as { token: string }).token)).toBe(browser);
  });

  test("a device report on an old session hands back a token with the device id", async () => {
    const browser = Bun.randomUUIDv7();
    const old = createAccessToken(memberId, member);
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/device",
      headers: { authorization: `Bearer ${old}` },
      payload: { fingerprint: "device-report-fp", d: d(sign(browser)) },
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body) as { ok: boolean; token?: string; did?: string };
    expect(body.ok).toBe(true);
    expect(tokenDid(body.token!)).toBe(browser);
    expect(body.did).toBeUndefined();

    const again = await app.inject({
      method: "POST",
      url: "/api/auth/device",
      headers: { authorization: `Bearer ${body.token}` },
      payload: { fingerprint: "device-report-fp", d: d(sign(browser)) },
    });
    expect(JSON.parse(again.body).token).toBeUndefined();
  });
});

describe("rate limits a school network can live with", () => {
  const limited = Fastify();
  beforeAll(async () => {
    await limited.register(cookie, { secret: "auth-route-test-secret" });
    await limited.register(rateLimit, { global: false });
    await limited.register(authRoutes);
    await limited.ready();
  });
  afterAll(() => limited.close());

  // A school NAT opens hundreds of browsers at 8am, and hello writes nothing.
  test("hello answers far more than 30 times a minute from one address", async () => {
    for (let i = 0; i < 40; i++) {
      const res = await limited.inject({ method: "POST", url: "/api/device/hello", payload: { have: [] } });
      expect(res.statusCode).toBe(200);
    }
  });

  test("five sign-up attempts an hour, per browser or per address", async () => {
    const statuses = async (payload: Record<string, unknown>) => {
      const out: number[] = [];
      for (let i = 0; i < 6; i++)
        out.push((await limited.inject({ method: "POST", url: "/api/auth/register", payload })).statusCode);
      return out;
    };
    // Missing fields: refused by the handler, after the limiter has counted it.
    expect(await statuses({})).toEqual([400, 400, 400, 400, 400, 429]);
    const did = Bun.randomUUIDv7();
    const d = Buffer.from(
      JSON.stringify({ v: 2, did: limited.signCookie(did), lg: "", hw: "", s: 1, ua: "t", ctx: {}, c: {}, hm: "", hb: "", hp: "", x: 0, e: [], tm: 1 }),
    ).toString("base64url");
    expect(await statuses({ d })).toEqual([400, 400, 400, 400, 400, 429]);
  });

  // hello hands out a fresh id per request, so the per-browser bucket alone
  // would let one address try sign-ups without end.
  test("one address gets a fixed number of sign-up attempts an hour, however many browsers it brings", async () => {
    const address = `198.51.100.${1 + Math.floor(Math.random() * 250)}`;
    const attempt = async (headers: Record<string, string>) => {
      const did = limited.signCookie(Bun.randomUUIDv7());
      const d = Buffer.from(
        JSON.stringify({ v: 2, did, lg: "", hw: "", s: 1, ua: "t", ctx: {}, c: {}, hm: "", hb: "", hp: "", x: 0, e: [], tm: 1 }),
      ).toString("base64url");
      return limited.inject({ method: "POST", url: "/api/auth/register", headers, payload: { d } });
    };
    expect(REGISTER_PER_ADDRESS_PER_HOUR).toBeGreaterThanOrEqual(30);
    for (let i = 0; i < REGISTER_PER_ADDRESS_PER_HOUR; i++)
      expect((await attempt({ "x-real-ip": address })).statusCode).toBe(400);
    const over = await attempt({ "x-real-ip": address });
    expect(over.statusCode).toBe(429);
    // The limiter's own wording; the app's error handler turns it into { error }.
    expect(over.body).toContain("Rate limit exceeded");
    expect(Number(over.headers["retry-after"])).toBeGreaterThan(0);
    // Someone else's address is not this one's.
    expect((await attempt({ "x-real-ip": "198.51.100.251" })).statusCode).toBe(400);
  });
});
