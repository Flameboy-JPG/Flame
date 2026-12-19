import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { eq, inArray, or } from "drizzle-orm";
import Fastify from "fastify";
import { db } from "../data/db";
import { friends, playlistCollaborators, playlists, users } from "../data/schema";
import { createAccessToken } from "../lib/auth";
import { invalidateUser } from "../lib/userCache";
import { friendsRoutes } from "./friends";
import { playlistsRoutes } from "./playlists";

const app = Fastify();
const tag = randomBytes(6).toString("hex");
const people = ["a", "b", "c"].map((n) => ({ id: `pl-test-${n}-${tag}`, username: `pl${n}_${tag}` }));
const [a, b, c] = people;
const as = (who: { id: string; username: string }) => ({
  authorization: `Bearer ${createAccessToken(who.id, who.username)}`,
});
const now = new Date().toISOString();
// A quote, a backslash and a non-ASCII letter: the body is assembled by hand,
// so these are what a wrong escape would break.
const tracks = [{ id: 1, title: 'He said "hi" \\ é', artwork: "x.png" }, { id: "t2" }];
const mine = { id: `pl-${tag}-1`, ownerId: a.id, name: 'Road "trip"', tracksJson: JSON.stringify(tracks), createdAt: now, updatedAt: now };
const shared = { id: `pl-${tag}-2`, ownerId: b.id, name: "Shared", tracksJson: "[]", isPublic: true, createdAt: now, updatedAt: now };
const broken = { id: `pl-${tag}-3`, ownerId: a.id, name: "Broken", tracksJson: "not json", createdAt: now, updatedAt: now };

beforeAll(async () => {
  await app.register(playlistsRoutes);
  await app.register(friendsRoutes);
  await app.ready();
  for (const p of people)
    await db.insert(users).values({
      id: p.id,
      username: p.username,
      passwordHash: "x",
      display: p.username,
      pfp: "",
      badges: "[]",
      createdAt: now,
      updatedAt: now,
    });
  await db.insert(playlists).values([mine, shared, broken]);
  await db.insert(playlistCollaborators).values([
    { playlistId: shared.id, userId: a.id, addedAt: now },
    { playlistId: shared.id, userId: c.id, addedAt: now },
  ]);
  await db.insert(friends).values([
    { userOneId: a.id, userTwoId: b.id, status: "accepted", createdAt: now },
    { userOneId: c.id, userTwoId: a.id, status: "pending", createdAt: now },
  ]);
});

afterAll(async () => {
  const ids = people.map((p) => p.id);
  await db.delete(friends).where(or(inArray(friends.userOneId, ids), inArray(friends.userTwoId, ids)));
  await db.delete(playlistCollaborators).where(eq(playlistCollaborators.playlistId, shared.id));
  await db.delete(playlists).where(inArray(playlists.id, [mine.id, shared.id, broken.id]));
  await db.delete(users).where(inArray(users.id, ids));
  for (const id of ids) invalidateUser(id);
  await app.close();
});

const brief = (p: { id: string; username: string }) => ({ userId: p.id, username: p.username, display: p.username, pfp: "" });

test("the playlist list is the same JSON the object form produced", async () => {
  const res = await app.inject({ method: "GET", url: "/api/playlists", headers: as(a) });
  expect(res.statusCode).toBe(200);
  expect(res.headers["content-type"]).toBe("application/json; charset=utf-8");
  const expected = [
    { id: mine.id, ownerId: a.id, name: mine.name, tracks, isPublic: false, collaborators: [], createdAt: now, updatedAt: now },
    { id: shared.id, ownerId: b.id, name: "Shared", tracks: [], isPublic: true, collaborators: [brief(a), brief(c)], createdAt: now, updatedAt: now },
    { id: broken.id, ownerId: a.id, name: "Broken", tracks: [], isPublic: false, collaborators: [], createdAt: now, updatedAt: now },
  ];
  const got = (JSON.parse(res.body) as { playlists: { id: string }[] }).playlists.sort((x, y) => x.id.localeCompare(y.id));
  // Compared as strings so key order is checked too.
  expect(JSON.stringify(got)).toBe(JSON.stringify(expected));

  const one = await app.inject({ method: "GET", url: `/api/playlists/${mine.id}`, headers: as(a) });
  expect(one.body).toBe(JSON.stringify({ playlist: expected[0] }));
});

test("the friends list sorts each row into friends, incoming and outgoing", async () => {
  const res = await app.inject({ method: "GET", url: "/api/friends", headers: as(a) });
  const body = JSON.parse(res.body) as Record<"friends" | "incoming" | "outgoing", { user: unknown; status: string }[]>;
  expect(body.friends.map((f) => f.user)).toEqual([{ id: b.id, username: b.username, display: b.username, pfp: "" }]);
  expect(body.incoming.map((f) => f.user)).toEqual([{ id: c.id, username: c.username, display: c.username, pfp: "" }]);
  expect(body.outgoing).toEqual([]);
});

// A loopback address is refused before any fetch, so this needs no network.
test("a public playlist's name follows the chat link rule", async () => {
  const patch = (id: string, who: { id: string; username: string }, payload: object) =>
    app.inject({ method: "PATCH", url: `/api/playlists/${id}`, headers: as(who), payload });
  const link = "mixes at http://127.0.0.1/x";
  expect((await patch(shared.id, a, { name: link })).statusCode).toBe(400);
  // A private one takes any name, until it is made public.
  expect((await patch(mine.id, a, { name: link })).statusCode).toBe(200);
  expect((await patch(mine.id, a, { isPublic: true })).statusCode).toBe(400);
  expect((await patch(mine.id, a, { name: mine.name, isPublic: true })).statusCode).toBe(200);
});
