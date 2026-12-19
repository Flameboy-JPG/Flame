import { expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { inArray } from "drizzle-orm";
import { db } from "../data/db";
import { users } from "../data/schema";
import {
  clearActivity,
  getActivitiesFor,
  publicActivities,
  setActivity,
  withoutLinks,
  type ActivityScope,
} from "./activityPresence";

test("a status shows no site address to other people", () => {
  const since = 1;
  expect(
    withoutLinks({ kind: "page", title: "esakura.lol", url: "https://esakura.lol/a?q=1", since }),
  ).toEqual({ kind: "page", title: "Browsing the web", subtitle: undefined, url: undefined, track: undefined, since });
  // What the shell itself sends for its own pages goes through untouched.
  const chat = { kind: "page" as const, title: "In chat", url: "/chat", since };
  expect(withoutLinks(chat)).toEqual({ ...chat, subtitle: undefined, track: undefined });
  const track = { id: 1, title: "A.D.I.D.A.S.", artist: "Korn" };
  const song = { kind: "music" as const, title: "A.D.I.D.A.S.", subtitle: "Korn", url: "/music", track, since };
  expect(withoutLinks(song)).toEqual(song);
  // A hand-posted status with an address in any field that is drawn.
  expect(
    withoutLinks({ kind: "music", title: "join discord.gg/abc", subtitle: "site . com", url: "//x.com", track, since }),
  ).toEqual({ kind: "music", title: "Listening to music", subtitle: undefined, url: undefined, track: undefined, since });
});

test("the public snapshot is exactly what a stranger may see", async () => {
  const now = new Date().toISOString();
  const make = async (scope: ActivityScope) => {
    const id = `ap-test-${randomBytes(6).toString("hex")}`;
    await db.insert(users).values({
      id,
      username: `ap_${randomBytes(6).toString("hex")}`,
      passwordHash: "unused",
      display: "Activity Presence Test",
      pfp: "",
      badges: "[]",
      activityScope: scope,
      createdAt: now,
      updatedAt: now,
    });
    return id;
  };
  const everyone = await make("everyone");
  const friends = await make("friends");
  const nobody = await make("nobody");
  const stranger = await make("friends");
  const ids = [everyone, friends, nobody];
  try {
    for (const id of ids) {
      await setActivity(id, { kind: "page", title: `status of ${id}`, since: Date.now() });
    }
    const snapshot = await publicActivities();
    expect(Object.keys(snapshot).filter((id) => ids.includes(id))).toEqual([everyone]);
    expect(await getActivitiesFor(stranger, ids)).toEqual({ [everyone]: snapshot[everyone] });
  } finally {
    for (const id of ids) await clearActivity(id);
    await db.delete(users).where(inArray(users.id, [...ids, stranger]));
  }
});
