import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { eq } from "drizzle-orm";
import { db } from "../data/db";
import { users } from "../data/schema";
import { attachSocket, subscribePresence } from "./realtime";
import { invalidateUser } from "./userCache";
import { broadcastUserUpdate } from "./userMeta";

class FakeSocket {
  OPEN = 1 as const;
  readyState = 1;
  bufferedAmount = 0;
  sent: string[] = [];
  private onClose: (() => void)[] = [];
  on(event: string, cb: () => void) {
    if (event === "close") this.onClose.push(cb);
    return this;
  }
  send(frame: string) {
    this.sent.push(frame);
  }
  ping() {}
  terminate() {}
  close() {
    for (const cb of this.onClose) cb();
  }
}

const id = `meta-test-${randomBytes(6).toString("hex")}`;
const chatPage = new FakeSocket();
const otherTab = new FakeSocket();

beforeAll(async () => {
  const now = new Date().toISOString();
  await db.insert(users).values({ id, username: id.replace(/-/g, "_"), passwordHash: "x", display: "Meta", pfp: "p.png", badges: "[]", createdAt: now, updatedAt: now });
});

afterAll(async () => {
  chatPage.close();
  otherTab.close();
  await db.delete(users).where(eq(users.id, id));
  invalidateUser(id);
});

// Only the chat page reads user_meta, and its notify socket is the one that
// opts in to presence. The ActivityReporter socket of the same user must not
// get the frame.
test("user_meta reaches presence watchers and no other socket", async () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const s of [chatPage, otherTab]) attachSocket(s as any, `user:${id}`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  subscribePresence(chatPage as any);

  await broadcastUserUpdate(id);

  const frames = chatPage.sent.map((f) => JSON.parse(f)).filter((f) => f.type === "user_meta");
  expect(frames).toHaveLength(1);
  expect(frames[0]).toMatchObject({ userId: id, avatarUrl: "p.png", display: "Meta", badges: [], equipped: {} });
  expect(otherTab.sent.filter((f) => f.includes("user_meta"))).toEqual([]);
});
