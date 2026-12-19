import { describe, expect, test } from "bun:test";
import { cachedBriefs, inIdChunks, mergeBadges, type BadgeMaps, type BriefUser } from "./userBrief";
import { LruCache, invalidateUser } from "./userCache";
import { PERMISSIONS } from "./permissions";

const maps = (over: Partial<BadgeMaps> = {}): BadgeMaps => ({
  topRoleBadges: new Map(),
  customBadgeMap: new Map(),
  roleBits: new Map(),
  trusted: new Set(),
  ...over,
});

describe("mergeBadges", () => {
  test("own tags, then the top role's, without duplicates", () => {
    const out = mergeBadges(
      { id: "u", badges: '["OWNER","vip"]', plusUntil: null, stripeStatus: null, stripePeriodEnd: null },
      maps({ topRoleBadges: new Map([["u", '["VIP","MOD"]']]) }),
    );
    expect(out).toEqual(["OWNER", "VIP", "MOD"]);
  });

  test("a trusted member's mark comes first, against the name", () => {
    const row = { id: "u", badges: '["VIP"]', plusUntil: null, stripeStatus: null, stripePeriodEnd: null };
    expect(mergeBadges(row, maps({ trusted: new Set(["u"]) }))).toEqual(["TRUSTED", "VIP"]);
    expect(mergeBadges(row, maps({ trusted: new Set(["someone-else"]) }))).toEqual(["VIP"]);
    expect(mergeBadges({ ...row, badges: '["trusted"]' }, maps({ trusted: new Set(["u"]) }))).toEqual(["TRUSTED"]);
  });

  test("a live day pass becomes a synthetic PLUS, once", () => {
    const future = new Date(Date.now() + 60_000).toISOString();
    expect(
      mergeBadges({ id: "u", badges: '["PLUS"]', plusUntil: future, stripeStatus: null, stripePeriodEnd: null }, maps()),
    ).toEqual(["PLUS"]);
    expect(
      mergeBadges({ id: "u", badges: "[]", plusUntil: future, stripeStatus: null, stripePeriodEnd: null }, maps()),
    ).toEqual(["PLUS"]);
    const past = new Date(Date.now() - 60_000).toISOString();
    expect(
      mergeBadges({ id: "u", badges: "[]", plusUntil: past, stripeStatus: null, stripePeriodEnd: null }, maps()),
    ).toEqual([]);
  });

  test("custom tags follow, and a manager gets the derived tag unless they wear their own", () => {
    const custom = { custom: true as const, id: 7, title: "Manager", icon: "crown", color: "#fff" };
    const withOwn = mergeBadges(
      { id: "u", badges: "[]", plusUntil: null, stripeStatus: null, stripePeriodEnd: null },
      maps({ customBadgeMap: new Map([["u", [custom]]]), roleBits: new Map([["u", PERMISSIONS.MANAGE_ROLES]]) }),
    );
    expect(withOwn).toEqual([custom]);
    const without = mergeBadges(
      { id: "u", badges: "[]", plusUntil: null, stripeStatus: null, stripePeriodEnd: null },
      maps({ roleBits: new Map([["u", PERMISSIONS.MANAGE_ROLES]]) }),
    );
    expect(without).toEqual(["MANAGER"]);
  });
});

test("inIdChunks keeps every IN list under Bun's 65,536 parameter wrap", async () => {
  const ids = Array.from({ length: 66_721 }, (_, i) => `u${i}`);
  const sizes: number[] = [];
  const rows = await inIdChunks(ids, async (chunk) => {
    sizes.push(chunk.length);
    return chunk;
  });
  expect(Math.max(...sizes)).toBeLessThan(65_536);
  expect(rows).toEqual(ids);
});

test("cachedBriefs loads each user once and again only after that user is invalidated", async () => {
  const cache = new LruCache<BriefUser>("brief-test", 10, 10_000, () => 0);
  const asked: string[][] = [];
  const load = async (ids: string[]) => {
    asked.push(ids);
    return ids.map((id) => ({ id, username: id, display: id, pfp: "", badges: [] }));
  };
  expect((await cachedBriefs(["a", "b"], load, cache)).map((u) => u.id).sort()).toEqual(["a", "b"]);
  expect((await cachedBriefs(["a", "b", "c"], load, cache)).map((u) => u.id).sort()).toEqual(["a", "b", "c"]);
  await cachedBriefs(["a", "b", "c"], load, cache);
  expect(asked).toEqual([["a", "b"], ["c"]]);
  invalidateUser("b");
  await cachedBriefs(["a", "b"], load, cache);
  expect(asked).toEqual([["a", "b"], ["c"], ["b"]]);
});
