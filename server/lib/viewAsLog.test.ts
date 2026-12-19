import { afterAll, expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { eq } from "drizzle-orm";
import { db } from "../data/db";
import { viewAsLog } from "../data/schema";
import { createAccessToken, createViewAsToken } from "./auth";
import { listViewAs, logViewAsRequest, recordViewAs } from "./viewAsLog";

const user = `view-as-test-${randomBytes(6).toString("hex")}`;
afterAll(() => db.delete(viewAsLog).where(eq(viewAsLog.userId, user)).run());

test("logs a view-as window's writes, never its reads or anyone else's", async () => {
  const view = createViewAsToken(user, "someone", "owner-1");
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
  recordViewAs("owner-1", user, "signed in", null);
  logViewAsRequest({ method: "GET", url: "/api/chat/channels", headers: bearer(view) }, 200);
  logViewAsRequest({ method: "POST", url: "/api/chat/channels/general/messages?token=x", headers: bearer(view) }, 200);
  logViewAsRequest({ method: "DELETE", url: "/api/chat/messages/7", headers: bearer(createAccessToken(user, "someone")) }, 200);
  logViewAsRequest({ method: "POST", url: "/api/auth/logout", headers: bearer(view) }, 403);

  const entries = await listViewAs({ userId: user });
  expect(entries.map((e) => [e.action, e.status])).toEqual([
    ["POST /api/auth/logout", 403],
    ["POST /api/chat/channels/general/messages", 200],
    ["signed in", null],
  ]);
  expect(entries[0].owner.id).toBe("owner-1");
  expect(entries[0].user.id).toBe(user);
  expect((await listViewAs({ userId: user, before: entries[1].id })).map((e) => e.action)).toEqual(["signed in"]);
});
