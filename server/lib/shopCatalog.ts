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
