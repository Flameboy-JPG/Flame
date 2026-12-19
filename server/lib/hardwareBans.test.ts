import { beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { and, eq, inArray, like } from "drizzle-orm";
import { db } from "../data/db";
import { hardwareBans, riskEvents, userDevices, userIps, users } from "../data/schema";
import { runMigrations } from "../db/migrate";
import {
  activeHardwareBan,
  activeHardwareBanAny,
  banDevicesOf,
  carriedBan,
  carryLegacyBan,
  DERIVED_BAN_REASON,
  deviceKeyFacts,
  planHwBan,
  type DeviceKeyFact,
  hwBanExpired,
  hwBanExpiry,
  laterExpiry,
  liftDeviceBansFor,
  upsertHardwareBan,
} from "./hardwareBans";
import { chatBlockFor } from "./chatAccess";
import { CROWDED_DEVICE_ACCOUNTS, FLEET_DIDS, recordIdentity, recordIp } from "./userDevices";

const NOW = Date.parse("2026-10-07T12:00:00Z");

describe("hwBanExpiry", () => {
  test("0 days is permanent, anything positive is a date that far out", () => {
    expect(hwBanExpiry(0, NOW)).toBeNull();
    expect(hwBanExpiry(-3, NOW)).toBeNull();
    expect(hwBanExpiry(7, NOW)).toBe("2026-10-14T12:00:00.000Z");
    expect(hwBanExpiry(0.5, NOW)).toBe("2026-10-08T00:00:00.000Z");
  });
});

describe("hwBanExpired", () => {
  test("permanent never expires; a date expires at and after it", () => {
    expect(hwBanExpired({ expiresAt: null }, NOW)).toBe(false);
    expect(hwBanExpired({ expiresAt: "2026-10-07T12:00:01.000Z" }, NOW)).toBe(false);
    expect(hwBanExpired({ expiresAt: "2026-10-07T12:00:00.000Z" }, NOW)).toBe(true);
    expect(hwBanExpired({ expiresAt: "2026-10-01T00:00:00.000Z" }, NOW)).toBe(true);
  });
});

describe("laterExpiry", () => {
  test("permanent beats any date; otherwise the later date wins", () => {
    expect(laterExpiry(null, "2026-11-01T00:00:00.000Z")).toBeNull();
    expect(laterExpiry("2026-11-01T00:00:00.000Z", null)).toBeNull();
    expect(laterExpiry("2026-11-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z")).toBe(
      "2026-12-01T00:00:00.000Z",
    );
    expect(laterExpiry("2026-12-01T00:00:00.000Z", "2026-11-01T00:00:00.000Z")).toBe(
      "2026-12-01T00:00:00.000Z",
    );
  });
});

describe("carriedBan", () => {
  const ban = {
    id: "b1",
    fingerprint: "legacy",
    reason: "evasion",
    bannedBy: "staff",
    noAppeal: true,
    createdAt: "2026-10-01T00:00:00.000Z",
    expiresAt: "2026-11-01T00:00:00.000Z",
    sourceUserId: null,
  };
  test("a ban on an uncrowded id moves to the new fingerprint without shortening", () => {
    expect(carriedBan(ban, 3)).toEqual({
      reason: "evasion",
      bannedBy: "staff",
      expiresAt: "2026-11-01T00:00:00.000Z",
      noAppeal: true,
      extendOnly: true,
      sourceUserId: null,
    });
    expect(carriedBan(ban, CROWDED_DEVICE_ACCOUNTS)).not.toBeNull();
  });
  test("a ban that followed from an account's carries the generic reason, never staff's words about that account", () => {
    expect(carriedBan({ ...ban, sourceUserId: "u1" }, 3)).toMatchObject({ reason: DERIVED_BAN_REASON, sourceUserId: "u1" });
  });
  test("no ban, or a ban on an id a classroom shares, carries nothing", () => {
    expect(carriedBan(null, 1)).toBeNull();
    expect(carriedBan(ban, CROWDED_DEVICE_ACCOUNTS + 1)).toBeNull();
  });
});

describe("planHwBan", () => {
  const day = 86_400_000;
  const fresh = new Date(NOW - day).toISOString();
  const legacy = "a".repeat(64);
  const fact = (key: string, more: Partial<DeviceKeyFact> = {}): DeviceKeyFact => ({
    key,
    lastSeen: fresh,
    othersUse: false,
    usable: true,
    ...more,
  });
  const facts = [
    fact("did:own"),
    fact("did:sibling", { othersUse: true }),
    fact("did:old", { lastSeen: new Date(NOW - 40 * day).toISOString() }),
    fact("hw:laptop"),
    fact("hw:fleet", { usable: false }),
    fact("hw:shared", { othersUse: true }),
    fact(legacy, { lastSeen: null }),
  ];
  const keys = (level: "browser" | "device" | "all") => [...planHwBan(facts, level, 7, NOW).keys()].sort();

  test("browser is the account's own recent browsers; device adds its own machine; all is everything", () => {
    expect(keys("browser")).toEqual(["did:own"]);
    expect(keys("device")).toEqual(["did:own", "hw:laptop", legacy].sort());
    expect(keys("all")).toEqual(facts.map((f) => f.key).sort());
  });

  test("a hardware hash's ban is capped at the device level and not at all", () => {
    const capped = hwBanExpiry(30, NOW);
    expect(planHwBan(facts, "device", 90, NOW).get("hw:laptop")).toBe(capped);
    expect(planHwBan(facts, "device", 0, NOW).get("hw:laptop")).toBe(capped);
    expect(planHwBan(facts, "device", 7, NOW).get("hw:laptop")).toBe(hwBanExpiry(7, NOW));
    expect(planHwBan(facts, "device", 0, NOW).get(legacy)).toBeNull();
    expect(planHwBan(facts, "all", 90, NOW).get("hw:laptop")).toBe(hwBanExpiry(90, NOW));
    expect(planHwBan(facts, "all", 0, NOW).get("hw:fleet")).toBeNull();
  });
});

describe("device bans in the database", () => {
  beforeAll(async () => {
    await runMigrations();
  });

  const tag = () => randomBytes(6).toString("hex");
  // Every key a test bans carries this run's tag, so cleanup finds them all.
  const run = tag();
  const key = (kind: string) => `hbt-${run}-${kind}-${tag()}`;
  const did = () => Bun.randomUUIDv7();
  const ban = (fingerprint: string, expiresAt: string | null, sourceUserId: string | null = null) =>
    db.insert(hardwareBans).values({
      id: `hbt-${tag()}`,
      fingerprint,
      reason: "test",
      bannedBy: "moderator",
      createdAt: new Date().toISOString(),
      expiresAt,
      sourceUserId,
    });

  async function withUsers(n: number, body: (ids: string[]) => Promise<void>, extraKeys: string[] = []) {
    const ids = Array.from({ length: n }, () => `hbt-user-${tag()}`);
    const now = new Date().toISOString();
    if (ids.length)
      await db.insert(users).values(
        ids.map((id) => ({
          id,
          username: `hbt_${tag()}`,
          passwordHash: "unused",
          display: "Ban Test",
          pfp: "",
          badges: "[]",
          createdAt: now,
          updatedAt: now,
        })),
      );
    try {
      await body(ids);
    } finally {
      const keys = (
        await db.select({ k: userDevices.fingerprint }).from(userDevices).where(inArray(userDevices.userId, ids))
      ).map((r) => r.k);
      await db.delete(hardwareBans).where(inArray(hardwareBans.fingerprint, [...keys, ...extraKeys, "-"]));
      await db.delete(hardwareBans).where(like(hardwareBans.fingerprint, `hbt-${run}-%`));
      // A carried ban lands on a key no test account recorded.
      await db.delete(hardwareBans).where(inArray(hardwareBans.sourceUserId, ["-", ...ids]));
      await db.delete(userDevices).where(inArray(userDevices.userId, ids));
      await db.delete(userIps).where(inArray(userIps.userId, ids));
      await db.delete(users).where(inArray(users.id, ids));
    }
  }

  test("activeHardwareBanAny: one query, expired rows dropped, first key's ban wins", async () => {
    const [gone, live, first] = [key("gone"), key("live"), key("first")];
    await withUsers(0, async () => {
      await ban(gone, "2020-01-01T00:00:00.000Z");
      await ban(live, null);
      expect((await activeHardwareBanAny([gone, live, null, undefined]))?.fingerprint).toBe(live);
      expect(await db.select().from(hardwareBans).where(eq(hardwareBans.fingerprint, gone))).toHaveLength(0);
      await ban(first, "2999-01-01T00:00:00.000Z");
      expect((await activeHardwareBanAny([first, live]))?.fingerprint).toBe(first);
      expect(await activeHardwareBanAny([gone, key("none")])).toBeNull();
      expect(await activeHardwareBanAny([])).toBeNull();
    });
  });

  test("banDevicesOf bans the browser and a one-machine hash, never a crowded one, and lifts only its own", async () => {
    await withUsers(5, async ([target, ...others]) => {
      const browser = did();
      const own = `own-${tag()}`;
      const shared = `shared-${tag()}`;
      await recordIdentity(target, { did: browser, hw: own });
      await recordIdentity(target, { hw: shared });
      for (const id of others) await recordIdentity(id, { hw: shared });

      const keys = await banDevicesOf(target, { days: 90, noAppeal: false, bannedBy: "staff" });
      expect(keys.sort()).toEqual([`did:${browser}`, `hw:${own}`].sort());
      const didBan = await activeHardwareBan(`did:${browser}`);
      // Whoever is on the browser next reads this, so never the staff's words.
      expect(didBan).toMatchObject({ sourceUserId: target, reason: DERIVED_BAN_REASON, bannedBy: "staff" });
      // 90 days for the browser, the hash capped at 30.
      expect(didBan!.expiresAt! > hwBanExpiry(89)!).toBe(true);
      const hwBan = await activeHardwareBan(`hw:${own}`);
      expect(hwBan!.expiresAt! < hwBanExpiry(31)!).toBe(true);
      expect(await activeHardwareBan(`hw:${shared}`)).toBeNull();

      // A ban someone placed by hand on another key is not this one's to lift.
      const hand = key("hand");
      await upsertHardwareBan({ fingerprint: hand, reason: "by hand", bannedBy: "mod", expiresAt: null });
      expect(await liftDeviceBansFor(target)).toBe(2);
      expect(await activeHardwareBan(`did:${browser}`)).toBeNull();
      expect(await activeHardwareBan(hand)).not.toBeNull();
    });
  });

  test("banDevicesOf never shortens or takes over a ban a moderator placed", async () => {
    await withUsers(1, async ([target]) => {
      const browser = did();
      await recordIdentity(target, { did: browser });
      const handExpiry = hwBanExpiry(3)!;
      await ban(`did:${browser}`, handExpiry);
      expect(await banDevicesOf(target, { days: 0, noAppeal: true, bannedBy: "CherriBot" })).toEqual([]);
      expect(await activeHardwareBan(`did:${browser}`)).toMatchObject({
        reason: "test",
        bannedBy: "moderator",
        expiresAt: handExpiry,
        sourceUserId: null,
      });
      expect(await liftDeviceBansFor(target)).toBe(0);
      expect(await activeHardwareBan(`did:${browser}`)).not.toBeNull();
    });
  });

  test("an account staff exempted passes no device bans on", async () => {
    await withUsers(1, async ([target]) => {
      const browser = did();
      await recordIdentity(target, { did: browser });
      await db.update(users).set({ deviceBanExempt: true }).where(eq(users.id, target));
      expect(await banDevicesOf(target, { days: 7, noAppeal: false, bannedBy: "staff" })).toEqual([]);
      expect(await activeHardwareBan(`did:${browser}`)).toBeNull();
    });
  });

  test("a ban on an uncrowded legacy fingerprint follows the browser onto its device id", async () => {
    await withUsers(1, async ([source]) => {
      const fp = randomBytes(32).toString("hex");
      const browser = did();
      await ban(fp, null, source);
      await carryLegacyBan(null, fp, browser);
      expect(await activeHardwareBan(`did:${browser}`)).toMatchObject({
        sourceUserId: source,
        expiresAt: null,
        reason: DERIVED_BAN_REASON,
      });

      const clean = did();
      await carryLegacyBan(null, key("clean"), clean);
      expect(await activeHardwareBan(`did:${clean}`)).toBeNull();
    });
  });

  test("a browser another live account used this month is not banned; it is theirs too", async () => {
    await withUsers(4, async ([target, sibling, bannedToo, exempt]) => {
      const shared = did();
      const ownedByBanned = did();
      const ownedByExempt = did();
      const stale = did();
      await recordIdentity(target, { did: shared });
      await recordIdentity(sibling, { did: shared });
      for (const d of [ownedByBanned, ownedByExempt, stale]) await recordIdentity(target, { did: d });
      await recordIdentity(bannedToo, { did: ownedByBanned });
      await recordIdentity(exempt, { did: ownedByExempt });
      await recordIdentity(sibling, { did: stale });
      await db.update(users).set({ chatBannedUntil: "9999-12-31T00:00:00.000Z" }).where(eq(users.id, bannedToo));
      await db.update(users).set({ deviceBanExempt: true }).where(eq(users.id, exempt));
      await db
        .update(userDevices)
        .set({ lastSeen: new Date(Date.now() - 40 * 86_400_000).toISOString() })
        .where(and(eq(userDevices.userId, sibling), eq(userDevices.fingerprint, `did:${stale}`)));

      const keys = await banDevicesOf(target, { days: 7, noAppeal: false, bannedBy: "staff" });
      expect(keys.sort()).toEqual([`did:${ownedByBanned}`, `did:${ownedByExempt}`, `did:${stale}`].sort());
      expect(await activeHardwareBan(`did:${shared}`)).toBeNull();
    });
  });

  test("a hardware hash a ChromeOS fleet shares is not banned, by the platform its sign-ups reported", async () => {
    const ip = `198.18.${randomBytes(1)[0]}.${randomBytes(1)[0]}`;
    await withUsers(1, async ([target]) => {
      const hw = `hbtfleet${tag()}`;
      for (let i = 0; i < FLEET_DIDS; i++) await recordIdentity(target, { did: did(), hw });
      await recordIp(target, ip);
      const ev = await db
        .insert(riskEvents)
        .values({
          at: new Date().toISOString(),
          event: "register",
          action: "allow",
          userId: target,
          hw,
          signals: "[]",
          detail: JSON.stringify({ payload: { ctx: { plat: "Chrome OS" } } }),
        })
        .returning({ id: riskEvents.id });
      try {
        const keys = await banDevicesOf(target, { days: 7, noAppeal: false, bannedBy: "staff" });
        expect(keys).not.toContain(`hw:${hw}`);
        expect(keys.filter((k) => k.startsWith("did:"))).toHaveLength(FLEET_DIDS);
      } finally {
        await db.delete(riskEvents).where(eq(riskEvents.id, ev[0].id));
      }
    });
  });

  test("only a 64-hex key is a legacy fingerprint: a bare hardware hash is never banned by the legacy rule", async () => {
    await withUsers(2, async ([target, other]) => {
      const visitorId = randomBytes(16).toString("hex");
      const legacy = randomBytes(32).toString("hex");
      for (const id of [target, other]) {
        await recordIdentity(id, { fp: visitorId });
        await db
          .update(users)
          .set({ lastFingerprint: visitorId, chatBannedUntil: "9999-12-31T00:00:00.000Z" })
          .where(eq(users.id, id));
      }
      expect(await banDevicesOf(target, { days: 7, noAppeal: false, bannedBy: "staff" })).toEqual([]);

      for (const id of [target, other]) {
        await recordIdentity(id, { fp: legacy });
        await db.update(users).set({ lastFingerprint: legacy }).where(eq(users.id, id));
      }
      expect(await banDevicesOf(target, { days: 7, noAppeal: false, bannedBy: "staff" })).toEqual([legacy]);
    });
  });

  test("a ban on a bare hardware hash many accounts share does not follow onto a browser", async () => {
    const browser = did();
    await withUsers(4, async (ids) => {
      const visitorId = randomBytes(16).toString("hex");
      for (const id of ids) await recordIdentity(id, { fp: visitorId });
      await ban(visitorId, null);
      await carryLegacyBan(null, visitorId, browser);
      expect(await activeHardwareBan(`did:${browser}`)).toBeNull();
    }, [`did:${browser}`]);
  });

  // Two brothers banned on the family PC must not lock their sister out.
  test("a legacy fingerprint a live account still uses is not banned, so it never reaches the browser either", async () => {
    const shared = did();
    await withUsers(3, async ([brotherA, brotherB, sister]) => {
      const fp = randomBytes(32).toString("hex");
      for (const id of [brotherA, brotherB, sister]) {
        await recordIdentity(id, { did: shared, fp });
        await db.update(users).set({ lastFingerprint: fp }).where(eq(users.id, id));
      }
      for (const id of [brotherA, brotherB]) {
        await db.update(users).set({ chatBannedUntil: "9999-12-31T00:00:00.000Z" }).where(eq(users.id, id));
        expect(await banDevicesOf(id, { days: 0, noAppeal: false, bannedBy: "staff" })).toEqual([]);
      }
      expect(await activeHardwareBan(fp)).toBeNull();
      const [row] = await db.select().from(users).where(eq(users.id, sister));
      expect(await chatBlockFor(row, null)).toBeNull();
      await carryLegacyBan(null, fp, shared);
      expect(await activeHardwareBan(`did:${shared}`)).toBeNull();
    }, [`did:${shared}`]);
  });

  test("an automatic ban on a bare hardware hash never follows onto a fingerprint or a browser; one staff placed does", async () => {
    const visitorId = randomBytes(16).toString("hex");
    await withUsers(1, async ([kid]) => {
      const fp = randomBytes(32).toString("hex");
      const browser = did();
      await recordIdentity(kid, { did: browser, hw: visitorId, fp });
      await ban(visitorId, null, "-");
      await carryLegacyBan(visitorId, fp, browser);
      expect(await activeHardwareBan(fp)).toBeNull();
      expect(await activeHardwareBan(`did:${browser}`)).toBeNull();

      await db.update(hardwareBans).set({ sourceUserId: null }).where(eq(hardwareBans.fingerprint, visitorId));
      await carryLegacyBan(visitorId, fp, browser);
      expect(await activeHardwareBan(fp)).toMatchObject({ sourceUserId: null, reason: "test" });
      expect(await activeHardwareBan(`did:${browser}`)).toMatchObject({ sourceUserId: null, reason: "test" });
    }, [visitorId]);
  });

  test("deviceKeyFacts asks under both spellings of a hardware hash whether someone else uses it", async () => {
    await withUsers(3, async ([target, sibling, stranger]) => {
      const browser = did();
      const hw = `hbtalias${tag()}`;
      const own = `hbtown${tag()}`;
      const legacy = randomBytes(32).toString("hex");
      await recordIdentity(target, { did: browser, hw });
      await recordIdentity(target, { hw: own });
      // A client without storage records the same machine bare.
      await recordIdentity(sibling, { fp: hw });
      await recordIdentity(stranger, { did: did() });
      const facts = await deviceKeyFacts(target, legacy);
      const byKey = Object.fromEntries(facts.map((f) => [f.key, f]));
      expect(Object.keys(byKey).sort()).toEqual([`did:${browser}`, `hw:${hw}`, `hw:${own}`, legacy].sort());
      expect(byKey[`hw:${hw}`]).toMatchObject({ othersUse: true, usable: true });
      expect(byKey[`hw:${own}`]).toMatchObject({ othersUse: false, usable: true });
      expect(byKey[legacy]).toMatchObject({ lastSeen: null, othersUse: false, usable: false });
      expect([...planHwBan(facts, "device", 7).keys()].sort()).toEqual([`did:${browser}`, `hw:${own}`, legacy].sort());
    });
  });

  test("no test leaves a ban behind", async () => {
    const left = await db.select().from(hardwareBans).where(like(hardwareBans.sourceUserId, "hbt-user-%"));
    expect(left).toEqual([]);
  });
});
