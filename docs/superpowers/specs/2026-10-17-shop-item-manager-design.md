# Shop item manager and seasonal collections

Date: 2026-10-17
Status: approved in chat, awaiting spec review

## Problem

Every decoration and profile effect, seasonal ones included, is hardcoded in
`SEED` in `server/routes/shop.ts`, with its image in `public/elements/pfpdeco/`
or `public/elements/profiledeco/`. `ensureSeed()` upserts every seed item with
`active: true` on each boot, so the only way to take a seasonal item off sale
is a code change and a redeploy. Only name tags can be managed from the UI
(`ShopTagManager.tsx`, `/api/shop/tags*`).

## Goals

- Staff with `MANAGE_SHOP` create, edit, reorder, retire and delete name tags,
  avatar decorations and profile effects from the shop, uploading the image
  for the last two.
- Seasonal items are grouped into collections with a start and end time; the
  whole collection goes on and off sale by itself and is shown as its own shop
  section with a countdown.
- Edits made in the UI survive restarts, seed items included.

## Non-goals

- Plus passes stay in code (they are tied to billing, not cosmetics).
- Username colors stay retired (Plus users set their own).
- No per-item dates; timing lives on collections only.
- No change to ownership: an owner keeps an item after it is retired or its
  collection ends.

## Data

### `shop_items`

- New column `collection_id TEXT` (nullable), no foreign key so deleting a
  collection is an explicit unlink.
- Decoration and effect payload is one of:
  - `{ asset }`: a built-in file under `public/elements/...` (unchanged).
  - `{ url, stillUrl }`: an uploaded file under `/uploads/shop/` and its
    generated first-frame still.

### `shop_collections` (new)

| column | type | notes |
| --- | --- | --- |
| `id` | text pk | `col_<slug>_<8 hex>` |
| `name` | text not null | max 40 chars |
| `starts_at` | text not null | ISO UTC |
| `ends_at` | text not null | ISO UTC, must be after `starts_at` |
| `sort_order` | integer not null default 0 | order of sections on the shop |
| `created_by` | text | |
| `created_at` | text not null | |

### Rule: is an item on sale

`active && (collection_id is null || starts_at <= now < ends_at)`.
Computed at read and at buy/gift time by one helper,
`isOnSale(item, collection, now)` in `server/lib/shopCatalog.ts`. Nothing is
written when a window opens or closes, so no timer exists.

### Migration (`runMigrations()`)

- `CREATE TABLE IF NOT EXISTS shop_collections (...)`.
- `ALTER TABLE shop_items ADD COLUMN collection_id TEXT` behind the
  `PRAGMA table_info` check, ignoring `duplicate column`.
- Same commit as the `schema.ts` change.

### Seed sync

`ensureSeed()` becomes insert-only (`onConflictDoNothing`). The step that
retires seed items dropped from `SEED` is removed. From the first boot after
this ships, the manager owns every row; code only introduces new built-in
items.

## Uploads

`POST /api/shop/manage/upload` (multipart, field `file`, query
`kind=avatar_decoration|profile_effect`), `MANAGE_SHOP`.

1. Type: PNG/APNG, GIF, WebP via `magicBytesOk()` / `extFor()`.
2. Size: at most 4 MB (`SHOP_UPLOAD_MAX_BYTES`, exported).
3. Dimensions via sharp metadata, within the existing decode budget
   (`decodeBudgetError`): edges 128 to 1024 px; decorations must be square.
4. `moderateUpload()` as chat does. Known gap: sharp reads only the first
   frame of an APNG, so later APNG frames are not checked; GIF and WebP frames
   are sampled as usual. Refusals answered with `rejectionFor()`.
5. Stored byte for byte (no resize or re-encode, which would flatten or
   re-time animation) at `public/uploads/shop/<uuid>.<ext>`.
6. Still: sharp renders frame one to `<uuid>.still.png` beside it.
7. Returns `{ url, stillUrl }`. Orphaned uploads (never attached to an item)
   are left on disk; they are small and staff-only.

## API

All under `MANAGE_SHOP` via `requireActor`, errors `{ error }`, audit events
`shop.item_created|updated|deleted|reordered` and
`shop.collection_created|updated|deleted`.

| endpoint | behaviour |
| --- | --- |
| `GET /api/shop/manage/items?kind=` | every item of the kind incl. retired, with `owners` count |
| `POST /api/shop/manage/items` | create; `kind` is `name_tag`, `avatar_decoration` or `profile_effect`; validation by kind (tags reuse `validateTagDraft`) |
| `PATCH /api/shop/manage/items/:id` | partial edit: name, sub, priceCoins, payload, active, collectionId |
| `DELETE /api/shop/manage/items/:id` | delete if unowned, else retire; returns `{ ok, retired }` |
| `POST /api/shop/manage/items/reorder` | `{ kind, ids }`, every id of that kind |
| `GET /api/shop/manage/collections` | all collections with item counts and state |
| `POST /api/shop/manage/collections` | create |
| `PATCH /api/shop/manage/collections/:id` | edit name, dates, sort order |
| `DELETE /api/shop/manage/collections/:id` | delete and set its items' `collection_id` to null |

Removed: `/api/shop/tags`, `/api/shop/tags/reorder`, `/api/shop/tags/:id`.

Changed:

- `GET /api/shop` drops items whose collection is outside its window and adds
  `collection: { id, name, endsAt, sortOrder } | null` to each item. It stays
  an array: `Wearing.tsx` and already-loaded or CDN-cached clients read it as
  one, and they keep working by ignoring the new field.
- Buy and gift return `410 { error: "This item is no longer on sale" }` for an
  item that is retired or outside its window.

README.md is updated in the same commit as each endpoint change.

## UI

### Manager (`src/components/ShopItemManager.tsx`, replaces `ShopTagManager.tsx`)

- Lazy-loaded from the Shop page; the Manage button shows on the tag,
  decoration and effect sections for `MANAGE_SHOP` holders.
- Tabs via `ElasticSlider`: Tags, Decorations, Effects, Collections.
- Item rows: preview (`NameTagPill`, `DecoratedAvatar` on the viewer's own
  avatar, a mini `ProfileCard` for effects), name, price, owners, on-sale or
  retired, collection, up/down reorder, edit, delete.
- Form: shared name, description, price, collection select; kind part is
  text and color for tags, a file picker that uploads at once and previews
  for decorations and effects ("keep current image" on edit).
- Collections tab: name, start, end (local date/time inputs, stored UTC),
  state label (upcoming / live, ends in Xd / ended), its items with add and
  remove.
- Delete: `confirmDialog({ danger: true })`, wording says remove vs retire.
- Recipes from `src/lib/ui.ts`, CLAUDE.md modal rules, `touch:` reveals,
  `max-w-full` on fixed widths.

### Renderers

`DecoratedAvatar`, `ProfileCard` and `ShopPreview` accept the
`{ url, stillUrl }` payload through `mediaUrl()`, keeping `{ asset }` through
`assetUrl()`. The resolution lives in one helper
(`src/lib/shopAsset.ts`: `decorationSrc(payload, { still })`) with a test.

### Shop page (`src/pages/Shop.tsx` and `src/v2/ShopLayout.tsx`)

- One section per live collection above the kind sections, titled with the
  collection name and a countdown.
- Countdown is a leaf component reading a minute-tick store
  (`useSyncExternalStore`), stopped while the tab is hidden, so the page does
  not re-render.
- Items in a live collection show only in its section.

## Testing

- `server/lib/shopCatalog.test.ts`: `isOnSale` across before/inside/after the
  window and with no collection; payload validation per kind.
- `server/routes/shop.test.ts`: window filtering on `GET /api/shop`, 410 on
  buy and gift after the window, insert-only seed (a manager edit survives a
  second `ensureSeed()`), delete vs retire, 401/403, upload rejects (type,
  size, non-square decoration, bad magic bytes).
- Migration runs twice without error.
- `src/lib/shopAsset.test.ts` and a countdown-format test.
- UI checked in cherri, light and mono, at 375px, and in a `BRAND=fern` build.

## Follow-ups (separate specs)

- Game leaderboards.
- Profile showcase slots.
