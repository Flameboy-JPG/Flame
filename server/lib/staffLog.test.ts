import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import * as schema from "../data/schema";
import { createStaffLog } from "./staffLog";

function harness() {
  const sqlite = new Database(":memory:");
  sqlite.run(`
    CREATE TABLE staff_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      type TEXT NOT NULL,
      actor_id TEXT,
      actor_username TEXT,
      target_id TEXT,
      target_username TEXT,
      data TEXT NOT NULL DEFAULT '{}',
      at TEXT NOT NULL
    )
  `);
  return createStaffLog(drizzle(sqlite, { schema }));
}

const alex = { id: "a", username: "Alex" };
const sam = { id: "u", username: "sam" };
const at = "2026-09-25T12:00:00.000Z";

test("filters by kind, type, actor, target and content", async () => {
  const log = harness();
  await log.recordStaffLog({ kind: "audit", type: "member.warned", at, actor: alex, target: sam, data: { reason: "Spam links" } });
  await log.recordStaffLog({ kind: "audit", type: "member.kicked", at, actor: sam, target: alex, data: {} });
  await log.recordStaffLog({ kind: "chat", type: "message.deleted", at, actor: alex, target: sam, data: { content: "hello" } });

  const ids = async (q: Parameters<typeof log.listStaffLog>[0]) =>
    (await log.listStaffLog(q)).items.map((i) => i.type);

  expect(await ids({ kind: "audit" })).toEqual(["member.kicked", "member.warned"]);
  expect(await ids({ kind: "chat" })).toEqual(["message.deleted"]);
  expect(await ids({ kind: "audit", type: "member.kicked" })).toEqual(["member.kicked"]);
  expect(await ids({ kind: "audit", actor: "alex" })).toEqual(["member.warned"]);
  expect(await ids({ kind: "audit", target: "u" })).toEqual(["member.warned"]);
  expect(await ids({ kind: "audit", target: "SAM" })).toEqual(["member.warned"]);
  expect(await ids({ kind: "audit", q: "spam" })).toEqual(["member.warned"]);

  const [row] = (await log.listStaffLog({ kind: "chat" })).items;
  expect(row.actor).toEqual(alex);
  expect(row.target).toEqual(sam);
  expect(row.data).toEqual({ content: "hello" });
});

test("pages newest first with a before cursor", async () => {
  const log = harness();
  for (let i = 0; i < 5; i++) {
    await log.recordStaffLog({ kind: "audit", type: "member.warned", at, actor: alex, data: { n: i } });
  }
  const first = await log.listStaffLog({ kind: "audit", limit: 2 });
  expect(first.items.map((i) => i.data.n)).toEqual([4, 3]);
  expect(first.next).not.toBeNull();

  const second = await log.listStaffLog({ kind: "audit", limit: 2, before: first.next! });
  expect(second.items.map((i) => i.data.n)).toEqual([2, 1]);

  const last = await log.listStaffLog({ kind: "audit", limit: 2, before: second.next! });
  expect(last.items.map((i) => i.data.n)).toEqual([0]);
  expect(last.next).toBeNull();
});
