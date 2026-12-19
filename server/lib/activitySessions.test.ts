import { describe, expect, test } from "bun:test";
import {
  categoryOf,
  describeVisit,
  foldGroups,
  sessionize,
  summarize,
  type ActivityRow,
} from "./activitySessions";

const T0 = Date.parse("2026-10-01T12:00:00.000Z");
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();
let nextId = 1;
const row = (minutes: number, action: string, detail?: Record<string, string>): ActivityRow => ({
  id: nextId++,
  action,
  detail: detail ? JSON.stringify(detail) : null,
  at: at(minutes),
});
const status = (minutes: number, kind: string, title: string, subtitle?: string) =>
  row(minutes, "status", subtitle ? { kind, title, subtitle } : { kind, title });
const message = (minutes: number, name: string) =>
  row(minutes, "POST /api/chat/channels/:name/messages", { name });

describe("categoryOf", () => {
  test("sorts each kind of row into its bucket", () => {
    const cat = (action: string, detail?: Record<string, string>) =>
      categoryOf(action, detail ? JSON.stringify(detail) : null).cat;
    expect(cat("status", { kind: "page", title: "en.wikipedia.org" })).toBe("sites");
    expect(cat("status", { kind: "page", title: "In chat" })).toBe("app");
    expect(cat("status", { kind: "music", title: "Song" })).toBe("media");
    expect(cat("status", { kind: "game", title: "Pokemon" })).toBe("games");
    expect(cat("POST /api/chat/messages/:id/react")).toBe("chat");
    expect(cat("POST /api/users/:username/view")).toBe("social");
    expect(cat("PATCH /api/users/settings")).toBe("account");
    expect(cat("auth.login")).toBe("account");
    expect(cat("POST /api/mod/ban")).toBe("safety");
    expect(cat("presence.offline")).toBe("presence");
    expect(cat("POST /api/whatever")).toBe("other");
  });

  test("flags the rows worth a second look", () => {
    expect(categoryOf("DELETE /api/chat/messages/:id", null).flagged).toBe(true);
    expect(categoryOf("POST /api/wallet/gift", null).flagged).toBe(true);
    expect(categoryOf("POST /api/mod/report", null).flagged).toBe(true);
    expect(categoryOf("POST /api/shop/buy", null).flagged).toBe(false);
  });
});

describe("sessionize", () => {
  test("an offline marker keeps a visit whole even with nothing done in it", () => {
    const rows = [row(90, "presence.offline", { since: at(0) })];
    const [visit] = sessionize(rows, null, T0 + 100 * 60_000);
    expect(visit.estimated).toBe(false);
    expect(visit.start).toBe(at(-5));
    expect(visit.end).toBe(at(90));
    expect(visit.rows).toHaveLength(0);
  });

  test("rows no marker covers split on half-hour gaps and are marked estimated", () => {
    const rows = [message(0, "general"), message(20, "general"), message(60, "general")];
    const visits = sessionize(rows, null, T0 + 120 * 60_000);
    expect(visits.map((v) => [v.start, v.end, v.estimated])).toEqual([
      [at(0), at(20), true],
      [at(60), at(60), true],
    ]);
  });

  test("the open visit runs to now and takes in what was done just before it was noticed", () => {
    const rows = [message(-1, "general")];
    const [visit] = sessionize(rows, at(0), T0 + 30 * 60_000);
    expect(visit.live).toBe(true);
    expect(visit.rows).toHaveLength(1);
    expect(visit.end).toBe(at(30));
  });
});

describe("foldGroups", () => {
  test("a chat run folds across reactions into one group for the channel", () => {
    const groups = foldGroups([
      message(0, "general"),
      row(1, "POST /api/chat/messages/:id/react", { id: "m1" }),
      message(2, "general"),
      message(3, "lounge"),
    ]);
    expect(groups.map((g) => [g.place, g.n])).toEqual([
      ["#general", 3],
      ["#lounge", 1],
    ]);
  });

  test("songs fold together but switching games starts a new group", () => {
    const groups = foldGroups([
      status(0, "music", "A", "X"),
      status(3, "music", "B", "Y"),
      status(6, "game", "Mario"),
      status(9, "game", "Zelda"),
    ]);
    expect(groups.map((g) => [g.cat, g.titles])).toEqual([
      ["media", ["A — X", "B — Y"]],
      ["games", ["Mario"]],
      ["games", ["Zelda"]],
    ]);
  });

  test("a gap over ten minutes always starts a new group", () => {
    expect(foldGroups([message(0, "general"), message(11, "general")])).toHaveLength(2);
  });
});

describe("visit tops and the summary", () => {
  test("the busiest channel leads, then the statuses held longest", () => {
    const rows = [
      status(0, "page", "en.wikipedia.org"),
      status(25, "game", "Minecraft"),
      message(30, "general"),
      message(31, "general"),
      status(95, "page", "In chat"),
      row(100, "presence.offline", { since: at(0) }),
    ];
    const [raw] = sessionize(rows, null, T0 + 200 * 60_000);
    expect(describeVisit(raw).top).toEqual(["#general ×2", "Minecraft 1h 10m", "en.wikipedia.org 25m"]);
    const summary = summarize(rows, [raw]);
    expect(summary.totals.messages).toBe(2);
    expect(summary.tops.games).toEqual([{ label: "Minecraft", n: 70 * 60_000 }]);
    expect(summary.tops.channels).toEqual([{ label: "#general", n: 2 }]);
  });
});
