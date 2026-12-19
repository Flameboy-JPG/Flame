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
