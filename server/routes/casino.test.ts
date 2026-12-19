import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { randomBytes } from "crypto";
import { eq, inArray } from "drizzle-orm";
import Fastify from "fastify";
import { db } from "../data/db";
import { casinoGames, coinLedger, messages, riskEvents, users } from "../data/schema";
import { createAccessToken } from "../lib/auth";
import { NEW_ACCOUNT_MAX_BET } from "../lib/coinGuard";
import { credit } from "../lib/economy";
import { getRiskMode, setRiskMode } from "../lib/intelligence";
import * as chat from "./chat";
import { casinoRoutes } from "./casino";

const app = Fastify();
const tag = randomBytes(6).toString("hex");
const fresh = { id: `casino-test-new-${tag}`, username: `ctn_${tag}` };
const veteran = { id: `casino-test-old-${tag}`, username: `cto_${tag}` };
const day = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
let mode: Awaited<ReturnType<typeof getRiskMode>>;

const command = (who: { id: string; username: string }, text: string) =>
  app.inject({
    method: "POST",
    url: "/api/casino/command",
    headers: { authorization: `Bearer ${createAccessToken(who.id, who.username)}` },
    payload: { room: "casino", text },
  });

beforeAll(async () => {
  await app.register(casinoRoutes);
  await app.ready();
  mode = await getRiskMode();
  await setRiskMode("enforce", "test");
  for (const [p, age] of [[fresh, 0], [veteran, 60]] as const)
    await db.insert(users).values({
      id: p.id, username: p.username, passwordHash: "x", display: p.username,
      pfp: "", badges: "[]", createdAt: iso(Date.now() - age * day), updatedAt: iso(Date.now()),
    });
  await credit(fresh.id, 1000, "admin_grant");
  await credit(veteran.id, 1000, "admin_grant");
  // The post gate has its own tests. These are about what happens after it.
  spyOn(chat, "chatPostGate").mockImplementation(
    async () => ({ channel: { kind: "casino", name: "casino" } }) as Awaited<ReturnType<typeof chat.chatPostGate>>,
  );
});

afterAll(async () => {
  await setRiskMode(mode, "test");
  const ids = [fresh.id, veteran.id];
  const games = await db.select({ messageId: casinoGames.messageId }).from(casinoGames).where(inArray(casinoGames.userId, ids));
  await db.delete(casinoGames).where(inArray(casinoGames.userId, ids));
  if (games.length) await db.delete(messages).where(inArray(messages.id, games.map((g) => g.messageId)));
  await db.delete(riskEvents).where(inArray(riskEvents.userId, ids));
  await db.delete(coinLedger).where(inArray(coinLedger.userId, ids));
  await db.delete(users).where(inArray(users.id, ids));
});

const coinsOf = async (id: string) => (await db.select({ coins: users.coins }).from(users).where(eq(users.id, id)))[0].coins;

test("a new account can't take a big bet, and keeps its coins", async () => {
  const res = await command(fresh, `/mines ${NEW_ACCOUNT_MAX_BET + 1}`);
  expect(res.statusCode).toBe(403);
  expect(res.json().error).toContain("first 7 days");
  expect(await coinsOf(fresh.id)).toBe(1000);
});

test("a new account can't open a 1v1 for coins", async () => {
  const res = await command(fresh, "/c4 50");
  expect(res.statusCode).toBe(403);
  expect(res.json().error).toContain("first 7 days");
  expect(await coinsOf(fresh.id)).toBe(1000);
});

test("a small bet from a new account and a big one from an old account go through", async () => {
  expect((await command(fresh, `/mines ${NEW_ACCOUNT_MAX_BET}`)).statusCode).toBe(200);
  expect(await coinsOf(fresh.id)).toBe(1000 - NEW_ACCOUNT_MAX_BET);
  expect((await command(veteran, "/mines 500")).statusCode).toBe(200);
  expect(await coinsOf(veteran.id)).toBe(500);
});
