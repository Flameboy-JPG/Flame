import { beforeAll, expect, test } from "bun:test";
import { randomUUID } from "crypto";
import { eq } from "drizzle-orm";
import { db } from "../data/db";
import { warnings } from "../data/schema";
import { runMigrations } from "../db/migrate";
import {
  AUTO_MUTE_AT,
  AUTO_MUTE_REASON_PREFIX,
  INFRACTION_DAYS,
  PERSONAL_SLOWMODE_SECONDS,
  SLOWMODE_AT,
  autoMuteReason,
  barrierFor,
  countActiveInfractions,
  infractionActive,
  infractionCutoff,
  infractionDays,
} from "./infractions";

beforeAll(() => runMigrations());

test("the first infraction carries no barrier", () => {
  expect(barrierFor(0)).toEqual({ slowmodeSeconds: 0, autoMute: false });
  expect(barrierFor(SLOWMODE_AT - 1)).toEqual({ slowmodeSeconds: 0, autoMute: false });
});

test("the second slows, the third also times out", () => {
  expect(barrierFor(SLOWMODE_AT)).toEqual({
    slowmodeSeconds: PERSONAL_SLOWMODE_SECONDS,
    autoMute: false,
  });
  // Both at once: the slowmode has to outlive a timeout that gets lifted.
  expect(barrierFor(AUTO_MUTE_AT)).toEqual({
    slowmodeSeconds: PERSONAL_SLOWMODE_SECONDS,
    autoMute: true,
  });
  expect(barrierFor(AUTO_MUTE_AT + 5).autoMute).toBe(true);
});

test("the thresholds stay in escalating order", () => {
  expect(SLOWMODE_AT).toBeLessThan(AUTO_MUTE_AT);
});

test("the window cutoff is an ISO string that sorts against created_at", () => {
  const now = Date.parse("2026-09-20T12:00:00.000Z");
  const cutoff = infractionCutoff("mute", now);
  expect(cutoff).toBe(new Date(now - INFRACTION_DAYS.mute * 86_400_000).toISOString());
  // A day inside the window counts, a day outside does not.
  expect("2026-08-22T12:00:00.000Z" >= cutoff).toBe(true);
  expect("2026-08-20T12:00:00.000Z" >= cutoff).toBe(false);
});

test("a warn expires after 15 days, a timeout and a temp ban after 30", () => {
  expect(INFRACTION_DAYS).toEqual({ warn: 15, mute: 30, ban: 30 });
  const now = Date.parse("2026-09-20T12:00:00.000Z");
  const daysOld = (n: number) => new Date(now - n * 86_400_000).toISOString();
  const row = (kind: string, days: number) => ({ kind, createdAt: daysOld(days), excusedAt: null });
  expect(infractionActive(row("warn", 14), now)).toBe(true);
  expect(infractionActive(row("warn", 20), now)).toBe(false);
  for (const kind of ["mute", "ban"]) {
    expect(infractionActive(row(kind, 20), now)).toBe(true);
    expect(infractionActive(row(kind, 31), now)).toBe(false);
  }
});

test("a kind this file does not know keeps the longest window", () => {
  expect(infractionDays("something-else")).toBe(30);
});

test("an automatic timeout is recognisable by its reason", () => {
  expect(autoMuteReason(3).startsWith(AUTO_MUTE_REASON_PREFIX)).toBe(true);
  expect("spamming".startsWith(AUTO_MUTE_REASON_PREFIX)).toBe(false);
});

test("an excused infraction is never active, however recent", () => {
  const createdAt = new Date().toISOString();
  expect(infractionActive({ kind: "mute", createdAt, excusedAt: null })).toBe(true);
  expect(infractionActive({ kind: "mute", createdAt, excusedAt: createdAt })).toBe(false);
});

// The barrier's SQL and infractionActive have to agree row for row.
test("the barrier counts what infractionActive calls active", async () => {
  const userId = `infr-test-${randomUUID()}`;
  const daysOld = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
  const rows = [
    { kind: "warn", createdAt: daysOld(1), excusedAt: null },
    { kind: "warn", createdAt: daysOld(20), excusedAt: null },
    { kind: "mute", createdAt: daysOld(20), excusedAt: null },
    { kind: "mute", createdAt: daysOld(1), excusedAt: daysOld(0) },
    { kind: "ban", createdAt: daysOld(31), excusedAt: null },
  ];
  await db
    .insert(warnings)
    .values(rows.map((r) => ({ ...r, id: randomUUID(), userId, reason: "test", issuedBy: "tester" })));
  try {
    expect(rows.filter((r) => infractionActive(r)).length).toBe(2);
    expect(await countActiveInfractions(userId)).toBe(2);
  } finally {
    await db.delete(warnings).where(eq(warnings.userId, userId));
  }
});
