import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { eq } from "drizzle-orm";
import Fastify from "fastify";
import { db } from "../data/db";
import { cloudSaveOrigins, users } from "../data/schema";
import { createAccessToken } from "../lib/auth";
import { stripDeviceLocalKeys } from "../lib/cloudSaves";
import { invalidateUser } from "../lib/userCache";
import { savesRoutes } from "./saves";

const app = Fastify();
const tag = randomBytes(6).toString("hex");
const me = { id: `saves-test-${tag}`, username: `sv_${tag}` };
const headers = { authorization: `Bearer ${createAccessToken(me.id, me.username)}` };
const now = new Date().toISOString();
const rows = [
  { origin: "https://a.test", ls: JSON.stringify({ k: 'v "1" é', n: "2" }), idb: JSON.stringify({ db: { s: [1, 2] } }), updatedAt: "2026-01-01T00:00:00.000Z" },
  // Saved before uploads were stripped: still carries the playback queue.
  { origin: "https://b.test", ls: JSON.stringify({ keep: "1", cherri_music_queue_v1: "[]" }), idb: null, updatedAt: "2026-02-01T00:00:00.000Z" },
];

beforeAll(async () => {
  await app.register(savesRoutes);
  await app.ready();
  await db.insert(users).values({ id: me.id, username: me.username, passwordHash: "x", display: me.username, pfp: "", badges: "[]", createdAt: now, updatedAt: now });
  await db.insert(cloudSaveOrigins).values(rows.map((r) => ({ ...r, userId: me.id, hash: null })));
});

afterAll(async () => {
  await db.delete(cloudSaveOrigins).where(eq(cloudSaveOrigins.userId, me.id));
  await db.delete(users).where(eq(users.id, me.id));
  invalidateUser(me.id);
  await app.close();
});

// What the route sent while it still parsed each column and let Fastify
// stringify the result.
const parsed = (r: (typeof rows)[number]) => ({
  ls: stripDeviceLocalKeys(JSON.parse(r.ls)),
  idb: r.idb ? JSON.parse(r.idb) : null,
});
const get = (query: string) => app.inject({ method: "GET", url: `/api/saves${query}`, headers });

test("one origin: the spliced body is byte for byte the parsed one", async () => {
  for (const r of rows) {
    const res = await get(`?origin=${encodeURIComponent(r.origin)}`);
    expect(res.headers["content-type"]).toBe("application/json; charset=utf-8");
    expect(res.body).toBe(JSON.stringify({ ...parsed(r), updatedAt: r.updatedAt }));
  }
  expect((await get("?origin=https%3A%2F%2Fnone.test")).body).toBe('{"ls":null,"idb":null,"updatedAt":null}');
});

test("whole map: keyed by origin, queue stripped, newest updatedAt", async () => {
  const res = await get("");
  expect(JSON.parse(res.body)).toEqual({
    ls: { "https://a.test": parsed(rows[0]).ls, "https://b.test": { keep: "1" } },
    idb: { "https://a.test": parsed(rows[0]).idb },
    updatedAt: rows[1].updatedAt,
  });
});

test("meta: says which copy is stored without sending it", async () => {
  const origin = "https://meta.test";
  const q = `?origin=${encodeURIComponent(origin)}&meta=1`;
  const meta = async (query: string) => JSON.parse((await get(query)).body);
  expect(await meta(q)).toEqual({ updatedAt: null, hash: null });
  expect((await get("?meta=1")).statusCode).toBe(400);
  // A row stored without a hash (legacy split, old client) still has a date.
  expect(await meta(`?origin=${encodeURIComponent(rows[0].origin)}&meta=1`)).toEqual({
    updatedAt: rows[0].updatedAt,
    hash: null,
  });

  const put = async (body: object) =>
    JSON.parse((await app.inject({ method: "PUT", url: "/api/saves", headers, payload: body })).body);
  const saved = await put({ origin, ls: { a: "1" }, hash: "abc123" });
  expect(saved.success).toBe(true);
  expect(typeof saved.updatedAt).toBe("string");
  expect(await meta(q)).toEqual({ updatedAt: saved.updatedAt, hash: "abc123" });
  // An unchanged upload reports the date of the copy that is already there.
  expect(await put({ origin, ls: { a: "1" }, hash: "abc123" })).toEqual({
    success: true,
    unchanged: true,
    updatedAt: saved.updatedAt,
  });
});
