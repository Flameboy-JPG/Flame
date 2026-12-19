import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import cookie from "@fastify/cookie";
import { createHash, randomBytes } from "crypto";
import { eq, inArray } from "drizzle-orm";
import Fastify from "fastify";
import { AI_CHAT_MODEL, AI_FREE_DAILY_REQUEST_LIMIT, AI_STAFF_MODELS, PROXYCHECK_BASE_URL } from "../config/constants";
import { db } from "../data/db";
import { aiUsageDaily, ipAllowlist, ipIntelligenceCache, roles, userRoles, users } from "../data/schema";
import { createAccessToken } from "../lib/auth";
import { invalidateIpCache } from "../lib/intelligence";
import { PERMISSIONS } from "../lib/permissions";
import { invalidateUser } from "../lib/userCache";
import {
  AI_BURST_ERROR,
  AI_BURST_PER_MINUTE,
  AI_DEVICE_CEILING_FACTOR,
  AI_NETWORK_CEILING_FACTOR,
  AI_NEW_ACCOUNT_ERROR,
  AI_REFUSED_ERROR,
  AI_SIGN_IN_ERROR,
  AI_STAFF_MODEL_ERROR,
  AI_TITLE_MAX_LENGTH,
  AI_VPN_ERROR,
  aiRoutes,
  cleanTitle,
  takeAiBurst,
} from "./ai";

// Accounts here are an hour old: a brand-new one is refused (AI_MIN_ACCOUNT_AGE_MS).
const hourAgo = () => new Date(Date.now() - 3_600_000).toISOString();
const ipActorOf = (ip: string) => `ip:${createHash("sha256").update(ip).digest("hex").slice(0, 32)}`;
// 198.18.0.0/15 is the benchmarking range: routable as far as the IP checks
// know, and no other test file's addresses.
const testIp = () => `198.18.${randomBytes(1)[0]}.${(randomBytes(1)[0] % 250) + 1}`;

describe("cleanTitle", () => {
  test("strips wrapping quotes and a trailing period", () => {
    expect(cleanTitle('"Steak cooking tips."')).toBe("Steak cooking tips");
    expect(cleanTitle("“Quadratic formula help”")).toBe("Quadratic formula help");
  });

  test("drops a Title: prefix and markdown emphasis", () => {
    expect(cleanTitle("Title: **Python JSON parser**")).toBe("Python JSON parser");
  });

  test("keeps only the first line and collapses whitespace", () => {
    expect(cleanTitle("Ocean   essay\nHere is a title about the ocean")).toBe("Ocean essay");
  });

  test("caps the length", () => {
    const long = "word ".repeat(40);
    expect(cleanTitle(long).length).toBeLessThanOrEqual(AI_TITLE_MAX_LENGTH);
  });

  test("returns an empty string when nothing is left", () => {
    expect(cleanTitle('""')).toBe("");
    expect(cleanTitle("   ")).toBe("");
  });
});

describe("takeAiBurst", () => {
  test("allows AI_BURST_PER_MINUTE a minute per account, and the window slides", () => {
    const id = `burst-${randomBytes(4).toString("hex")}`;
    const t0 = 1_000_000;
    for (let i = 0; i < AI_BURST_PER_MINUTE; i++) expect(takeAiBurst(id, t0 + i)).toBe(true);
    expect(takeAiBurst(id, t0 + 100)).toBe(false);
    // Someone else's budget is their own.
    expect(takeAiBurst(`${id}-other`, t0 + 100)).toBe(true);
    // The first request is a minute old: one slot, and a refusal took none.
    expect(takeAiBurst(id, t0 + 60_000)).toBe(true);
    expect(takeAiBurst(id, t0 + 60_000)).toBe(false);
  });
});

describe("daily limit", () => {
  const app = Fastify();
  const tag = randomBytes(6).toString("hex");
  const now = new Date().toISOString();
  const member = { id: `ai-test-m-${tag}`, username: `aim_${tag}` };
  const staff = { id: `ai-test-s-${tag}`, username: `ais_${tag}` };
  const ids = [member.id, staff.id];
  const ip = testIp();
  let roleId = 0;
  const chat = (who: typeof member) =>
    app.inject({
      method: "POST",
      url: "/api/ai/chat",
      headers: { authorization: `Bearer ${createAccessToken(who.id, who.username)}`, "x-real-ip": ip },
      payload: { messages: [{ role: "user", content: "hi" }] },
    });

  beforeAll(async () => {
    await app.register(aiRoutes);
    await app.ready();
    await db.insert(users).values(
      [member, staff].map((p) => ({ ...p, display: p.username, passwordHash: "x", pfp: "", badges: "[]", createdAt: hourAgo(), updatedAt: now })),
    );
    const [role] = await db
      .insert(roles)
      .values({ name: `ai_${tag}`, position: 1, permissions: PERMISSIONS.MUTE_MEMBERS, createdAt: now })
      .returning();
    roleId = role.id;
    await db.insert(userRoles).values({ userId: staff.id, roleId });
    // Both start the day already at the limit.
    await db.insert(aiUsageDaily).values(
      ids.map((id) => ({ actorId: `user:${id}`, day: now.slice(0, 10), userId: id, tier: "free", requests: AI_FREE_DAILY_REQUEST_LIMIT, updatedAt: now })),
    );
  });

  afterAll(async () => {
    await db.delete(aiUsageDaily).where(inArray(aiUsageDaily.userId, ids));
    await db.delete(aiUsageDaily).where(eq(aiUsageDaily.actorId, ipActorOf(ip)));
    await db.delete(userRoles).where(eq(userRoles.roleId, roleId));
    await db.delete(roles).where(eq(roles.id, roleId));
    await db.delete(users).where(inArray(users.id, ids));
    for (const id of ids) invalidateUser(id);
    await app.close();
  });

  test("stops a member at the limit, lets staff through and still counts them", async () => {
    const realFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return Response.json({ choices: [{ message: { content: "ok" } }] });
    }) as unknown as typeof fetch;
    try {
      const blocked = await chat(member);
      expect(blocked.statusCode).toBe(429);
      expect(calls).toBe(0);

      const allowed = await chat(staff);
      expect(allowed.statusCode).toBe(200);
      expect(calls).toBe(1);
      expect(JSON.parse(allowed.body).usage).toMatchObject({
        tier: "staff",
        requests: AI_FREE_DAILY_REQUEST_LIMIT + 1,
      });
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe("sign-in, bans, and the ceilings accounts share", () => {
  const app = Fastify();
  const tag = randomBytes(6).toString("hex");
  const now = new Date().toISOString();
  const mk = (k: string) => ({ id: `ai-test-${k}-${tag}`, username: `ai${k}_${tag}` });
  const [first, second, third, hasty, banned, fresh, staff] = ["a", "b", "c", "h", "bn", "fr", "st"].map(mk);
  const people = [first, second, third, hasty, banned, fresh, staff];
  const ids = people.map((p) => p.id);
  const ip = testIp();
  const ipActor = ipActorOf(ip);
  const did = Bun.randomUUIDv7();
  const otherDids = [Bun.randomUUIDv7(), Bun.randomUUIDv7()];
  const actors = [ipActor, ...[did, ...otherDids].map((d) => `did:${d}`)];
  const hi = { messages: [{ role: "user", content: "hi" }] };
  const bearer = (who: typeof first, tokenDid?: string) => ({
    authorization: `Bearer ${createAccessToken(who.id, who.username, tokenDid)}`,
    "x-real-ip": ip,
  });
  /** `did` is the signed token a client sends; `tokenDid` the id its session signed in on. */
  const chat = (who: typeof first, opts: { did?: string; tokenDid?: string } = {}) =>
    app.inject({
      method: "POST",
      url: "/api/ai/chat",
      headers: bearer(who, opts.tokenDid),
      payload: { ...hi, ...(opts.did ? { did: opts.did } : {}) },
    });
  const title = (who: typeof first) =>
    app.inject({ method: "POST", url: "/api/ai/title", headers: bearer(who), payload: { message: "hi" } });
  const requests = async (actorId: string) =>
    (await db.select().from(aiUsageDaily).where(eq(aiUsageDaily.actorId, actorId)))[0]?.requests ?? 0;
  const spend = (actorId: string, factor: number) =>
    db
      .update(aiUsageDaily)
      .set({ requests: AI_FREE_DAILY_REQUEST_LIMIT * factor })
      .where(eq(aiUsageDaily.actorId, actorId));
  const realFetch = globalThis.fetch;
  let calls = 0;
  let roleId = 0;

  beforeAll(async () => {
    await app.register(cookie, { secret: "ai-gate-test-secret" });
    await app.register(aiRoutes);
    await app.ready();
    await db.insert(users).values(
      people.map((p) => ({
        ...p,
        display: p.username,
        passwordHash: "x",
        pfp: "",
        badges: "[]",
        chatBannedUntil: p === banned ? new Date(Date.now() + 3_600_000).toISOString() : null,
        createdAt: p === fresh ? now : hourAgo(),
        updatedAt: now,
      })),
    );
    const [role] = await db
      .insert(roles)
      .values({ name: `aig_${tag}`, position: 1, permissions: PERMISSIONS.MUTE_MEMBERS, createdAt: now })
      .returning();
    roleId = role.id;
    await db.insert(userRoles).values({ userId: staff.id, roleId });
    globalThis.fetch = (async () => {
      calls++;
      return Response.json({ choices: [{ message: { content: "ok" } }] });
    }) as unknown as typeof fetch;
  });

  afterAll(async () => {
    globalThis.fetch = realFetch;
    await db.delete(aiUsageDaily).where(inArray(aiUsageDaily.actorId, [...actors, ...ids.map((id) => `user:${id}`)]));
    await db.delete(userRoles).where(eq(userRoles.roleId, roleId));
    await db.delete(roles).where(eq(roles.id, roleId));
    await db.delete(users).where(inArray(users.id, ids));
    for (const id of ids) invalidateUser(id);
    await app.close();
  });

  test("signed out, chat, title and usage are refused and nothing goes upstream", async () => {
    for (const [method, url, payload] of [
      ["POST", "/api/ai/chat", { ...hi, did: app.signCookie(did) }],
      ["POST", "/api/ai/title", { message: "hi" }],
      ["GET", "/api/ai/usage", undefined],
    ] as const) {
      const res = await app.inject({ method, url, headers: { "x-real-ip": ip }, payload });
      expect(res.statusCode).toBe(401);
      expect(JSON.parse(res.body)).toEqual({ error: AI_SIGN_IN_ERROR });
    }
    expect(calls).toBe(0);
    expect(await requests(`did:${did}`)).toBe(0);
    expect(await requests(ipActor)).toBe(0);
  });

  test("a request is counted on the account, its browser and its network", async () => {
    const res = await chat(first, { did: app.signCookie(did) });
    expect(res.statusCode).toBe(200);
    expect(await requests(`user:${first.id}`)).toBe(1);
    expect(await requests(`did:${did}`)).toBe(1);
    expect(await requests(ipActor)).toBe(1);
    // /api/mod/ai-usage lists by a row's account: the shared rows have none.
    const shared = await db.select().from(aiUsageDaily).where(inArray(aiUsageDaily.actorId, [`did:${did}`, ipActor]));
    expect(shared.map((r) => r.userId)).toEqual([null, null]);
  });

  test("the session's own device id counts when the request brings none; an unsigned one is no id", async () => {
    expect((await chat(first, { tokenDid: did })).statusCode).toBe(200);
    expect(await requests(`did:${did}`)).toBe(2);
    expect((await chat(first, { did: Bun.randomUUIDv7() })).statusCode).toBe(200);
    expect(await requests(`did:${did}`)).toBe(2);
    // Still held by the network.
    expect(await requests(ipActor)).toBe(3);
  });

  test("an account reads its own count", async () => {
    const res = await app.inject({ method: "GET", url: "/api/ai/usage", headers: bearer(first) });
    expect(JSON.parse(res.body)).toMatchObject({ tier: "free", requests: 3, remaining: AI_FREE_DAILY_REQUEST_LIMIT - 3 });
  });

  test("the title passes the gate and is not counted", async () => {
    const res = await title(first);
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ title: "ok" });
    expect(await requests(`user:${first.id}`)).toBe(3);
    expect(await requests(ipActor)).toBe(3);
  });

  test("another account on a spent browser is refused, whatever its own count", async () => {
    await spend(`did:${did}`, AI_DEVICE_CEILING_FACTOR);
    const before = calls;
    const res = await chat(second, { did: app.signCookie(did) });
    expect(res.statusCode).toBe(429);
    expect(JSON.parse(res.body).usage).toMatchObject({ requests: 0, remaining: 0 });
    expect(calls).toBe(before);
    expect(await requests(`user:${second.id}`)).toBe(0);
    // The network has room, so a browser of its own gets through.
    expect((await chat(second, { did: app.signCookie(otherDids[0]) })).statusCode).toBe(200);
  });

  test("staff are held to neither ceiling and are not counted on them", async () => {
    const [onDevice, onNetwork] = [await requests(`did:${did}`), await requests(ipActor)];
    const res = await chat(staff, { did: app.signCookie(did) });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).usage).toMatchObject({ tier: "staff", requests: 1 });
    expect(await requests(`did:${did}`)).toBe(onDevice);
    expect(await requests(ipActor)).toBe(onNetwork);
  });

  test("a spent network refuses a new account on a new browser, but not its title", async () => {
    await spend(ipActor, AI_NETWORK_CEILING_FACTOR);
    const res = await chat(third, { did: app.signCookie(otherDids[1]) });
    expect(res.statusCode).toBe(429);
    expect(JSON.parse(res.body).usage).toMatchObject({ requests: 0, remaining: 0 });
    expect(await requests(`did:${otherDids[1]}`)).toBe(0);
    expect((await title(third)).statusCode).toBe(200);
  });

  test("the per-minute limit covers chat and title together, and staff have none", async () => {
    for (let i = 0; i < AI_BURST_PER_MINUTE; i++) expect((await title(hasty)).statusCode).toBe(200);
    const before = calls;
    for (const res of [await chat(hasty), await title(hasty)]) {
      expect(res.statusCode).toBe(429);
      expect(JSON.parse(res.body)).toEqual({ error: AI_BURST_ERROR });
    }
    expect(calls).toBe(before);
    for (let i = 0; i <= AI_BURST_PER_MINUTE; i++) expect((await title(staff)).statusCode).toBe(200);
  });

  test("a brand-new account is refused", async () => {
    const res = await chat(fresh);
    expect(res.statusCode).toBe(403);
    expect(JSON.parse(res.body)).toEqual({ error: AI_NEW_ACCOUNT_ERROR });
  });

  test("a chat-banned account is refused", async () => {
    const res = await chat(banned);
    expect(res.statusCode).toBe(403);
    expect(JSON.parse(res.body)).toEqual({ error: AI_REFUSED_ERROR });
  });
});

describe("VPN and hosting addresses", () => {
  const app = Fastify();
  const tag = randomBytes(6).toString("hex");
  const now = new Date().toISOString();
  const member = { id: `ai-test-vm-${tag}`, username: `aivm_${tag}` };
  const staff = { id: `ai-test-vs-${tag}`, username: `aivs_${tag}` };
  const ids = [member.id, staff.id];
  const ips = { vpn: testIp(), school: testIp(), allowed: testIp(), unknown: testIp(), stale: testIp() };
  const allowId = `ai-test-allow-${tag}`;
  const env = { ...process.env };
  const realFetch = globalThis.fetch;
  let roleId = 0;
  let lookups: string[] = [];
  /** What the provider says when it is asked. */
  let provider: () => Response = () => new Response("down", { status: 500 });
  const chat = (who: typeof member, ip: string) =>
    app.inject({
      method: "POST",
      url: "/api/ai/chat",
      headers: { authorization: `Bearer ${createAccessToken(who.id, who.username)}`, "x-real-ip": ip },
      payload: { messages: [{ role: "user", content: "hi" }] },
    });
  // A cached proxycheck answer: a VPN exit on a hosting network, unless typed otherwise.
  const cached = (ip: string, asnType: string, freshUntil: string) =>
    db.insert(ipIntelligenceCache).values({
      ip,
      blocked: true,
      score: 100,
      reasons: '["vpn"]',
      asn: "AS64500",
      asnName: "Test Net",
      checkedAt: now,
      asnType,
      privacy: JSON.stringify({ vpn: true, proxy: false, tor: false, relay: false, hosting: true, service: "" }),
      provider: "proxycheck",
      freshUntil,
    });
  const later = new Date(Date.now() + 3_600_000).toISOString();

  beforeAll(async () => {
    // Never the real key: fetch is answered here.
    process.env.IP_INTELLIGENCE_ENABLED = "true";
    process.env.PROXYCHECK_KEY = "test-key";
    await app.register(aiRoutes);
    await app.ready();
    await db.insert(users).values(
      [member, staff].map((p) => ({ ...p, display: p.username, passwordHash: "x", pfp: "", badges: "[]", createdAt: hourAgo(), updatedAt: now })),
    );
    const [role] = await db
      .insert(roles)
      .values({ name: `aiv_${tag}`, position: 1, permissions: PERMISSIONS.MUTE_MEMBERS, createdAt: now })
      .returning();
    roleId = role.id;
    await db.insert(userRoles).values({ userId: staff.id, roleId });
    await db.insert(ipAllowlist).values({ id: allowId, ip: ips.allowed, addedBy: "test", createdAt: now });
    // Drops the remembered allowlist too, and before the rows it would delete.
    for (const ip of Object.values(ips)) await invalidateIpCache(ip);
    await cached(ips.vpn, "hosting", later);
    await cached(ips.school, "education", later);
    await cached(ips.allowed, "hosting", later);
    await cached(ips.stale, "hosting", hourAgo());
    globalThis.fetch = (async (url: string | URL | Request) => {
      if (!String(url).startsWith(PROXYCHECK_BASE_URL)) return Response.json({ choices: [{ message: { content: "ok" } }] });
      lookups.push(String(url));
      return provider();
    }) as unknown as typeof fetch;
  });

  afterAll(async () => {
    globalThis.fetch = realFetch;
    for (const key of ["IP_INTELLIGENCE_ENABLED", "PROXYCHECK_KEY"] as const) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
    await db.delete(ipAllowlist).where(eq(ipAllowlist.id, allowId));
    for (const ip of Object.values(ips)) await invalidateIpCache(ip);
    await db
      .delete(aiUsageDaily)
      .where(inArray(aiUsageDaily.actorId, [...Object.values(ips).map(ipActorOf), ...ids.map((id) => `user:${id}`)]));
    await db.delete(userRoles).where(eq(userRoles.roleId, roleId));
    await db.delete(roles).where(eq(roles.id, roleId));
    await db.delete(users).where(inArray(users.id, ids));
    for (const id of ids) invalidateUser(id);
    await app.close();
  });

  test("a cached VPN verdict refuses a member without asking the provider, and staff pass", async () => {
    lookups = [];
    const res = await chat(member, ips.vpn);
    expect(res.statusCode).toBe(403);
    expect(JSON.parse(res.body)).toEqual({ error: AI_VPN_ERROR });
    expect((await chat(staff, ips.vpn)).statusCode).toBe(200);
    expect(lookups).toEqual([]);
  });

  test("a school network and an allowlisted address pass with the same flags", async () => {
    lookups = [];
    expect((await chat(member, ips.school)).statusCode).toBe(200);
    expect((await chat(member, ips.allowed)).statusCode).toBe(200);
    expect(lookups).toEqual([]);
  });

  test("a school's address is counted but never spent", async () => {
    const row = eq(aiUsageDaily.actorId, ipActorOf(ips.school));
    await db.update(aiUsageDaily).set({ requests: AI_FREE_DAILY_REQUEST_LIMIT * AI_NETWORK_CEILING_FACTOR }).where(row);
    expect((await chat(member, ips.school)).statusCode).toBe(200);
    const [after] = await db.select().from(aiUsageDaily).where(row);
    expect(after.requests).toBe(AI_FREE_DAILY_REQUEST_LIMIT * AI_NETWORK_CEILING_FACTOR + 1);
    await db.delete(aiUsageDaily).where(row);
  });

  test("an address nothing is known about passes while the provider is down", async () => {
    provider = () => new Response("down", { status: 500 });
    expect((await chat(member, ips.unknown)).statusCode).toBe(200);
  });

  test("a listing past its freshness is asked about once more before it refuses anyone", async () => {
    lookups = [];
    provider = () =>
      Response.json({
        status: "ok",
        [ips.stale]: {
          network: { asn: "AS64500", provider: "Home Net", type: "Residential" },
          detections: { proxy: false, vpn: false, tor: false, hosting: false, anonymous: false },
        },
      });
    expect((await chat(member, ips.stale)).statusCode).toBe(200);
    expect(lookups.length).toBe(1);
    // The new answer is what is cached now.
    expect((await chat(member, ips.stale)).statusCode).toBe(200);
    expect(lookups.length).toBe(1);
  });
});

describe("staff models", () => {
  const app = Fastify();
  const tag = randomBytes(6).toString("hex");
  const now = new Date().toISOString();
  const member = { id: `ai-test-mm-${tag}`, username: `aimm_${tag}` };
  const staff = { id: `ai-test-ms-${tag}`, username: `aims_${tag}` };
  const ids = [member.id, staff.id];
  const ip = testIp();
  const ipActor = ipActorOf(ip);
  const [sol] = AI_STAFF_MODELS;
  let roleId = 0;
  let sent: string[] = [];
  const realFetch = globalThis.fetch;
  const chat = (model: string, who?: typeof member) =>
    app.inject({
      method: "POST",
      url: "/api/ai/chat",
      headers: {
        ...(who ? { authorization: `Bearer ${createAccessToken(who.id, who.username)}` } : {}),
        "x-real-ip": ip,
      },
      payload: { model, messages: [{ role: "user", content: "hi" }] },
    });

  beforeAll(async () => {
    await app.register(cookie, { secret: "ai-staff-model-test-secret" });
    await app.register(aiRoutes);
    await app.ready();
    await db.insert(users).values(
      [member, staff].map((p) => ({ ...p, display: p.username, passwordHash: "x", pfp: "", badges: "[]", createdAt: hourAgo(), updatedAt: now })),
    );
    const [role] = await db
      .insert(roles)
      .values({ name: `aim_${tag}`, position: 1, permissions: PERMISSIONS.MUTE_MEMBERS, createdAt: now })
      .returning();
    roleId = role.id;
    await db.insert(userRoles).values({ userId: staff.id, roleId });
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)).model);
      return Response.json({ choices: [{ message: { content: "ok" } }] });
    }) as unknown as typeof fetch;
  });

  afterAll(async () => {
    globalThis.fetch = realFetch;
    await db.delete(aiUsageDaily).where(inArray(aiUsageDaily.actorId, [...ids.map((id) => `user:${id}`), ipActor]));
    await db.delete(userRoles).where(eq(userRoles.roleId, roleId));
    await db.delete(roles).where(eq(roles.id, roleId));
    await db.delete(users).where(inArray(users.id, ids));
    for (const id of ids) invalidateUser(id);
    await app.close();
  });

  test("staff get the model they picked, sent upstream as is", async () => {
    sent = [];
    for (const model of AI_STAFF_MODELS) {
      const res = await chat(model, staff);
      expect(res.statusCode).toBe(200);
    }
    expect(sent).toEqual([...AI_STAFF_MODELS]);
  });

  test("a member is refused a staff model, a visitor is told to sign in, and nothing goes upstream", async () => {
    sent = [];
    const asMember = await chat(sol, member);
    expect(asMember.statusCode).toBe(403);
    expect(JSON.parse(asMember.body)).toEqual({ error: AI_STAFF_MODEL_ERROR });
    expect((await chat(sol)).statusCode).toBe(401);
    expect(sent).toEqual([]);
  });

  test("an unknown model is a 400 for staff too, and the default still works for everyone signed in", async () => {
    const unknown = await chat("custom-navy/nope", staff);
    expect(unknown.statusCode).toBe(400);
    expect(JSON.parse(unknown.body)).toEqual({ error: "Unsupported model.", allowedModels: [AI_CHAT_MODEL] });
    sent = [];
    for (const who of [member, staff]) expect((await chat(AI_CHAT_MODEL, who)).statusCode).toBe(200);
    expect(sent).toEqual([AI_CHAT_MODEL, AI_CHAT_MODEL]);
  });

  test("the client offers exactly the default and the staff models", async () => {
    const client = await import("../../src/lib/aiModels");
    expect(client.DEFAULT_AI_MODEL).toBe(AI_CHAT_MODEL);
    expect(client.AI_MODELS.map((m) => m.id)).toEqual([AI_CHAT_MODEL, ...AI_STAFF_MODELS]);
  });
});
