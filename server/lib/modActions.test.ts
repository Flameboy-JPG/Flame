import { expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { eq, inArray } from "drizzle-orm";
import { db } from "../data/db";
import { hardwareBans, riskEvents, userDevices, users } from "../data/schema";
import { runMigrations } from "../db/migrate";
import { activeHardwareBan } from "./hardwareBans";
import { getRiskMode } from "./intelligence";
import { CHERRIBOT_ACTOR, banAccount, disclosureFor } from "./modActions";
import { invalidateUser } from "./userCache";
import { recordIdentity } from "./userDevices";

test("only an owner can keep an action out of chat or the audit log", () => {
  const quiet = { announce: false, audit: false };
  expect(disclosureFor(quiet, false)).toEqual({ announce: true, audit: true });
  expect(disclosureFor(quiet, true)).toEqual({ announce: false, audit: false });
  expect(disclosureFor({ announce: "0", audit: "1" }, true)).toEqual({ announce: false, audit: true });
  expect(disclosureFor(undefined, true)).toEqual({ announce: true, audit: true });
  expect(disclosureFor({ announce: "false", audit: 0 }, true)).toEqual({ announce: true, audit: true });
});

test("a ban leaves a browser another account uses alone, and watches that account", async () => {
  await runMigrations();
  const tag = () => randomBytes(6).toString("hex");
  const [banned, alt] = [`ma-test-${tag()}`, `ma-test-${tag()}`];
  const now = new Date().toISOString();
  await db.insert(users).values(
    [banned, alt].map((id) => ({
      id,
      username: `ma_${tag()}`,
      passwordHash: "unused",
      display: "Ban Test",
      pfp: "",
      badges: "[]",
      createdAt: now,
      updatedAt: now,
    })),
  );
  const browser = Bun.randomUUIDv7();
  try {
    const own = Bun.randomUUIDv7();
    for (const id of [banned, alt]) await recordIdentity(id, { did: browser });
    await recordIdentity(banned, { did: own });
    const { hwBanned, deviceKeys } = await banAccount(CHERRIBOT_ACTOR, banned, {
      days: 0,
      reason: "test ban",
      noAppeal: false,
      show: { announce: false, audit: false },
    });
    // The ban reports exactly the keys it placed, for the autoban record.
    expect(deviceKeys).toEqual([`did:${own}`]);
    expect(hwBanned).toBe(true);
    expect(await activeHardwareBan(`did:${own}`)).toMatchObject({ sourceUserId: banned, expiresAt: null });
    expect(await activeHardwareBan(`did:${browser}`)).toBeNull();

    const [row] = await db.select({ until: users.watchedUntil }).from(users).where(eq(users.id, alt));
    const events = await db.select().from(riskEvents).where(eq(riskEvents.userId, alt));
    const watch = events.find((e) => e.event === "watch");
    expect(watch?.signals).toBe(JSON.stringify(["linked_banned_did"]));
    if ((await getRiskMode()) === "enforce") {
      expect(row.until).not.toBeNull();
    } else {
      // Log mode only writes down what it would have done.
      expect(row.until).toBeNull();
      expect(watch?.enforced).toBe(false);
    }
  } finally {
    await db.delete(hardwareBans).where(eq(hardwareBans.sourceUserId, banned));
    await db.delete(riskEvents).where(inArray(riskEvents.userId, [banned, alt]));
    await db.delete(userDevices).where(inArray(userDevices.userId, [banned, alt]));
    await db.delete(users).where(inArray(users.id, [banned, alt]));
    invalidateUser(banned);
    invalidateUser(alt);
  }
});
