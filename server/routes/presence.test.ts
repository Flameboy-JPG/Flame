import { afterAll, beforeAll, expect, test } from "bun:test";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import websocket from "@fastify/websocket";
import { randomUUID } from "crypto";
import { eq } from "drizzle-orm";
import Fastify from "fastify";
import { db } from "../data/db";
import { users, warnings } from "../data/schema";
import { runMigrations } from "../db/migrate";
import { createAccessToken } from "../lib/auth";
import { RELAY_HEADER, RELAY_PATH, relayKey, takeRelayBatch } from "../lib/presenceRelay";
import { clearPresence, isUserOnline } from "../lib/realtime";
import { heartbeatRoutes, presenceRoutes } from "./presence";

const app = Fastify();
let anonymousId: string | undefined;

beforeAll(async () => {
  await runMigrations();
  await app.register(cookie, { secret: "presence-test-secret" });
  await app.register(rateLimit);
  await app.register(websocket);
  await app.register(presenceRoutes);
  await app.ready();
});

afterAll(async () => {
  if (anonymousId) clearPresence(`anon:${anonymousId}`);
  await app.close();
});

test("anonymous heartbeats feed the cached public presence count", async () => {
  const heartbeat = await app.inject({
    method: "POST",
    url: "/api/presence/heartbeat",
    payload: {},
  });
  expect(heartbeat.statusCode).toBe(200);
  const body = heartbeat.json() as { visitorToken: string };
  const unsigned = app.unsignCookie(body.visitorToken);
  expect(unsigned.valid).toBe(true);
  anonymousId = unsigned.value ?? undefined;

  const count = await app.inject({ method: "GET", url: "/api/presence/count" });
  expect(count.statusCode).toBe(200);
  expect((count.json() as { count: number }).count).toBeGreaterThanOrEqual(1);
  expect(count.headers["cache-control"]).toBe("public, max-age=5");
});

test("the relay endpoint takes a worker's batch with the key and is a 404 without it", async () => {
  const id = `relayed-${randomUUID()}`;
  const post = (headers: Record<string, string>) =>
    app.inject({ method: "POST", url: RELAY_PATH, headers, payload: { users: [id] } });
  expect((await post({})).statusCode).toBe(404);
  expect((await post({ [RELAY_HEADER]: "not-the-key" })).statusCode).toBe(404);
  expect(isUserOnline(id)).toBe(false);
  const ok = await post({ [RELAY_HEADER]: relayKey() });
  expect(ok.statusCode).toBe(200);
  expect(isUserOnline(id)).toBe(true);
  clearPresence(id);
});

test("on a ROLE=api worker a heartbeat is answered the same and handed to the relay, not counted here", async () => {
  const worker = Fastify();
  const role = process.env.ROLE;
  process.env.ROLE = "api";
  try {
    await worker.register(cookie, { secret: "presence-test-secret" });
    await worker.register(heartbeatRoutes);
    await worker.ready();
  } finally {
    if (role === undefined) delete process.env.ROLE;
    else process.env.ROLE = role;
  }
  takeRelayBatch();
  const res = await worker.inject({ method: "POST", url: "/api/presence/heartbeat", payload: {} });
  expect(res.statusCode).toBe(200);
  const visitor = worker.unsignCookie((res.json() as { visitorToken: string }).visitorToken).value!;
  expect(takeRelayBatch()).toEqual({ users: [], visitors: [visitor], signedIn: [] });
  expect(clearPresence(`anon:${visitor}`)).toBe(false);
  await worker.close();
});

test("the standing page shows an excused infraction as excused, uncounted, and never says who excused it", async () => {
  const id = `presence-test-${randomUUID()}`;
  const at = new Date().toISOString();
  await db.insert(users).values({ id, username: id, display: id, pfp: "", passwordHash: "x", badges: "[]", createdAt: at, updatedAt: at });
  const [kept, excused] = [randomUUID(), randomUUID()];
  await db.insert(warnings).values([
    { id: kept, userId: id, kind: "warn", reason: "test", issuedBy: "tester", createdAt: at },
    { id: excused, userId: id, kind: "warn", reason: "test", issuedBy: "tester", createdAt: at, excusedAt: at, excusedBy: "excuser-name" },
  ]);
  try {
    const res = await app.inject({
      method: "GET",
      url: "/api/me/standing",
      headers: { authorization: `Bearer ${createAccessToken(id, id)}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { activeCount: number; infractions: { id: string; active: boolean; excused: boolean }[] };
    expect(body.activeCount).toBe(1);
    expect(body.infractions.find((i) => i.id === kept)).toMatchObject({ active: true, excused: false });
    expect(body.infractions.find((i) => i.id === excused)).toMatchObject({ active: false, excused: true });
    expect(res.body).not.toContain("excuser-name");
  } finally {
    await db.delete(warnings).where(eq(warnings.userId, id));
    await db.delete(users).where(eq(users.id, id));
  }
});
