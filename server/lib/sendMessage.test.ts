import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { randomBytes, randomUUID } from "crypto";
import { eq, like } from "drizzle-orm";
import { db } from "../data/db";
import { coinLedger, messages, users } from "../data/schema";
import { sentLogRow } from "./chatLog";
import { CHERRIBOT_ID } from "./cherribot";
import { DAILY_EARN_CAP } from "./economy";
import { storeSentMessage } from "./sendMessage";
import { invalidateUser } from "./userCache";

const tag = randomBytes(6).toString("hex");
const me = `send-test-${tag}`;
const room = `send-test-room-${tag}`;
const logRoom = `send-test-log-${tag}`;
const now = new Date().toISOString();
const values = (content: string) => ({
  fromUserId: me,
  username: `st_${tag}`,
  avatarUrl: "",
  content,
  badges: "[]",
  sentAt: new Date().toISOString(),
  room,
});
const coins = async () =>
  (await db.select({ coins: users.coins }).from(users).where(eq(users.id, me)))[0].coins;
const ledger = () => db.select().from(coinLedger).where(eq(coinLedger.userId, me));
const inRoom = (name: string) => db.select().from(messages).where(eq(messages.room, name));

beforeAll(async () => {
  await db.insert(users).values({ id: me, username: `st_${tag}`, passwordHash: "x", display: "Send Test", pfp: "", badges: "[]", createdAt: now, updatedAt: now });
});

afterAll(async () => {
  await db.delete(messages).where(like(messages.room, `send-test-%${tag}`));
  await db.delete(coinLedger).where(eq(coinLedger.userId, me));
  await db.delete(users).where(eq(users.id, me));
  invalidateUser(me);
});

test("one commit stores the message, one coin and the log channel's copy", async () => {
  const out = storeSentMessage(values("hello there"), (message) => sentLogRow(logRoom, message));

  expect(await inRoom(room)).toEqual([out.message]);
  expect(out.message.content).toBe("hello there");

  expect(out.earned).toMatchObject({ userId: me, reason: "message", granted: 1 });
  expect(await coins()).toBe(1);
  expect((await ledger()).map((row) => [row.delta, row.reason])).toEqual([[1, "message"]]);

  const copies = await inRoom(logRoom);
  expect(copies).toEqual([out.logCopy!]);
  expect(copies[0].fromUserId).toBe(CHERRIBOT_ID);
  expect(copies[0].content).toContain(`sent message ${out.message.id} at`);
  expect(copies[0].content).toContain("Content: hello there");
});

test("a log copy that cannot be written still stores the message and its coin", async () => {
  const errors = spyOn(console, "error").mockImplementation(() => {});
  try {
    // Refused by the database (content is NOT NULL), then by the builder itself.
    const refused = storeSentMessage(values("kept one"), (message) => ({
      ...sentLogRow(logRoom, message),
      content: null as unknown as string,
    }));
    const thrown = storeSentMessage(values("kept two"), () => {
      throw new Error("log is down");
    });

    expect(refused.logCopy).toBeNull();
    expect(thrown.logCopy).toBeNull();
    expect(errors).toHaveBeenCalledTimes(2);
    expect((await inRoom(room)).map((m) => m.content)).toEqual(["hello there", "kept one", "kept two"]);
    // Nothing half-written in the log, and each send still earned once.
    expect(await inRoom(logRoom)).toHaveLength(1);
    expect(refused.earned?.granted).toBe(1);
    expect(thrown.earned?.granted).toBe(1);
    expect(await coins()).toBe(3);
    expect(await ledger()).toHaveLength(3);
  } finally {
    errors.mockRestore();
  }
});

test("at the daily cap the message is stored and nothing is credited", async () => {
  const before = await coins();
  await db.insert(coinLedger).values({ id: randomUUID(), userId: me, delta: DAILY_EARN_CAP, reason: "achievement:test", createdAt: new Date().toISOString() });

  const out = storeSentMessage(values("past the cap"));

  expect(out.earned).toEqual({ userId: me, reason: "message", granted: 0, capped: true });
  expect(out.logCopy).toBeNull();
  expect(await coins()).toBe(before);
  expect((await inRoom(room)).at(-1)?.content).toBe("past the cap");
});
