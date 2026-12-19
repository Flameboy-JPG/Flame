import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "../data/db";
import {
  customBadges,
  roleCustomBadges,
  roles,
  userCustomBadges,
  userEquipped,
  userRoles,
} from "../data/schema";
import { HEX_COLOR_RE, MAX_NAME_TAGS } from "./permissions";

export const MAX_EQUIPPED_NAME_TAGS = MAX_NAME_TAGS;
export const MAX_TAG_NAME_LENGTH = 32;
export const MAX_TAG_SUB_LENGTH = 80;
export const MAX_TAG_TEXT_LENGTH = 12;
export const MAX_TAG_PRICE = 1_000_000;

export type TagDraft = {
  name: string;
  sub: string | null;
  text: string;
  color: string;
  priceCoins: number;
};

// Shared by create and edit, so an edit cannot sneak in a value create would
// have refused. The tag text is upper-cased because every seeded tag is, and
// a mixed-case one next to them would look like a different kind of badge.
export function validateTagDraft(input: unknown): TagDraft | { error: string } {
  const body = (input ?? {}) as Record<string, unknown>;
  const name = String(body.name ?? "").trim();
  if (!name) return { error: "Name is required" };
  if (name.length > MAX_TAG_NAME_LENGTH)
    return { error: `Name must be ${MAX_TAG_NAME_LENGTH} characters or fewer` };

  const subRaw = String(body.sub ?? "").trim();
  if (subRaw.length > MAX_TAG_SUB_LENGTH)
    return { error: `Description must be ${MAX_TAG_SUB_LENGTH} characters or fewer` };

  const text = String(body.text ?? "").trim().toUpperCase();
  if (!text) return { error: "Tag text is required" };
  if (text.length > MAX_TAG_TEXT_LENGTH)
    return { error: `Tag text must be ${MAX_TAG_TEXT_LENGTH} characters or fewer` };
  if (!/^[A-Z0-9 +!?.'&-]+$/.test(text))
    return { error: "Tag text can only use letters, numbers, spaces and + ! ? . ' & -" };

  const color = String(body.color ?? "").trim().toLowerCase();
  if (!HEX_COLOR_RE.test(color)) return { error: "Color must be a hex value like #ff8fab" };

  const priceCoins = Number(body.priceCoins);
  if (!Number.isInteger(priceCoins) || priceCoins < 0 || priceCoins > MAX_TAG_PRICE)
    return { error: `Price must be a whole number between 0 and ${MAX_TAG_PRICE}` };

  return { name, sub: subRaw || null, text, color, priceCoins };
}

// Slots hold one item, so `<slot>` stays a single entry; name tags hold two,
// so they are also collected under `name_tags` in the order they were put
// on. `name_tag` keeps the first for anything still reading the old shape.
export function addEquippedRow(
  out: Record<string, unknown>,
  slot: string,
  itemId: string,
  rawPayload: string,
) {
  const entry = { itemId, payload: JSON.parse(rawPayload || "{}") };
  if (slot === "name_tag") {
    const list = (out.name_tags as (typeof entry)[] | undefined) ?? [];
    list.push(entry);
    out.name_tags = list;
    out.name_tag ??= entry;
    return;
  }
  out[slot] = entry;
}

// A custom tag already sits beside the name, so each one takes one of the
// places a shop tag could have had.
export function nameTagCap(customTags: number): number {
  return Math.max(0, MAX_EQUIPPED_NAME_TAGS - customTags);
}

/**
 * How many custom tags draw beside this name: the ones given to the account
 * plus the ones its top role carries, as the badge merge in permissions.ts
 * picks them. Read from the tables, not the badge cache: that cache is per
 * process, and an equip can land on a worker that has not heard of a grant.
 * Joined to custom_badges because foreign keys are off: removing a tag deletes
 * its badge row and leaves the grant row behind, which must not hold a place.
 */
export async function customTagCount(userId: string): Promise<number> {
  const direct = await db
    .select({ id: customBadges.id })
    .from(userCustomBadges)
    .innerJoin(customBadges, eq(customBadges.id, userCustomBadges.badgeId))
    .where(eq(userCustomBadges.userId, userId));
  const [top] = await db
    .select({ roleId: userRoles.roleId })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(eq(userRoles.userId, userId))
    .orderBy(desc(roles.position))
    .limit(1);
  const viaRole = top
    ? await db
        .select({ id: customBadges.id })
        .from(roleCustomBadges)
        .innerJoin(customBadges, eq(customBadges.id, roleCustomBadges.badgeId))
        .where(eq(roleCustomBadges.roleId, top.roleId))
    : [];
  return new Set([...direct, ...viaRole].map((r) => r.id)).size;
}

export async function nameTagCapFor(userId: string): Promise<number> {
  return nameTagCap(await customTagCount(userId));
}

/**
 * Takes off the shop tags past the cap, keeping the ones put on first. Run
 * when an admin adds a custom tag, the usual moment the cap drops under what
 * is already worn (a role change can too; the boot sweep in migrate.ts picks
 * those up). The tags stay owned.
 */
export async function trimNameTags(userId: string): Promise<void> {
  const mine = and(eq(userEquipped.userId, userId), eq(userEquipped.slot, "name_tag"));
  const worn = await db
    .select({ itemId: userEquipped.itemId })
    .from(userEquipped)
    .where(mine)
    .orderBy(userEquipped.equippedAt, userEquipped.itemId);
  const extra = worn.slice(await nameTagCapFor(userId)).map((w) => w.itemId);
  if (extra.length > 0)
    await db.delete(userEquipped).where(and(mine, inArray(userEquipped.itemId, extra)));
}
