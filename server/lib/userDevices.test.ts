import { beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { eq, inArray } from "drizzle-orm";
import { db } from "../data/db";
import { ipAllowlist, ipIntelligenceCache, userDevices, userIps, users, warnings } from "../data/schema";
import { runMigrations } from "../db/migrate";
import { checks } from "./check";
import { invalidateIpCache } from "./intelligence";
import {
  CROWDED_DEVICE_ACCOUNTS,
  CROWDED_IP_ACCOUNTS,
  FLEET_DIDS,
  HW_MAX_ACCOUNTS,
  SHARED_DID_ACCOUNTS,
  classifyLinks,
  deviceBanWarranted,
  deviceKeysOf,
  findBannedLinks,
  findStrongAltLinks,
  hwUsable,
  recordDevice,
  recordIdentity,
  recordIp,
  strongAlts,
  summarizeAlts,
  type LinkCandidates,
} from "./userDevices";

test("alts are grouped per account, strongest match first", () => {
  const counts = new Map([
    ["laptop", 2],
    ["phone", 3],
    ["school", CROWDED_DEVICE_ACCOUNTS + 5],
  ]);
  const alts = summarizeAlts(
    "me",
    [
      { userId: "me", fingerprint: "laptop", lastSeen: "2026-09-01" },
      { userId: "crowd", fingerprint: "school", lastSeen: "2026-09-20" },
      { userId: "alt", fingerprint: "laptop", lastSeen: "2026-09-02" },
      { userId: "alt", fingerprint: "phone", lastSeen: "2026-09-05" },
      { userId: "friend", fingerprint: "phone", lastSeen: "2026-09-10" },
      { userId: "friend", fingerprint: "school", lastSeen: "2026-09-11" },
    ],
    counts,
  );
  expect(alts.map((a) => a.userId)).toEqual(["alt", "friend", "crowd"]);
  expect(alts[0]).toEqual({
    userId: "alt",
    sharedDevices: 2,
    crowdedDevices: 0,
    lastSeen: "2026-09-05",
  });
  // A crowded device adds little: friend's second match is the school one.
  expect(alts[1]).toMatchObject({ sharedDevices: 2, crowdedDevices: 1 });
  expect(alts[2]).toMatchObject({ sharedDevices: 1, crowdedDevices: 1 });
});

test("the target itself never shows up", () => {
  expect(summarizeAlts("me", [{ userId: "me", fingerprint: "x", lastSeen: "" }], new Map())).toEqual([]);
});

test("a device is banned only when most of its accounts are banned, two at least", () => {
  const now = "2026-09-26T00:00:00.000Z";
  const banned = { chatBannedUntil: "9999-12-31T00:00:00.000Z" };
  const expired = { chatBannedUntil: "2026-01-01T00:00:00.000Z" };
  const clean = { chatBannedUntil: null };
  // First ban on a device: account ban only.
  expect(deviceBanWarranted([banned], now)).toBe(false);
  expect(deviceBanWarranted([banned, expired], now)).toBe(false);
  // Evading on the same device and banned again.
  expect(deviceBanWarranted([banned, banned], now)).toBe(true);
  expect(deviceBanWarranted([banned, banned, clean, clean], now)).toBe(true);
  // A shared school laptop with two troublemakers among many.
  expect(deviceBanWarranted([banned, banned, clean, clean, clean], now)).toBe(false);
});

test("a ban suggests only accounts sharing an uncrowded device AND network", () => {
  const devices = [
    { userId: "me", fingerprint: "laptop" },
    { userId: "alt", fingerprint: "laptop" },
    { userId: "sibling", fingerprint: "laptop" },
    { userId: "me", fingerprint: "chromebook" },
    { userId: "classmate", fingerprint: "chromebook" },
  ];
  const deviceCounts = new Map([
    ["laptop", 3],
    ["chromebook", CROWDED_DEVICE_ACCOUNTS + 20],
  ]);
  const ips = [
    { userId: "me", ip: "home" },
    { userId: "alt", ip: "home" },
    { userId: "me", ip: "school" },
    { userId: "classmate", ip: "school" },
    { userId: "sibling", ip: "school" },
  ];
  const ipCounts = new Map([
    ["home", 2],
    ["school", CROWDED_IP_ACCOUNTS + 30],
  ]);
  // alt: same laptop, same home network. sibling: same laptop, but only the
  // crowded school network. classmate: crowded Chromebook model and school.
  expect(strongAlts("me", devices, deviceCounts, ips, ipCounts)).toEqual(["alt"]);
});

test("a device match with no network match suggests nobody", () => {
  expect(
    strongAlts(
      "me",
      [{ userId: "alt", fingerprint: "laptop" }],
      new Map([["laptop", 2]]),
      [],
      new Map(),
    ),
  ).toEqual([]);
});

describe("classifyLinks", () => {
  const NOW = Date.parse("2026-10-15T12:00:00Z");
  const ago = (days: number) => new Date(NOW - days * 86_400_000).toISOString();
  const empty: LinkCandidates = { did: [], fp: [], hw: [], net: [] };
  const kinds = (c: Partial<LinkCandidates>) =>
    classifyLinks({ ...empty, ...c }, { now: NOW, excludeUserId: "me" }).map(
      (l) => `${l.userId}:${l.strength}:${l.kind}`,
    );
  const seen = (userId: string, days = 1) => ({ userId, lastSeen: ago(days) });
  const home = { accounts: 2, school: false, homeIsp: true };

  test("the same device id is definitive, however old, and never links to the asker", () => {
    expect(kinds({ did: [{ accounts: 2, seen: [seen("me"), seen("alt", 400)] }] })).toEqual(["alt:definitive:did"]);
  });

  test("a browser profile many accounts share (a library PC) is only a possible match", () => {
    const shared = (accounts: number) => ({ accounts, seen: [seen("alt")] });
    expect(kinds({ did: [shared(SHARED_DID_ACCOUNTS)] })).toEqual(["alt:definitive:did"]);
    expect(kinds({ did: [shared(SHARED_DID_ACCOUNTS + 1)] })).toEqual(["alt:medium:did"]);
  });

  test("a legacy fingerprint links while few accounts share it", () => {
    expect(kinds({ fp: [{ accounts: 2, seen: [seen("alt")] }] })).toEqual(["alt:strong:fp"]);
    expect(kinds({ fp: [{ accounts: CROWDED_DEVICE_ACCOUNTS, seen: [seen("alt")] }] })).toEqual(["alt:strong:fp"]);
    expect(kinds({ fp: [{ accounts: CROWDED_DEVICE_ACCOUNTS + 1, seen: [seen("alt")] }] })).toEqual([]);
  });

  test("usable hardware on the same network is strong, on the same provider medium", () => {
    const hw = { usable: true, net: [{ ...seen("alt"), school: false }], asn: [{ ...seen("alt2"), school: false }] };
    expect(kinds({ hw: [hw] })).toEqual(["alt:strong:hw_net", "alt2:medium:hw_asn"]);
  });

  test("a fleet or crowded hash links nothing, wherever it was seen", () => {
    const hw = { usable: false, net: [{ ...seen("alt"), school: false }], asn: [{ ...seen("alt"), school: false }] };
    expect(kinds({ hw: [hw] })).toEqual([]);
  });

  test("a school or shared network links nothing, through hardware or alone", () => {
    const hw = { usable: true, net: [{ ...seen("alt"), school: true }], asn: [{ ...seen("alt"), school: true }] };
    expect(kinds({ hw: [hw] })).toEqual([]);
    expect(kinds({ net: [{ ...home, school: true, seen: [seen("alt")] }] })).toEqual([]);
  });

  test("an address alone links only a small home network, and only for a week", () => {
    expect(kinds({ net: [{ ...home, seen: [seen("alt")] }] })).toEqual(["alt:medium:net"]);
    expect(kinds({ net: [{ ...home, seen: [seen("alt", 8)] }] })).toEqual([]);
    expect(kinds({ net: [{ ...home, accounts: CROWDED_IP_ACCOUNTS + 1, seen: [seen("alt")] }] })).toEqual([]);
    expect(kinds({ net: [{ ...home, homeIsp: false, seen: [seen("alt")] }] })).toEqual([]);
  });

  test("hardware links last a month", () => {
    const hw = { usable: true, net: [{ ...seen("alt", 31), school: false }], asn: [] };
    expect(kinds({ hw: [hw] })).toEqual([]);
  });

  test("the check's browser profile is strong on a few accounts, possible on more or on a fleet image", () => {
    const profile = (accounts: number, fleet = false) => ({ accounts, fleet, seen: [seen("me"), seen("alt")] });
    expect(kinds({ ext: [profile(2)] })).toEqual(["alt:strong:ext"]);
    expect(kinds({ ext: [profile(SHARED_DID_ACCOUNTS + 1)] })).toEqual(["alt:medium:ext"]);
    expect(kinds({ ext: [profile(2, true)] })).toEqual(["alt:medium:ext"]);
  });

  test("the check's fingerprint without the extensions is only possible, and nothing once shared or a fleet", () => {
    const device = (accounts: number, fleet = false) => ({ accounts, fleet, seen: [seen("me"), seen("sib")] });
    expect(kinds({ tm: [device(2)] })).toEqual(["sib:medium:tm"]);
    expect(kinds({ tm: [device(HW_MAX_ACCOUNTS + 1)] })).toEqual([]);
    expect(kinds({ tm: [device(2, true)] })).toEqual([]);
  });

  test("one row per account and kind, strongest first", () => {
    expect(
      kinds({
        did: [{ accounts: 2, seen: [seen("a")] }],
        fp: [{ accounts: 2, seen: [seen("a"), seen("b")] }],
        net: [{ ...home, seen: [seen("b"), seen("b", 2)] }],
      }),
    ).toEqual(["a:definitive:did", "a:strong:fp", "b:strong:fp", "b:medium:net"]);
  });
});

describe("device history in the database", () => {
  beforeAll(async () => {
    await runMigrations();
  });

  const tag = () => randomBytes(6).toString("hex");
  async function withUsers(n: number, run: (ids: string[]) => Promise<void>, ips: string[] = []) {
    const ids = Array.from({ length: n }, () => `ud-test-${tag()}`);
    const now = new Date().toISOString();
    await db.insert(users).values(
      ids.map((id) => ({
        id,
        username: `ud_${tag()}`,
        passwordHash: "unused",
        display: "Device Test",
        pfp: "",
        badges: "[]",
        createdAt: now,
        updatedAt: now,
      })),
    );
    try {
      await run(ids);
    } finally {
      await db.delete(userDevices).where(inArray(userDevices.userId, ids));
      await db.delete(userIps).where(inArray(userIps.userId, ids));
      await db.delete(warnings).where(inArray(warnings.userId, ids));
      await db.delete(users).where(inArray(users.id, ids));
      if (ips.length) await db.delete(ipIntelligenceCache).where(inArray(ipIntelligenceCache.ip, ips));
    }
  }
  const keysOf = async (id: string) =>
    (await db.select({ k: userDevices.fingerprint }).from(userDevices).where(eq(userDevices.userId, id)))
      .map((r) => r.k)
      .sort();
  const ipsOf = async (id: string) =>
    (await db.select({ ip: userIps.ip }).from(userIps).where(eq(userIps.userId, id))).map((r) => r.ip).sort();
  const did = () => Bun.randomUUIDv7();
  const cache = (ip: string, asn: string, asnType: string) =>
    db.insert(ipIntelligenceCache).values({ ip, asn, asnType, checkedAt: new Date().toISOString() });
  const octet = randomBytes(1)[0];
  let nextIp = 0;
  const testIp = () => `198.18.${octet}.${++nextIp}`;

  test("a client cannot write a typed key; recordIdentity writes all three", async () => {
    await withUsers(1, async ([id]) => {
      const d = did();
      await recordDevice(id, `did:${d}`);
      await recordDevice(id, "hw:abc");
      expect(await keysOf(id)).toEqual([]);
      await recordIdentity(id, { did: d, hw: "abc", fp: "legacyfp" });
      await recordIdentity(id, { did: "not-a-did", hw: "did:x", fp: "hw:y" });
      expect(await keysOf(id)).toEqual([`did:${d}`, "hw:abc", "legacyfp"].sort());
    });
  });

  test("an IPv6 address is recorded with its /64", async () => {
    await withUsers(1, async ([id]) => {
      await recordIp(id, "2001:db8:aa:bb::1");
      await recordIp(id, "203.0.113.9");
      expect(await ipsOf(id)).toEqual(["2001:db8:aa:bb::1", "2001:0db8:00aa:00bb::/64", "203.0.113.9"].sort());
    });
  });

  test("hwUsable: a few accounts on few home networks, nothing else", async () => {
    const ipA = testIp();
    const ipB = testIp();
    const ipC = testIp();
    const school = testIp();
    await withUsers(
      5,
      async (ids) => {
        const one = `hw-one-${tag()}`;
        await recordIdentity(ids[0], { hw: one });
        await recordIp(ids[0], ipA);
        expect(await hwUsable(one)).toBe(true);
        expect(await hwUsable(`hw-unseen-${tag()}`)).toBe(true);
        expect(await hwUsable(null)).toBe(false);

        const crowd = `hw-crowd-${tag()}`;
        for (const id of ids.slice(0, 4)) await recordIdentity(id, { hw: crowd });
        expect(await hwUsable(crowd)).toBe(false);

        await cache(school, "AS64500", "education");
        const edu = `hw-edu-${tag()}`;
        await recordIdentity(ids[4], { hw: edu });
        await recordIp(ids[4], school);
        expect(await hwUsable(edu)).toBe(false);

        await cache(ipA, "AS64501", "isp");
        await cache(ipB, "AS64502", "isp");
        const roams = `hw-roam-${tag()}`;
        await recordIdentity(ids[1], { hw: roams });
        for (const ip of [ipA, ipB]) await recordIp(ids[1], ip);
        expect(await hwUsable(roams)).toBe(true);
        await cache(ipC, "AS64503", "isp");
        await recordIdentity(ids[1], { hw: roams });
        await recordIp(ids[1], ipC);
        expect(await hwUsable(roams)).toBe(false);
      },
      [ipA, ipB, ipC, school],
    );
  });

  test("hwUsable: many browsers on one hash is a fleet across networks or on ChromeOS", async () => {
    const ips = [testIp(), testIp(), testIp()];
    await withUsers(1, async ([id]) => {
      const hw = `hw-fleet-${tag()}`;
      for (let i = 0; i < FLEET_DIDS; i++) await recordIdentity(id, { did: did(), hw });
      await recordIp(id, ips[0]);
      expect(await hwUsable(hw)).toBe(true);
      expect(await hwUsable(hw, "Chrome OS")).toBe(false);
      await recordIdentity(id, { hw });
      for (const ip of ips.slice(1)) await recordIp(id, ip);
      expect(await hwUsable(hw)).toBe(false);
    });
  });

  test("findBannedLinks finds a banned account on the same browser, and a recent ban", async () => {
    await withUsers(3, async ([banned, oldBan, clean]) => {
      const d = did();
      for (const id of [banned, oldBan, clean]) await recordIdentity(id, { did: d });
      await db.update(users).set({ chatBannedUntil: "9999-12-31T00:00:00.000Z" }).where(eq(users.id, banned));
      await db.insert(warnings).values({
        id: `w-${tag()}`,
        userId: oldBan,
        reason: "test",
        issuedBy: "test",
        kind: "ban",
        createdAt: new Date(Date.now() - 30 * 86_400_000).toISOString(),
      });
      const links = await findBannedLinks({ did: d, school: false });
      expect(links.map((l) => [l.userId, l.kind, l.current]).sort()).toEqual(
        [
          [banned, "did", true],
          [oldBan, "did", false],
        ].sort(),
      );
      expect((await findBannedLinks({ did: d, school: false, excludeUserId: banned })).map((l) => l.userId)).toEqual([
        oldBan,
      ]);
      expect(await findBannedLinks({ did: did(), school: false })).toEqual([]);
    });
  });

  test("findStrongAltLinks explains each link in words", async () => {
    const home = testIp();
    await withUsers(3, async ([target, alt, stranger]) => {
      const d = did();
      const hw = `hw-alt-${tag()}`;
      await cache(home, "AS64510", "isp");
      await recordIdentity(target, { did: d, hw });
      await recordIdentity(alt, { did: d, hw });
      await recordIp(target, home);
      await recordIp(alt, home);
      await recordIdentity(stranger, { did: did() });
      const links = await findStrongAltLinks(target);
      expect(links).toEqual([
        {
          id: alt,
          strength: "definitive",
          why: ["same browser", "same computer + same network", "same computer + same provider", "same home network"],
          kinds: ["did", "hw_net", "hw_asn", "net"],
        },
      ]);
    }, [home]);
  });

  test("an address ipinfo has not typed is not a home network", async () => {
    const unknown = testIp();
    await withUsers(2, async ([target, alt]) => {
      for (const id of [target, alt]) await recordIp(id, unknown);
      expect(await findStrongAltLinks(target)).toEqual([]);
      await db.update(users).set({ chatBannedUntil: "9999-12-31T00:00:00.000Z" }).where(eq(users.id, alt));
      expect(await findBannedLinks({ ip: unknown, school: false })).toEqual([]);
    });
  });

  test("a bare 32-hex key is a hardware hash, not a legacy fingerprint", async () => {
    await withUsers(5, async ([target, ...others]) => {
      // Four accounts on one visitor id: a classroom's laptops, not one machine.
      const visitorId = randomBytes(16).toString("hex");
      for (const id of [target, ...others.slice(0, 3)]) await recordDevice(id, visitorId);
      expect(await findStrongAltLinks(target)).toEqual([]);
      for (const id of others) await db.update(users).set({ chatBannedUntil: "9999-12-31T00:00:00.000Z" }).where(eq(users.id, id));
      expect(await findBannedLinks({ fp: visitorId, school: false })).toEqual([]);

      // A 64-hex salted key on the same accounts is still the legacy rule.
      const legacy = randomBytes(32).toString("hex");
      await recordDevice(others[3], legacy);
      expect((await findBannedLinks({ fp: legacy, school: false })).map((l) => [l.userId, l.kind])).toEqual([
        [others[3], "fp"],
      ]);
    });
  });

  test("a bare hardware hash on one machine still links through its network", async () => {
    const home = testIp();
    await withUsers(2, async ([target, alt]) => {
      await cache(home, "AS64512", "isp");
      const visitorId = randomBytes(16).toString("hex");
      for (const id of [target, alt]) {
        await recordDevice(id, visitorId);
        await recordIp(id, home);
      }
      expect((await findStrongAltLinks(target)).map((l) => [l.id, l.kinds])).toEqual([[alt, ["hw_net", "hw_asn", "net"]]]);
    }, [home]);
  });

  test("findStrongAltLinks reads each network's class: an allowlisted school NAT links nothing", async () => {
    const nat = testIp();
    const rule = crypto.randomUUID();
    await withUsers(2, async ([target, alt]) => {
      await cache(nat, "AS64513", "isp");
      const hw = `hw-nat-${tag()}`;
      for (const id of [target, alt]) {
        await recordIdentity(id, { hw });
        await recordIp(id, nat);
      }
      expect((await findStrongAltLinks(target)).map((l) => l.kinds)).toEqual([["hw_net", "hw_asn", "net"]]);
      await db.insert(ipAllowlist).values({ id: rule, ip: nat, addedBy: "test", createdAt: new Date().toISOString() });
      try {
        await invalidateIpCache(nat);
        await cache(nat, "AS64513", "isp");
        expect(await findStrongAltLinks(target)).toEqual([]);
      } finally {
        await db.delete(ipAllowlist).where(eq(ipAllowlist.id, rule));
        await invalidateIpCache(nat);
      }
    }, [nat]);
  });

  test("a ban that has ended counts only for the same browser", async () => {
    await withUsers(2, async ([oldBan, banned]) => {
      const legacy = randomBytes(32).toString("hex");
      const d = did();
      for (const id of [oldBan, banned]) await recordIdentity(id, { did: d, fp: legacy });
      await db.update(users).set({ chatBannedUntil: "9999-12-31T00:00:00.000Z" }).where(eq(users.id, banned));
      await db.insert(warnings).values({
        id: `w-${tag()}`,
        userId: oldBan,
        reason: "test",
        issuedBy: "test",
        kind: "ban",
        createdAt: new Date(Date.now() - 30 * 86_400_000).toISOString(),
      });
      const links = await findBannedLinks({ did: d, fp: legacy, school: false });
      expect(links.map((l) => `${l.userId === banned ? "banned" : "old"}:${l.kind}:${l.current}`).sort()).toEqual(
        ["banned:did:true", "banned:fp:true", "old:did:false"].sort(),
      );
    });
  });

  test("deviceKeysOf lists every key the account was seen with", async () => {
    await withUsers(1, async ([id]) => {
      const d = did();
      await recordIdentity(id, { did: d, hw: "abc", fp: "legacyfp" });
      expect((await deviceKeysOf(id)).sort()).toEqual([`did:${d}`, "hw:abc", "legacyfp"].sort());
      expect(await deviceKeysOf(`ud-none-${tag()}`)).toEqual([]);
    });
  });

  // The package is a clone under vendor/ (or AHKI_DIR); without it the check
  // adds no links and these are skipped.
  describe.skipIf(!checks())("with the browser check's history", () => {
    const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
    // Three ordinary extensions from the package's list.
    const EXT = ["aapbdbdomjkkjkaonfhkkikfgjllcleb", "gighmmpiobklfepjocnamgkkbiglidom", "kbfnbcaeplbcioakkpcpgfkobkghlhen"];
    const report = async (userId: string, bind: string, results: object) => {
      const a = checks()!;
      const ch = a.start({ purpose: "sync", userId, bind, level: 0, captcha: false, userAgent: WINDOWS }) as { token: string };
      await a.finish({ token: ch.token, results, userId, ip: testIp(), userAgent: WINDOWS });
    };

    test("accounts on one browser profile, fingerprint or device id are alts, and a banned one reaches a sign-up", async () => {
      await withUsers(4, async ([main, alt, sib, guest]) => {
        const pc = { tm: tag() + tag(), gpu: `GPU ${tag()}` };
        const home = did();
        await report(main, `did:${home}`, { ...pc, ext: EXT });
        await report(alt, `did:${did()}`, { ...pc, ext: EXT });
        // The same machine with other extensions, and another person's machine on the same browser.
        await report(sib, `did:${did()}`, { ...pc, ext: EXT.slice(0, 1) });
        await report(guest, `did:${home}`, { tm: tag(), gpu: "other", ext: [] });

        const links = await findStrongAltLinks(main);
        const of = (id: string) => links.find((l) => l.id === id);
        expect(of(alt)).toMatchObject({ strength: "strong", kinds: ["ext", "tm"] });
        expect(of(sib)).toMatchObject({ strength: "medium", kinds: ["tm"] });
        // Seen only by the check on that device id: the same rule as the device report's.
        expect(of(guest)).toMatchObject({ strength: "definitive", kinds: ["did"] });

        // A request from the home browser reads the profile the check saw on it.
        await db.update(users).set({ chatBannedUntil: "9999-12-31T00:00:00.000Z" }).where(eq(users.id, alt));
        const banned = await findBannedLinks({ did: home, school: false });
        expect(banned.filter((l) => l.userId === alt).map((l) => `${l.kind}:${l.strength}`).sort()).toEqual(["ext:strong", "tm:medium"]);
      });
    });
  });
});
