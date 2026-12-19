import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { eq, inArray } from "drizzle-orm";
import Fastify from "fastify";
import { db } from "../data/db";
import { pollVotes, polls, users } from "../data/schema";
import { createAccessToken } from "../lib/auth";
import { invalidateUser } from "../lib/userCache";
import { createPoll, pollRoutes, type PollView } from "./polls";

const app = Fastify();
const tag = randomBytes(6).toString("hex");
const people = ["a", "b", "c"].map((n) => ({ id: `poll-test-${n}-${tag}`, username: `pt${n}_${tag}` }));
const [a, b, c] = people;
let pollId = "";

const as = (who: { id: string; username: string }) => ({
  authorization: `Bearer ${createAccessToken(who.id, who.username)}`,
});
const view = async (who: { id: string; username: string }) => {
  const res = await app.inject({ method: "GET", url: `/api/polls/${pollId}`, headers: as(who) });
  return { status: res.statusCode, body: JSON.parse(res.body) as PollView };
};
const vote = async (who: { id: string; username: string }, option: number) => {
  const res = await app.inject({
    method: "POST",
    url: `/api/polls/${pollId}/vote`,
    headers: as(who),
    payload: { option },
  });
  return JSON.parse(res.body) as PollView;
};

beforeAll(async () => {
  await app.register(pollRoutes);
  await app.ready();
  const now = new Date().toISOString();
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
  pollId = await createPoll(a.id, { question: "Tea or coffee?", options: ["Tea", "Coffee"] });
});

afterAll(async () => {
  await db.delete(pollVotes).where(eq(pollVotes.pollId, pollId));
  await db.delete(polls).where(eq(polls.id, pollId));
  await db.delete(users).where(inArray(users.id, people.map((p) => p.id)));
  for (const p of people) invalidateUser(p.id);
  await app.close();
});

// The tally is cached between changes, so each step checks that a vote, a
// changed vote and a close all reach the next viewer, and that the split stays
// hidden from someone who has not voted.
test("each viewer sees the current poll, and the split only after voting", async () => {
  expect((await view(b)).body).toMatchObject({ totalVotes: 0, myVote: null, counts: null, closed: false });

  expect(await vote(a, 1)).toMatchObject({ totalVotes: 1, myVote: 1, counts: [0, 1] });
  expect((await view(b)).body).toMatchObject({ totalVotes: 1, myVote: null, counts: null });

  expect(await vote(b, 0)).toMatchObject({ totalVotes: 2, myVote: 0, counts: [1, 1] });
  expect((await view(a)).body).toMatchObject({ totalVotes: 2, myVote: 1, counts: [1, 1] });

  // Changing your mind moves the vote rather than adding one.
  expect(await vote(a, 0)).toMatchObject({ totalVotes: 2, myVote: 0, counts: [2, 0] });
  expect((await view(c)).body).toMatchObject({ totalVotes: 2, myVote: null, counts: null });

  const closed = await app.inject({ method: "POST", url: `/api/polls/${pollId}/close`, headers: as(a) });
  expect(JSON.parse(closed.body)).toMatchObject({ closed: true, counts: [2, 0] });
  expect((await view(c)).body).toMatchObject({ closed: true, myVote: null, counts: [2, 0] });

  const gone = await app.inject({ method: "DELETE", url: `/api/polls/${pollId}`, headers: as(a) });
  expect(gone.statusCode).toBe(200);
  expect((await view(c)).status).toBe(404);
});
