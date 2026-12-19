import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { eq, inArray } from "drizzle-orm";
import { db } from "../data/db";
import { filterHits, users } from "../data/schema";
import { CHERRIBOT_USERNAME } from "./cherribot";
import { REPORT_BLOCK_AFTER_DISMISSED, autoResolveFilterHitsAgainst, reportingBlocked } from "./reportsAuto";

test("the tenth dismissed report is the one that blocks filing", () => {
  expect(REPORT_BLOCK_AFTER_DISMISSED).toBe(10);
  expect(reportingBlocked(0)).toBe(false);
  expect(reportingBlocked(9)).toBe(false);
  expect(reportingBlocked(10)).toBe(true);
  expect(reportingBlocked(25)).toBe(true);
});

// --- filter attempts close with the punishment ------------------------------
describe("filter attempts", () => {
  const tag = randomBytes(6).toString("hex");
  const userId = `fh-auto-${tag}`;
  const otherId = `fh-auto-other-${tag}`;
  const now = new Date().toISOString();
  const hit = (id: string, user: string, status = "pending") => ({
    id: `${id}-${tag}`, userId: user, room: "general", content: "x", words: "[]", action: "block", status, createdAt: now,
  });
  const statusOf = async (id: string) =>
    (await db.select().from(filterHits).where(eq(filterHits.id, `${id}-${tag}`)))[0];

  beforeAll(async () => {
    for (const id of [userId, otherId])
      await db.insert(users).values({ id, username: id, passwordHash: "x", display: id, pfp: "", badges: "[]", createdAt: now, updatedAt: now });
    await db.insert(filterHits).values([
      hit("a", userId), hit("b", userId), hit("dismissed", userId, "dismissed"), hit("other", otherId),
    ]);
  });
  afterAll(async () => {
    await db.delete(filterHits).where(inArray(filterHits.userId, [userId, otherId]));
    await db.delete(users).where(inArray(users.id, [userId, otherId]));
  });

  test("a punishment resolves their pending attempts and leaves everyone else's alone", async () => {
    expect(await autoResolveFilterHitsAgainst(userId, "Timed out")).toBe(2);
    for (const id of ["a", "b"])
      expect(await statusOf(id)).toMatchObject({ status: "resolved", resolvedBy: CHERRIBOT_USERNAME });
    expect((await statusOf("a")).resolvedAt).toBeTruthy();
    // A dismissed attempt was a false positive: punishing them later does not change that.
    expect((await statusOf("dismissed")).status).toBe("dismissed");
    expect((await statusOf("other")).status).toBe("pending");
    expect(await autoResolveFilterHitsAgainst(userId, "Timed out")).toBe(0);
  });
});
