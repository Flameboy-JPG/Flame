import { beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "crypto";
import { eq, inArray } from "drizzle-orm";
import { db } from "../data/db";
import { channels, messages, users, warnings } from "../data/schema";
import { runMigrations } from "../db/migrate";
import { PERMISSIONS, getEffectiveBadges } from "./permissions";
import {
  PROBATION_HOURS,
  TRUST_UNVERIFIED,
  TRUST_VERIFIED,
  computeTrust,
  dmTier,
  getTrust,
  invalidateTrust,
  isProbation,
  parseTrustOverride,
  trustHint,
  trustedIn,
} from "./trust";

const base = { emailVerified: false, channelMessageCount: 0, accountAgeDays: 0, infractionsInWindow: 0 };

describe("unverified email", () => {
  const ok = { ...base, channelMessageCount: TRUST_UNVERIFIED.messages, accountAgeDays: TRUST_UNVERIFIED.ageDays + 0.01 };
  test("trusted at 750 messages, past 14 days, clean", () => {
    expect(computeTrust(ok).tier).toBe("trusted");
  });
  test("one message short is locked", () => {
    expect(computeTrust({ ...ok, channelMessageCount: 749 }).tier).toBe("locked");
  });
  test("exactly 14 days is not past 14 days", () => {
    expect(computeTrust({ ...ok, accountAgeDays: 14 }).tier).toBe("locked");
  });
  test("any infraction in the window resets it", () => {
    expect(computeTrust({ ...ok, infractionsInWindow: 1 }).tier).toBe("locked");
  });
});

describe("verified email", () => {
  const ok = { ...base, emailVerified: true, channelMessageCount: TRUST_VERIFIED.messages, accountAgeDays: 7.01 };
  test("trusted at 500 messages, past 7 days, clean", () => {
    expect(computeTrust(ok).tier).toBe("trusted");
  });
  test("499 messages, 7 days exactly, or an infraction is limited, not locked", () => {
    expect(computeTrust({ ...ok, channelMessageCount: 499 }).tier).toBe("limited");
    expect(computeTrust({ ...ok, accountAgeDays: 7 }).tier).toBe("limited");
    expect(computeTrust({ ...ok, infractionsInWindow: 2 }).tier).toBe("limited");
  });
  test("reports its own window length", () => {
    expect(computeTrust(ok).progress.clean.days).toBe(14);
    expect(computeTrust({ ...ok, emailVerified: false }).progress.clean.days).toBe(30);
  });
});

describe("trustHint", () => {
  test("names what is missing", () => {
    const { progress } = computeTrust({ ...base, channelMessageCount: 700, accountAgeDays: 3, infractionsInWindow: 1 });
    const hint = trustHint(progress);
    expect(hint).toContain("50 more messages");
    expect(hint).toContain("older than 14 days");
    expect(hint).toContain("30 days without an infraction");
  });
  test("a day past the line is no longer missing", () => {
    const { progress } = computeTrust({ ...base, channelMessageCount: 0, accountAgeDays: 14.5 });
    expect(trustHint(progress)).not.toContain("older than");
  });
  test("nothing to say once trusted", () => {
    const { progress } = computeTrust({ ...base, channelMessageCount: 800, accountAgeDays: 30 });
    expect(trustHint(progress)).toBe("");
  });
});

test("parseTrustOverride accepts the two states and null, rejects the rest", () => {
  expect(parseTrustOverride("granted")).toBe("granted");
  expect(parseTrustOverride("revoked")).toBe("revoked");
  expect(parseTrustOverride(null)).toBeNull();
  expect(parseTrustOverride("yes")).toBeUndefined();
  expect(parseTrustOverride(undefined)).toBeUndefined();
});

// getTrust reads the local database, like the other lib tests that do.
describe("getTrust", () => {
  beforeAll(() => runMigrations());

  async function makeUser(opts: { ageDays: number; override?: string | null }) {
    const id = `trust-test-${randomUUID()}`;
    await db.insert(users).values({
      id,
      username: id,
      display: id,
      pfp: "",
      passwordHash: "x",
      badges: "[]",
      createdAt: new Date(Date.now() - opts.ageDays * 86_400_000).toISOString(),
      updatedAt: new Date().toISOString(),
      trustOverride: opts.override ?? null,
    } as typeof users.$inferInsert);
    return id;
  }
  const cleanup = (id: string) => db.delete(users).where(eq(users.id, id));

  test("a new member is not trusted and is told what is missing", async () => {
    const id = await makeUser({ ageDays: 1 });
    try {
      const t = await getTrust(id, 0);
      expect(t.trusted).toBe(false);
      expect(t.via).toBeNull();
      expect(t.progress.messages.have).toBe(0);
      expect(t.progress.ageDays.met).toBe(false);
    } finally {
      invalidateTrust(id);
      await cleanup(id);
    }
  });

  test("staff are trusted, a grant works, and a revoke beats an old account but not staff", async () => {
    const granted = await makeUser({ ageDays: 1, override: "granted" });
    const revoked = await makeUser({ ageDays: 400, override: "revoked" });
    try {
      expect((await getTrust(granted, 0)).via).toBe("granted");
      expect((await getTrust(revoked, 0)).trusted).toBe(false);
      expect((await getTrust(revoked, PERMISSIONS.BAN_MEMBERS)).via).toBe("staff");
      expect((await getTrust(granted, PERMISSIONS.MUTE_MEMBERS)).via).toBe("staff");
    } finally {
      await cleanup(granted);
      await cleanup(revoked);
    }
  });

  test("a recent infraction shows up as not clean", async () => {
    const id = await makeUser({ ageDays: 400 });
    try {
      await db.insert(warnings).values({
        id: randomUUID(),
        userId: id,
        kind: "warn",
        reason: "test",
        issuedBy: "tester",
        createdAt: new Date().toISOString(),
      });
      const t = await getTrust(id, 0);
      expect(t.progress.clean.ok).toBe(false);
      expect(t.trusted).toBe(false);
    } finally {
      await db.delete(warnings).where(eq(warnings.userId, id));
      await cleanup(id);
    }
  });

  // An unverified member's window is 30 days, but a warning only counts for
  // 15 of them, and an excused infraction never does.
  test("only an active, unexcused infraction holds trust back, in getTrust and trustedIn alike", async () => {
    const room = `trust-test-${randomUUID()}`;
    const daysOld = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
    const people = {
      expiredWarn: { kind: "warn", createdAt: daysOld(20), excusedAt: null },
      excused: { kind: "mute", createdAt: daysOld(1), excusedAt: daysOld(0) },
      activeWarn: { kind: "warn", createdAt: daysOld(5), excusedAt: null },
      activeMute: { kind: "mute", createdAt: daysOld(20), excusedAt: null },
    };
    const ids: Record<string, string> = {};
    for (const name of Object.keys(people)) ids[name] = await makeUser({ ageDays: 400 });
    const everyone = Object.values(ids);
    try {
      await db.insert(channels).values({ name: room, createdBy: everyone[0], createdAt: new Date().toISOString() });
      for (const [name, w] of Object.entries(people)) {
        await db.insert(warnings).values({ ...w, id: randomUUID(), userId: ids[name], reason: "test", issuedBy: "tester" });
        await db.insert(messages).values(
          Array.from({ length: TRUST_UNVERIFIED.messages }, () => ({
            fromUserId: ids[name],
            username: ids[name],
            avatarUrl: "",
            content: "x",
            badges: "[]",
            sentAt: new Date().toISOString(),
            room,
          })),
        );
      }
      const trusted: string[] = [];
      for (const id of everyone) if ((await getTrust(id, 0)).trusted) trusted.push(id);
      expect(trusted.sort()).toEqual([ids.expiredWarn, ids.excused].sort());
      expect((await getTrust(ids.activeMute, 0)).progress.clean.ok).toBe(false);
      expect((await trustedIn(everyone, new Map())).sort()).toEqual(trusted);
    } finally {
      await db.delete(messages).where(inArray(messages.fromUserId, everyone));
      await db.delete(warnings).where(inArray(warnings.userId, everyone));
      await db.delete(channels).where(eq(channels.name, room));
      for (const id of everyone) {
        invalidateTrust(id);
        await cleanup(id);
      }
    }
  });

  // The checkmark beside a name comes from trustedIn; what someone may post
  // comes from getTrust. They have to be the same people.
  test("trustedIn names the people getTrust calls trusted", async () => {
    const room = `trust-test-${randomUUID()}`;
    const staff = await makeUser({ ageDays: 1 });
    const granted = await makeUser({ ageDays: 1, override: "granted" });
    const revoked = await makeUser({ ageDays: 400, override: "revoked" });
    const fresh = await makeUser({ ageDays: 1 });
    const warned = await makeUser({ ageDays: 400 });
    const earner = await makeUser({ ageDays: 400 });
    const everyone = [staff, granted, revoked, fresh, warned, earner];
    const bits = new Map([[staff, PERMISSIONS.MUTE_MEMBERS]]);
    const post = (from: string, n: number, to: string | null = room) =>
      db.insert(messages).values(
        Array.from({ length: n }, () => ({
          fromUserId: from,
          username: from,
          avatarUrl: "",
          content: "x",
          badges: "[]",
          sentAt: new Date().toISOString(),
          room: to,
        })),
      );
    const agree = async () => {
      const marked = (await trustedIn(everyone, bits)).sort();
      const allowed: string[] = [];
      for (const id of everyone) if ((await getTrust(id, bits.get(id) ?? 0)).trusted) allowed.push(id);
      expect(marked).toEqual(allowed.sort());
      return marked;
    };
    try {
      await db.insert(channels).values({ name: room, createdBy: staff, createdAt: new Date().toISOString() });
      await db.insert(warnings).values({
        id: randomUUID(),
        userId: warned,
        kind: "mute",
        reason: "test",
        issuedBy: "tester",
        createdAt: new Date().toISOString(),
      });
      await post(warned, TRUST_UNVERIFIED.messages);
      await post(earner, TRUST_UNVERIFIED.messages - 1);
      // Outside a channel, so it must not be the message that gets them there.
      await post(earner, 1, null);
      expect(await agree()).toEqual([staff, granted].sort());

      await post(earner, 1);
      for (const id of everyone) invalidateTrust(id);
      expect(await agree()).toEqual([staff, granted, earner].sort());
      expect(await trustedIn([], bits)).toEqual([]);
      // The per-user badge list is the other place the mark is added.
      expect(await getEffectiveBadges({ id: earner })).toEqual(["TRUSTED"]);
      expect(await getEffectiveBadges({ id: fresh })).toEqual([]);
    } finally {
      await db.delete(messages).where(inArray(messages.fromUserId, everyone));
      await db.delete(warnings).where(eq(warnings.userId, warned));
      await db.delete(channels).where(eq(channels.name, room));
      for (const id of everyone) {
        invalidateTrust(id);
        await cleanup(id);
      }
    }
  });
});

describe("isProbation", () => {
  const now = Date.parse("2026-10-15T12:00:00.000Z");
  const hoursAgo = (h: number) => new Date(now - h * 3_600_000).toISOString();

  test("is the first 72 hours of a plain account", () => {
    expect(isProbation(hoursAgo(0), 0, null, now)).toBe(true);
    expect(isProbation(hoursAgo(PROBATION_HOURS - 0.01), 0, null, now)).toBe(true);
    expect(isProbation(hoursAgo(PROBATION_HOURS), 0, null, now)).toBe(false);
    expect(isProbation(hoursAgo(500), 0, null, now)).toBe(false);
  });

  test("never covers staff, a trust grant or an unreadable date", () => {
    expect(isProbation(hoursAgo(1), PERMISSIONS.MUTE_MEMBERS, null, now)).toBe(false);
    expect(isProbation(hoursAgo(1), 0, "granted", now)).toBe(false);
    expect(isProbation(hoursAgo(1), 0, "revoked", now)).toBe(true);
    expect(isProbation(null, 0, null, now)).toBe(false);
    expect(isProbation("not a date", 0, null, now)).toBe(false);
  });
});

describe("dmTier", () => {
  test("staff and hand grants count as trusted whatever was earned", () => {
    expect(dmTier({ trusted: true, tier: "locked", override: null })).toBe("trusted");
    expect(dmTier({ trusted: true, tier: "limited", override: "granted" })).toBe("trusted");
  });
  test("a revocation locks DMs even over an earned tier", () => {
    expect(dmTier({ trusted: false, tier: "trusted", override: "revoked" })).toBe("locked");
    expect(dmTier({ trusted: false, tier: "limited", override: "revoked" })).toBe("locked");
  });
  test("otherwise the earned tier stands", () => {
    expect(dmTier({ trusted: false, tier: "limited", override: null })).toBe("limited");
    expect(dmTier({ trusted: false, tier: "locked", override: null })).toBe("locked");
  });
});
