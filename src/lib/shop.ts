// What the Shop and the Profile page's Wearing section both need: the item
// shapes, which kinds are worn, and the one call that puts an item on or takes
// it off. They lived inside the Shop page, so a second place to wear things
// would have meant a second copy of the equip rules.

import { getSessionToken } from "./session";
import { FERN_BRAND, NAME } from "./brand";

/** What this site calls the shop page, for a sentence that mentions it.
 * The sidebar and the tab get theirs from the page registry. */
export const SHOP_NAME = FERN_BRAND ? "Marketplace" : "Shop";

/** The shop's catalog is one table for both sites, and a few of its names
 * carry Cherri's: the Plus passes, and two items that pun on cherry blossom.
 * What a Fern visitor reads instead. The same text on Cherri. */
export const shopText = (text: string): string =>
  FERN_BRAND
    ? text.replace(/\bCherri\+/g, `${NAME}+`).replace(/\bCherri (blossoms?)\b/g, "Cherry $1")
    : text;

export type ItemKind =
  | "avatar_decoration"
  | "username_color"
  | "name_tag"
  | "profile_effect"
  | "plus_pass";

export interface ShopItem {
  id: string;
  kind: ItemKind;
  name: string;
  sub: string | null;
  priceCoins: number;
  effectivePriceCoins?: number;
  plusDiscount?: number;
  giftPriceCoins?: number;
  payload: Record<string, unknown>;
  /** False for an item the caller owns that is no longer sold (retired, or
   * its season is over): listed so it can still be worn, never bought.
   * Absent from a server older than collections, which only sent on-sale
   * items. */
  onSale?: boolean;
  collectionId?: string | null;
  /** Set while the item's collection is live. */
  collection?: ShopCollectionRef | null;
}

export interface Inventory {
  owned: string[];
  /** Item ids worn per slot. Every slot holds one except name_tag, which
   * holds up to two. */
  equipped: Record<string, string[]>;
  /** How many name tags this account may wear: two, less one for each custom
   * tag it has. Absent from a server older than the rule. */
  maxNameTags?: number;
}

/** Mirrors MAX_EQUIPPED_NAME_TAGS in server/lib/shopTags.ts, which is the one
 * that enforces it. */
export const MAX_EQUIPPED_NAME_TAGS = 2;

// "plus_pass" is deliberately absent: Cherri+ perks are free for everyone, so
// passes are no longer offered for sale. It is also the one kind with no slot
// to wear it in.
export const KIND_ORDER: ItemKind[] = [
  "avatar_decoration",
  "profile_effect",
  "username_color",
  "name_tag",
];

export const KIND_LABELS: Record<ItemKind, string> = {
  avatar_decoration: "Avatar decorations",
  username_color: "Username colors",
  name_tag: "Name tags",
  profile_effect: "Profile effects",
  plus_pass: `${NAME}+ passes`,
};

/** The body of POST /api/shop/equip. */
export function equipRequest(item: Pick<ShopItem, "id" | "kind">, unequip: boolean) {
  if (!unequip) return { itemId: item.id };
  // Name tags come off one at a time; every other slot is cleared.
  return item.kind === "name_tag"
    ? { itemId: item.id, unequip: true }
    : { itemId: null, slot: item.kind };
}

/** Puts an owned item on, or takes it off. Resolves to nothing when it
 * worked, or to the message to show. */
export async function equipItem(
  item: Pick<ShopItem, "id" | "kind">,
  unequip = false,
): Promise<string | void> {
  try {
    const res = await fetch("/api/shop/equip", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${getSessionToken()}`,
      },
      body: JSON.stringify(equipRequest(item, unequip)),
    });
    if (res.ok) return;
    const data: unknown = await res.json().catch(() => null);
    const error = (data as { error?: unknown } | null)?.error;
    return typeof error === "string" && error ? error : "Failed";
  } catch {
    return "Failed";
  }
}

export interface WearableGroup {
  kind: ItemKind;
  items: { item: ShopItem; equipped: boolean }[];
}

/** Everything the account owns that can be worn, in shop order, each marked
 * with whether it is on. A kind with nothing owned is left out. */
export function wearable(items: ShopItem[], inventory: Inventory | null): WearableGroup[] {
  const owned = new Set(inventory?.owned ?? []);
  return KIND_ORDER.map((kind) => ({
    kind,
    items: items
      .filter((item) => item.kind === kind && owned.has(item.id))
      .map((item) => ({
        item,
        equipped: (inventory?.equipped[kind] ?? []).includes(item.id),
      })),
  })).filter((group) => group.items.length > 0);
}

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
