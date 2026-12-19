import { afterAll, expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { eq, inArray, like } from "drizzle-orm";
import { db } from "../data/db";
import { channels, messages } from "../data/schema";
import { CHERRIBOT_ID } from "./cherribot";
import {
  RECENT_DELETE_CAP,
  deleteRecentUserMessages,
  deleteRoomMessages,
  inBatches,
  setMessageAvatars,
  type RecentMessage,
} from "./messageBatches";
import { DELETED_USER_ID, DELETED_USERNAME, retireUserContent } from "./retireUser";

const tag = randomBytes(6).toString("hex");
const room = `batch-test-${tag}`;
const other = `batch-test-keep-${tag}`;
const author = `batch-test-user-${tag}`;
const message = (n: number, where: string, from = author) => ({
  fromUserId: from,
  username: "batcher",
  avatarUrl: "",
  content: `batch ${tag} ${n}`,
  badges: "[]",
  sentAt: new Date().toISOString(),
  room: where,
});
const count = async (where: string) => (await db.select({ id: messages.id }).from(messages).where(eq(messages.room, where))).length;

afterAll(async () => {
  await db.delete(messages).where(like(messages.room, `batch-test-%${tag}`));
  await db.delete(messages).where(like(messages.room, `dm-batch-test-%${tag}`));
  await db.delete(channels).where(like(channels.name, `batch-test-%${tag}`));
});

test("inBatches runs until a short slice and yields between slices", async () => {
  const sizes = [3, 3, 1];
  let between = 0;
  const timer = setInterval(() => between++, 0);
  const total = await inBatches(3, async () => sizes.shift() ?? 0);
  clearInterval(timer);
  expect(total).toBe(7);
  expect(sizes).toEqual([]);
  // Two full slices, so the event loop got two turns.
  expect(between).toBeGreaterThanOrEqual(2);

  // A full last slice costs one more, empty, call: that is how it knows.
  let calls = 0;
  expect(await inBatches(2, async () => (++calls === 1 ? 2 : 0))).toBe(2);
  expect(calls).toBe(2);
});

test("deleteRoomMessages empties one room across several slices and no other", async () => {
  await db.insert(messages).values([1, 2, 3, 4, 5].map((n) => message(n, room)));
  await db.insert(messages).values(message(6, other, `${author}-elsewhere`));
  expect(await deleteRoomMessages(room, 2)).toBe(5);
  expect(await count(room)).toBe(0);
  expect(await count(other)).toBe(1);
});

test("retireUserContent moves every post to the placeholder, slice by slice", async () => {
  await db.insert(messages).values([1, 2, 3, 4, 5].map((n) => message(n, room)));
  await db.insert(messages).values(message(7, room, `${author}-bystander`));
  expect(await retireUserContent(author, 2)).toBe(5);
  const rows = await db.select().from(messages).where(eq(messages.room, room));
  expect(rows.filter((r) => r.fromUserId === DELETED_USER_ID && r.username === DELETED_USERNAME)).toHaveLength(5);
  expect(rows.filter((r) => r.fromUserId === `${author}-bystander`)).toHaveLength(1);
  expect(await retireUserContent(author, 2)).toBe(0);
});

test("setMessageAvatars rewrites one author's copies across several slices", async () => {
  const from = `${author}-avatar`;
  const where = `batch-test-avatar-${tag}`;
  await db.insert(messages).values([1, 2, 3, 4, 5].map((n) => ({ ...message(n, where, from), avatarUrl: `old-${n}` })));
  await db.insert(messages).values({ ...message(6, where, `${from}-bystander`), avatarUrl: "theirs" });
  expect(await setMessageAvatars(from, "reset", 2)).toBe(5);
  const rows = await db.select().from(messages).where(eq(messages.room, where));
  expect(rows.filter((r) => r.fromUserId === from).map((r) => r.avatarUrl)).toEqual(Array(5).fill("reset"));
  expect(rows.find((r) => r.fromUserId !== from)?.avatarUrl).toBe("theirs");
  // Nothing left to change, so a repeat touches no row.
  expect(await setMessageAvatars(from, "reset", 2)).toBe(0);
});

test("deleteRecentUserMessages takes one member's channel posts inside the window, slice by slice", async () => {
  const from = `${author}-recent`;
  const chan = `batch-test-chan-${tag}`;
  const log = `batch-test-log-${tag}`;
  const dm = `dm-batch-test-${tag}`;
  const now = Date.now();
  const since = new Date(now - 3_600_000).toISOString();
  const at = (ms: number) => new Date(ms).toISOString();
  await db.insert(channels).values([chan, log].map((name) => ({ name, createdBy: CHERRIBOT_ID, createdAt: at(now) })));
  // Inserted oldest first: ids rise with send time, which the id bound relies on.
  const [before] = await db.insert(messages).values({ ...message(1, chan, from), sentAt: at(now - 3_600_001) }).returning();
  const [edge] = await db.insert(messages).values({ ...message(2, chan, from), sentAt: since }).returning();
  const inside = await db.insert(messages).values([3, 4, 5].map((n) => ({ ...message(n, chan, from), sentAt: at(now) }))).returning();
  const [inLog] = await db.insert(messages).values({ ...message(6, log, from), sentAt: at(now) }).returning();
  const [inDm] = await db.insert(messages).values({ ...message(7, dm, from), sentAt: at(now) }).returning();
  const [other] = await db.insert(messages).values({ ...message(8, chan, `${from}-bystander`), sentAt: at(now) }).returning();

  const slices: RecentMessage[][] = [];
  const total = await deleteRecentUserMessages(from, since, {
    skipRooms: [log],
    onSlice: (rows) => void slices.push(rows),
    batch: 2,
  });
  expect(total).toBe(4);
  expect(slices.map((s) => s.length)).toEqual([2, 2]);
  // Newest first, so the cap keeps the latest burst.
  expect(slices.flat().map((r) => r.id)).toEqual([...inside.map((r) => r.id)].reverse().concat(edge.id));
  const left = (
    await db.select({ id: messages.id }).from(messages).where(inArray(messages.id, [before.id, edge.id, inLog.id, inDm.id, other.id]))
  ).map((r) => r.id);
  expect(left.sort()).toEqual([before.id, inLog.id, inDm.id, other.id].sort());
});

test("deleteRecentUserMessages stops at the cap and never takes CherriBot's posts", async () => {
  expect(RECENT_DELETE_CAP).toBe(200);
  const from = `${author}-capped`;
  const chan = `batch-test-cap-${tag}`;
  const since = new Date(Date.now() - 60_000).toISOString();
  await db.insert(channels).values({ name: chan, createdBy: CHERRIBOT_ID, createdAt: since });
  const rows = await db.insert(messages).values([1, 2, 3, 4, 5].map((n) => message(n, chan, from))).returning();
  const seen: number[] = [];
  const opts = { skipRooms: [], onSlice: (r: RecentMessage[]) => void seen.push(...r.map((x) => x.id)) };
  expect(await deleteRecentUserMessages(from, since, { ...opts, cap: 3 })).toBe(3);
  expect(seen).toEqual(rows.slice(2).map((r) => r.id).reverse());

  await db.insert(messages).values(message(9, chan, CHERRIBOT_ID));
  expect(await deleteRecentUserMessages(CHERRIBOT_ID, since, opts)).toBe(0);
  const remaining = await db.select({ from: messages.fromUserId }).from(messages).where(eq(messages.room, chan));
  expect(remaining.filter((r) => r.from === CHERRIBOT_ID)).toHaveLength(1);
  expect(remaining).toHaveLength(3);
});
