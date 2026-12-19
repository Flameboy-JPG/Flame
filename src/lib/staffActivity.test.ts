import { beforeAll, describe as group, expect, test } from "bun:test";
import type { ActivityGroup } from "./staffActivity";

// staffActivity.ts reaches api-origin.ts through appUrl, whose build-time
// defines vite would have replaced; under bun:test they have to exist first.
let lib: typeof import("./staffActivity");
beforeAll(async () => {
  Object.assign(globalThis, { __API_POOL__: [], __API_URL__: "", __PORTABLE__: false });
  lib = await import("./staffActivity");
});
const describe = (...a: Parameters<typeof lib.describe>) => lib.describe(...a);
const groupLabel = (g: ActivityGroup) => lib.groupLabel(g);
const dayLabel = (...a: Parameters<typeof lib.dayLabel>) => lib.dayLabel(...a);
const withDayHeaders = (...a: Parameters<typeof lib.withDayHeaders>) => lib.withDayHeaders(...a);
const hourGrid = (...a: Parameters<typeof lib.hourGrid>) => lib.hourGrid(...a);

const local = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const NOW = local(2026, 10, 2, 15, 0);
const iso = (ms: number) => new Date(ms).toISOString();

group("labels", () => {
  test("routes read as words with their params filled in", () => {
    expect(describe({ action: "POST /api/chat/channels/:name/messages", detail: '{"name":"general"}', at: iso(NOW) }))
      .toBe("Sent a message in #general");
    expect(describe({ action: "POST /api/unknown/:id", detail: '{"id":"7"}', at: iso(NOW) })).toBe("POST /api/unknown/7");
    expect(
      describe({ action: "presence.offline", detail: JSON.stringify({ since: iso(NOW - 90 * 60_000) }), at: iso(NOW) }),
    ).toBe("Went offline after 1.5h on");
  });

  test("folded groups say how many and where", () => {
    const base: ActivityGroup = {
      cat: "chat", place: "#general", firstId: 1, lastId: 9, start: iso(NOW), end: iso(NOW), n: 40,
      actions: { "POST /api/chat/channels/:name/messages": 38, "POST /api/chat/messages/:id/react": 2 },
      titles: [], flagged: false,
    };
    expect(groupLabel(base)).toBe("38 messages · 2 reactions in #general");
    expect(groupLabel({ ...base, cat: "sites", place: "", n: 3, actions: { status: 3 }, titles: ["a.com", "b.com", "c.com"] }))
      .toBe("Visited 3 sites: a.com, b.com +1");
    expect(groupLabel({ ...base, cat: "shop", place: 'POST /api/shop/buy {}', n: 2, actions: { "POST /api/shop/buy": 2 } }))
      .toBe("Bought something in the shop ×2");
  });

  test("days read as Today, Yesterday, then a date", () => {
    expect(dayLabel(iso(local(2026, 10, 2, 1)), NOW)).toBe("Today");
    expect(dayLabel(iso(local(2026, 10, 1, 23)), NOW)).toBe("Yesterday");
    expect(dayLabel(iso(local(2026, 9, 28, 12)), NOW)).not.toMatch(/Today|Yesterday/);
  });
});

group("withDayHeaders", () => {
  test("puts a header on each new day and a break in long gaps only", () => {
    const entries = [
      { id: 4, at: iso(local(2026, 10, 2, 14, 0)) },
      { id: 3, at: iso(local(2026, 10, 2, 13, 45)) },
      { id: 2, at: iso(local(2026, 10, 2, 12, 0)) },
      { id: 1, at: iso(local(2026, 10, 1, 22, 0)) },
    ];
    const items = withDayHeaders(entries, 30 * 60_000, NOW);
    expect(items.map((i) => (i.type === "entry" ? i.entry.id : i.type === "gap" ? `gap ${i.minutes}` : i.label)))
      .toEqual(["Today", 4, 3, "gap 105", 2, "Yesterday", 1]);
  });
});

group("hourGrid", () => {
  test("splits a visit across the hours and days it covers", () => {
    const rows = hourGrid([[iso(local(2026, 10, 1, 23, 30)), iso(local(2026, 10, 2, 1, 15))]], NOW);
    expect(rows[0].cells[0]).toBe(60);
    expect(rows[0].cells[1]).toBe(15);
    expect(rows[1].cells[23]).toBe(30);
    expect(rows[0].total + rows[1].total).toBe(105);
  });

  test("an open visit counts up to now and nothing before the window", () => {
    const rows = hourGrid([[iso(local(2026, 9, 1)), iso(local(2026, 10, 2, 23))]], NOW);
    expect(rows[0].total).toBe(15 * 60);
    expect(rows[6].total).toBe(24 * 60);
  });
});
