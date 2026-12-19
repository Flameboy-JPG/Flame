import { beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { eq, inArray } from "drizzle-orm";
import { db } from "../data/db";
import {
  accountDeletions,
  achievements,
  aiUsageDaily,
  cloudSaveOrigins,
  cloudSaves,
  coinLedger,
  conversationMembers,
  deletedAccounts,
  emailVerifications,
  friends,
  ipIntelligenceCache,
  musicTasteTracks,
  playlists,
  profileViewLog,
  pushSubscriptions,
  riskEvents,
  roms,
  sessions,
  userActivityLog,
  userBlocks,
  userDevices,
  userEquipped,
  userInventory,
  userIps,
  users,
} from "../data/schema";
import { runMigrations } from "../db/migrate";
import { buildRawDossier } from "../routes/risk";
import { DELETION_HOLD_MS, deleteAccountNow, denialReached, sweepDueDeletions } from "./accountDeletion";
import { activeIpBan, closeEvaderNetworks, getRiskMode, setRiskMode } from "./intelligence";
import { LEVEL } from "./moderationHierarchy";
import { ipNetKey } from "./request-ip";
import { invalidateUser } from "./userCache";
import { findBannedLinks, hwDominatedOnNet } from "./userDevices";

beforeAll(() => {
  runMigrations();
});

describe("denialReached", () => {
  test("staff need a second vote; a manager or above decides alone", () => {
    expect(denialReached(1, LEVEL.STAFF)).toBe(false);
    expect(denialReached(2, LEVEL.STAFF)).toBe(true);
    expect(denialReached(1, LEVEL.MANAGER)).toBe(true);
    expect(denialReached(1, LEVEL.ADMINISTRATOR)).toBe(true);
    expect(denialReached(1, LEVEL.SITE_OWNER)).toBe(true);
  });
});

describe("sweepDueDeletions", () => {
  test("deletes accounts past their hold and leaves the rest", async () => {
    const make = async (dueInMs: number) => {
      const id = `deletion-test-${randomBytes(6).toString("hex")}`;
      const now = new Date().toISOString();
      await db.insert(users).values({
        id,
        username: `dt_${randomBytes(6).toString("hex")}`,
        passwordHash: "unused",
        display: "Deletion Test User",
        pfp: "",
        badges: "[]",
        createdAt: now,
        updatedAt: now,
      });
      await db.insert(accountDeletions).values({
        userId: id,
        requestedAt: new Date(Date.now() + dueInMs - DELETION_HOLD_MS).toISOString(),
        dueAt: new Date(Date.now() + dueInMs).toISOString(),
        status: "pending",
      });
      return id;
    };
    const due = await make(-60_000);
    const waiting = await make(60 * 60_000);
    const ids = [due, waiting];
    try {
      await sweepDueDeletions();
      const left = await db.select({ id: users.id }).from(users).where(inArray(users.id, ids));
      expect(left.map((u) => u.id)).toEqual([waiting]);
      const status = async (id: string) =>
        (await db.select().from(accountDeletions).where(eq(accountDeletions.userId, id)))[0]?.status;
      expect(await status(due)).toBe("done");
      expect(await status(waiting)).toBe("pending");
    } finally {
      await db.delete(users).where(inArray(users.id, ids));
      await db.delete(deletedAccounts).where(inArray(deletedAccounts.userId, ids));
      await db.delete(accountDeletions).where(inArray(accountDeletions.userId, ids));
      for (const id of ids) invalidateUser(id);
    }
  });
});

describe("deleteAccountNow anti-alt retention and personal purge", () => {
  test("preserves IP, device and tombstone data while purging personal data", async () => {
    const id = `del-keep-${randomBytes(6).toString("hex")}`;
    const otherId = `del-other-${randomBytes(6).toString("hex")}`;
    const username = `del_${randomBytes(6).toString("hex")}`;
    const now = new Date().toISOString();
    const v6 = `2001:db8:${randomBytes(2).toString("hex")}:${randomBytes(2).toString("hex")}::42`;
    const v6Net = ipNetKey(v6);
    const priorIp = `198.51.100.${10 + Math.floor(Math.random() * 200)}`;
    const fp = randomBytes(32).toString("hex");
    const did = Bun.randomUUIDv7();
    const playlistId = `pl-${randomBytes(6).toString("hex")}`;
    const romId = `rom-${randomBytes(6).toString("hex")}`;
    const convId = `conv-${randomBytes(6).toString("hex")}`;
    const ledgerId = `led-${randomBytes(6).toString("hex")}`;
    const tokenHash = `tok-${randomBytes(6).toString("hex")}`;
    const verifyHash = `ver-${randomBytes(6).toString("hex")}`;
    const pushEndpoint = `https://push.example/${randomBytes(6).toString("hex")}`;

    try {
      await db.insert(users).values([
        {
          id,
          username,
          passwordHash: "secret-hash",
          display: "Personal Name",
          pfp: "",
          bio: "private bio",
          email: `${username}@example.com`,
          lastIp: v6,
          lastFingerprint: fp,
          chatBannedUntil: "9999-12-31T00:00:00.000Z",
          banReason: "alt evasion test",
          banNoAppeal: true,
          badges: "[]",
          createdAt: now,
          updatedAt: now,
        },
        {
          id: otherId,
          username: `other_${randomBytes(6).toString("hex")}`,
          passwordHash: "unused",
          display: "Other",
          pfp: "",
          badges: "[]",
          createdAt: now,
          updatedAt: now,
        },
      ]);
      // Existing IP + device history rows
      await db.insert(userIps).values({ userId: id, ip: priorIp, firstSeen: now, lastSeen: now });
      await db.insert(userDevices).values({ userId: id, fingerprint: `did:${did}`, firstSeen: now, lastSeen: now });
      // Personal data across child tables
      await db.insert(sessions).values({ tokenHash, userId: id, expiresAt: now, createdAt: now });
      await db.insert(cloudSaves).values({ userId: id, ls: '{"k":"v"}', updatedAt: now });
      await db.insert(cloudSaveOrigins).values({ userId: id, origin: "https://game.example", ls: "{}", updatedAt: now });
      await db.insert(roms).values({ id: romId, userId: id, name: "test", system: "nes", filename: "a.nes", sizeBytes: 1, createdAt: now });
      await db.insert(playlists).values({ id: playlistId, ownerId: id, name: "mix", tracksJson: "[]", createdAt: now, updatedAt: now });
      await db.insert(friends).values({ userOneId: id, userTwoId: otherId, status: "accepted", createdAt: now });
      await db.insert(userBlocks).values({ blockerId: id, blockedId: otherId, createdAt: now });
      await db.insert(userInventory).values({ userId: id, itemId: "item_1", acquiredAt: now });
      await db.insert(userEquipped).values({ userId: id, slot: "name_tag", itemId: "item_1", equippedAt: now });
      await db.insert(achievements).values({ userId: id, code: "first_msg", unlockedAt: now });
      await db.insert(coinLedger).values({ id: ledgerId, userId: id, delta: 10, reason: "test", createdAt: now });
      await db.insert(pushSubscriptions).values({ endpoint: pushEndpoint, userId: id, p256dh: "p", auth: "a", createdAt: now });
      await db.insert(emailVerifications).values({ tokenHash: verifyHash, userId: id, email: "a@b.c", expiresAt: now, createdAt: now });
      await db.insert(profileViewLog).values({ profileUserId: id, viewerUserId: otherId, lastViewedAt: now });
      await db.insert(userActivityLog).values({ userId: id, action: "auth.login", at: now });
      await db.insert(conversationMembers).values({ conversationId: convId, userId: id, joinedAt: now });
      await db.insert(aiUsageDaily).values({ actorId: `user:${id}`, day: "2026-11-27", userId: id, tier: "user", requests: 1, updatedAt: now });
      await db.insert(musicTasteTracks).values({ userId: id, trackKey: "k1", trackJson: "{}", updatedAt: now });

      await deleteAccountNow(id);

      // Account row and all personal tables are purged
      expect((await db.select().from(users).where(eq(users.id, id))).length).toBe(0);
      expect((await db.select().from(sessions).where(eq(sessions.userId, id))).length).toBe(0);
      expect((await db.select().from(cloudSaves).where(eq(cloudSaves.userId, id))).length).toBe(0);
      expect((await db.select().from(cloudSaveOrigins).where(eq(cloudSaveOrigins.userId, id))).length).toBe(0);
      expect((await db.select().from(roms).where(eq(roms.userId, id))).length).toBe(0);
      expect((await db.select().from(playlists).where(eq(playlists.ownerId, id))).length).toBe(0);
      expect((await db.select().from(friends).where(eq(friends.userOneId, id))).length).toBe(0);
      expect((await db.select().from(userBlocks).where(eq(userBlocks.blockerId, id))).length).toBe(0);
      expect((await db.select().from(userInventory).where(eq(userInventory.userId, id))).length).toBe(0);
      expect((await db.select().from(userEquipped).where(eq(userEquipped.userId, id))).length).toBe(0);
      expect((await db.select().from(achievements).where(eq(achievements.userId, id))).length).toBe(0);
      expect((await db.select().from(coinLedger).where(eq(coinLedger.userId, id))).length).toBe(0);
      expect((await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, id))).length).toBe(0);
      expect((await db.select().from(emailVerifications).where(eq(emailVerifications.userId, id))).length).toBe(0);
      expect((await db.select().from(profileViewLog).where(eq(profileViewLog.profileUserId, id))).length).toBe(0);
      expect((await db.select().from(userActivityLog).where(eq(userActivityLog.userId, id))).length).toBe(0);
      expect((await db.select().from(conversationMembers).where(eq(conversationMembers.userId, id))).length).toBe(0);
      expect((await db.select().from(aiUsageDaily).where(eq(aiUsageDaily.actorId, `user:${id}`))).length).toBe(0);
      expect((await db.select().from(musicTasteTracks).where(eq(musicTasteTracks.userId, id))).length).toBe(0);

      // IP history (including backfilled lastIp + IPv6 /64), device history, and tombstone survive
      const keptIps = (await db.select({ ip: userIps.ip }).from(userIps).where(eq(userIps.userId, id))).map((r) => r.ip);
      expect(keptIps).toContain(priorIp);
      expect(keptIps).toContain(v6);
      expect(keptIps).toContain(v6Net);

      const keptDevices = (
        await db.select({ fp: userDevices.fingerprint }).from(userDevices).where(eq(userDevices.userId, id))
      ).map((r) => r.fp);
      expect(keptDevices).toContain(`did:${did}`);
      expect(keptDevices).toContain(fp);

      const [tombstone] = await db.select().from(deletedAccounts).where(eq(deletedAccounts.userId, id));
      expect(tombstone).toBeDefined();
      expect(tombstone.username).toBe(username);
      expect(tombstone.lastIp).toBe(v6);
      expect(tombstone.chatBannedUntil).toBe("9999-12-31T00:00:00.000Z");
      expect(tombstone.banNoAppeal).toBe(true);
    } finally {
      await db.delete(users).where(inArray(users.id, [id, otherId]));
      await db.delete(deletedAccounts).where(eq(deletedAccounts.userId, id));
      await db.delete(userIps).where(eq(userIps.userId, id));
      await db.delete(userDevices).where(eq(userDevices.userId, id));
      invalidateUser(id);
      invalidateUser(otherId);
    }
  });

  test("deleted banned accounts still trigger alt links, hw/net dominance, network closures, and dossier links", async () => {
    const bannedId = `del-ban-${randomBytes(6).toString("hex")}`;
    const banned2Id = `del-ban2-${randomBytes(6).toString("hex")}`;
    const banned3Id = `del-ban3-${randomBytes(6).toString("hex")}`;
    const altId = `del-alt-${randomBytes(6).toString("hex")}`;
    const ids = [bannedId, banned2Id, banned3Id, altId];
    const now = new Date().toISOString();
    const ip = `203.0.113.${20 + Math.floor(Math.random() * 200)}`;
    const hw = `hwtest${randomBytes(8).toString("hex")}`;
    const did = Bun.randomUUIDv7();

    const prevMode = await getRiskMode();
    try {
      await setRiskMode("enforce", "test");
      await db
        .insert(ipIntelligenceCache)
        .values({
          ip,
          blocked: false,
          score: 0,
          reasons: "[]",
          asn: "AS64512",
          asnType: "isp",
          companyType: "isp",
          checkedAt: now,
          provider: "proxycheck",
        })
        .onConflictDoNothing();

      for (const [uid, isBanned] of [
        [bannedId, true],
        [banned2Id, true],
        [banned3Id, true],
        [altId, false],
      ] as const) {
        await db.insert(users).values({
          id: uid,
          username: `u_${uid.slice(-10)}`,
          passwordHash: "unused",
          display: uid,
          pfp: "",
          badges: "[]",
          lastIp: ip,
          chatBannedUntil: isBanned ? "9999-12-31T00:00:00.000Z" : null,
          banReason: isBanned ? "evasion" : null,
          createdAt: now,
          updatedAt: now,
        });
        await db.insert(userIps).values({ userId: uid, ip, firstSeen: now, lastSeen: now });
        await db.insert(userDevices).values({ userId: uid, fingerprint: `hw:${hw}`, firstSeen: now, lastSeen: now });
      }
      await db.insert(userDevices).values([
        { userId: bannedId, fingerprint: `did:${did}`, firstSeen: now, lastSeen: now },
        { userId: altId, fingerprint: `did:${did}`, firstSeen: now, lastSeen: now },
      ]);

      // Close network while banned2Id is alive, then delete bannedId and banned2Id
      await deleteAccountNow(bannedId);
      const closed = await closeEvaderNetworks(banned2Id);
      expect(closed).toContain(ip);
      await deleteAccountNow(banned2Id);
      await deleteAccountNow(banned3Id);

      // Deleted banned accounts still trigger findBannedLinks (did + home net)
      const links = await findBannedLinks({ did, ip, excludeUserId: altId });
      expect(links.some((l) => l.userId === bannedId && l.kind === "did" && l.current)).toBe(true);
      expect(links.some((l) => l.userId === bannedId && l.kind === "net" && l.current)).toBe(true);

      // Active network closure stays active even after its source account is deleted
      expect(await activeIpBan(ip)).not.toBeNull();

      // (net, hw) dominance still counts deleted banned accounts
      const dom = hwDominatedOnNet(hw, ip);
      expect(dom.banned).toBeGreaterThanOrEqual(3);
      expect(dom.dominated).toBe(true);

      // Alt's dossier still shows the deleted account in links, and deleted account's own dossier works
      const altDossier = await buildRawDossier(altId);
      expect(altDossier?.links.some((l) => l.userId === bannedId && l.username.endsWith(" (deleted)") && l.banned)).toBe(true);
      const deletedDossier = await buildRawDossier(bannedId);
      expect(deletedDossier?.user.username.endsWith(" (deleted)")).toBe(true);
      expect(deletedDossier?.networks.some((n) => n.ip === ip)).toBe(true);
    } finally {
      await setRiskMode(prevMode, "test");
      await db.delete(riskEvents).where(inArray(riskEvents.userId, ids));
      await db.delete(userIps).where(inArray(userIps.userId, ids));
      await db.delete(userDevices).where(inArray(userDevices.userId, ids));
      await db.delete(deletedAccounts).where(inArray(deletedAccounts.userId, ids));
      await db.delete(users).where(inArray(users.id, ids));
      await db.delete(ipIntelligenceCache).where(eq(ipIntelligenceCache.ip, ip));
      for (const id of ids) invalidateUser(id);
    }
  });
});
