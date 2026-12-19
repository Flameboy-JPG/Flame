import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import cookie from "@fastify/cookie";
import { randomBytes, randomUUID } from "crypto";
import { eq, inArray, or } from "drizzle-orm";
import Fastify from "fastify";
import { db } from "../data/db";
import { aiUsageDaily, banAppeals, hardwareBans, roles, userDevices, userRoles, users, warnings } from "../data/schema";
import { runMigrations } from "../db/migrate";
import * as auditLog from "../lib/auditLog";
import { createAccessToken } from "../lib/auth";
import { activeHardwareBan, hwBanBlocks, hwBanExpiry, upsertHardwareBan } from "../lib/hardwareBans";
import { AUTOMOD_ISSUER, countActiveInfractions } from "../lib/infractions";
import * as modNotices from "../lib/modNotices";
import { PERMISSIONS } from "../lib/permissions";
import { getLockdown, setLockdown } from "../lib/siteSettings";
import { invalidateStaffUserIds } from "../lib/moderationHierarchy";
import { maskKey, maskRef } from "../lib/riskView";
import { invalidateUser } from "../lib/userCache";
import { moderationRoutes } from "./moderation";
import { trustRoutes } from "./trust";

const app = Fastify();
const tag = randomBytes(6).toString("hex");
// Every fixture's display name carries the mark and nothing else in the
// database does, so `q=<mark>` is exactly these people.
const mark = randomBytes(6).toString("hex");
const now = new Date().toISOString();
const staff = { id: `mod-test-s-${tag}`, username: `mts_${tag}`, display: "staff", coins: 0 };
const headers = { authorization: `Bearer ${createAccessToken(staff.id, staff.username)}` };
// Twelve, because both endpoints raise a limit under 10 to 10: this is the
// fewest that fills one page and leaves a short second one. Coins run against
// the usernames so the two orders cannot be mistaken for each other.
const people = Array.from({ length: 12 }, (_, i) => {
  const n = String(i + 1).padStart(2, "0");
  return { id: `mod-test-${n}-${tag}`, username: `mt${n}_${tag}`, display: `P${n} ${mark}`, coins: (i + 1) * 10 };
});
const byName = people.map((p) => p.id);
const richest = [...byName].reverse();
let roleId = 0;

type Page = { items: Record<string, unknown>[]; total: number; page: number; limit: number };
const get = async (path: string, params: Record<string, string | number>) => {
  const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
  const res = await app.inject({ method: "GET", url: `${path}?${qs}`, headers });
  expect(res.statusCode).toBe(200);
  return JSON.parse(res.body) as Page;
};
const ids = (p: Page) => p.items.map((u) => u.id);

beforeAll(async () => {
  await runMigrations();
  await app.register(cookie, { secret: "moderation-route-test-secret" });
  await app.register(moderationRoutes);
  await app.register(trustRoutes);
  await app.ready();
  await db.insert(users).values(
    [staff, ...people].map((p) => ({ ...p, passwordHash: "x", pfp: "", badges: "[]", createdAt: now, updatedAt: now })),
  );
  const [role] = await db
    .insert(roles)
    .values({ name: `mt_${tag}`, position: 1, permissions: PERMISSIONS.KICK_MEMBERS | PERMISSIONS.MANAGE_PROFILES, createdAt: now })
    .returning();
  roleId = role.id;
  await db.insert(userRoles).values({ userId: staff.id, roleId });
});

afterAll(async () => {
  // Deleted row by row: the dev database does not enforce foreign keys, so
  // nothing cascades from the user or the role.
  await db.delete(userRoles).where(eq(userRoles.roleId, roleId));
  await db.delete(roles).where(eq(roles.id, roleId));
  const everyone = [staff, ...people].map((p) => p.id);
  await db.delete(aiUsageDaily).where(inArray(aiUsageDaily.userId, everyone));
  await db.delete(users).where(inArray(users.id, everyone));
  for (const id of everyone) invalidateUser(id);
  await app.close();
});

test("member search pages by username with the exact total", async () => {
  const first = await get("/api/mod/members", { q: mark, limit: 10 });
  expect(ids(first)).toEqual(byName.slice(0, 10));
  expect({ ...first, items: 0 }).toEqual({ items: 0, total: 12, page: 1, limit: 10 });
  expect(Object.keys(first.items[0]).sort()).toEqual(
    ["badges", "banReason", "bannedUntil", "bio", "display", "id", "online", "pfp", "username"],
  );

  const second = await get("/api/mod/members", { q: mark, limit: 10, page: 2 });
  expect(ids(second)).toEqual(byName.slice(10));
  expect(second.total).toBe(12);
});

test("member search with nothing to return still has the exact total", async () => {
  expect(await get("/api/mod/members", { q: `${mark}zz`, limit: 10 })).toEqual({ items: [], total: 0, page: 1, limit: 10 });
  expect(await get("/api/mod/members", { q: mark, limit: 10, page: 9 })).toEqual({ items: [], total: 12, page: 9, limit: 10 });
  // The page that starts exactly where the matches end, and the one before it.
  expect(await get("/api/mod/members", { q: mark, limit: 12, page: 2 })).toEqual({ items: [], total: 12, page: 2, limit: 12 });
  expect(ids(await get("/api/mod/members", { q: mark, limit: 12 }))).toEqual(byName);
});

test("coin balances page richest first with the exact total", async () => {
  // Full pages: nothing in the rows says whether there are more.
  const full = await get("/api/mod/coins", { q: mark, limit: 10 });
  expect(ids(full)).toEqual(richest.slice(0, 10));
  expect({ ...full, items: 0 }).toEqual({ items: 0, total: 12, page: 1, limit: 10 });
  expect(Object.keys(full.items[0]).sort()).toEqual(["coins", "display", "id", "pfp", "username"]);
  expect((await get("/api/mod/coins", { q: mark, limit: 12 })).total).toBe(12);

  // Short pages: the total is where the page started plus what it held.
  const short = await get("/api/mod/coins", { q: mark, limit: 10, page: 2 });
  expect(ids(short)).toEqual(richest.slice(10));
  expect(short.total).toBe(12);
  const all = await get("/api/mod/coins", { q: mark, limit: 50 });
  expect(ids(all)).toEqual(richest);
  expect(all.total).toBe(12);
  expect(await get("/api/mod/coins", { q: `${mark}zz` })).toEqual({ items: [], total: 0, page: 1, limit: 50 });

  // Past the end: an empty page says nothing about how many there are.
  expect(await get("/api/mod/coins", { q: mark, limit: 10, page: 9 })).toEqual({ items: [], total: 12, page: 9, limit: 10 });
  expect(await get("/api/mod/coins", { q: mark, limit: 12, page: 2 })).toEqual({ items: [], total: 12, page: 2, limit: 12 });
});

test("password resets and the DM switch are for managers, and only on people below them", async () => {
  const mk = (n: string) => ({ id: `mod-test-${n}-${tag}`, username: `mt${n}_${tag}`, display: n, coins: 0 });
  const [manager, peer, owner] = [mk("mgr"), mk("peer"), mk("own")];
  const made = await db
    .insert(roles)
    .values([
      { name: `mtm_${tag}`, position: 2, permissions: PERMISSIONS.MANAGE_ROLES, createdAt: now },
      { name: `mto_${tag}`, position: 3, permissions: PERMISSIONS.ADMINISTRATOR, createdAt: now },
    ])
    .returning();
  const [managerRole, ownerRole] = made.map((r) => r.id);
  const everyone = [manager, peer, owner];
  await db.insert(users).values(
    everyone.map((p) => ({ ...p, passwordHash: "x", pfp: "", badges: "[]", createdAt: now, updatedAt: now })),
  );
  await db.insert(userRoles).values([
    { userId: manager.id, roleId: managerRole },
    { userId: peer.id, roleId: managerRole },
    { userId: owner.id, roleId: ownerRole },
  ]);
  const reset = (as: { id: string; username: string }, userId: string, newPassword = "a-new-password") =>
    app.inject({
      method: "POST",
      url: "/api/mod/reset-password",
      headers: { authorization: `Bearer ${createAccessToken(as.id, as.username)}` },
      payload: { userId, newPassword },
    });
  try {
    // Refusals only: a reset that goes through writes an audit event.
    expect((await reset(staff, people[0].id)).statusCode).toBe(403);
    // Past the gate, so it is the password that is turned down.
    expect((await reset(manager, people[0].id, "short")).statusCode).toBe(400);
    for (const target of [peer, owner, manager]) expect((await reset(manager, target.id)).statusCode).toBe(403);
    const rows = await db.select({ hash: users.passwordHash }).from(users).where(inArray(users.id, everyone.map((p) => p.id)));
    expect(rows.map((r) => r.hash)).toEqual(["x", "x", "x"]);
    const dms = (as: { id: string; username: string }, payload: object) =>
      app.inject({
        method: "POST",
        url: "/api/mod/dms",
        headers: { authorization: `Bearer ${createAccessToken(as.id, as.username)}` },
        payload,
      });
    expect((await dms(staff, { userId: people[0].id, disabled: true })).statusCode).toBe(403);
    expect((await dms(manager, { userId: people[0].id })).statusCode).toBe(400);
    for (const target of [peer, owner]) expect((await dms(manager, { userId: target.id, disabled: true })).statusCode).toBe(403);
  } finally {
    await db.delete(userRoles).where(inArray(userRoles.roleId, [managerRole, ownerRole]));
    await db.delete(roles).where(inArray(roles.id, [managerRole, ownerRole]));
    await db.delete(users).where(inArray(users.id, everyone.map((p) => p.id)));
    for (const p of everyone) invalidateUser(p.id);
  }
});

test("ai usage lists staff-tier rows of the last 30 days and nothing else", async () => {
  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
  const row = (userId: string, day: string, tier: string, requests: number) =>
    ({ actorId: `user:${userId}`, day, userId, tier, requests, inputChars: requests * 10, images: 1, updatedAt: `${day}T12:00:00.000Z` });
  await db.insert(aiUsageDaily).values([
    row(staff.id, daysAgo(0), "staff", 7),
    row(staff.id, daysAgo(10), "staff", 5),
    // Outside the window, and a member's row: neither may be counted.
    row(staff.id, daysAgo(40), "staff", 99),
    row(people[0].id, daysAgo(0), "free", 50),
  ]);

  const res = await app.inject({ method: "GET", url: "/api/mod/ai-usage", headers });
  expect(res.statusCode).toBe(200);
  const { items } = JSON.parse(res.body) as { items: Record<string, unknown>[] };
  expect(items.some((i) => i.id === people[0].id)).toBe(false);
  expect(items.find((i) => i.id === staff.id)).toEqual({
    id: staff.id,
    username: staff.username,
    display: staff.display,
    pfp: "",
    today: 7,
    week: 7,
    month: 12,
    inputChars: 120,
    images: 2,
    lastAt: `${daysAgo(0)}T12:00:00.000Z`,
  });

  const anon = await app.inject({ method: "GET", url: "/api/mod/ai-usage" });
  expect(anon.statusCode).toBe(401);
});

// --- device bans and appeals ---------------------------------------------------

type Person = { id: string; username: string };
const asUser = (p: Person) => ({ authorization: `Bearer ${createAccessToken(p.id, p.username)}` });
// Another account's ban placed it: the source never needs to exist.
const SOURCE = `mod-test-src-${tag}`;

// An owner, an appeals reader, two mods at the same level (neither may
// moderate the other) and a member, with their roles; every device row and
// ban they leave is removed. Audit writes are stubbed out.
async function withStaff(body: (s: Record<"owner" | "appeals" | "mod" | "peer" | "member", Person>) => Promise<void>) {
  const mk = (n: string) => ({ id: `mod-test-${n}-${tag}`, username: `mt${n}_${tag}`, display: n, coins: 0 });
  const s = { owner: mk("dbo"), appeals: mk("dba"), mod: mk("dbm"), peer: mk("dbp"), member: mk("dbu") };
  const all = Object.values(s);
  const made = await db
    .insert(roles)
    .values([
      { name: `mtdo_${tag}`, position: 5, permissions: PERMISSIONS.ADMINISTRATOR, createdAt: now },
      { name: `mtda_${tag}`, position: 3, permissions: PERMISSIONS.VIEW_APPEALS, createdAt: now },
      // What the boot backfill leaves on a role that could ban.
      {
        name: `mtdb_${tag}`,
        position: 2,
        permissions: PERMISSIONS.BAN_MEMBERS | PERMISSIONS.MANAGE_TRUST | PERMISSIONS.MANAGE_NETWORK_BANS,
        createdAt: now,
      },
    ])
    .returning();
  const [own, appeals, ban] = made.map((r) => r.id);
  await db.insert(users).values(all.map((p) => ({ ...p, passwordHash: "x", pfp: "", badges: "[]", createdAt: now, updatedAt: now })));
  await db.insert(userRoles).values([
    { userId: s.owner.id, roleId: own },
    { userId: s.appeals.id, roleId: appeals },
    { userId: s.mod.id, roleId: ban },
    { userId: s.peer.id, roleId: ban },
  ]);
  const audit = spyOn(auditLog, "writeAuditEvent").mockImplementation(async () => {});
  const ids = all.map((p) => p.id);
  try {
    await body(s);
  } finally {
    audit.mockRestore();
    const keys = (await db.select({ k: userDevices.fingerprint }).from(userDevices).where(inArray(userDevices.userId, ids))).map((r) => r.k);
    await db
      .delete(hardwareBans)
      .where(or(inArray(hardwareBans.fingerprint, ["-", ...keys]), inArray(hardwareBans.sourceUserId, [SOURCE, ...ids])));
    await db.delete(userDevices).where(inArray(userDevices.userId, ids));
    await db.delete(banAppeals).where(inArray(banAppeals.username, all.map((p) => p.username)));
    await db.delete(userRoles).where(inArray(userRoles.roleId, made.map((r) => r.id)));
    await db.delete(roles).where(inArray(roles.id, made.map((r) => r.id)));
    await db.delete(users).where(inArray(users.id, ids));
    for (const id of ids) invalidateUser(id);
  }
}

const seenOn = (userId: string, keys: string[]) =>
  db.insert(userDevices).values(keys.map((fingerprint) => ({ userId, fingerprint, firstSeen: now, lastSeen: now })));

test("the appeals list gives the address and the device as refs below the owner", async () => {
  await withStaff(async (s) => {
    const ip = "203.0.113.77";
    const fp = randomBytes(32).toString("hex");
    const id = randomUUID();
    await db.insert(banAppeals).values({ id, username: s.member.username, ip, fingerprint: fp, message: "not me", status: "pending", createdAt: new Date().toISOString() });
    const row = async (who: Person) => {
      const res = await app.inject({ method: "GET", url: "/api/mod/appeals?status=all", headers: asUser(who) });
      expect(res.statusCode).toBe(200);
      return (JSON.parse(res.body) as { id: string }[]).find((r) => r.id === id);
    };
    const below = await row(s.appeals);
    expect(below).toMatchObject({ ip: maskRef(ip, "ip"), fingerprint: maskKey(fp) });
    expect(JSON.stringify(below)).not.toContain(ip);
    expect(JSON.stringify(below)).not.toContain(fp);
    expect(await row(s.owner)).toMatchObject({ ip, fingerprint: fp });
  });
});

test("lifting a member's device bans skips every key that is also someone's the actor cannot moderate", async () => {
  await withStaff(async (s) => {
    const [own, shared, peerOnly] = [Bun.randomUUIDv7(), Bun.randomUUIDv7(), Bun.randomUUIDv7()];
    await seenOn(s.member.id, [`did:${own}`, `did:${shared}`]);
    await seenOn(s.peer.id, [`did:${shared}`, `did:${peerOnly}`]);
    for (const d of [own, shared]) await upsertHardwareBan({ fingerprint: `did:${d}`, reason: "by hand", bannedBy: "x", expiresAt: null });
    // The member's ban reached the peer's browser once: still the peer's.
    await upsertHardwareBan({ fingerprint: `did:${peerOnly}`, reason: "auto", bannedBy: "x", expiresAt: null, sourceUserId: s.member.id });
    const lift = () => app.inject({ method: "POST", url: "/api/mod/hw-ban/lift", headers: asUser(s.mod), payload: { userId: s.member.id } });

    expect((await lift()).statusCode).toBe(200);
    expect(await activeHardwareBan(`did:${own}`)).toBeNull();
    expect(await activeHardwareBan(`did:${shared}`)).not.toBeNull();
    expect(await activeHardwareBan(`did:${peerOnly}`)).not.toBeNull();
    // What is left is all the peer's, so nothing this mod may lift.
    expect((await lift()).statusCode).toBe(403);
    expect(await activeHardwareBan(`did:${shared}`)).not.toBeNull();
  });
});

test("a profile reads device-banned only for a ban that keeps someone out", async () => {
  await withStaff(async (s) => {
    const hw = `mthw${tag}`;
    const visitorId = randomBytes(16).toString("hex");
    const legacy = randomBytes(32).toString("hex");
    const browser = Bun.randomUUIDv7();
    await seenOn(s.member.id, [`hw:${hw}`, visitorId, legacy, `did:${browser}`]);
    const deviceBanned = async () =>
      JSON.parse((await app.inject({ method: "GET", url: `/api/mod/status/${s.member.id}`, headers: asUser(s.mod) })).body)
        .deviceBanned;
    const auto = (fingerprint: string) =>
      upsertHardwareBan({ fingerprint, reason: "auto", bannedBy: "CherriBot", expiresAt: null, sourceUserId: SOURCE });
    const lift = (fingerprint: string) => db.delete(hardwareBans).where(eq(hardwareBans.fingerprint, fingerprint));

    // Automatic bans on hardware hashes are sign-up signals only.
    await auto(`hw:${hw}`);
    await auto(visitorId);
    expect(await deviceBanned()).toBe(false);
    // Staff's own ban on one blocks.
    await db.update(hardwareBans).set({ sourceUserId: null }).where(eq(hardwareBans.fingerprint, `hw:${hw}`));
    expect(await deviceBanned()).toBe(true);
    await lift(`hw:${hw}`);
    await db.update(hardwareBans).set({ sourceUserId: null }).where(eq(hardwareBans.fingerprint, visitorId));
    expect(await deviceBanned()).toBe(true);
    await lift(visitorId);
    // A salted fingerprint's or a browser's always does.
    for (const key of [legacy, `did:${browser}`]) {
      await auto(key);
      expect(await deviceBanned()).toBe(true);
      await lift(key);
    }
    expect(await deviceBanned()).toBe(false);
  });
});

// The member has their own browser, a shared one (the peer's too), their own
// machine and a legacy fingerprint, which is also their last one.
async function withDevices(s: Record<"owner" | "appeals" | "mod" | "peer" | "member", Person>) {
  const [own, shared] = [Bun.randomUUIDv7(), Bun.randomUUIDv7()];
  const keys = {
    own: `did:${own}`,
    shared: `did:${shared}`,
    hw: `hw:mtlvl${randomBytes(6).toString("hex")}`,
    legacy: randomBytes(32).toString("hex"),
  };
  await seenOn(s.member.id, Object.values(keys));
  await seenOn(s.peer.id, [keys.shared]);
  await db.update(users).set({ lastFingerprint: keys.legacy }).where(eq(users.id, s.member.id));
  // withStaff writes roles straight to the table, which the staff list's
  // minute-long cache does not hear about.
  invalidateStaffUserIds();
  return keys;
}

const hwBan = (as: Person, payload: Record<string, unknown>) =>
  app.inject({ method: "POST", url: "/api/mod/hw-ban", headers: asUser(as), payload });

test("the device ban preview keeps its old fields and adds what each level reaches, with no keys", async () => {
  await withStaff(async (s) => {
    const keys = await withDevices(s);
    const res = await app.inject({ method: "GET", url: `/api/mod/hw-ban/preview/${s.member.id}`, headers: asUser(s.mod) });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body).toMatchObject({ accounts: 1, usernames: [s.member.username], crowded: false, alreadyBanned: false });
    expect(body.levels).toEqual({
      browser: { keys: 1, otherAccounts: 0, usernames: [], fleet: false, alreadyBanned: 0 },
      device: { keys: 3, otherAccounts: 0, usernames: [], fleet: false, alreadyBanned: 0 },
      all: { keys: 4, otherAccounts: 1, usernames: [s.peer.username], fleet: false, alreadyBanned: 0 },
    });
    for (const key of Object.values(keys)) expect(res.body).not.toContain(key.replace(/^(did|hw):/, ""));
  });
});

test("a device ban can be placed on an account that is already banned", async () => {
  await withStaff(async (s) => {
    await withDevices(s);
    await db.update(users).set({ chatBannedUntil: new Date(Date.now() + 86_400_000).toISOString() }).where(eq(users.id, s.member.id));
    expect((await hwBan(s.mod, { userId: s.member.id, level: "browser", days: 0 })).statusCode).toBe(200);
  });
});

test("a level ban places hand-made bans that block, capped on hardware at the device level only", async () => {
  await withStaff(async (s) => {
    const keys = await withDevices(s);
    expect((await hwBan(s.mod, { userId: s.member.id, level: "everything", days: 0 })).statusCode).toBe(400);
    // The appeals reader has no device on file: nothing to ban at any level.
    expect((await hwBan(s.owner, { userId: s.appeals.id, level: "all", days: 0 })).statusCode).toBe(400);

    const res = await hwBan(s.mod, { userId: s.member.id, level: "device", days: 0, reason: "evasion" });
    expect(res.statusCode).toBe(200);
    const placed = [keys.own, keys.hw, keys.legacy];
    expect(JSON.parse(res.body)).toMatchObject({ success: true, banned: 3, level: "device" });
    expect([...JSON.parse(res.body).keys].sort()).toEqual(placed.map(maskKey).sort());
    for (const key of placed) {
      const row = await activeHardwareBan(key);
      expect(row).toMatchObject({ sourceUserId: null, reason: "evasion" });
      expect(hwBanBlocks(row!)).toBe(true);
    }
    expect((await activeHardwareBan(keys.own))!.expiresAt).toBeNull();
    expect((await activeHardwareBan(keys.legacy))!.expiresAt).toBeNull();
    expect((await activeHardwareBan(keys.hw))!.expiresAt! < hwBanExpiry(31)!).toBe(true);
    expect(await activeHardwareBan(keys.shared)).toBeNull();

    const all = await hwBan(s.owner, { userId: s.member.id, level: "all", days: 0 });
    expect(all.statusCode).toBe(200);
    expect(JSON.parse(all.body)).toMatchObject({ banned: 4, level: "all" });
    expect([...JSON.parse(all.body).keys].sort()).toEqual(Object.values(keys).sort());
    expect((await activeHardwareBan(keys.hw))!.expiresAt).toBeNull();
    expect((await activeHardwareBan(keys.shared))!.expiresAt).toBeNull();
  });
});

test("a ban without a level is still the one key it always was", async () => {
  await withStaff(async (s) => {
    const keys = await withDevices(s);
    const res = await hwBan(s.mod, { userId: s.member.id, days: 0, reason: "old panel" });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ success: true, fingerprint: maskKey(keys.legacy) });
    expect(await activeHardwareBan(keys.legacy)).toMatchObject({ sourceUserId: null });
    for (const key of [keys.own, keys.shared, keys.hw]) expect(await activeHardwareBan(key)).toBeNull();
  });
});

test("a level that reaches an account the moderator cannot moderate is refused whole", async () => {
  await withStaff(async (s) => {
    const keys = await withDevices(s);
    expect((await hwBan(s.mod, { userId: s.member.id, level: "all", days: 0 })).statusCode).toBe(403);
    for (const key of Object.values(keys)) expect(await activeHardwareBan(key)).toBeNull();
    // The browser level leaves the peer's browser alone, so it goes through.
    expect((await hwBan(s.mod, { userId: s.member.id, level: "browser", days: 0 })).statusCode).toBe(200);
    expect(await activeHardwareBan(keys.own)).not.toBeNull();
    expect(await activeHardwareBan(keys.shared)).toBeNull();
  });
});

test("excusing keeps an infraction on record and stops it counting; only an owner removes one", async () => {
  const mk = (n: string) => ({ id: `mod-test-${n}-${tag}`, username: `mt${n}_${tag}`, display: n, coins: 0 });
  const [owner, warner, member] = [mk("xo"), mk("xw"), mk("xu")];
  const everyone = [owner, warner, member];
  const made = await db
    .insert(roles)
    .values([
      { name: `mtxo_${tag}`, position: 3, permissions: PERMISSIONS.ADMINISTRATOR, createdAt: now },
      { name: `mtxw_${tag}`, position: 2, permissions: PERMISSIONS.WARN_MEMBERS | PERMISSIONS.VIEW_APPEALS, createdAt: now },
    ])
    .returning();
  await db.insert(users).values(everyone.map((p) => ({ ...p, passwordHash: "x", pfp: "", badges: "[]", createdAt: now, updatedAt: now })));
  await db.insert(userRoles).values([
    { userId: owner.id, roleId: made[0].id },
    { userId: warner.id, roleId: made[1].id },
  ]);
  const audit = spyOn(auditLog, "writeAuditEvent").mockImplementation(async () => {});
  const notice = spyOn(modNotices, "postModNotice").mockImplementation(async () => {});
  const at = new Date().toISOString();
  const rows = [0, 1, 2, 3].map((i) => ({
    id: randomUUID(),
    userId: member.id,
    kind: "warn",
    reason: `test ${i}`,
    issuedBy: i === 3 ? AUTOMOD_ISSUER : "tester",
    createdAt: at,
  }));
  await db.insert(warnings).values(rows);
  const del = (as: Person, id: string, hide = false) =>
    app.inject({ method: "DELETE", url: `/api/mod/warnings/${id}${hide ? "?hide=1" : ""}`, headers: asUser(as) });
  const list = async () =>
    JSON.parse((await app.inject({ method: "GET", url: `/api/mod/warnings/${member.id}`, headers: asUser(warner) })).body) as {
      id: string;
      active: boolean;
      excused: boolean;
      excusedBy: string | null;
    }[];
  try {
    expect(await countActiveInfractions(member.id)).toBe(4);
    expect((await del(warner, rows[0].id)).statusCode).toBe(200);
    expect((await list()).find((r) => r.id === rows[0].id)).toMatchObject({ active: false, excused: true, excusedBy: warner.username });
    expect((await list()).find((r) => r.id === rows[1].id)).toMatchObject({ active: true, excused: false, excusedBy: null });
    expect(await countActiveInfractions(member.id)).toBe(3);
    // Excusing it again does nothing, so nothing is announced twice.
    expect((await del(warner, rows[0].id)).statusCode).toBe(200);
    expect(notice).toHaveBeenCalledTimes(1);

    // An excused infraction can't be appealed; approving an appeal excuses.
    const appeal = (id: string) =>
      app.inject({ method: "POST", url: `/api/me/infractions/${id}/appeal`, headers: asUser(member), payload: { message: "that was not spam" } });
    const appealId = randomUUID();
    await db.insert(banAppeals).values({ id: appealId, username: member.username, ip: "203.0.113.9", message: "not spam", status: "pending", warningId: rows[3].id, createdAt: at });
    expect((await app.inject({ method: "POST", url: `/api/mod/appeals/${appealId}/approve`, headers: asUser(warner) })).statusCode).toBe(200);
    expect((await list()).find((r) => r.id === rows[3].id)).toMatchObject({ excused: true, excusedBy: warner.username });
    await db.delete(banAppeals).where(eq(banAppeals.id, appealId));
    expect((await appeal(rows[3].id)).statusCode).toBe(400);

    const refused = await del(warner, rows[1].id, true);
    expect(refused.statusCode).toBe(403);
    expect(JSON.parse(refused.body)).toEqual({ error: "Owner only" });
    expect((await list()).length).toBe(4);
    // An owner removes an active one and an excused one alike.
    expect((await del(owner, rows[1].id, true)).statusCode).toBe(200);
    expect((await del(owner, rows[0].id, true)).statusCode).toBe(200);
    expect((await list()).map((r) => r.id).sort()).toEqual([rows[2].id, rows[3].id].sort());
    expect(await countActiveInfractions(member.id)).toBe(1);
  } finally {
    audit.mockRestore();
    notice.mockRestore();
    await db.delete(warnings).where(eq(warnings.userId, member.id));
    await db.delete(banAppeals).where(eq(banAppeals.username, member.username));
    await db.delete(userRoles).where(inArray(userRoles.roleId, made.map((r) => r.id)));
    await db.delete(roles).where(inArray(roles.id, made.map((r) => r.id)));
    await db.delete(users).where(inArray(users.id, everyone.map((p) => p.id)));
    for (const p of everyone) invalidateUser(p.id);
  }
});
test("banning alone no longer reaches trust or the device tools", async () => {
  await withStaff(async (s) => {
    await db.update(roles).set({ permissions: PERMISSIONS.BAN_MEMBERS }).where(eq(roles.name, `mtdb_${tag}`));
    invalidateUser(s.mod.id);
    const as = asUser(s.mod);
    const userId = s.member.id;
    expect((await app.inject({ method: "POST", url: "/api/mod/trust", headers: as, payload: { userId, override: "granted" } })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/mod/hw-ban", headers: as, payload: { userId, reason: "x" } })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/mod/hw-ban/lift", headers: as, payload: { userId } })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/api/mod/ip-allowlist", headers: as })).statusCode).toBe(403);
    // Status still answers, without the two fields that belong to the new bits.
    const status = await app.inject({ method: "GET", url: `/api/mod/status/${userId}`, headers: as });
    expect(status.statusCode).toBe(200);
    const body = JSON.parse(status.body);
    expect(body.trust).toBeUndefined();
    expect(body.deviceBanned).toBeUndefined();
    expect(body.deviceBanExempt).toBeUndefined();
    const [after] = await db.select({ o: users.trustOverride }).from(users).where(eq(users.id, userId));
    expect(after.o).toBeNull();
  });
});

test("trust is its own bit: a role with only Manage Trust can set it", async () => {
  await withStaff(async (s) => {
    await db.update(roles).set({ permissions: PERMISSIONS.MANAGE_TRUST }).where(eq(roles.name, `mtdb_${tag}`));
    invalidateUser(s.mod.id);
    const res = await app.inject({
      method: "POST",
      url: "/api/mod/trust",
      headers: asUser(s.mod),
      payload: { userId: s.member.id, override: "revoked" },
    });
    expect(res.statusCode).toBe(200);
    const [after] = await db.select({ o: users.trustOverride }).from(users).where(eq(users.id, s.member.id));
    expect(after.o).toBe("revoked");
  });
});

// --- resetting a profile's banner and bio -------------------------------------
test("the Admin tier clears a banner or a bio, and a lower tier is refused", async () => {
  const target = people[0];
  const memberHeaders = { authorization: `Bearer ${createAccessToken(people[1].id, people[1].username)}` };
  const post = (url: string, h = headers) => app.inject({ method: "POST", url, headers: h, payload: { userId: target.id } });
  const row = async () => (await db.select({ banner: users.banner, bio: users.bio }).from(users).where(eq(users.id, target.id)))[0];

  await db.update(users).set({ banner: "https://example.com/x.png", bio: "something rude" }).where(eq(users.id, target.id));

  expect((await post("/api/mod/reset-banner", memberHeaders)).statusCode).toBe(403);
  expect((await post("/api/mod/reset-bio", memberHeaders)).statusCode).toBe(403);
  expect(await row()).toEqual({ banner: "https://example.com/x.png", bio: "something rude" });

  const banner = await post("/api/mod/reset-banner");
  expect(banner.statusCode).toBe(200);
  // Each reset touches only its own field.
  expect(await row()).toEqual({ banner: null, bio: "something rude" });
  const bio = await post("/api/mod/reset-bio");
  expect(bio.statusCode).toBe(200);
  expect(await row()).toEqual({ banner: null, bio: "" });

  expect((await app.inject({ method: "POST", url: "/api/mod/reset-bio", headers, payload: {} })).statusCode).toBe(400);
  expect((await app.inject({ method: "POST", url: "/api/mod/reset-banner", headers, payload: { userId: "nobody" } })).statusCode).toBe(404);
});

test("the dm access switch is owner only, validated, stored and audited", async () => {
  await withStaff(async (s) => {
    const before = (await getLockdown()).dmAccess;
    const call = (p: Person, method: "GET" | "POST", payload?: object) =>
      app.inject({ method, url: "/api/mod/dm-access", headers: asUser(p), payload });
    const events = (auditLog.writeAuditEvent as unknown as { mock: { calls: [auditLog.AuditEvent][] } }).mock;
    try {
      for (const who of [s.mod, s.appeals, s.member]) {
        expect((await call(who, "GET")).statusCode).toBe(403);
        expect((await call(who, "POST", { access: "everyone" })).statusCode).toBe(403);
      }
      expect((await app.inject({ method: "GET", url: "/api/mod/dm-access" })).statusCode).toBe(401);
      expect((await call(s.owner, "POST", { access: "sometimes" })).statusCode).toBe(400);
      expect((await call(s.owner, "POST", {})).statusCode).toBe(400);

      let prev = before;
      for (const mode of ["staff", "everyone", "off"] as const) {
        const res = await call(s.owner, "POST", { access: mode });
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body)).toEqual({ access: mode });
        expect(JSON.parse((await call(s.owner, "GET")).body)).toEqual({ access: mode });
        const last = events.calls.at(-1)![0];
        expect(last).toMatchObject({ type: "dms.access_changed", changes: `${prev} → ${mode}` });
        prev = mode;
      }
    } finally {
      await setLockdown({ dmAccess: before }, s.owner.id);
    }
  });
});
