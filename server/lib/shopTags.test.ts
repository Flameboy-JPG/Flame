import { expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { eq } from "drizzle-orm";
import { db } from "../data/db";
import {
  customBadges,
  roleCustomBadges,
  roles,
  userCustomBadges,
  userEquipped,
  userRoles,
  users,
} from "../data/schema";
import { capCustomTags, type BadgeEntry } from "./permissions";
import {
  MAX_TAG_TEXT_LENGTH,
  nameTagCap,
  nameTagCapFor,
  trimNameTags,
  validateTagDraft,
} from "./shopTags";

const good = { name: "Cool", sub: "Effortlessly", text: "cool", color: "#7DD3FC", priceCoins: 600 };

test("accepts a full draft and normalises text and color", () => {
  expect(validateTagDraft(good)).toEqual({
    name: "Cool",
    sub: "Effortlessly",
    text: "COOL",
    color: "#7dd3fc",
    priceCoins: 600,
  });
});

test("an empty description becomes null", () => {
  const out = validateTagDraft({ ...good, sub: "   " });
  expect("error" in out).toBe(false);
  if (!("error" in out)) expect(out.sub).toBeNull();
});

test("rejects missing or oversized fields", () => {
  expect(validateTagDraft({ ...good, name: "" })).toEqual({ error: "Name is required" });
  expect(validateTagDraft({ ...good, text: "" })).toEqual({ error: "Tag text is required" });
  expect("error" in validateTagDraft({ ...good, text: "x".repeat(MAX_TAG_TEXT_LENGTH + 1) })).toBe(true);
  expect("error" in validateTagDraft({ ...good, text: "<b>hi</b>" })).toBe(true);
});

test("rejects a bad color or price", () => {
  expect("error" in validateTagDraft({ ...good, color: "red" })).toBe(true);
  expect("error" in validateTagDraft({ ...good, color: "#fff" })).toBe(true);
  expect("error" in validateTagDraft({ ...good, priceCoins: -1 })).toBe(true);
  expect("error" in validateTagDraft({ ...good, priceCoins: 1.5 })).toBe(true);
  expect("error" in validateTagDraft({ ...good, priceCoins: "abc" })).toBe(true);
  expect("error" in validateTagDraft({ ...good, priceCoins: 0 })).toBe(false);
});

test("custom tags past two are dropped, oldest kept, role chips untouched", () => {
  const tag = (id: number): BadgeEntry => ({ custom: true, id, title: `T${id}`, icon: null, color: null });
  expect(capCustomTags(["ADMIN", tag(9), tag(3), "PLUS", tag(5), tag(3)])).toEqual([
    "ADMIN",
    tag(3),
    "PLUS",
    tag(5),
  ]);
  expect(nameTagCap(0)).toBe(2);
  expect(nameTagCap(1)).toBe(1);
  expect(nameTagCap(2)).toBe(0);
  expect(nameTagCap(5)).toBe(0);
});

test("a custom tag leaves room for one shop tag, and the first one worn stays", async () => {
  const id = `shoptags-test-${randomBytes(6).toString("hex")}`;
  const now = new Date().toISOString();
  await db.insert(users).values({
    id, username: id, passwordHash: "x", display: id, pfp: "", badges: "[]", createdAt: now, updatedAt: now,
  });
  const worn = () =>
    db
      .select({ slot: userEquipped.slot, itemId: userEquipped.itemId })
      .from(userEquipped)
      .where(eq(userEquipped.userId, id))
      .orderBy(userEquipped.equippedAt);
  let badgeId = 0;
  let roleId = 0;
  let roleBadgeId = 0;
  try {
    await db.insert(userEquipped).values([
      { userId: id, slot: "name_tag", itemId: "first", equippedAt: "2026-01-01T00:00:00.000Z" },
      { userId: id, slot: "name_tag", itemId: "second", equippedAt: "2026-01-02T00:00:00.000Z" },
      { userId: id, slot: "avatar_decoration", itemId: "deco", equippedAt: "2026-01-03T00:00:00.000Z" },
    ]);
    expect(await nameTagCapFor(id)).toBe(2);
    await trimNameTags(id);
    expect(await worn()).toHaveLength(3);

    const [badge] = await db
      .insert(customBadges)
      .values({ title: "T", color: "#ffffff", createdBy: id, createdAt: now })
      .returning();
    badgeId = badge.id;
    await db.insert(userCustomBadges).values({ userId: id, badgeId });
    expect(await nameTagCapFor(id)).toBe(1);
    await trimNameTags(id);
    expect(await worn()).toEqual([
      { slot: "name_tag", itemId: "first" },
      { slot: "avatar_decoration", itemId: "deco" },
    ]);

    // A tag carried by the account's role is a second custom tag: no room left.
    const [role] = await db
      .insert(roles)
      .values({ name: id, position: 1, createdAt: now })
      .returning();
    roleId = role.id;
    const [roleBadge] = await db
      .insert(customBadges)
      .values({ title: "R", color: "#ffffff", createdBy: id, createdAt: now })
      .returning();
    roleBadgeId = roleBadge.id;
    await db.insert(userRoles).values({ userId: id, roleId });
    await db.insert(roleCustomBadges).values({ roleId, badgeId: roleBadgeId });
    expect(await nameTagCapFor(id)).toBe(0);
    await trimNameTags(id);
    expect(await worn()).toEqual([{ slot: "avatar_decoration", itemId: "deco" }]);

    // Removing a tag deletes its badge row only; the grant row left behind
    // gives the place back.
    await db.delete(customBadges).where(eq(customBadges.id, badgeId));
    expect(await nameTagCapFor(id)).toBe(1);
  } finally {
    // Foreign keys are off, so nothing cascades.
    await db.delete(userRoles).where(eq(userRoles.userId, id));
    if (roleId) await db.delete(roleCustomBadges).where(eq(roleCustomBadges.roleId, roleId));
    if (roleId) await db.delete(roles).where(eq(roles.id, roleId));
    await db.delete(userCustomBadges).where(eq(userCustomBadges.userId, id));
    await db.delete(userEquipped).where(eq(userEquipped.userId, id));
    if (roleBadgeId) await db.delete(customBadges).where(eq(customBadges.id, roleBadgeId));
    if (badgeId) await db.delete(customBadges).where(eq(customBadges.id, badgeId));
    await db.delete(users).where(eq(users.id, id));
  }
});
