import { describe, expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { eq } from "drizzle-orm";
import { db } from "../data/db";
import { userActivityLog, users } from "../data/schema";
import { clearPresence, touchPresence } from "./realtime";
import {
  ACTIVITY_SCAN_USER,
  clearStatus,
  expiredThrough,
  flushUserActivity,
  getSeen,
  liveSince,
  logAction,
  logStatus,
  pruneUserActivity,
  queryActivity,
  requestAction,
} from "./userActivity";

describe("requestAction", () => {
  test("logs successful writes by route pattern with their params", () => {
    expect(
      requestAction("POST", "/api/chat/channels/:name/messages", { name: "general" }, 200),
    ).toEqual({ action: "POST /api/chat/channels/:name/messages", detail: '{"name":"general"}' });
    expect(requestAction("POST", "/api/shop/buy", {}, 200)).toEqual({
      action: "POST /api/shop/buy",
      detail: null,
    });
  });

  test("skips reads, failures, unmatched routes and timer noise", () => {
    expect(requestAction("GET", "/api/members", {}, 200)).toBeNull();
    expect(requestAction("POST", "/api/shop/buy", {}, 403)).toBeNull();
    expect(requestAction("POST", undefined, {}, 200)).toBeNull();
    expect(requestAction("POST", "/api/presence/heartbeat", {}, 200)).toBeNull();
    expect(requestAction("POST", "/api/party/:id/position", { id: "p" }, 200)).toBeNull();
  });

  test("drops fingerprints and ips and caps long params", () => {
    expect(requestAction("DELETE", "/api/mod/hw-ban/:fingerprint", { fingerprint: "abc" }, 200))
      .toEqual({ action: "DELETE /api/mod/hw-ban/:fingerprint", detail: null });
    const row = requestAction("PATCH", "/api/x/:id", { id: "a".repeat(500) }, 200);
    expect(JSON.parse(row!.detail!).id).toHaveLength(100);
  });
});

async function withUser(run: (id: string) => Promise<void>) {
  const id = `activity-test-${randomBytes(6).toString("hex")}`;
  const now = new Date().toISOString();
  await db.insert(users).values({
    id,
    username: `at_${randomBytes(6).toString("hex")}`,
    passwordHash: "unused",
    display: "Activity Test User",
    pfp: "",
    badges: "[]",
    createdAt: now,
    updatedAt: now,
  });
  try {
    await run(id);
  } finally {
    // Anything still buffered would land after the rows below are deleted.
    await flushUserActivity();
    clearPresence(id);
    clearStatus(id);
    await db.delete(userActivityLog).where(eq(userActivityLog.userId, id));
    await db.delete(users).where(eq(users.id, id));
  }
}

describe("status log", () => {
  test("repeats of the same status make one row, and the newest shows as last", async () => {
    const id = `activity-test-${randomBytes(6).toString("hex")}`;
    const now = new Date().toISOString();
    await db.insert(users).values({
      id,
      username: `at_${randomBytes(6).toString("hex")}`,
      passwordHash: "unused",
      display: "Activity Test User",
      pfp: "",
      badges: "[]",
      createdAt: now,
      updatedAt: now,
    });
    try {
      logStatus(id, { kind: "page", title: "In chat" });
      logStatus(id, { kind: "page", title: "In chat" });
      logStatus(id, { kind: "music", title: "Song", subtitle: "Artist" });
      await flushUserActivity();
      const { entries, next } = await queryActivity({ userId: id });
      expect(next).toBeNull();
      expect(entries.map((e) => JSON.parse(e.detail!).title)).toEqual(["Song", "In chat"]);
      const seen = await getSeen(id);
      expect(seen.online).toBe(false);
      expect(seen.lastSeenAt).toBeNull();
      expect(seen.last?.id).toBe(entries[0].id);
    } finally {
      await db.delete(userActivityLog).where(eq(userActivityLog.userId, id));
      await db.delete(users).where(eq(users.id, id));
    }
  });
});

describe("queryActivity", () => {
  test("filters by category and by text, case-insensitively", async () => {
    await withUser(async (id) => {
      logStatus(id, { kind: "page", title: "en.wikipedia.org" });
      logAction(id, "POST /api/chat/channels/:name/messages", JSON.stringify({ name: "General" }));
      logAction(id, "POST /api/shop/buy");
      await flushUserActivity();
      const chat = await queryActivity({ userId: id, cat: "chat" });
      expect(chat.entries.map((e) => e.action)).toEqual(["POST /api/chat/channels/:name/messages"]);
      expect(chat.entries[0].cat).toBe("chat");
      const sites = await queryActivity({ userId: id, q: "WIKIPEDIA" });
      expect(sites.entries.map((e) => e.cat)).toEqual(["sites"]);
      const general = await queryActivity({ userId: id, q: "general" });
      expect(general.entries).toHaveLength(1);
    });
  });

  test("a live poll moves the cursor forward even when nothing new matched", async () => {
    await withUser(async (id) => {
      logAction(id, "POST /api/shop/buy");
      await flushUserActivity();
      const first = await queryActivity({ userId: id });
      logAction(id, "POST /api/friends/request");
      await flushUserActivity();
      const poll = await queryActivity({ userId: id, after: first.latest, cat: "chat" });
      expect(poll.entries).toHaveLength(0);
      expect(poll.latest).toBeGreaterThan(first.latest);
    });
  });

  test("a filtered read stops at its scan bound and says how far it got", async () => {
    await withUser(async (id) => {
      const at = new Date().toISOString();
      const rows = Array.from({ length: ACTIVITY_SCAN_USER + 1 }, () => ({
        userId: id,
        action: "POST /api/shop/buy",
        detail: null,
        at,
      }));
      for (let i = 0; i < rows.length; i += 500) await db.insert(userActivityLog).values(rows.slice(i, i + 500));
      const result = await queryActivity({ userId: id, cat: "chat" });
      expect(result.entries).toHaveLength(0);
      expect(result.next).not.toBeNull();
      expect(result.scannedTo).toBe(at);
    });
  });
});

describe("presence", () => {
  test("clearing a status lets the same one log again", async () => {
    await withUser(async (id) => {
      logStatus(id, { kind: "page", title: "In chat" });
      clearStatus(id);
      logStatus(id, { kind: "page", title: "In chat" });
      await flushUserActivity();
      const { entries } = await queryActivity({ userId: id });
      expect(entries).toHaveLength(2);
    });
  });

  test("leaving writes one offline marker and stamps last seen", async () => {
    await withUser(async (id) => {
      // Far enough ahead that the once-a-minute presence tick always runs.
      const t0 = Date.now() + 365 * 24 * 60 * 60_000;
      touchPresence(id);
      await flushUserActivity(t0);
      const since = liveSince(id);
      expect(since).toBe(new Date(t0).toISOString());
      clearPresence(id);
      await flushUserActivity(t0 + 61_000);
      expect(liveSince(id)).toBeNull();
      // The marker was queued by that tick; the next flush writes it.
      await flushUserActivity(t0 + 62_000);
      const { entries } = await queryActivity({ userId: id });
      expect(entries.map((e) => [e.action, JSON.parse(e.detail!).since])).toEqual([
        ["presence.offline", since],
      ]);
      const [row] = await db.select({ lastSeenAt: users.lastSeenAt }).from(users).where(eq(users.id, id));
      expect(row.lastSeenAt).toBe(new Date(t0 + 61_000).toISOString());
    });
  });
});

describe("reads without a flush", () => {
  test("last seen shows the action still waiting in memory", async () => {
    await withUser(async (id) => {
      logAction(id, "POST /api/shop/buy");
      const seen = await getSeen(id);
      expect(seen.last?.action).toBe("POST /api/shop/buy");
      expect(seen.last?.id).toBe(0);
    });
  });
});

describe("pruning", () => {
  test("only the expired prefix of an oldest-first page goes", () => {
    const rows = [
      { id: 1, at: "2026-08-01T00:00:00.000Z" },
      { id: 2, at: "2026-08-02T00:00:00.000Z" },
      { id: 3, at: "2026-09-10T00:00:00.000Z" },
    ];
    expect(expiredThrough(rows, "2026-09-01T00:00:00.000Z")).toBe(2);
    expect(expiredThrough(rows, "2026-07-01T00:00:00.000Z")).toBeNull();
    expect(expiredThrough([], "2026-09-01T00:00:00.000Z")).toBeNull();
  });

  test("nothing newer than the retention window is deleted", async () => {
    // A clock long in the past puts every row inside the window.
    expect(await pruneUserActivity(Date.parse("2000-01-01T00:00:00.000Z"))).toBe(0);
  });
});
