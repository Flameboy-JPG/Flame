import { afterAll, beforeAll, expect, test } from "bun:test";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import { randomBytes } from "crypto";
import { eq, inArray } from "drizzle-orm";
import Fastify from "fastify";
import { db } from "../data/db";
import { customBadges, roleCustomBadges, roles, userCustomBadges, userRoles, users } from "../data/schema";
import { createAccessToken } from "../lib/auth";
import { BIO_CONTACT_BLOCKED_ERROR, BIO_LINKS_BLOCKED_ERROR } from "../lib/bioModeration";
import { LINKS_BLOCKED_HERE_ERROR } from "../lib/linkAllow";
import { MEMBER_IDS_MAX, MEMBER_LIMIT_MAX, MEMBER_QUERY_MAX, MEMBER_WORDS_MAX } from "../lib/memberQuery";
import { PERMISSIONS } from "../lib/permissions";
import { clearPresence, touchPresence } from "../lib/realtime";
import { loadBadgeMaps } from "../lib/userBrief";
import { invalidateUser } from "../lib/userCache";
import { MEMBER_PAGE_RATE, PFP_MAX_BYTES, STAFF_UPLOAD_MAX_BYTES, usersRoutes } from "./users";

const app = Fastify();
const tag = randomBytes(6).toString("hex");
const a = { id: `users-test-a-${tag}`, username: `uta_${tag}` };
const late = { id: `users-test-b-${tag}`, username: `utb_${tag}` };
const headers = { authorization: `Bearer ${createAccessToken(a.id, a.username)}` };
const now = new Date().toISOString();
const userRow = (p: { id: string; username: string }) => ({
  id: p.id, username: p.username, passwordHash: "x", display: p.username, pfp: "", badges: "[]", createdAt: now, updatedAt: now,
});
let roleId = 0;
let badgeIds: number[] = [];

// The paged directory's own people. Every display name carries the mark and
// nothing else in the database does, so `q=<mark>` is exactly these.
const mark = randomBytes(6).toString("hex");
const owner = { id: `users-test-o-${tag}`, username: `uto_${tag}` };
const ownerHeaders = { authorization: `Bearer ${createAccessToken(owner.id, owner.username)}` };
const dir = [
  { id: `users-test-d1-${tag}`, username: `utd1_${tag}`, display: `B ${mark}`, bio: "second" },
  { id: `users-test-d2-${tag}`, username: `utd2_${tag}`, display: `A ${mark}`, bio: "" },
  { id: `users-test-d3-${tag}`, username: `utd3_${tag}`, display: `C ${mark} ÉCOLE`, bio: "third" },
];
const extra = { id: `users-test-d4-${tag}`, username: `utd4_${tag}`, display: `D ${mark}`, bio: "late" };
let ownerRoleId = 0;

type Page = {
  users: { id: string; display: string; badges: unknown[]; online: boolean }[];
  total: number;
  page: number;
  limit: number;
  unknown: string[];
};
const list = async (params: Record<string, string | number>, h = headers) => {
  const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
  const res = await app.inject({ method: "GET", url: `/api/users/list?${qs}`, headers: h });
  return { status: res.statusCode, body: JSON.parse(res.body) as Page & { error?: string; ids?: string[]; cap?: number } };
};

beforeAll(async () => {
  await app.register(cookie, { secret: "users-route-test-secret" });
  await app.register(multipart);
  await app.register(usersRoutes);
  await app.ready();
  await db.insert(users).values(userRow(a));
  const [role] = await db.insert(roles).values({ name: `ut_${tag}`, badges: '["TESTER"]', position: 1, permissions: 0, createdAt: now }).returning();
  roleId = role.id;
  await db.insert(userRoles).values({ userId: a.id, roleId });
  const made = await db
    .insert(customBadges)
    .values([
      { title: `role ${tag}`, createdBy: a.id, createdAt: now },
      { title: `own ${tag}`, createdBy: a.id, createdAt: now },
    ])
    .returning();
  badgeIds = made.map((b) => b.id);
  await db.insert(roleCustomBadges).values({ roleId, badgeId: badgeIds[0] });
  await db.insert(userCustomBadges).values({ userId: a.id, badgeId: badgeIds[1] });

  await db.insert(users).values([userRow(owner), ...dir.map((d) => ({ ...userRow(d), display: d.display, bio: d.bio }))]);
  const [ownerRole] = await db.insert(roles).values({ name: `uto_${tag}`, position: 2, permissions: PERMISSIONS.ADMINISTRATOR, createdAt: now }).returning();
  ownerRoleId = ownerRole.id;
  await db.insert(userRoles).values({ userId: owner.id, roleId: ownerRoleId });
});

afterAll(async () => {
  // Deleted row by row: the dev database does not enforce foreign keys, so
  // nothing cascades from the user or the role.
  await db.delete(userCustomBadges).where(eq(userCustomBadges.userId, a.id));
  await db.delete(roleCustomBadges).where(eq(roleCustomBadges.roleId, roleId));
  await db.delete(userRoles).where(inArray(userRoles.roleId, [roleId, ownerRoleId]));
  await db.delete(customBadges).where(inArray(customBadges.id, badgeIds));
  await db.delete(roles).where(inArray(roles.id, [roleId, ownerRoleId]));
  const everyone = [a, late, owner, extra, ...dir];
  await db.delete(users).where(inArray(users.id, everyone.map((p) => p.id)));
  for (const p of everyone) invalidateUser(p.id);
  clearPresence(dir[0].id);
  await app.close();
});

test("badge inputs loaded for every user match the ones loaded by id", async () => {
  const [all, one] = [await loadBadgeMaps(null), await loadBadgeMaps([a.id])];
  expect(one.topRoleBadges.get(a.id)).toBe('["TESTER"]');
  expect(one.customBadgeMap.get(a.id)?.map((b) => (typeof b === "string" ? b : b.title))).toEqual([`role ${tag}`, `own ${tag}`]);
  expect(all.topRoleBadges.get(a.id)).toBe(one.topRoleBadges.get(a.id)!);
  expect(all.customBadgeMap.get(a.id)).toEqual(one.customBadgeMap.get(a.id)!);
  expect(all.roleBits.get(a.id)).toBe(one.roleBits.get(a.id)!);
});

test("the member directory expires by age, not when a user changes", async () => {
  const first = await app.inject({ method: "GET", url: "/api/users/list", headers });
  expect(first.statusCode).toBe(200);
  expect(first.headers["cache-control"]).toBe("private, max-age=60");
  const mine = (JSON.parse(first.body) as { users: { id: string; badges: unknown[] }[] }).users.find((u) => u.id === a.id);
  expect(mine?.badges.slice(0, 1)).toEqual(["TESTER"]);

  await db.insert(users).values(userRow(late));
  invalidateUser(late.id);
  const second = await app.inject({ method: "GET", url: "/api/users/list", headers });
  expect(second.body).toBe(first.body);
});

test("a page of the directory is the matching rows in display order, with the total", async () => {
  expect((await app.inject({ method: "GET", url: `/api/users/list?q=${mark}` })).statusCode).toBe(401);

  const first = await list({ q: mark, limit: 2 });
  expect(first.status).toBe(200);
  expect(first.body.users.map((u) => u.id)).toEqual([dir[1].id, dir[0].id]);
  expect(first.body).toMatchObject({ total: 3, page: 1, limit: 2, unknown: [] });
  expect(Object.keys(first.body.users[0]).sort()).toEqual(
    ["badges", "banner", "bio", "createdAt", "display", "id", "online", "pfp", "username"],
  );

  const second = await list({ q: mark, limit: 2, page: 2 });
  expect(second.body.users.map((u) => u.id)).toEqual([dir[2].id]);
  expect(second.body.total).toBe(3);

  const past = await list({ q: mark, limit: 2, page: 9 });
  expect(past.body).toMatchObject({ users: [], total: 3, page: 9 });

  // What the Members page sends before anything is typed: an empty q is still
  // a page, never the whole list.
  const opening = await list({ q: "", page: 1, limit: 24 });
  expect(opening.body).toMatchObject({ page: 1, limit: 24, unknown: [] });
  expect(opening.body.users.length).toBeLessThanOrEqual(24);
  expect(opening.body.total).toBeGreaterThanOrEqual(opening.body.users.length);
  expect(opening.body.users.map((u) => u.display)).toEqual(
    opening.body.users.map((u) => u.display).sort((x, y) => Buffer.compare(Buffer.from(x), Buffer.from(y))),
  );
});

test("the directory's filters run on the server", async () => {
  const ids = async (q: string) => (await list({ q })).body.users.map((u) => u.id);
  expect(await ids(`${mark} has:bio`)).toEqual([dir[0].id, dir[2].id]);
  expect(await ids(`@${dir[0].username.toUpperCase()}`)).toEqual([dir[0].id]);
  // SQLite cannot fold É; the word is finished in JS and still finds it.
  expect(await ids(`${mark} école`)).toEqual([dir[2].id]);
  expect(await ids(`role:ut_${tag}`)).toEqual([a.id]);
  expect(await ids(`badge:"own ${tag}"`)).toEqual([a.id]);
  expect(await ids(`badge:tester @${a.username}`)).toEqual([a.id]);
  expect(await ids(`@${a.username} is:free`)).toEqual([a.id]);
  expect(await ids(`@${a.username} is:plus`)).toEqual([]);

  const mine = (await list({ q: `@${a.username}` })).body.users[0];
  expect(mine.badges.slice(0, 1)).toEqual(["TESTER"]);

  const odd = await list({ q: `${mark} is:nope after:whenever` });
  expect(odd.body.unknown).toEqual(["is:nope", "after:whenever"]);
  expect(odd.body.total).toBe(3);
});

test("online filters and dots use the server's own presence", async () => {
  touchPresence(dir[0].id);
  const on = await list({ q: `${mark} is:online` });
  expect(on.body.users.map((u) => [u.id, u.online])).toEqual([[dir[0].id, true]]);
  const off = await list({ q: `${mark} is:offline` });
  expect(off.body.users.map((u) => [u.id, u.online])).toEqual([[dir[1].id, false], [dir[2].id, false]]);
});

test("a cached count is corrected by the rows that come back", async () => {
  const q = `${mark} no:bio`;
  expect((await list({ q })).body.total).toBe(1);
  await db.update(users).set({ bio: "" }).where(eq(users.id, dir[0].id));
  // A full page that reaches past the cached count: counted again.
  expect((await list({ q, limit: 2 })).body.total).toBe(2);
  await db.update(users).set({ bio: "second" }).where(eq(users.id, dir[0].id));
  // A short page: the exact count, without asking.
  expect((await list({ q, limit: 2 })).body.total).toBe(1);

  const all = `${mark} before:2999-01-01`;
  expect((await list({ q: all, limit: 3 })).body.total).toBe(3);
  await db.insert(users).values({ ...userRow(extra), display: extra.display, bio: extra.bio });
  // A full page inside the cached count says nothing new: up to a minute stale.
  expect((await list({ q: all, limit: 3 })).body.total).toBe(3);
  // The page after it does.
  expect((await list({ q: all, limit: 3, page: 2 })).body).toMatchObject({ total: 4, users: [{ id: extra.id }] });
});

test("bad paging input is refused", async () => {
  const bad: Record<string, string | number>[] = [
    { limit: 0 },
    { limit: MEMBER_LIMIT_MAX + 1 },
    { limit: "many" },
    { page: 0 },
    { page: 1.5 },
    { page: 1e300 },
    { q: "x".repeat(MEMBER_QUERY_MAX + 1) },
    { q: "a\0b" },
    { q: "a ".repeat(MEMBER_WORDS_MAX + 1) },
  ];
  for (const params of bad) {
    const res = await list(params);
    expect([params, res.status]).toEqual([params, 400]);
    expect(typeof res.body.error).toBe("string");
  }
  expect((await list({ q: "x".repeat(MEMBER_QUERY_MAX) })).status).toBe(200);
  // Only bare words count: filters and handles are lookups, not row scans.
  expect((await list({ q: `${"a ".repeat(MEMBER_WORDS_MAX)}@a @b is:online has:bio` })).status).toBe(200);
});

test("only an owner gets the matching ids, without the rows", async () => {
  const refused = await list({ q: mark, ids: 1 });
  expect(refused.status).toBe(403);
  expect(refused.body.error).toBe("Owner only");

  const res = await list({ q: mark, ids: 1 }, ownerHeaders);
  expect(res.status).toBe(200);
  expect(res.body).toEqual({
    ids: [dir[1].id, dir[0].id, dir[2].id, extra.id],
    total: 4,
    cap: MEMBER_IDS_MAX,
  } as never);
  expect((await list({ q: `${mark} école`, ids: 1 }, ownerHeaders)).body.ids).toEqual([dir[2].id]);
});

test("a page has its own, larger budget than the whole list", async () => {
  const limited = Fastify();
  await limited.register(cookie, { secret: "users-route-test-secret" });
  await limited.register(rateLimit, { global: true, max: 600, timeWindow: "1 minute" });
  await limited.register(usersRoutes);
  await limited.ready();
  const get = async (url: string) => (await limited.inject({ method: "GET", url, headers })).statusCode;
  try {
    for (let i = 0; i < 6; i++) expect(await get("/api/users/list")).toBe(200);
    expect(await get("/api/users/list")).toBe(429);
    // The route keeps one count per caller; what differs is the ceiling.
    for (let i = 8; i <= MEMBER_PAGE_RATE; i++) expect(await get(`/api/users/list?q=${mark}`)).toBe(200);
    expect(await get(`/api/users/list?q=${mark}`)).toBe(429);
  } finally {
    await limited.close();
  }
});

// A loopback address is refused before any fetch, so this needs no network.
test("links and contact info are refused in a bio, pronouns and a display name", async () => {
  const patch = (payload: object, h = headers) =>
    app.inject({ method: "PATCH", url: "/api/users/settings", headers: h, payload });
  for (const [payload, expectedError] of [
    [{ bio: "come to http://127.0.0.1/x" }, BIO_LINKS_BLOCKED_ERROR],
    [{ bio: "join .gg/coolserver" }, BIO_LINKS_BLOCKED_ERROR],
    [{ bio: "email me at kid@gmail.com" }, BIO_CONTACT_BLOCKED_ERROR],
    [{ pronouns: "http://127.0.0.1" }, LINKS_BLOCKED_HERE_ERROR],
    [{ display: "http://127.0.0.1" }, LINKS_BLOCKED_HERE_ERROR],
  ] as const) {
    const res = await patch(payload);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe(expectedError);
  }
  expect((await patch({ bio: "no links, just words. discord: cooluser" })).statusCode).toBe(200);
  // Staff are exempt from bio automod.
  expect((await patch({ bio: "come to http://127.0.0.1/x" }, ownerHeaders)).statusCode).toBe(200);
  // An unchanged bio is not checked again, and clearing a bio always succeeds.
  await db.update(users).set({ bio: "old http://127.0.0.1/x" }).where(eq(users.id, a.id));
  expect((await patch({ bio: "old http://127.0.0.1/x" })).statusCode).toBe(200);
  expect((await patch({ bio: "" })).statusCode).toBe(200);
});

test("staff get the larger upload cap, everyone else gets a 413 over theirs", async () => {
  const upload = (url: string, h: Record<string, string>, bytes: number) => {
    const boundary = `----ut${tag}`;
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="x.png"\r\nContent-Type: image/png\r\n\r\n`),
      Buffer.alloc(bytes),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    return app.inject({ method: "POST", url, headers: { ...h, "content-type": `multipart/form-data; boundary=${boundary}` }, payload });
  };
  const over = PFP_MAX_BYTES + 1024;

  const member = await upload("/api/users/upload-pfp", headers, over);
  expect(member.statusCode).toBe(413);
  expect(JSON.parse(member.body).error).toBe("Image too large (max 3 MB)");

  // Past the cap, so it reaches the content check, which zeros fail.
  for (const url of ["/api/users/upload-pfp", "/api/users/upload-banner"])
    expect((await upload(url, ownerHeaders, over)).statusCode).toBe(400);

  const staffOver = await upload("/api/users/upload-banner", ownerHeaders, STAFF_UPLOAD_MAX_BYTES + 1024);
  expect(staffOver.statusCode).toBe(413);
  expect(JSON.parse(staffOver.body).error).toBe("Image too large (max 8 MB)");
});
