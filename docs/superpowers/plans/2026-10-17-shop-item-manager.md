# Shop Item Manager Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Staff with `MANAGE_SHOP` manage name tags, avatar decorations and profile effects (with image upload) from the shop, and group seasonal items into collections that go on and off sale by date.

**Architecture:** A new `shop_collections` table and a `collection_id` column on `shop_items`; one pure helper module (`server/lib/shopCatalog.ts`) decides what is on sale and validates drafts; generic `/api/shop/manage/*` routes replace `/api/shop/tags*`; the seed becomes insert-only so the UI owns every row. On the client one helper resolves an item's image (built-in `asset` or uploaded `url`), and `ShopItemManager` replaces `ShopTagManager`.

**Tech Stack:** Bun, Fastify, Drizzle over bun:sqlite, sharp, `@fastify/multipart`, React 19, Tailwind 4, `motion/react`, `bun:test`.

**Spec:** `docs/superpowers/specs/2026-10-17-shop-item-manager-design.md`

## Global Constraints

- Bun only. No new dependencies.
- Every commit follows `CLAUDE.md` "Git workflow": stage by path, Conventional Commits with scope `shop` (or `db` for the schema task), no `Co-Authored-By` trailer, ask "Push this commit to origin?" with `AskUserQuestion` after each commit.
- Before each commit: `bunx tsc --noEmit -p tsconfig.app.json`, `bun run lint`, `bun test <touched paths>`. After any `.tsx` class change: `bun run tw` and commit `src/index.css` with it.
- Error bodies are `{ error: string }`. Every manager write calls `writeAuditEvent`.
- Endpoint added, changed or removed: `README.md` updated in the same commit.
- Schema change: `server/data/schema.ts` and `server/db/migrate.ts` in the same commit.
- UI: recipes from `src/lib/ui.ts`, tokens only, `lucide-react` icons with `size`, icon-only buttons carry `aria-label` and `title`, `createPortal(…, appRoot())` never `document.body`, uploaded media through `mediaUrl()`, built-in files through `assetUrl()`.
- Do not edit `public/elements/pfpdeco-still/` or `src/index.css` by hand.
- Do not reorder or reformat `Shop.tsx` beyond the lines each task names.
- Upload limits: `SHOP_UPLOAD_MAX_BYTES = 4 * 1024 * 1024`; edges 128 to 1024 px; decorations square; types PNG/APNG, GIF, WebP (no JPEG: no transparency).
- Collection name max 40 chars. Item fields reuse the tag limits: name 32, description 80, price 0 to 1,000,000.
- Deviation from spec, agreed during planning: stills are written as `<uuid>.still.webp` (smaller than PNG for 450x880 effects), and `GET /api/shop` also returns the caller's owned off-sale items with `onSale: false` so owners can still wear seasonal items after the season.

---

### Task 1: Schema and migration

**Files:**
- Modify: `server/data/schema.ts` (the `shopItems` table near line 144; add `shopCollections` after it)
- Modify: `server/db/migrate.ts` (after the `sort_order` block near line 1008)
- Test: `server/db/migrate.test.ts` (create)

**Interfaces:**
- Produces: `shopCollections` drizzle table with columns `id, name, startsAt, endsAt, sortOrder, createdBy, createdAt`; `shopItems.collectionId: string | null`.

- [ ] **Step 1: Write the failing test**

```ts
// server/db/migrate.test.ts
import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { runMigrations } from "./migrate";

const columnsOf = (table: string) => {
  const sqlite = new Database("./server/data/db/cherri.db");
  try {
    return (sqlite.query(`PRAGMA table_info('${table}')`).all() as { name: string }[]).map((c) => c.name);
  } finally {
    sqlite.close();
  }
};

test("adds shop collections and is safe to run twice", async () => {
  await runMigrations();
  await runMigrations();
  expect(columnsOf("shop_items")).toContain("collection_id");
  expect(columnsOf("shop_collections")).toEqual(
    expect.arrayContaining(["id", "name", "starts_at", "ends_at", "sort_order", "created_by", "created_at"]),
  );
});
```

- [ ] **Step 2: Run it and see it fail**

Run: `bun test server/db/migrate.test.ts`
Expected: FAIL, `collection_id` missing.

- [ ] **Step 3: Add the schema**

In `shopItems`, after `sortOrder`:

```ts
  /** The seasonal collection this item is sold in, or null. While set, the
   * item is on sale only inside that collection's window (shopCatalog.ts). */
  collectionId: text("collection_id"),
```

After the `shopItems` table:

```ts
// A set of items sold together for a while, e.g. "Halloween 2026". Nothing is
// written when the window opens or closes: on-sale is decided at read and buy
// time (server/lib/shopCatalog.ts), so no timer has to fire.
export const shopCollections = sqliteTable("shop_collections", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  startsAt: text("starts_at").notNull(),
  endsAt: text("ends_at").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  createdBy: text("created_by"),
  createdAt: text("created_at").notNull(),
});
```

- [ ] **Step 4: Add the migration**

After the `sort_order` try/catch in `runMigrations()`:

```ts
    try {
      sqlite.run("ALTER TABLE shop_items ADD COLUMN collection_id TEXT");
    } catch (err) {
      if (!String(err).includes("duplicate column")) throw err;
    }
    sqlite.run(`
      CREATE TABLE IF NOT EXISTS shop_collections (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        starts_at TEXT NOT NULL,
        ends_at TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_by TEXT,
        created_at TEXT NOT NULL
      )
    `);
```

- [ ] **Step 5: Run the test and see it pass**

Run: `bun test server/db/migrate.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add server/data/schema.ts server/db/migrate.ts server/db/migrate.test.ts
git commit -m "feat(db): add shop collections and an item collection column"
```

---

### Task 2: Catalog rules (`shopCatalog.ts`)

**Files:**
- Create: `server/lib/shopCatalog.ts`
- Create: `server/lib/shopCatalog.test.ts`

**Interfaces:**
- Consumes: `validateTagDraft`, `MAX_TAG_NAME_LENGTH`, `MAX_TAG_SUB_LENGTH`, `MAX_TAG_PRICE` from `./shopTags`.
- Produces:
  - `type ManagedKind = "name_tag" | "avatar_decoration" | "profile_effect"`, `MANAGED_KINDS: readonly ManagedKind[]`
  - `type CollectionWindow = { startsAt: string; endsAt: string }`
  - `isOnSale(item: { active: boolean; collectionId: string | null }, collection: CollectionWindow | null, now: number): boolean`
  - `collectionState(c: CollectionWindow, now: number): "upcoming" | "live" | "ended"`
  - `type ImagePayload = { asset: string } | { url: string; stillUrl: string }`
  - `validateItemDraft(kind: ManagedKind, input: unknown): ItemDraft | { error: string }` where `ItemDraft = { name: string; sub: string | null; priceCoins: number; payload: Record<string, unknown> }`
  - `validateCollectionDraft(input: unknown): { name: string; startsAt: string; endsAt: string } | { error: string }`
  - `validateItemOrder(input: unknown, known: string[]): string[] | { error: string }`
  - `MAX_COLLECTION_NAME_LENGTH = 40`, `SHOP_UPLOAD_PREFIX = "/uploads/shop/"`

- [ ] **Step 1: Write the failing tests**

```ts
// server/lib/shopCatalog.test.ts
import { expect, test } from "bun:test";
import {
  collectionState,
  isOnSale,
  validateCollectionDraft,
  validateItemDraft,
  validateItemOrder,
} from "./shopCatalog";

const win = { startsAt: "2026-10-01T00:00:00.000Z", endsAt: "2026-11-01T00:00:00.000Z" };
const t = (iso: string) => Date.parse(iso);

test("an item outside any collection follows its active flag", () => {
  expect(isOnSale({ active: true, collectionId: null }, null, Date.now())).toBe(true);
  expect(isOnSale({ active: false, collectionId: null }, null, Date.now())).toBe(false);
});

test("a collection item is on sale only inside the window", () => {
  const item = { active: true, collectionId: "c" };
  expect(isOnSale(item, win, t("2026-09-30T23:59:59.000Z"))).toBe(false);
  expect(isOnSale(item, win, t("2026-10-01T00:00:00.000Z"))).toBe(true);
  expect(isOnSale(item, win, t("2026-11-01T00:00:00.000Z"))).toBe(false);
  expect(isOnSale({ ...item, active: false }, win, t("2026-10-15T00:00:00.000Z"))).toBe(false);
});

test("a collection id with no collection row is off sale", () => {
  expect(isOnSale({ active: true, collectionId: "gone" }, null, Date.now())).toBe(false);
});

test("collection state", () => {
  expect(collectionState(win, t("2026-09-01T00:00:00.000Z"))).toBe("upcoming");
  expect(collectionState(win, t("2026-10-10T00:00:00.000Z"))).toBe("live");
  expect(collectionState(win, t("2026-12-01T00:00:00.000Z"))).toBe("ended");
});

test("a tag draft validates as before and keeps text and color in the payload", () => {
  expect(
    validateItemDraft("name_tag", { name: "Cool", text: "cool", color: "#7DD3FC", priceCoins: 600 }),
  ).toEqual({ name: "Cool", sub: null, priceCoins: 600, payload: { text: "COOL", color: "#7dd3fc" } });
});

test("an image draft takes a built-in asset or an uploaded url pair", () => {
  const base = { name: "Spooky", priceCoins: 1500 };
  expect(validateItemDraft("avatar_decoration", { ...base, payload: { asset: "spirits.png" } })).toEqual({
    name: "Spooky",
    sub: null,
    priceCoins: 1500,
    payload: { asset: "spirits.png" },
  });
  const up = { url: "/uploads/shop/a.png", stillUrl: "/uploads/shop/a.still.webp" };
  expect(validateItemDraft("profile_effect", { ...base, payload: up })).toEqual({
    name: "Spooky",
    sub: null,
    priceCoins: 1500,
    payload: up,
  });
});

test("an image draft refuses a path outside the shop folders", () => {
  const base = { name: "X", priceCoins: 1 };
  expect(validateItemDraft("avatar_decoration", { ...base, payload: { asset: "../x.png" } })).toHaveProperty("error");
  expect(
    validateItemDraft("avatar_decoration", {
      ...base,
      payload: { url: "https://evil.example/a.png", stillUrl: "/uploads/shop/a.still.webp" },
    }),
  ).toHaveProperty("error");
  expect(validateItemDraft("avatar_decoration", { ...base, payload: {} })).toHaveProperty("error");
});

test("a collection needs a name and an end after its start", () => {
  expect(validateCollectionDraft({ name: " Halloween ", ...win })).toEqual({ name: "Halloween", ...win });
  expect(validateCollectionDraft({ name: "", ...win })).toHaveProperty("error");
  expect(validateCollectionDraft({ name: "x".repeat(41), ...win })).toHaveProperty("error");
  expect(validateCollectionDraft({ name: "H", startsAt: win.endsAt, endsAt: win.startsAt })).toHaveProperty("error");
  expect(validateCollectionDraft({ name: "H", startsAt: "soon", endsAt: win.endsAt })).toHaveProperty("error");
});

test("an order must be every known item exactly once", () => {
  const known = ["a", "b", "c"];
  expect(validateItemOrder({ ids: ["c", "a", "b"] }, known)).toEqual(["c", "a", "b"]);
  expect(validateItemOrder({ ids: ["a", "b"] }, known)).toHaveProperty("error");
  expect(validateItemOrder({ ids: ["a", "a", "b"] }, known)).toHaveProperty("error");
  expect(validateItemOrder({ ids: "a" }, known)).toHaveProperty("error");
});
```

- [ ] **Step 2: Run them and see them fail**

Run: `bun test server/lib/shopCatalog.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement**

```ts
// server/lib/shopCatalog.ts
import { MAX_TAG_NAME_LENGTH, MAX_TAG_PRICE, MAX_TAG_SUB_LENGTH, validateTagDraft } from "./shopTags";

export type ManagedKind = "name_tag" | "avatar_decoration" | "profile_effect";
export const MANAGED_KINDS: readonly ManagedKind[] = ["name_tag", "avatar_decoration", "profile_effect"];

export const MAX_COLLECTION_NAME_LENGTH = 40;
export const SHOP_UPLOAD_PREFIX = "/uploads/shop/";

export type CollectionWindow = { startsAt: string; endsAt: string };
export type ImagePayload = { asset: string } | { url: string; stillUrl: string };
export type ItemDraft = {
  name: string;
  sub: string | null;
  priceCoins: number;
  payload: Record<string, unknown>;
};

export function collectionState(c: CollectionWindow, now: number): "upcoming" | "live" | "ended" {
  if (now < Date.parse(c.startsAt)) return "upcoming";
  if (now >= Date.parse(c.endsAt)) return "ended";
  return "live";
}

// One rule for the shop list, buy and gift, so a tab left open past the end of
// a season cannot buy what the list would no longer show. An item pointing at
// a collection that is gone is off sale: its window is unknown.
export function isOnSale(
  item: { active: boolean; collectionId: string | null },
  collection: CollectionWindow | null,
  now: number,
): boolean {
  if (!item.active) return false;
  if (!item.collectionId) return true;
  return !!collection && collectionState(collection, now) === "live";
}

// Built-in files are bare names inside public/elements/<folder>/; uploads are
// files the upload route wrote. Anything else would let a manager point every
// profile at an outside host.
const ASSET_RE = /^[a-z0-9_-]+\.(png|gif|webp|apng)$/i;
const UPLOAD_RE = /^\/uploads\/shop\/[a-f0-9-]+(\.still)?\.(png|gif|webp)$/;

function validateImagePayload(raw: unknown): ImagePayload | { error: string } {
  const p = (raw ?? {}) as Record<string, unknown>;
  if (typeof p.asset === "string") {
    return ASSET_RE.test(p.asset) ? { asset: p.asset } : { error: "Unknown built-in image" };
  }
  if (typeof p.url === "string" && typeof p.stillUrl === "string") {
    if (!UPLOAD_RE.test(p.url) || !UPLOAD_RE.test(p.stillUrl))
      return { error: "Image must be uploaded through the shop" };
    return { url: p.url, stillUrl: p.stillUrl };
  }
  return { error: "An image is required" };
}

export function validateItemDraft(kind: ManagedKind, input: unknown): ItemDraft | { error: string } {
  const body = (input ?? {}) as Record<string, unknown>;
  if (kind === "name_tag") {
    const tag = validateTagDraft(body);
    if ("error" in tag) return tag;
    return { name: tag.name, sub: tag.sub, priceCoins: tag.priceCoins, payload: { text: tag.text, color: tag.color } };
  }
  const name = String(body.name ?? "").trim();
  if (!name) return { error: "Name is required" };
  if (name.length > MAX_TAG_NAME_LENGTH)
    return { error: `Name must be ${MAX_TAG_NAME_LENGTH} characters or fewer` };
  const sub = String(body.sub ?? "").trim();
  if (sub.length > MAX_TAG_SUB_LENGTH)
    return { error: `Description must be ${MAX_TAG_SUB_LENGTH} characters or fewer` };
  const priceCoins = Number(body.priceCoins);
  if (!Number.isInteger(priceCoins) || priceCoins < 0 || priceCoins > MAX_TAG_PRICE)
    return { error: `Price must be a whole number between 0 and ${MAX_TAG_PRICE}` };
  const payload = validateImagePayload(body.payload);
  if ("error" in payload) return payload;
  return { name, sub: sub || null, priceCoins, payload };
}

export function validateCollectionDraft(
  input: unknown,
): { name: string; startsAt: string; endsAt: string } | { error: string } {
  const body = (input ?? {}) as Record<string, unknown>;
  const name = String(body.name ?? "").trim();
  if (!name) return { error: "Name is required" };
  if (name.length > MAX_COLLECTION_NAME_LENGTH)
    return { error: `Name must be ${MAX_COLLECTION_NAME_LENGTH} characters or fewer` };
  const start = Date.parse(String(body.startsAt ?? ""));
  const end = Date.parse(String(body.endsAt ?? ""));
  if (!Number.isFinite(start) || !Number.isFinite(end)) return { error: "Start and end must be dates" };
  if (end <= start) return { error: "The end must be after the start" };
  return { name, startsAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString() };
}

/**
 * The order a manager sent: exactly the known ids, each once. Anything else is
 * refused rather than partly applied, so a stale client that doesn't know
 * about a new item can't silently shuffle the rest.
 */
export function validateItemOrder(input: unknown, known: string[]): string[] | { error: string } {
  const ids = (input as { ids?: unknown } | null)?.ids;
  if (!Array.isArray(ids) || ids.some((x) => typeof x !== "string"))
    return { error: "ids must be a list of item ids" };
  if (new Set(ids).size !== ids.length) return { error: "Each item can appear once" };
  const have = new Set(known);
  if (ids.length !== known.length || ids.some((id) => !have.has(id as string)))
    return { error: "The list must contain every item exactly once. Reload and try again." };
  return ids as string[];
}
```

- [ ] **Step 4: Run the tests and see them pass**

Run: `bun test server/lib/shopCatalog.test.ts && bunx tsc --noEmit -p tsconfig.app.json && bun run lint`
Expected: PASS. (`validateTagOrder` stays in `shopTags.ts` until Task 4 stops using it.)

- [ ] **Step 5: Commit**

```bash
git add server/lib/shopCatalog.ts server/lib/shopCatalog.test.ts
git commit -m "feat(shop): add the catalog rules for collections and managed items"
```

---

### Task 3: Insert-only seed, on-sale list, buy and gift gate

**Files:**
- Modify: `server/routes/shop.ts` (`ensureSeed` near line 128, `GET /api/shop` near 217, `/api/shop/buy` near 451, `/api/shop/gift` near 520)
- Create: `server/routes/shop.test.ts`
- Modify: `README.md` (the `GET /api/shop`, buy and gift rows)

**Interfaces:**
- Consumes: `isOnSale`, `collectionState` from `../lib/shopCatalog`; `shopCollections` from `../data/schema`.
- Produces: exported `ensureSeed()` (for the test); `GET /api/shop` items gain `collectionId`, `collection: { id, name, endsAt, sortOrder } | null` and `onSale: boolean`; buy and gift answer `410 { error: "This item is no longer on sale" }`; exported helper `loadOnSale(itemId: string)`.

- [ ] **Step 1: Write the failing tests**

```ts
// server/routes/shop.test.ts
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { eq, inArray, like } from "drizzle-orm";
import Fastify from "fastify";
import multipart from "@fastify/multipart";
import { db } from "../data/db";
import { coinLedger, shopCollections, shopItems, userInventory, users } from "../data/schema";
import { createAccessToken } from "../lib/auth";
import { credit } from "../lib/economy";
import { invalidateUser } from "../lib/userCache";
import { ensureSeed, shopRoutes } from "./shop";

const app = Fastify();
const tag = randomBytes(6).toString("hex");
const buyer = { id: `shop-test-buyer-${tag}`, username: `stb_${tag}` };
const friend = { id: `shop-test-friend-${tag}`, username: `stf_${tag}` };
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
  await db.delete(userInventory).where(inArray(userInventory.userId, [buyer.id, friend.id]));
  await db.delete(shopItems).where(like(shopItems.id, `test_%_${tag}`));
  await db.delete(shopCollections).where(like(shopCollections.id, `col_%_${tag}`));
  await db.delete(coinLedger).where(inArray(coinLedger.userId, [buyer.id, friend.id]));
  await db.delete(users).where(inArray(users.id, [buyer.id, friend.id]));
  for (const p of [buyer, friend]) invalidateUser(p.id);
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
```

- [ ] **Step 2: Run them and see them fail**

Run: `bun test server/routes/shop.test.ts`
Expected: FAIL (`ensureSeed` is not exported; `onSale` undefined; buy returns 200 or 404).

- [ ] **Step 3: Make the seed insert-only**

Replace the body of `ensureSeed` with the version below, export it, and delete the "Anything previously seeded but dropped…" block and its loop (the manager retires items now):

```ts
// Insert-only: code introduces a built-in item once, and from then on the
// row belongs to the shop manager. An upsert here reset every manager edit
// (price, on-sale, collection) on each boot.
export async function ensureSeed(): Promise<void> {
  for (const item of SEED) {
    await db
      .insert(shopItems)
      .values({
        id: item.id,
        kind: item.kind,
        name: item.name,
        sub: item.sub ?? null,
        priceCoins: item.priceCoins,
        payload: JSON.stringify(item.payload),
        active: true,
        createdAt: new Date().toISOString(),
      })
      .onConflictDoNothing({ target: shopItems.id });
  }
}
```

Also update the comment above `SEED` that says "Shop items are seeded once on boot. The catalog lives in code so pricing stays in version control" to: `// Built-in items. Each is inserted once on boot (ensureSeed); after that the shop manager owns its row, price included.`

- [ ] **Step 4: Add the on-sale helper and rewrite `GET /api/shop`**

Add imports: `shopCollections` from `../data/schema`, `isOnSale` from `../lib/shopCatalog`, `or` from `drizzle-orm`. Above `shopRoutes`:

```ts
type CollectionRow = typeof shopCollections.$inferSelect;

async function collectionsById(): Promise<Map<string, CollectionRow>> {
  const rows = await db.select().from(shopCollections);
  return new Map(rows.map((c) => [c.id, c]));
}

/** The item if it can be bought right now, for buy and gift. */
export async function loadOnSale(itemId: string) {
  const [item] = await db.select().from(shopItems).where(eq(shopItems.id, itemId)).limit(1);
  if (!item) return { status: 404 as const, error: "Item not found" };
  const collection = item.collectionId
    ? ((await db.select().from(shopCollections).where(eq(shopCollections.id, item.collectionId)).limit(1))[0] ?? null)
    : null;
  if (!isOnSale(item, collection, Date.now()))
    return { status: 410 as const, error: "This item is no longer on sale" };
  return { item };
}
```

Replace the `GET /api/shop` handler body:

```ts
  fastify.get("/api/shop", async (req, reply) => {
    // Best-effort auth — /api/shop is public, but if the caller is signed
    // in and has Plus we tell them their discounted price up front so the
    // shop tiles show the real number they'll pay.
    const me = await getUserFromAccessToken(req).catch(() => null);
    const isPlus = me ? await hasPlusEntitlement(me) : false;
    const owned = me
      ? new Set(
          (await db.select({ itemId: userInventory.itemId }).from(userInventory).where(eq(userInventory.userId, me.id)))
            .map((o) => o.itemId),
        )
      : new Set<string>();
    const collections = await collectionsById();
    const now = Date.now();
    const rows = await db.select().from(shopItems).orderBy(asc(shopItems.sortOrder), sql`rowid`);
    const out = [];
    for (const r of rows) {
      const c = r.collectionId ? (collections.get(r.collectionId) ?? null) : null;
      const onSale = isOnSale(r, c, now);
      // An owner still needs a seasonal item listed after its season, or the
      // Wearing list and the Owned filter lose it and it can't be put back on.
      if (!onSale && !owned.has(r.id)) continue;
      out.push({
        ...r,
        payload: JSON.parse(r.payload || "{}"),
        onSale,
        collection: c && onSale ? { id: c.id, name: c.name, endsAt: c.endsAt, sortOrder: c.sortOrder } : null,
        effectivePriceCoins: effectivePrice(r.priceCoins, r.kind, isPlus),
        plusDiscount: isPlus ? PLUS_DISCOUNT : 0,
        giftPriceCoins: giftPrice(r.priceCoins, r.kind),
      });
    }
    return reply.send(out);
  });
```

- [ ] **Step 5: Gate buy and gift**

In `/api/shop/buy`, replace the `const [item] = await db.select()…where(and(eq(shopItems.id, itemId), eq(shopItems.active, true)))…; if (!item) return reply.status(404)…` lines with:

```ts
      const found = await loadOnSale(itemId);
      if ("error" in found) return reply.status(found.status).send({ error: found.error });
      const { item } = found;
```

Make the same replacement in `/api/shop/gift`.

- [ ] **Step 6: Run the tests and see them pass**

Run: `bun test server/routes/shop.test.ts`
Expected: PASS.

- [ ] **Step 7: Update README.md**

In the shop section: `GET /api/shop` now says each item carries `onSale`, `collectionId` and `collection` (`{ id, name, endsAt, sortOrder }` while its collection is live, else null), and that a signed-in caller also gets the items they own that are off sale (`onSale: false`). Add to the buy and gift rows: `410` when the item is retired or its collection is outside its window.

- [ ] **Step 8: Commit**

```bash
git add server/routes/shop.ts server/routes/shop.test.ts README.md
git commit -m "feat(shop): sell collection items only inside their window and keep seed edits"
```

---

### Task 4: Generic manage-items routes (replace `/api/shop/tags*`)

**Files:**
- Modify: `server/routes/shop.ts` (replace the four `/api/shop/tags*` handlers, lines ~265-440)
- Modify: `server/routes/shop.test.ts`
- Modify: `README.md` (replace the five `/api/shop/tags*` rows near line 386)
- Modify: `server/lib/shopTags.ts` (delete `validateTagOrder` and its doc comment; `validateItemOrder` replaces it)
- Modify: `server/lib/shopTags.test.ts` (remove `validateTagOrder` from the import and delete the `"a tag order must be every known tag exactly once"` test; `shopCatalog.test.ts` covers it)

**Interfaces:**
- Consumes: `MANAGED_KINDS`, `ManagedKind`, `validateItemDraft`, `validateItemOrder` from `../lib/shopCatalog`; `requireActor` from `../lib/requireActor`.
- Produces:
  - `GET /api/shop/manage/items?kind=` → `ManagedItem[]` = shop row + parsed `payload` + `owners: number`
  - `POST /api/shop/manage/items` `{ kind, name, sub?, priceCoins, collectionId?, text?, color?, payload? }` → `{ id }`
  - `PATCH /api/shop/manage/items/:id` any of `name, sub, priceCoins, text, color, payload, active, collectionId` → `{ ok: true }`
  - `DELETE /api/shop/manage/items/:id` → `{ ok: true, retired: boolean }`
  - `POST /api/shop/manage/items/reorder` `{ kind, ids }` → `{ ok: true }`

- [ ] **Step 1: Write the failing tests** (append to `server/routes/shop.test.ts`; also add a `manager` user with `MANAGE_SHOP` in `beforeAll`)

Add to the imports: `roles, userRoles` from `../data/schema`, `PERMISSIONS` from `../lib/permissions`. At the top of the file add `const manager = { id: \`shop-test-mgr-${tag}\`, username: \`stm_${tag}\` }; let roleId = 0;`. Add to `beforeAll` after the users are inserted (`roles.id` is an autoincrement integer):

```ts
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
```

Add `manager.id` to every cleanup list in `afterAll`, and delete the role: `await db.delete(userRoles).where(eq(userRoles.roleId, roleId)); await db.delete(roles).where(eq(roles.id, roleId));`.

```ts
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
```

Add the created `deco_*` id cleanup: in `afterAll`, `await db.delete(shopItems).where(eq(shopItems.createdBy, manager.id));`.

- [ ] **Step 2: Run them and see them fail**

Run: `bun test server/routes/shop.test.ts`
Expected: FAIL, 404 on `/api/shop/manage/items`.

- [ ] **Step 3: Implement the routes**

Delete the four `/api/shop/tags*` handlers and their comments. Remove `validateTagDraft` and `validateTagOrder` from the `../lib/shopTags` import (keep `addEquippedRow`, `nameTagCapFor`). Add imports `requireActor` and `MANAGED_KINDS, type ManagedKind, validateItemDraft, validateItemOrder`. Add in their place:

```ts
  const ID_PREFIX: Record<ManagedKind, string> = {
    name_tag: "tag",
    avatar_decoration: "deco",
    profile_effect: "effect",
  };
  const asKind = (raw: unknown): ManagedKind | null =>
    MANAGED_KINDS.includes(raw as ManagedKind) ? (raw as ManagedKind) : null;
  // Tags carry their text and color at the top level of the body (as the old
  // tag routes did); images carry a payload.
  const draftInput = (body: Record<string, unknown>, fallback: { name: string; sub: string | null; priceCoins: number; payload: Record<string, unknown> }) => ({
    name: body.name ?? fallback.name,
    sub: body.sub === undefined ? fallback.sub : body.sub,
    priceCoins: body.priceCoins ?? fallback.priceCoins,
    text: body.text ?? fallback.payload.text,
    color: body.color ?? fallback.payload.color,
    payload: body.payload ?? fallback.payload,
  });
  const collectionExists = async (id: unknown): Promise<boolean> => {
    if (id === null) return true;
    if (typeof id !== "string") return false;
    const [row] = await db.select({ id: shopCollections.id }).from(shopCollections).where(eq(shopCollections.id, id)).limit(1);
    return !!row;
  };

  // Manager view of one kind, retired items included, so an item can be
  // brought back without recreating it.
  fastify.get("/api/shop/manage/items", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_SHOP });
    if (!me) return;
    const kind = asKind((req.query as { kind?: string }).kind);
    if (!kind) return reply.status(400).send({ error: "Unknown kind" });
    const rows = await db.select().from(shopItems).where(eq(shopItems.kind, kind)).orderBy(asc(shopItems.sortOrder), sql`rowid`);
    const ids = rows.map((r) => r.id);
    const ownedRows = ids.length
      ? await db.select({ itemId: userInventory.itemId }).from(userInventory).where(inArray(userInventory.itemId, ids))
      : [];
    const owners = new Map<string, number>();
    for (const r of ownedRows) owners.set(r.itemId, (owners.get(r.itemId) ?? 0) + 1);
    return reply.send(rows.map((r) => ({ ...r, payload: JSON.parse(r.payload || "{}"), owners: owners.get(r.id) ?? 0 })));
  });

  fastify.post("/api/shop/manage/items", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_SHOP });
    if (!me) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const kind = asKind(body.kind);
    if (!kind) return reply.status(400).send({ error: "Unknown kind" });
    const draft = validateItemDraft(kind, draftInput(body, { name: "", sub: null, priceCoins: NaN, payload: {} }));
    if ("error" in draft) return reply.status(400).send({ error: draft.error });
    const collectionId = body.collectionId ?? null;
    if (!(await collectionExists(collectionId))) return reply.status(400).send({ error: "Unknown collection" });
    // A seed-style id keeps the item readable in the inventory tables; the
    // random suffix keeps two managers from colliding on the same name.
    const slug = draft.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 24);
    const id = `${ID_PREFIX[kind]}_${slug}_${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    // New items go last, not first (they would sort ahead on the default 0).
    const [{ top }] = await db
      .select({ top: sql<number>`coalesce(max(${shopItems.sortOrder}), 0)` })
      .from(shopItems)
      .where(eq(shopItems.kind, kind));
    await db.insert(shopItems).values({
      id, kind, name: draft.name, sub: draft.sub, priceCoins: draft.priceCoins,
      payload: JSON.stringify(draft.payload), active: true, createdAt: now, createdBy: me.id,
      sortOrder: Number(top) + 1, collectionId: collectionId as string | null,
    });
    await writeAuditEvent({
      type: "shop.item_created",
      actor: { id: me.id, username: me.username },
      target: { label: `${draft.name} (${id})` },
      changes: `${kind}, ${draft.priceCoins} coins`,
      at: now,
    });
    return reply.send({ id });
  });

  fastify.patch("/api/shop/manage/items/:id", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_SHOP });
    if (!me) return;
    const { id } = req.params as { id: string };
    const [row] = await db.select().from(shopItems).where(eq(shopItems.id, id)).limit(1);
    const kind = row ? asKind(row.kind) : null;
    if (!row || !kind) return reply.status(404).send({ error: "Item not found" });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const draft = validateItemDraft(kind, draftInput(body, { ...row, payload: JSON.parse(row.payload || "{}") }));
    if ("error" in draft) return reply.status(400).send({ error: draft.error });
    if (body.active !== undefined && typeof body.active !== "boolean")
      return reply.status(400).send({ error: "active must be a boolean" });
    if (body.collectionId !== undefined && !(await collectionExists(body.collectionId)))
      return reply.status(400).send({ error: "Unknown collection" });
    const active = typeof body.active === "boolean" ? body.active : row.active;
    const collectionId = body.collectionId === undefined ? row.collectionId : (body.collectionId as string | null);
    await db
      .update(shopItems)
      .set({ name: draft.name, sub: draft.sub, priceCoins: draft.priceCoins, payload: JSON.stringify(draft.payload), active, collectionId })
      .where(eq(shopItems.id, id));
    await writeAuditEvent({
      type: "shop.item_updated",
      actor: { id: me.id, username: me.username },
      target: { label: `${draft.name} (${id})` },
      changes: `${draft.priceCoins} coins, ${active ? "on sale" : "retired"}, collection ${collectionId ?? "none"}`,
      at: new Date().toISOString(),
    });
    // Wearers see the new look on their next equipped lookup; the shop page
    // reloads its catalog on its own.
    return reply.send({ ok: true });
  });

  // An item nobody owns is removed outright. One that has been bought is
  // retired instead, so buyers keep what they paid for.
  fastify.delete("/api/shop/manage/items/:id", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_SHOP });
    if (!me) return;
    const { id } = req.params as { id: string };
    const [row] = await db.select({ id: shopItems.id, name: shopItems.name, kind: shopItems.kind }).from(shopItems).where(eq(shopItems.id, id)).limit(1);
    if (!row || !asKind(row.kind)) return reply.status(404).send({ error: "Item not found" });
    const [owner] = await db.select({ userId: userInventory.userId }).from(userInventory).where(eq(userInventory.itemId, id)).limit(1);
    if (owner) await db.update(shopItems).set({ active: false }).where(eq(shopItems.id, id));
    else await db.delete(shopItems).where(eq(shopItems.id, id));
    await writeAuditEvent({
      type: "shop.item_deleted",
      actor: { id: me.id, username: me.username },
      target: { label: `${row.name} (${id})` },
      note: owner ? "Retired: someone owns it" : null,
      at: new Date().toISOString(),
    });
    return reply.send({ ok: true, retired: !!owner });
  });

  // Sets the order items of one kind appear in on the shop, which is how
  // related ones get grouped together. The body is every id of that kind,
  // retired ones included, in the new order.
  fastify.post("/api/shop/manage/items/reorder", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_SHOP });
    if (!me) return;
    const kind = asKind((req.body as { kind?: unknown } | null)?.kind);
    if (!kind) return reply.status(400).send({ error: "Unknown kind" });
    const known = await db.select({ id: shopItems.id }).from(shopItems).where(eq(shopItems.kind, kind));
    const order = validateItemOrder(req.body, known.map((k) => k.id));
    if ("error" in order) return reply.status(400).send({ error: order.error });
    for (const [i, id] of order.entries())
      await db.update(shopItems).set({ sortOrder: i + 1 }).where(eq(shopItems.id, id));
    await writeAuditEvent({
      type: "shop.items_reordered",
      actor: { id: me.id, username: me.username },
      target: { label: kind },
      at: new Date().toISOString(),
    });
    return reply.send({ ok: true });
  });
```

Remove now-unused imports (`can`, `getEffectivePermissions` if nothing else in the file uses them; check with `grep -n "can(\|getEffectivePermissions" server/routes/shop.ts`).

- [ ] **Step 4: Run the tests and see them pass**

Run: `bun test server/routes/shop.test.ts server/lib/shopTags.test.ts server/lib/shopCatalog.test.ts`
Expected: PASS. `bunx tsc --noEmit -p tsconfig.app.json` fails only in `src/components/ShopTagManager.tsx` if it still calls the old routes at the type level (it does not; it uses strings), so tsc should pass.

- [ ] **Step 5: Update README.md**

Replace the five `/api/shop/tags*` rows with:

```
| GET | `/api/shop/manage/items?kind=` | `MANAGE_SHOP`. Every item of `kind` (`name_tag`, `avatar_decoration`, `profile_effect`), retired ones included, with `owners`. |
| POST | `/api/shop/manage/items` | `MANAGE_SHOP`. `{ kind, name, sub?, priceCoins, collectionId? }` plus `text` and `color` for a tag (`text` ≤12 chars, upper-cased; `color` `#rrggbb`) or `payload` for an image (`{ asset }` for a built-in file, `{ url, stillUrl }` from the upload route). Returns `{ id }`. |
| PATCH | `/api/shop/manage/items/:id` | `MANAGE_SHOP`. Any of the fields above plus `active`. `collectionId: null` takes it out of its collection. |
| DELETE | `/api/shop/manage/items/:id` | `MANAGE_SHOP`. Deleted outright if nobody owns it, otherwise retired (`{ retired: true }`) so buyers keep it. |
| POST | `/api/shop/manage/items/reorder` | `MANAGE_SHOP`. `{ kind, ids }`: every id of that kind, retired ones included, in the new order (`400` otherwise). New items go last. |
```

- [ ] **Step 6: Commit**

```bash
git add server/routes/shop.ts server/routes/shop.test.ts server/lib/shopTags.ts server/lib/shopTags.test.ts README.md
git commit -m "feat(shop): manage tags, decorations and effects through one set of routes"
```

The tag manager UI still calls `/api/shop/tags`; it is replaced in Task 9. Do not push between Task 4 and Task 9 unless the user accepts that the tag manager is broken in between. Say so in the push question.

---

### Task 5: Collection routes

**Files:**
- Modify: `server/routes/shop.ts` (after the manage-items routes)
- Modify: `server/routes/shop.test.ts`
- Modify: `README.md`

**Interfaces:**
- Consumes: `validateCollectionDraft`, `collectionState` from `../lib/shopCatalog`.
- Produces:
  - `GET /api/shop/manage/collections` → `{ id, name, startsAt, endsAt, sortOrder, state, items: number }[]`
  - `POST /api/shop/manage/collections` `{ name, startsAt, endsAt }` → `{ id }`
  - `PATCH /api/shop/manage/collections/:id` any of `name, startsAt, endsAt, sortOrder` → `{ ok: true }`
  - `DELETE /api/shop/manage/collections/:id` → `{ ok: true, unlinked: number }`

- [ ] **Step 1: Write the failing tests**

```ts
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
```

Add `await db.delete(shopCollections).where(eq(shopCollections.createdBy, manager.id));` to `afterAll`.

- [ ] **Step 2: Run and see it fail**

Run: `bun test server/routes/shop.test.ts`
Expected: FAIL, 404.

- [ ] **Step 3: Implement**

```ts
  fastify.get("/api/shop/manage/collections", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_SHOP });
    if (!me) return;
    const rows = await db.select().from(shopCollections).orderBy(asc(shopCollections.sortOrder), asc(shopCollections.startsAt));
    const counts = await db
      .select({ id: shopItems.collectionId, n: sql<number>`count(*)` })
      .from(shopItems)
      .where(sql`${shopItems.collectionId} is not null`)
      .groupBy(shopItems.collectionId);
    const byId = new Map(counts.map((c) => [c.id, Number(c.n)]));
    const now = Date.now();
    return reply.send(rows.map((c) => ({ ...c, state: collectionState(c, now), items: byId.get(c.id) ?? 0 })));
  });

  fastify.post("/api/shop/manage/collections", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_SHOP });
    if (!me) return;
    const draft = validateCollectionDraft(req.body);
    if ("error" in draft) return reply.status(400).send({ error: draft.error });
    const slug = draft.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 24);
    const id = `col_${slug}_${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    await db.insert(shopCollections).values({ id, ...draft, createdBy: me.id, createdAt: now });
    await writeAuditEvent({
      type: "shop.collection_created",
      actor: { id: me.id, username: me.username },
      target: { label: `${draft.name} (${id})` },
      changes: `${draft.startsAt} to ${draft.endsAt}`,
      at: now,
    });
    return reply.send({ id });
  });

  fastify.patch("/api/shop/manage/collections/:id", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_SHOP });
    if (!me) return;
    const { id } = req.params as { id: string };
    const [row] = await db.select().from(shopCollections).where(eq(shopCollections.id, id)).limit(1);
    if (!row) return reply.status(404).send({ error: "Collection not found" });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const draft = validateCollectionDraft({
      name: body.name ?? row.name,
      startsAt: body.startsAt ?? row.startsAt,
      endsAt: body.endsAt ?? row.endsAt,
    });
    if ("error" in draft) return reply.status(400).send({ error: draft.error });
    const sortOrder = body.sortOrder === undefined ? row.sortOrder : Number(body.sortOrder);
    if (!Number.isInteger(sortOrder)) return reply.status(400).send({ error: "sortOrder must be a whole number" });
    await db.update(shopCollections).set({ ...draft, sortOrder }).where(eq(shopCollections.id, id));
    await writeAuditEvent({
      type: "shop.collection_updated",
      actor: { id: me.id, username: me.username },
      target: { label: `${draft.name} (${id})` },
      changes: `${draft.startsAt} to ${draft.endsAt}`,
      at: new Date().toISOString(),
    });
    return reply.send({ ok: true });
  });

  // Deleting a collection leaves its items as they were, just no longer
  // seasonal: an item a manager wants gone is retired on its own.
  fastify.delete("/api/shop/manage/collections/:id", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_SHOP });
    if (!me) return;
    const { id } = req.params as { id: string };
    const [row] = await db.select().from(shopCollections).where(eq(shopCollections.id, id)).limit(1);
    if (!row) return reply.status(404).send({ error: "Collection not found" });
    const linked = await db.select({ id: shopItems.id }).from(shopItems).where(eq(shopItems.collectionId, id));
    await db.update(shopItems).set({ collectionId: null }).where(eq(shopItems.collectionId, id));
    await db.delete(shopCollections).where(eq(shopCollections.id, id));
    await writeAuditEvent({
      type: "shop.collection_deleted",
      actor: { id: me.id, username: me.username },
      target: { label: `${row.name} (${id})` },
      note: linked.length ? `${linked.length} items unlinked` : null,
      at: new Date().toISOString(),
    });
    return reply.send({ ok: true, unlinked: linked.length });
  });
```

- [ ] **Step 4: Run and see it pass**

Run: `bun test server/routes/shop.test.ts`
Expected: PASS.

- [ ] **Step 5: README rows**

```
| GET | `/api/shop/manage/collections` | `MANAGE_SHOP`. Every collection with `state` (`upcoming`, `live`, `ended`) and `items` (how many items are in it). |
| POST | `/api/shop/manage/collections` | `MANAGE_SHOP`. `{ name, startsAt, endsAt }` (ISO times, end after start, name ≤40 chars). Items in it are on sale only from `startsAt` until `endsAt`. Returns `{ id }`. |
| PATCH | `/api/shop/manage/collections/:id` | `MANAGE_SHOP`. Any of `name`, `startsAt`, `endsAt`, `sortOrder`. |
| DELETE | `/api/shop/manage/collections/:id` | `MANAGE_SHOP`. Deletes it and takes its items out of it (`{ unlinked }`); the items themselves are untouched. |
```

- [ ] **Step 6: Commit**

```bash
git add server/routes/shop.ts server/routes/shop.test.ts README.md
git commit -m "feat(shop): add seasonal collections with a sale window"
```

---

### Task 6: Image upload route

**Files:**
- Create: `server/lib/shopUpload.ts`
- Create: `server/lib/shopUpload.test.ts`
- Modify: `server/routes/shop.ts`
- Modify: `server/routes/shop.test.ts`
- Modify: `README.md`

**Interfaces:**
- Consumes: `extFor`, `magicBytesOk`, `decodeBudgetError`, `moderateUpload`, `rejectionFor` from `./imageModeration`; `withSharpTransform`, `SharpBusyError` from `./sharpLimiter`.
- Produces:
  - `SHOP_UPLOAD_MAX_BYTES = 4 * 1024 * 1024`, `SHOP_IMAGE_MIN_EDGE = 128`, `SHOP_IMAGE_MAX_EDGE = 1024`
  - `checkShopImage(meta: { width?: number; height?: number; pages?: number }, kind: "avatar_decoration" | "profile_effect"): string | null`
  - `shopImageMime(mime: string): string | null` (ext, or null for JPEG and unknown)
  - `makeStill(buf: Buffer, kind): Promise<Buffer>`
  - `POST /api/shop/manage/upload?kind=` multipart field `file` → `{ url, stillUrl }`

- [ ] **Step 1: Write the failing unit tests**

```ts
// server/lib/shopUpload.test.ts
import { expect, test } from "bun:test";
import sharp from "sharp";
import { checkShopImage, makeStill, shopImageMime } from "./shopUpload";

test("only transparent-capable types are accepted", () => {
  expect(shopImageMime("image/png")).toBe("png");
  expect(shopImageMime("image/gif")).toBe("gif");
  expect(shopImageMime("image/webp")).toBe("webp");
  expect(shopImageMime("image/jpeg")).toBeNull();
  expect(shopImageMime("text/plain")).toBeNull();
});

test("decorations must be square and inside the size range", () => {
  expect(checkShopImage({ width: 288, height: 288 }, "avatar_decoration")).toBeNull();
  expect(checkShopImage({ width: 288, height: 300 }, "avatar_decoration")).toMatch(/square/);
  expect(checkShopImage({ width: 64, height: 64 }, "avatar_decoration")).toMatch(/128/);
  expect(checkShopImage({ width: 2048, height: 2048 }, "avatar_decoration")).toMatch(/1024/);
  expect(checkShopImage({ width: 450, height: 880 }, "profile_effect")).toBeNull();
  expect(checkShopImage({ width: 450, height: 1100 }, "profile_effect")).toMatch(/1024/);
});

test("a still is a webp sized for its slot", async () => {
  const png = await sharp({ create: { width: 288, height: 288, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0.5 } } }).png().toBuffer();
  const deco = await sharp(await makeStill(png, "avatar_decoration")).metadata();
  expect(deco.format).toBe("webp");
  expect(deco.width).toBeLessThanOrEqual(288);
  const tall = await sharp({ create: { width: 450, height: 880, channels: 4, background: { r: 0, g: 0, b: 255, alpha: 1 } } }).png().toBuffer();
  const effect = await sharp(await makeStill(tall, "profile_effect")).metadata();
  expect([effect.width, effect.height]).toEqual([288, 160]);
});
```

- [ ] **Step 2: Run and see it fail**

Run: `bun test server/lib/shopUpload.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `server/lib/shopUpload.ts`**

```ts
import sharp from "sharp";
import { extFor } from "./imageModeration";
import { withSharpTransform } from "./sharpLimiter";

export const SHOP_UPLOAD_MAX_BYTES = 4 * 1024 * 1024;
export const SHOP_IMAGE_MIN_EDGE = 128;
export const SHOP_IMAGE_MAX_EDGE = 1024;
export type ShopImageKind = "avatar_decoration" | "profile_effect";

// JPEG has no transparency, and both kinds are drawn over something.
export function shopImageMime(mime: string): string | null {
  if (mime === "image/jpeg" || mime === "image/jpg") return null;
  return extFor(mime);
}

// A decoration is drawn as a square frame around a round avatar, so an
// off-ratio image would sit wrong on every profile that wears it.
export function checkShopImage(
  meta: { width?: number; height?: number },
  kind: ShopImageKind,
): string | null {
  const w = meta.width ?? 0;
  const h = meta.height ?? 0;
  if (!w || !h) return "Couldn't read image dimensions";
  if (Math.min(w, h) < SHOP_IMAGE_MIN_EDGE) return `Image must be at least ${SHOP_IMAGE_MIN_EDGE}px on each side`;
  if (Math.max(w, h) > SHOP_IMAGE_MAX_EDGE) return `Image must be at most ${SHOP_IMAGE_MAX_EDGE}px on each side`;
  if (kind === "avatar_decoration" && w !== h) return "Decorations must be square";
  return null;
}

// The first frame, drawn in place of the animation until it is hovered
// (DecoratedAvatar, ShopPreview). Effects are cut to the 144x80 shop
// thumbnail at 2x, anchored top, the same crop scripts/build-deco-posters.ts
// makes for the built-in ones. Only the first frame: sharp reads an APNG's
// default image and nothing after it.
export function makeStill(buf: Buffer, kind: ShopImageKind): Promise<Buffer> {
  return withSharpTransform(() => {
    const first = sharp(buf, { pages: 1 });
    return kind === "avatar_decoration"
      ? first.resize(288, 288, { fit: "inside", withoutEnlargement: true }).webp({ quality: 85 }).toBuffer()
      : first.resize(288, 160, { fit: "cover", position: "top" }).webp({ quality: 80 }).toBuffer();
  });
}
```

- [ ] **Step 4: Run and see it pass**

Run: `bun test server/lib/shopUpload.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing route test** (append to `server/routes/shop.test.ts`)

```ts
import sharp from "sharp";
import { rm } from "fs/promises";
import path from "path";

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
```

- [ ] **Step 6: Run and see it fail**

Run: `bun test server/routes/shop.test.ts`
Expected: FAIL, 404 on the upload route.

- [ ] **Step 7: Implement the route** (in `shopRoutes`, after the collection routes)

Imports to add: `fs from "fs/promises"`, `path from "path"`, `sharp from "sharp"`, `decodeBudgetError, magicBytesOk, moderateUpload, rejectionFor` from `../lib/imageModeration`, `SharpBusyError` from `../lib/sharpLimiter`, and `SHOP_UPLOAD_MAX_BYTES, checkShopImage, makeStill, shopImageMime, type ShopImageKind` from `../lib/shopUpload`.

```ts
  fastify.post(
    "/api/shop/manage/upload",
    { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_SHOP });
      if (!me) return;
      const kind = (req.query as { kind?: string }).kind;
      if (kind !== "avatar_decoration" && kind !== "profile_effect")
        return reply.status(400).send({ error: "Unknown kind" });
      const data = await req.file({ limits: { fileSize: SHOP_UPLOAD_MAX_BYTES } });
      if (!data) return reply.status(400).send({ error: "No file uploaded" });
      const ext = shopImageMime(data.mimetype);
      if (!ext) return reply.status(400).send({ error: "Only PNG, GIF or WebP images are allowed" });
      const buf = await data.toBuffer();
      if (data.file.truncated) return reply.status(413).send({ error: "Image too large (max 4 MB)" });
      if (!magicBytesOk(buf, data.mimetype))
        return reply.status(400).send({ error: "File content doesn't match its type" });
      // Headers only: the decode budget has to be checked before anything
      // decodes the frames it protects against.
      const meta = await sharp(buf).metadata().catch(() => null);
      if (!meta) return reply.status(400).send({ error: "Couldn't read that image" });
      const bad = decodeBudgetError(meta) ?? checkShopImage(meta, kind as ShopImageKind);
      if (bad) return reply.status(400).send({ error: bad });

      const name = randomUUID();
      // Staff are trusted, but what they upload is drawn on every profile
      // that wears it, and a staff account can be taken over.
      const mod = await moderateUpload({
        processed: buf,
        processedMime: data.mimetype,
        original: buf,
        filename: `${name}.${ext}`,
        uploaderId: me.id,
        uploaderUsername: me.username,
      });
      if (mod.flagged) {
        const { status, error } = rejectionFor(mod);
        return reply.status(status).send({ error });
      }
      let still: Buffer;
      try {
        still = await makeStill(buf, kind as ShopImageKind);
      } catch (e) {
        if (e instanceof SharpBusyError) return reply.status(503).send({ error: "Busy, try again in a moment" });
        return reply.status(400).send({ error: "Couldn't read that image" });
      }
      // Stored byte for byte: re-encoding would flatten or re-time an
      // animation (see shrinkChatImage).
      const dir = path.join(process.cwd(), "public", "uploads", "shop");
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, `${name}.${ext}`), buf);
      await fs.writeFile(path.join(dir, `${name}.still.webp`), still);
      return reply.send({ url: `/uploads/shop/${name}.${ext}`, stillUrl: `/uploads/shop/${name}.still.webp` });
    },
  );
```

`/uploads/*` is served from `public/uploads/` as a whole (pfps and chat already live there), so `shop/` needs no server change; Task 10's manual check confirms the image loads.

- [ ] **Step 8: Run and see it pass**

Run: `bun test server/routes/shop.test.ts server/lib/shopUpload.test.ts`
Expected: PASS.

- [ ] **Step 9: README row**

```
| POST | `/api/shop/manage/upload?kind=` | `MANAGE_SHOP`. Multipart `file`: PNG/APNG, GIF or WebP, ≤4 MB, 128 to 1024 px on each side, square for `avatar_decoration`. Checked by image moderation and stored as uploaded (animations kept). Returns `{ url, stillUrl }` for an item's `payload`; `stillUrl` is the first frame as WebP. |
```

- [ ] **Step 10: Commit**

```bash
git add server/lib/shopUpload.ts server/lib/shopUpload.test.ts server/routes/shop.ts server/routes/shop.test.ts README.md
git commit -m "feat(shop): upload decoration and effect images with a generated still"
```


---

### Task 7: Client image resolution and renderers

**Files:**
- Create: `src/lib/shopAsset.ts`
- Create: `src/lib/shopAsset.test.ts`
- Modify: `src/components/DecoratedAvatar.tsx`
- Modify: `src/components/ProfileCard.tsx` (`ProfileEffectOverlay` and its call at line ~64)
- Modify: `src/components/ShopPreview.tsx` (`avatar_decoration` and `profile_effect` branches, `ProfileEffectThumb`)

**Interfaces:**
- Produces:
  - `type ShopImagePayload = { asset?: string; style?: string; url?: string; stillUrl?: string }`
  - `type ImageSource = { anim: string; still: string | null }`
  - `decorationSources(p: ShopImagePayload): ImageSource[]` — built-in: one per extension candidate (`elements/pfpdeco/<c>` with still `elements/pfpdeco-still/<c>`); uploaded: `[{ anim: mediaUrl(url), still: mediaUrl(stillUrl) }]`; none: `[]`.
  - `effectSources(p: ShopImagePayload): ImageSource[]` — built-in: extension candidates under `elements/profiledeco/`, still `elements/profiledeco-still/<profileEffectStillName(asset)>` (same still for every candidate); uploaded: as above.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/shopAsset.test.ts
import { expect, test } from "bun:test";
import { decorationSources, effectSources } from "./shopAsset";

test("a built-in decoration tries each extension, each with its still", () => {
  const s = decorationSources({ asset: "spirits.png" });
  expect(s[0].anim.endsWith("elements/pfpdeco/spirits.png")).toBe(true);
  expect(s[0].still?.endsWith("elements/pfpdeco-still/spirits.png")).toBe(true);
  expect(s.map((x) => x.anim.split("/").pop())).toEqual(["spirits.png", "spirits.gif", "spirits.apng", "spirits.webp"]);
});

test("an uploaded image is one source through mediaUrl", () => {
  const s = decorationSources({ url: "/uploads/shop/a.png", stillUrl: "/uploads/shop/a.still.webp" });
  expect(s).toHaveLength(1);
  expect(s[0].anim.endsWith("/uploads/shop/a.png")).toBe(true);
  expect(s[0].still?.endsWith("/uploads/shop/a.still.webp")).toBe(true);
});

test("an effect's still is the shared webp poster", () => {
  const s = effectSources({ asset: "doves.png" });
  expect(s[0].anim.endsWith("elements/profiledeco/doves.png")).toBe(true);
  expect(s.every((x) => x.still?.endsWith("elements/profiledeco-still/doves.webp"))).toBe(true);
});

test("nothing to draw gives no sources", () => {
  expect(decorationSources({ style: "neon" })).toEqual([]);
  expect(effectSources({})).toEqual([]);
});
```

- [ ] **Step 2: Run and see it fail**

Run: `bun test src/lib/shopAsset.test.ts`
Expected: FAIL, module not found. (If importing `assetUrl` fails under bun because of `import.meta.env`, check how `src/lib/assetUrl.test.ts` or another test that imports it sets things up — `ls src/lib/*.test.ts | xargs grep -l assetUrl` — and copy that setup.)

- [ ] **Step 3: Implement**

```ts
// src/lib/shopAsset.ts
// One place that turns a decoration or effect payload into image URLs, so
// the avatar, the profile card and the shop preview cannot disagree about
// where a built-in file or an uploaded one lives.
import { assetUrl, mediaUrl } from "./assetUrl";
import { profileEffectStillName } from "./profileEffectStill";

export type ShopImagePayload = { asset?: string; style?: string; url?: string; stillUrl?: string };
export type ImageSource = { anim: string; still: string | null };

// The seed names one file, but a gif/webp/apng variant dropped into the
// folder still works: each is tried in turn when the one before 404s.
function withExtensions(asset: string, order: string[]): string[] {
  const dot = asset.lastIndexOf(".");
  if (dot <= 0) return [asset];
  const base = asset.slice(0, dot);
  const ext = asset.slice(dot);
  return [ext, ...order.filter((e) => e !== ext)].map((e) => base + e);
}

const uploaded = (p: ShopImagePayload): ImageSource[] =>
  p.url ? [{ anim: mediaUrl(p.url), still: p.stillUrl ? mediaUrl(p.stillUrl) : null }] : [];

export function decorationSources(p: ShopImagePayload): ImageSource[] {
  if (p.url) return uploaded(p);
  if (!p.asset) return [];
  return withExtensions(p.asset, [".gif", ".apng", ".png", ".webp"]).map((c) => ({
    anim: assetUrl(`elements/pfpdeco/${c}`),
    still: assetUrl(`elements/pfpdeco-still/${c}`),
  }));
}

export function effectSources(p: ShopImagePayload): ImageSource[] {
  if (p.url) return uploaded(p);
  if (!p.asset) return [];
  const still = assetUrl(`elements/profiledeco-still/${profileEffectStillName(p.asset)}`);
  return withExtensions(p.asset, [".gif", ".apng", ".webp", ".png"]).map((c) => ({
    anim: assetUrl(`elements/profiledeco/${c}`),
    still,
  }));
}
```

- [ ] **Step 4: Run and see it pass**

Run: `bun test src/lib/shopAsset.test.ts`
Expected: PASS.

- [ ] **Step 5: Use it in `DecoratedAvatar.tsx`**

- Delete `EXT_FALLBACKS` and `extensionCandidates` (and their comment); import `decorationSources, type ShopImagePayload` from `../lib/shopAsset`; drop the `assetUrl` import.
- Type `previewDecoration?: ShopImagePayload` and the `payload` cast as `ShopImagePayload | undefined`.
- Replace `const asset = payload?.asset; const candidates = useMemo(() => (asset ? extensionCandidates(asset) : []), [asset]);` with:

```ts
  const candidates = useMemo(
    () => (payload ? decorationSources(payload) : []),
    // The payload object is rebuilt per render upstream; its fields are what change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [payload?.asset, payload?.url, payload?.stillUrl],
  );
```

- `currentCandidate` is now an `ImageSource | undefined`. Track failures and loads by `currentCandidate?.anim` instead of the filename: `failedPoster === currentCandidate?.anim`, `loadedAnimation === currentCandidate?.anim`, `setFailedPoster(currentCandidate.anim)`, `setLoadedAnimation(currentCandidate.anim)`.
- `anyDeco` becomes `candidates.length > 0 || !!decoration`.
- The still `<img>`: `key={\`still-${currentCandidate.anim}\`}`, `src={currentCandidate.still ?? ""}`, and render it only when `hoverGated && currentCandidate.still`.
- The animation `<img>`: `key={currentCandidate.anim}`, `src={currentCandidate.anim}`.
- Update the component comment "Prefers the image asset at /elements/pfpdeco/<file>" to "Prefers the decoration's image (a built-in file or an upload, see shopAsset.ts)".

- [ ] **Step 6: Use it in `ProfileCard.tsx`**

`ProfileEffectOverlay` takes `{ payload }: { payload: ShopImagePayload }` instead of `{ asset, style }`; candidates are `useMemo(() => effectSources(payload), [payload.asset, payload.url])` (same eslint comment as above); `src={currentCandidate.anim}`, `key={currentCandidate.anim}`; the fallback reads `payload.style`. The call site at line ~64 becomes `<ProfileEffectOverlay payload={effectPayload} />` with `effectPayload` typed `ShopImagePayload | undefined`. Delete `EFFECT_EXTS` and `profileEffectCandidates`. Search for other callers first: `grep -rn "ProfileEffectOverlay" src` and update each the same way.

- [ ] **Step 7: Use it in `ShopPreview.tsx`**

- `avatar_decoration`: `previewDecoration={item.payload as ShopImagePayload}`.
- `profile_effect`: `const payload = item.payload as ShopImagePayload;` and `if (payload.asset || payload.url)` render `<ProfileEffectThumb key={payload.url ?? payload.asset} source={effectSources(payload)[0]} label={item.name} me={me} />`.
- `ProfileEffectThumb` takes `source: ImageSource` instead of `asset`; the still `<img>` uses `src={source.still ?? ""}` and is skipped when `!source.still` (treat it as `stillMissing`: initialise `useState(!source.still)`); the animation uses `src={source.anim}`. Drop the `assetUrl` and `profileEffectStillName` imports if nothing else uses them.

- [ ] **Step 8: Check**

Run: `bunx tsc --noEmit -p tsconfig.app.json && bun run lint && bun test src/lib/shopAsset.test.ts`
Expected: no errors. Then `bun run tw`.

- [ ] **Step 9: Commit**

```bash
git add src/lib/shopAsset.ts src/lib/shopAsset.test.ts src/components/DecoratedAvatar.tsx src/components/ProfileCard.tsx src/components/ShopPreview.tsx src/index.css
git commit -m "feat(shop): draw uploaded decorations and effects"
```

---

### Task 8: Client shop data — collections, off-sale owned items, countdown

**Files:**
- Modify: `src/lib/shop.ts`
- Create: `src/lib/shop.test.ts` (or append if it exists: `ls src/lib/shop.test.ts`)
- Create: `src/components/Countdown.tsx`

**Interfaces:**
- Produces:
  - `ShopItem` gains `onSale?: boolean` (absent from an older server = on sale), `collectionId?: string | null`, `collection?: ShopCollectionRef | null`
  - `interface ShopCollectionRef { id: string; name: string; endsAt: string; sortOrder: number }`
  - `splitByCollection(items: ShopItem[]): { collections: { collection: ShopCollectionRef; items: ShopItem[] }[]; rest: ShopItem[] }` — on-sale items in a live collection go to their collection (collections sorted by `sortOrder`, then `endsAt`); everything else to `rest` in input order.
  - `formatTimeLeft(endsAt: string, now: number): string` — `"ends in 2d 4h"`, `"ends in 3h 12m"`, `"ends in 5m"`, `"ending now"` (under a minute or past).
  - `<Countdown endsAt={string} className?={string} />` — leaf; re-renders itself once a minute while shown.

- [ ] **Step 1: Write the failing tests**

```ts
// src/lib/shop.test.ts
import { expect, test } from "bun:test";
import { formatTimeLeft, splitByCollection, type ShopItem } from "./shop";

const item = (id: string, extra: Partial<ShopItem> = {}): ShopItem => ({
  id, kind: "avatar_decoration", name: id, sub: null, priceCoins: 1, payload: {}, ...extra,
});
const hallo = { id: "h", name: "Halloween", endsAt: "2026-11-01T00:00:00.000Z", sortOrder: 2 };
const fall = { id: "f", name: "Fall", endsAt: "2026-12-01T00:00:00.000Z", sortOrder: 1 };

test("live collection items leave the kind lists", () => {
  const { collections, rest } = splitByCollection([
    item("a"),
    item("b", { collection: hallo }),
    item("c", { collection: fall }),
    item("d", { collection: hallo }),
    item("e", { onSale: false }),
  ]);
  expect(collections.map((c) => [c.collection.name, c.items.map((i) => i.id)])).toEqual([
    ["Fall", ["c"]],
    ["Halloween", ["b", "d"]],
  ]);
  expect(rest.map((i) => i.id)).toEqual(["a", "e"]);
});

test("time left reads in the two largest units", () => {
  const end = "2026-11-01T00:00:00.000Z";
  const at = (ms: number) => Date.parse(end) - ms;
  expect(formatTimeLeft(end, at((2 * 24 + 4) * 3_600_000 + 59_000))).toBe("ends in 2d 4h");
  expect(formatTimeLeft(end, at(3 * 3_600_000 + 12 * 60_000))).toBe("ends in 3h 12m");
  expect(formatTimeLeft(end, at(5 * 60_000 + 30_000))).toBe("ends in 5m");
  expect(formatTimeLeft(end, at(30_000))).toBe("ending now");
  expect(formatTimeLeft(end, at(-60_000))).toBe("ending now");
});
```

- [ ] **Step 2: Run and see it fail**

Run: `bun test src/lib/shop.test.ts`
Expected: FAIL, not exported.

- [ ] **Step 3: Implement in `src/lib/shop.ts`**

Add to `ShopItem`:

```ts
  /** False for an item the caller owns that is no longer sold (retired, or
   * its season is over): listed so it can still be worn, never bought.
   * Absent from a server older than collections, which only sent on-sale
   * items. */
  onSale?: boolean;
  collectionId?: string | null;
  /** Set while the item's collection is live. */
  collection?: ShopCollectionRef | null;
```

Then:

```ts
export interface ShopCollectionRef {
  id: string;
  name: string;
  endsAt: string;
  sortOrder: number;
}

/** Live collections first, each with its items; everything else in shop order. */
export function splitByCollection(items: ShopItem[]): {
  collections: { collection: ShopCollectionRef; items: ShopItem[] }[];
  rest: ShopItem[];
} {
  const byId = new Map<string, { collection: ShopCollectionRef; items: ShopItem[] }>();
  const rest: ShopItem[] = [];
  for (const item of items) {
    const c = item.onSale !== false ? item.collection : null;
    if (!c) {
      rest.push(item);
      continue;
    }
    let group = byId.get(c.id);
    if (!group) byId.set(c.id, (group = { collection: c, items: [] }));
    group.items.push(item);
  }
  const collections = [...byId.values()].sort(
    (a, b) =>
      a.collection.sortOrder - b.collection.sortOrder ||
      Date.parse(a.collection.endsAt) - Date.parse(b.collection.endsAt),
  );
  return { collections, rest };
}

export function formatTimeLeft(endsAt: string, now: number): string {
  const mins = Math.floor((Date.parse(endsAt) - now) / 60_000);
  if (mins < 1) return "ending now";
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  if (d > 0) return `ends in ${d}d ${h}h`;
  if (h > 0) return `ends in ${h}h ${m}m`;
  return `ends in ${m}m`;
}
```

- [ ] **Step 4: Run and see it pass**

Run: `bun test src/lib/shop.test.ts`
Expected: PASS.

- [ ] **Step 5: Add `src/components/Countdown.tsx`**

```tsx
import { useRef, useState } from "react";
import { useVisiblePoll } from "../hooks/useVisiblePoll";
import { formatTimeLeft } from "../lib/shop";

// Its own leaf so the minute tick re-renders this text and nothing else on
// the shop page, and stops while the tab is hidden.
export default function Countdown({ endsAt, className = "" }: { endsAt: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [now, setNow] = useState(() => Date.now());
  useVisiblePoll(() => setNow(Date.now()), 60_000, ref);
  return (
    <span ref={ref} className={className}>
      {formatTimeLeft(endsAt, now)}
    </span>
  );
}
```

Open `src/hooks/useVisiblePoll.ts` first and confirm the tick runs on an interval of `ms` and is skipped while `rootRef` is not shown; if it also fires once on mount, that is fine.

- [ ] **Step 6: Check and commit**

Run: `bunx tsc --noEmit -p tsconfig.app.json && bun run lint`

```bash
git add src/lib/shop.ts src/lib/shop.test.ts src/components/Countdown.tsx
git commit -m "feat(shop): group live collection items and count down their end"
```

---

### Task 9: Shop page, Fern layout and Wearing

**Files:**
- Modify: `src/pages/Shop.tsx` (sections block near line 405, item card buy/gift area, the manage button)
- Modify: `src/v2/ShopLayout.tsx` (lists near line 115, chips near 200, manage button near 224)
- Modify: `src/components/Wearing.tsx` (no logic change expected; confirm below)

**Interfaces:**
- Consumes: `splitByCollection`, `ShopCollectionRef` from `../lib/shop`; `Countdown` from `../components/Countdown`.
- Produces: `ShopLayout` prop `onManageTags` is renamed `onManage`.

- [ ] **Step 1: Cherri page (`Shop.tsx`)**

1. Import `splitByCollection` and `Countdown`.
2. Replace the `grouped` memo so kind sections only see `rest`:

```ts
  const { collections, grouped } = useMemo(() => {
    const split = splitByCollection(items);
    const g: Partial<Record<ItemKind, ShopItem[]>> = {};
    for (const it of split.rest) {
      (g[it.kind] ||= []).push(it);
    }
    return { collections: split.collections, grouped: g };
  }, [items]);
```

3. Extract the item card JSX inside `list.map((item) => { … })` into a local `const renderCard = (item: ShopItem) => { … }` defined just above the `return`, unchanged except that it computes `meta` from `KIND_META[item.kind]`. The kind sections call `list.map(renderCard)`.
4. Directly before `{!loading && KIND_ORDER.map(…)}` add:

```tsx
        {!loading &&
          collections.map(({ collection, items: list }) => {
            const shown = ownedOnly ? list.filter((it) => owned.has(it.id)) : list;
            if (shown.length === 0) return null;
            return (
              <section key={collection.id} className="mb-8">
                <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-(--bright-text)">
                  <span className="text-(--text-muted)"><Sparkles size={14} /></span>
                  {collection.name}
                  <Countdown endsAt={collection.endsAt} className="rounded bg-(--accent)/15 px-1.5 py-0.5 text-[10px] font-semibold text-(--accent)" />
                </h2>
                <div className="grid grid-cols-2 gap-2 md:grid-cols-3">{shown.map(renderCard)}</div>
              </section>
            );
          })}
```

(`Sparkles` from `lucide-react`; the countdown chip is the Accent tag recipe.)

5. Off-sale owned items: in the kind sections, when `!ownedOnly`, filter `list` to `it.onSale !== false`. In `renderCard`, an item with `onSale === false` shows the equip control as for owned items and never the Buy or Gift buttons (wrap those in `item.onSale !== false &&`).
6. Manage button: change the `kind === "name_tag" && can(…MANAGE_SHOP)` condition to `(kind === "name_tag" || kind === "avatar_decoration" || kind === "profile_effect") && can(myPerms, PERMISSIONS.MANAGE_SHOP)` and its label from "Manage tags" to "Manage". Rename `showTagManager`/`setShowTagManager`/`tagManager` to `showManager`/`setShowManager`/`manager`. The lazy import becomes `const ShopItemManager = lazy(() => import("../components/ShopItemManager"));` and the JSX `<ShopItemManager initialKind={managerKind} onClose={…} />` where a new `const [managerKind, setManagerKind] = useState<ManagerTab>("name_tag")` is set by the button that opened it (`setManagerKind(kind); setShowManager(true)`). `ManagerTab` is exported from `ShopItemManager` in Task 10; import it as a type.
7. Pass `onManage` to `ShopLayout` instead of `onManageTags`.

- [ ] **Step 2: Fern layout (`ShopLayout.tsx`)**

1. Rename the prop `onManageTags` to `onManage: (() => void) | null` and the button label to "Manage".
2. Split once: `const { collections, rest } = useMemo(() => splitByCollection(items), [items]);` and build `lists` from `rest` (filter `onSale !== false` unless `ownedOnly`), not `items`.
3. Chips: after `["all", …]`, add one chip per live collection: key `col:<id>`, label `collection.name`, count of its (filtered) items. The `kind` state type widens to `ItemKind | "all" | \`col:${string}\``. `shown` for a collection chip is that collection's filtered items; for `"all"` it is collection items followed by `all`.
4. When a collection chip is on, render under the chip row: `<p className="px-1 text-xs text-(--text-muted)">{collection.name} · <Countdown endsAt={collection.endsAt} /></p>`.
5. Off-sale owned items never show Buy or Gift (the same `onSale !== false` guard on the card's buy controls).

- [ ] **Step 3: Wearing**

`Wearing.tsx` lists `wearable(items, inventory)`, which filters to owned items, so off-sale owned items now appear there with no change. Confirm by reading `wearable` in `src/lib/shop.ts`; make no edit if it still filters only by `owned`.

- [ ] **Step 4: Check**

Run: `bunx tsc --noEmit -p tsconfig.app.json && bun run lint && bun run tw`
(tsc fails until Task 10 creates `ShopItemManager`; do Task 10 next and commit both together, or temporarily keep `ShopTagManager` imported. Recommended: commit Tasks 9 and 10 together.)

---

### Task 10: `ShopItemManager` (replaces `ShopTagManager`)

**Files:**
- Create: `src/components/ShopItemManager.tsx`
- Delete: `src/components/ShopTagManager.tsx`

**Interfaces:**
- Consumes: the Task 4 to 6 routes; `ElasticSlider` (`options`, `value`, `onChange`); `confirmDialog` from `../lib/dialog`; `authHeaders` from `../lib/session`; `MODAL_BACKDROP`, `MODAL_PANEL`, `BTN_PRIMARY`, `BTN_SECONDARY`, `INPUT`, `ERROR_BANNER` and the field-label recipe from `../lib/ui` (check exact export names with `grep -n "^export const" src/lib/ui.ts`); `NameTagPill`; `ShopPreview` (draws decorations and effects exactly as buyers see them).
- Produces: `export type ManagerTab = "name_tag" | "avatar_decoration" | "profile_effect" | "collections"`; default export `ShopItemManager({ initialKind, onClose }: { initialKind: ManagerTab; onClose: () => void })`.

- [ ] **Step 1: Read the old manager**

Read `src/components/ShopTagManager.tsx` in full. The new file keeps its structure (load, list, a draft form that doubles as create and edit, reorder with up/down buttons, delete with `confirmDialog`), its modal wrapper (`AnimatePresence`, `motion.div` with the CLAUDE.md props, backdrop click and Escape close, panel `stopPropagation`), and its comments, generalised from tags to items.

- [ ] **Step 2: Write the component**

State:

```ts
type Managed = {
  id: string; kind: Exclude<ManagerTab, "collections">; name: string; sub: string | null;
  priceCoins: number; active: boolean; collectionId: string | null; owners: number;
  payload: { text?: string; color?: string; asset?: string; url?: string; stillUrl?: string };
};
type Collection = { id: string; name: string; startsAt: string; endsAt: string; sortOrder: number; state: "upcoming" | "live" | "ended"; items: number };
type Draft = {
  id: string | null; name: string; sub: string; priceCoins: string; collectionId: string;
  text: string; color: string;               // tags
  image: { url: string; stillUrl: string } | { asset: string } | null; // decorations, effects
};
```

Behaviour, each mapped to an endpoint:
- Tabs: `<ElasticSlider options={[{ id: "name_tag", label: "Tags" }, { id: "avatar_decoration", label: "Decorations" }, { id: "profile_effect", label: "Effects" }, { id: "collections", label: "Collections" }]} value={tab} onChange={setTab} />`.
- Item tabs load `GET /api/shop/manage/items?kind=<tab>`; the Collections tab and the collection `<select>` load `GET /api/shop/manage/collections` (load once on open, reload after any collection write).
- Row: preview (`<NameTagPill text color />` for tags; `<ShopPreview item={…as ShopItem} me={me} />` for images, with `me` from `getMe()`), name, `{priceCoins} coins`, `{owners} owned`, a muted "Retired" label when `!active`, the collection name when set, up/down buttons (`POST /api/shop/manage/items/reorder` with the full id list), edit (fills the draft), an on/off toggle (`PATCH { active }`), delete.
- Delete: `confirmDialog({ message: owners > 0 ? \`${name} is owned by ${owners} ${owners === 1 ? "person" : "people"}, so it will be retired: taken off sale, kept by its owners.\` : \`Delete ${name}? Nobody owns it, so it will be removed.\`, danger: true })`, then `DELETE`.
- Form fields: name, description, price, collection `<select>` (`""` = none, else each collection with its state). Tag tab adds text and color (as the old form). Image tabs add a file `<input type="file" accept="image/png,image/gif,image/webp">`; on change it `POST`s `FormData` to `/api/shop/manage/upload?kind=<tab>` with `authHeaders()` (no JSON content type), shows "Uploading…", then sets `draft.image` to the returned `{ url, stillUrl }` and previews it with `ShopPreview`. Editing an item starts with `draft.image` set to its current payload ("Keep current image" is simply not choosing a new file).
- Save: create `POST /api/shop/manage/items` `{ kind: tab, name, sub, priceCoins: Number(priceCoins), collectionId: collectionId || null, ...(tab === "name_tag" ? { text, color } : { payload: image }) }`; edit `PATCH` with the same body minus `kind`. Show the server's `error` in the error banner.
- Collections tab: list with name, local start and end (`new Date(x).toLocaleString()`), a state chip (`upcoming` muted, `live` with `<Countdown endsAt />`, `ended` muted), item count, edit, delete (`confirmDialog({ message: \`Delete ${name}? Its ${items} items stay in the shop, just no longer seasonal.\`, danger: true })`). Form: name plus two `<input type="datetime-local">`; convert with `new Date(local).toISOString()` on save and `toLocalInput(iso)` (format `YYYY-MM-DDTHH:mm` from local getters) on edit. Save via `POST`/`PATCH /api/shop/manage/collections`.
- Layout: `MODAL_PANEL` widened with `max-w-2xl` in place of `max-w-md` only if the recipe string allows a width override in the same way the old manager did (copy what `ShopTagManager` did). Rows use the menu/list-row recipe; hover-revealed row actions carry `touch:opacity-100`; icon-only buttons carry `aria-label` and `title`; icons `size={14}` beside `text-xs`.

- [ ] **Step 3: Delete the old file**

`git rm src/components/ShopTagManager.tsx`

- [ ] **Step 4: Check**

Run: `bunx tsc --noEmit -p tsconfig.app.json && bun run lint && bun run tw && bun test src/lib server/lib/shopCatalog.test.ts server/lib/shopUpload.test.ts server/routes/shop.test.ts`
Expected: all pass.

- [ ] **Step 5: Try it in the app**

Start the `fullstack` launch config. As a `MANAGE_SHOP` account:
1. Shop → Avatar decorations → Manage. Upload a 288x288 PNG, name it, price it, save. It shows in the shop.
2. Collections tab: create "Test" starting a minute ago and ending in an hour; put the new decoration in it. The shop shows a "Test" section with "ends in 59m", and the decoration is gone from the kind section.
3. Edit the collection to end a minute ago. Reload: the section is gone; buying from a tab opened before the reload shows "This item is no longer on sale".
4. Buy an item in a live collection with a second account, end the collection, and check that account's Profile → Wearing still lists it and can put it on.
5. Tags tab: create, edit, reorder, delete a tag (regression of the old manager).
6. Repeat 1 and 2 in the `light` and `mono` themes, at 375px width, and in a `BRAND=fern` dev build (the Fern chip row shows the collection chip and countdown).

- [ ] **Step 6: Commit (Tasks 9 and 10 together)**

```bash
git add src/components/ShopItemManager.tsx src/pages/Shop.tsx src/v2/ShopLayout.tsx src/index.css
git commit -m "feat(shop): manage every item kind and show seasonal collections"
```

(`git rm` already staged the deletion of `ShopTagManager.tsx`.)

---

### Task 11: Changelog

**Files:**
- Modify: `src/pages/Changelog.tsx` (`CHERRI_LOG`)
- Modify: `src/lib/version.ts` (`APP_VERSION`) if a new release is started

- [ ] **Step 1: Add the entry**

Read the newest release in `CHERRI_LOG`. If it is dated within the last few days, add to it; otherwise start a new release dated 2026-10-17 (bump the minor version and `APP_VERSION` to match). Member-visible lines only, plain language:
- "Seasonal items now have their own section in the shop, with a timer showing when they leave."
- "Items you own stay in your Wearing list after they leave the shop, so you can keep wearing them."

(The manager itself is a staff tool and is not logged.)

- [ ] **Step 2: Check and commit**

Run: `bunx tsc --noEmit -p tsconfig.app.json && bun run lint && bun run tw`

```bash
git add src/pages/Changelog.tsx src/lib/version.ts src/index.css
git commit -m "docs(shop): log seasonal shop sections in the changelog"
```
