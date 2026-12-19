import { expect, test } from "bun:test";
import { equipRequest, formatTimeLeft, splitByCollection, wearable, type ShopItem } from "./shop";

const item = (id: string, kind: ShopItem["kind"]): ShopItem => ({
  id,
  kind,
  name: id,
  sub: null,
  priceCoins: 100,
  payload: {},
});

test("equipping sends the item, whatever its kind", () => {
  expect(equipRequest({ id: "halo", kind: "avatar_decoration" }, false)).toEqual({ itemId: "halo" });
  expect(equipRequest({ id: "vip", kind: "name_tag" }, false)).toEqual({ itemId: "vip" });
});

test("a name tag comes off alone; any other slot is cleared", () => {
  // Two tags can be on at once, so clearing the slot would take both.
  expect(equipRequest({ id: "vip", kind: "name_tag" }, true)).toEqual({
    itemId: "vip",
    unequip: true,
  });
  expect(equipRequest({ id: "halo", kind: "avatar_decoration" }, true)).toEqual({
    itemId: null,
    slot: "avatar_decoration",
  });
  expect(equipRequest({ id: "rain", kind: "profile_effect" }, true)).toEqual({
    itemId: null,
    slot: "profile_effect",
  });
});

test("wearable lists only what is owned, in shop order, marked when it is on", () => {
  const catalogue = [
    item("vip", "name_tag"),
    item("og", "name_tag"),
    item("rain", "profile_effect"),
    item("halo", "avatar_decoration"),
    item("wings", "avatar_decoration"),
    item("pass", "plus_pass"),
  ];
  const groups = wearable(catalogue, {
    owned: ["vip", "og", "halo", "pass"],
    equipped: { name_tag: ["og"], avatar_decoration: ["halo"] },
  });
  expect(groups.map((g) => g.kind)).toEqual(["avatar_decoration", "name_tag"]);
  expect(groups[0].items.map((i) => [i.item.id, i.equipped])).toEqual([["halo", true]]);
  expect(groups[1].items.map((i) => [i.item.id, i.equipped])).toEqual([
    ["vip", false],
    ["og", true],
  ]);
});

test("nothing is wearable before the inventory has loaded, or with none", () => {
  expect(wearable([item("halo", "avatar_decoration")], null)).toEqual([]);
  expect(wearable([item("halo", "avatar_decoration")], { owned: [], equipped: {} })).toEqual([]);
});


const listed = (id: string, extra: Partial<ShopItem> = {}): ShopItem => ({
  id, kind: "avatar_decoration", name: id, sub: null, priceCoins: 1, payload: {}, ...extra,
});
const hallo = { id: "h", name: "Halloween", endsAt: "2026-11-01T00:00:00.000Z", sortOrder: 2 };
const fall = { id: "f", name: "Fall", endsAt: "2026-12-01T00:00:00.000Z", sortOrder: 1 };

test("live collection items leave the kind lists", () => {
  const { collections, rest } = splitByCollection([
    listed("a"),
    listed("b", { collection: hallo }),
    listed("c", { collection: fall }),
    listed("d", { collection: hallo }),
    listed("e", { onSale: false }),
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
