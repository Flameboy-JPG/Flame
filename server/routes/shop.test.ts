import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { rm } from "fs/promises";
import path from "path";
import sharp from "sharp";
import { eq, inArray, like } from "drizzle-orm";
import Fastify from "fastify";
import multipart from "@fastify/multipart";
import { db } from "../data/db";
import { coinLedger, riskEvents, roles, shopCollections, shopItems, userInventory, userRoles, users } from "../data/schema";
import { createAccessToken } from "../lib/auth";
import { credit } from "../lib/economy";
import { getRiskMode, setRiskMode } from "../lib/intelligence";
import { PERMISSIONS } from "../lib/permissions";
import { invalidateUser } from "../lib/userCache";
import { ensureSeed, shopRoutes } from "./shop";

const app = Fastify();
const tag = randomBytes(6).toString("hex");
const buyer = { id: `shop-test-buyer-${tag}`, username: `stb_${tag}` };
const friend = { id: `shop-test-friend-${tag}`, username: `stf_${tag}` };
const manager = { id: `shop-test-mgr-${tag}`, username: `stm_${tag}` };
let roleId = 0;
const as = (who: { id: string; username: string }) => ({
  authorization: `Bearer ${createAccessToken(who.id, who.username)}`,
});
const itemId = (n: string) => `test_${n}_${tag}`;
const colId = (n: string) => `col_${n}_${tag}`;
const day = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

beforeAll(async () => {
  await app.register(multipart);
  await app.register(shopRoutes);
  await app.ready();
  const now = iso(Date.now());
  for (const p of [buyer, friend])
    await db.insert(users).values({
      id: p.id, username: p.username, passwordHash: "x", display: p.username,
      pfp: "", badges: "[]", createdAt: now, updatedAt: now,
    });
  await db.insert(users).values({
    id: manager.id, username: manager.username, passwordHash: "x", display: manager.username,
    pfp: "", badges: "[]", createdAt: now, updatedAt: now,
  });
  const [role] = await db
    .insert(roles)
    .values({ name: `shop-${tag}`, permissions: PERMISSIONS.MANAGE_SHOP, createdAt: now })
    .returning({ id: roles.id });
  roleId = role.id;
  await db.insert(userRoles).values({ userId: manager.id, roleId });
  invalidateUser(manager.id);
  await credit(buyer.id, 100_000, "test");
  await db.insert(shopCollections).values([
    { id: colId("live"), name: "Live", startsAt: iso(Date.now() - day), endsAt: iso(Date.now() + day), createdAt: now },
    { id: colId("over"), name: "Over", startsAt: iso(Date.now() - 2 * day), endsAt: iso(Date.now() - day), createdAt: now },
  ]);
  const deco = (n: string, collectionId: string | null) => ({
    id: itemId(n), kind: "avatar_decoration", name: n, priceCoins: 10,
    payload: JSON.stringify({ asset: "spirits.png" }), active: true, createdAt: now,
    createdBy: buyer.id, collectionId,
  });
  await db.insert(shopItems).values([deco("plain", null), deco("live", colId("live")), deco("over", colId("over")), deco("owned_over", colId("over"))]);
  await db.insert(userInventory).values({ userId: buyer.id, itemId: itemId("owned_over"), acquiredAt: now });
});

afterAll(async () => {
  await db.delete(shopItems).where(eq(shopItems.createdBy, manager.id));
  await db.delete(shopCollections).where(eq(shopCollections.createdBy, manager.id));
  await db.delete(userRoles).where(eq(userRoles.roleId, roleId));
  await db.delete(roles).where(eq(roles.id, roleId));
  await db.delete(userInventory).where(inArray(userInventory.userId, [buyer.id, friend.id, manager.id]));
  await db.delete(shopItems).where(like(shopItems.id, `test_%_${tag}`));
  await db.delete(shopCollections).where(like(shopCollections.id, `col_%_${tag}`));
  await db.delete(coinLedger).where(inArray(coinLedger.userId, [buyer.id, friend.id, manager.id]));
  await db.delete(users).where(inArray(users.id, [buyer.id, friend.id, manager.id]));
  for (const p of [buyer, friend, manager]) invalidateUser(p.id);
  await app.close();
});

type ListedItem = { id: string; onSale: boolean; collection: { id: string; name: string; endsAt: string } | null };
const list = async (who?: typeof buyer) => {
  const res = await app.inject({ method: "GET", url: "/api/shop", headers: who ? as(who) : {} });
  return (JSON.parse(res.body) as ListedItem[]).filter((i) => i.id.endsWith(tag));
};

test("the shop lists on-sale items with their live collection", async () => {
  const anon = await list();
  expect(anon.map((i) => i.id).sort()).toEqual([itemId("live"), itemId("plain")].sort());
  expect(anon.find((i) => i.id === itemId("live"))?.collection?.name).toBe("Live");
  expect(anon.find((i) => i.id === itemId("plain"))?.collection).toBeNull();
  expect(anon.every((i) => i.onSale)).toBe(true);
});

test("a signed-in owner also gets their off-sale items, marked", async () => {
  const mine = await list(buyer);
  const over = mine.find((i) => i.id === itemId("owned_over"));
  expect(over?.onSale).toBe(false);
  expect(mine.some((i) => i.id === itemId("over"))).toBe(false);
});

test("buying or gifting outside the window is refused with 410", async () => {
  const buy = await app.inject({ method: "POST", url: "/api/shop/buy", headers: as(buyer), payload: { itemId: itemId("over") } });
  expect(buy.statusCode).toBe(410);
  const gift = await app.inject({
    method: "POST", url: "/api/shop/gift", headers: as(buyer),
    payload: { itemId: itemId("over"), toUsername: friend.username },
  });
  expect(gift.statusCode).toBe(410);
  const ok = await app.inject({ method: "POST", url: "/api/shop/buy", headers: as(buyer), payload: { itemId: itemId("live") } });
  expect(ok.statusCode).toBe(200);
});

test("the seed no longer overwrites a manager's edit", async () => {
  await db.update(shopItems).set({ active: false, priceCoins: 1 }).where(eq(shopItems.id, "deco_foxtail"));
  await ensureSeed();
  const [row] = await db.select().from(shopItems).where(eq(shopItems.id, "deco_foxtail"));
  expect(row.active).toBe(false);
  expect(row.priceCoins).toBe(1);
  await db.update(shopItems).set({ active: true, priceCoins: 1200 }).where(eq(shopItems.id, "deco_foxtail"));
});

test("the winter collection is seeded once and claims only items with no collection", async () => {
  const winter = ["tag_jolly", "deco_snowglobe", "effect_snowman"];
  const before = await db.select().from(shopItems).where(inArray(shopItems.id, winter));
  const [savedCol] = await db.select().from(shopCollections).where(eq(shopCollections.id, "col_winter_2026"));
  try {
    // As after an earlier boot that inserted the items before the collection
    // existed, with one item a manager has since moved elsewhere.
    await db.delete(shopCollections).where(eq(shopCollections.id, "col_winter_2026"));
    await db.update(shopItems).set({ collectionId: null }).where(inArray(shopItems.id, winter));
    await db.update(shopItems).set({ collectionId: colId("live") }).where(eq(shopItems.id, "effect_snowman"));
    await ensureSeed();
    const [col] = await db.select().from(shopCollections).where(eq(shopCollections.id, "col_winter_2026"));
    expect(col.name).toBe("Winter 2026");
    const rows = new Map(
      (await db.select().from(shopItems).where(inArray(shopItems.id, winter))).map((r) => [r.id, r.collectionId]),
    );
    expect(rows.get("tag_jolly")).toBe("col_winter_2026");
    expect(rows.get("deco_snowglobe")).toBe("col_winter_2026");
    expect(rows.get("effect_snowman")).toBe(colId("live"));
  } finally {
    for (const r of before)
      await db.update(shopItems).set({ collectionId: r.collectionId }).where(eq(shopItems.id, r.id));
    if (savedCol)
      await db.update(shopCollections).set(savedCol).where(eq(shopCollections.id, "col_winter_2026"));
  }
});

const manage = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: object, who = manager) =>
  app.inject({ method, url, headers: as(who), payload });

test("manage routes refuse a member without Manage Shop", async () => {
  expect((await manage("GET", "/api/shop/manage/items?kind=name_tag", undefined, buyer)).statusCode).toBe(403);
  expect((await app.inject({ method: "GET", url: "/api/shop/manage/items?kind=name_tag" })).statusCode).toBe(401);
});

test("create, edit, reorder and delete a decoration", async () => {
  const created = await manage("POST", "/api/shop/manage/items", {
    kind: "avatar_decoration", name: "Ghost", priceCoins: 900, payload: { asset: "spirits.png" },
    collectionId: colId("live"),
  });
  expect(created.statusCode).toBe(200);
  const { id } = JSON.parse(created.body) as { id: string };
  expect(id.startsWith("deco_")).toBe(true);

  const bad = await manage("POST", "/api/shop/manage/items", { kind: "plus_pass", name: "x", priceCoins: 1 });
  expect(bad.statusCode).toBe(400);

  const edited = await manage("PATCH", `/api/shop/manage/items/${id}`, { priceCoins: 950, active: false });
  expect(edited.statusCode).toBe(200);
  const listed = JSON.parse((await manage("GET", "/api/shop/manage/items?kind=avatar_decoration")).body) as {
    id: string; priceCoins: number; active: boolean; collectionId: string | null; owners: number;
  }[];
  const row = listed.find((r) => r.id === id);
  expect(row).toMatchObject({ priceCoins: 950, active: false, collectionId: colId("live"), owners: 0 });

  const order = listed.map((r) => r.id).reverse();
  expect((await manage("POST", "/api/shop/manage/items/reorder", { kind: "avatar_decoration", ids: order })).statusCode).toBe(200);
  expect((await manage("POST", "/api/shop/manage/items/reorder", { kind: "avatar_decoration", ids: [id] })).statusCode).toBe(400);

  const del = JSON.parse((await manage("DELETE", `/api/shop/manage/items/${id}`)).body);
  expect(del).toEqual({ ok: true, retired: false });
});

test("deleting an owned item retires it", async () => {
  const del = JSON.parse((await manage("DELETE", `/api/shop/manage/items/${itemId("owned_over")}`)).body);
  expect(del).toEqual({ ok: true, retired: true });
});

test("a collection id that does not exist is refused", async () => {
  const res = await manage("PATCH", `/api/shop/manage/items/${itemId("plain")}`, { collectionId: "nope" });
  expect(res.statusCode).toBe(400);
});

test("collections: create, list with state, edit, delete unlinks items", async () => {
  const start = iso(Date.now() + day);
  const end = iso(Date.now() + 2 * day);
  const res = await manage("POST", "/api/shop/manage/collections", { name: "Winter", startsAt: start, endsAt: end });
  expect(res.statusCode).toBe(200);
  const { id } = JSON.parse(res.body) as { id: string };
  expect((await manage("POST", "/api/shop/manage/collections", { name: "Bad", startsAt: end, endsAt: start })).statusCode).toBe(400);

  await db.update(shopItems).set({ collectionId: id }).where(eq(shopItems.id, itemId("plain")));
  const listed = JSON.parse((await manage("GET", "/api/shop/manage/collections")).body) as {
    id: string; state: string; items: number;
  }[];
  expect(listed.find((c) => c.id === id)).toMatchObject({ state: "upcoming", items: 1 });

  expect((await manage("PATCH", `/api/shop/manage/collections/${id}`, { startsAt: iso(Date.now() - day) })).statusCode).toBe(200);
  const after = JSON.parse((await manage("GET", "/api/shop/manage/collections")).body) as { id: string; state: string }[];
  expect(after.find((c) => c.id === id)?.state).toBe("live");

  const del = JSON.parse((await manage("DELETE", `/api/shop/manage/collections/${id}`)).body);
  expect(del).toEqual({ ok: true, unlinked: 1 });
  const [plain] = await db.select().from(shopItems).where(eq(shopItems.id, itemId("plain")));
  expect(plain.collectionId).toBeNull();
});

const multipartBody = (buf: Buffer, mime: string) => {
  const boundary = `----shoptest${tag}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="x"\r\nContent-Type: ${mime}\r\n\r\n`,
  );
  return {
    payload: Buffer.concat([head, buf, Buffer.from(`\r\n--${boundary}--\r\n`)]),
    headers: { ...as(manager), "content-type": `multipart/form-data; boundary=${boundary}` },
  };
};

test("upload stores the file and a still, and refuses bad images", async () => {
  const square = await sharp({ create: { width: 256, height: 256, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
  const ok = await app.inject({ method: "POST", url: "/api/shop/manage/upload?kind=avatar_decoration", ...multipartBody(square, "image/png") });
  // 503 if the moderation service is not configured in this environment; the
  // checks before it are what this test is about.
  if (ok.statusCode === 200) {
    const { url, stillUrl } = JSON.parse(ok.body) as { url: string; stillUrl: string };
    expect(url).toMatch(/^\/uploads\/shop\/[a-f0-9-]+\.png$/);
    expect(stillUrl).toMatch(/\.still\.webp$/);
    for (const u of [url, stillUrl]) await rm(path.join(process.cwd(), "public", u), { force: true });
  } else {
    expect(ok.statusCode).toBe(503);
  }

  const wide = await sharp({ create: { width: 300, height: 200, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
  const notSquare = await app.inject({ method: "POST", url: "/api/shop/manage/upload?kind=avatar_decoration", ...multipartBody(wide, "image/png") });
  expect(notSquare.statusCode).toBe(400);

  const jpeg = await sharp({ create: { width: 256, height: 256, channels: 3, background: { r: 0, g: 0, b: 0 } } }).jpeg().toBuffer();
  expect((await app.inject({ method: "POST", url: "/api/shop/manage/upload?kind=avatar_decoration", ...multipartBody(jpeg, "image/jpeg") })).statusCode).toBe(400);
  expect((await app.inject({ method: "POST", url: "/api/shop/manage/upload?kind=avatar_decoration", ...multipartBody(square, "image/gif") })).statusCode).toBe(400);
});

test("in enforce mode a new account can't gift coins or items, and pays nothing for trying", async () => {
  const mode = await getRiskMode();
  await setRiskMode("enforce", "test");
  try {
    // buyer and friend were made by this file's setup, moments ago.
    await credit(buyer.id, 500, "admin_grant");
    const coinsOf = async () => (await db.select({ coins: users.coins }).from(users).where(eq(users.id, buyer.id)))[0].coins;
    const before = await coinsOf();
    const gift = await app.inject({
      method: "POST",
      url: "/api/wallet/gift",
      headers: as(buyer),
      payload: { toUsername: friend.username, amount: 150 },
    });
    expect(gift.statusCode).toBe(403);
    expect(gift.json().error).toContain("first 7 days");
    const [item] = await db.select({ id: shopItems.id }).from(shopItems).where(eq(shopItems.active, true)).limit(1);
    const present = await app.inject({
      method: "POST",
      url: "/api/shop/gift",
      headers: as(buyer),
      payload: { itemId: item.id, toUsername: friend.username },
    });
    expect(present.statusCode).toBe(403);
    expect(await coinsOf()).toBe(before);
  } finally {
    await setRiskMode(mode, "test");
    await db.delete(riskEvents).where(eq(riskEvents.userId, buyer.id));
  }
});
