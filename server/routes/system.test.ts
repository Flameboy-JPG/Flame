import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { eq } from "drizzle-orm";
import Fastify from "fastify";
import { db } from "../data/db";
import { ipIntelligenceCache } from "../data/schema";
import { runMigrations } from "../db/migrate";
import { siteProof } from "../lib/auth";
import { systemRoutes } from "./system";

const app = Fastify();
const octet = 1 + (parseInt(randomBytes(1).toString("hex"), 16) % 250);
const KNOWN_IP = `198.51.100.${octet}`;
const UNKNOWN_IP = `203.0.113.${octet}`;

beforeAll(async () => {
  await runMigrations();
  await db.delete(ipIntelligenceCache).where(eq(ipIntelligenceCache.ip, UNKNOWN_IP));
  await db
    .insert(ipIntelligenceCache)
    .values({ ip: KNOWN_IP, checkedAt: new Date().toISOString(), country: "fr", region: "Normandy", provider: "proxycheck" })
    .onConflictDoNothing();
  await app.register(systemRoutes);
  await app.ready();
});

afterAll(async () => {
  await db.delete(ipIntelligenceCache).where(eq(ipIntelligenceCache.ip, KNOWN_IP));
  await app.close();
});

type Geo = { country: string | null; state: string };
const geo = (headers: Record<string, string>) => app.inject({ method: "GET", url: "/api/geo", headers });
const body = async (headers: Record<string, string>) => (await geo(headers)).json<Geo>();

test("geo takes Cloudflare's country and region, and is never cached", async () => {
  const res = await geo({ "cf-ipcountry": "de", "cf-region-code": "BE", "x-real-ip": KNOWN_IP });
  expect(res.json<Geo>()).toEqual({ country: "DE", state: "BE" });
  expect(res.headers["cache-control"]).toBe("no-store");
});

test("geo falls back to what ipinfo already knows about the address", async () => {
  expect(await body({ "cf-ipcountry": "XX", "x-real-ip": KNOWN_IP })).toEqual({ country: "FR", state: "Normandy" });
  expect(await body({ "cf-ipcountry": "T1", "x-real-ip": KNOWN_IP })).toEqual({ country: "FR", state: "Normandy" });
});

test("geo answers null for an address nobody has looked up", async () => {
  expect(await body({ "x-real-ip": UNKNOWN_IP })).toEqual({ country: null, state: "" });
});

test("/api/site/proof signs a nonce the way the link rule expects, and nothing else", async () => {
  const nonce = "0123456789abcdef0123456789abcdef";
  const res = await app.inject({ method: "GET", url: `/api/site/proof?n=${nonce}` });
  expect(res.statusCode).toBe(200);
  expect(res.body).toBe(siteProof(nonce));
  expect(res.headers["cache-control"]).toBe("no-store");
  expect(siteProof(nonce)).not.toBe(siteProof(nonce.replace("0", "1")));
  for (const bad of ["", "abc", `${nonce}0`, nonce.toUpperCase()]) {
    expect((await app.inject({ method: "GET", url: `/api/site/proof?n=${bad}` })).statusCode).toBe(400);
  }
});
