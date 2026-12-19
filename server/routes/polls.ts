import { FastifyInstance } from "fastify";
import { randomUUID } from "crypto";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../data/db";
import { messages, pollVotes, polls } from "../data/schema";
import { getUserFromAccessToken } from "../lib/auth";
import { broadcast } from "../lib/realtime";
import { PERMISSIONS, can, getEffectivePermissions } from "../lib/permissions";
import { writeAuditEvent } from "../lib/auditLog";
import { canModerateUser } from "../lib/moderationHierarchy";
import { LruCache } from "../lib/userCache";

export const MAX_QUESTION_LEN = 200;
export const MAX_OPTION_LEN = 80;
export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 10;

export interface PollDraft {
  question: string;
  options: string[];
}

/**
 * Validates a client-supplied poll. Returns null for anything unusable so the
 * caller can treat "no poll" and "bad poll" the same way the other message
 * payloads do.
 *
 * Options are trimmed and de-duplicated: two identical labels would render as
 * indistinguishable rows that split the vote for no reason.
 */
export function sanitizePollDraft(input: unknown): PollDraft | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as { question?: unknown; options?: unknown };

  const question = String(raw.question ?? "").trim();
  if (!question || question.length > MAX_QUESTION_LEN) return null;

  if (!Array.isArray(raw.options)) return null;
  const seen = new Set<string>();
  const options: string[] = [];
  for (const opt of raw.options) {
    const label = String(opt ?? "").trim();
    if (!label || label.length > MAX_OPTION_LEN) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    options.push(label);
    if (options.length > MAX_OPTIONS) return null;
  }
  if (options.length < MIN_OPTIONS) return null;

  return { question, options };
}

/** Inserts the poll row and returns its id. The caller attaches that id to the
 * message it is creating, so a poll never exists without a message pointing at
 * it. */
export async function createPoll(
  userId: string,
  draft: PollDraft,
): Promise<string> {
  const id = randomUUID();
  await db.insert(polls).values({
    id,
    question: draft.question,
    optionsJson: JSON.stringify(draft.options),
    createdBy: userId,
    createdAt: new Date().toISOString(),
    closedAt: null,
  });
  return id;
}

export interface PollView {
  id: string;
  question: string;
  options: string[];
  closed: boolean;
  createdBy: string;
  totalVotes: number;
  /** The viewer's chosen option index, or null if they haven't voted. */
  myVote: number | null;
  /** Per-option tallies, or null while results are still hidden. */
  counts: number[] | null;
}

/** What every viewer of a poll shares. The viewer's own vote is added per request. */
type PollTally = Omit<PollView, "myVote" | "counts"> & { counts: number[] };

// One vote makes every client in the room ask for the poll again, and each ask
// used to read every vote. The shared part is now built once per change, and a
// viewer adds one primary-key lookup. Keyed by poll id, so user invalidation
// leaves it alone; the vote, close and delete routes below drop the entry.
const tallies = new LruCache<PollTally>("pollTallies", 500, 60_000, Date.now, false);

async function pollTally(pollId: string): Promise<PollTally | null> {
  const hit = tallies.get(pollId);
  if (hit) return hit;

  const [poll] = await db
    .select()
    .from(polls)
    .where(eq(polls.id, pollId))
    .limit(1);
  if (!poll) return null;

  let options: string[] = [];
  try {
    const parsed = JSON.parse(poll.optionsJson);
    if (Array.isArray(parsed)) options = parsed.map((o) => String(o));
  } catch {
    // A corrupt options blob shouldn't take the whole message list down; an
    // empty poll renders as a dead card instead.
  }

  const rows = await db
    .select({ optionIdx: pollVotes.optionIdx, n: sql<number>`count(*)` })
    .from(pollVotes)
    .where(eq(pollVotes.pollId, pollId))
    .groupBy(pollVotes.optionIdx);

  const counts = new Array<number>(options.length).fill(0);
  let totalVotes = 0;
  for (const r of rows) {
    const n = Number(r.n);
    totalVotes += n;
    if (r.optionIdx >= 0 && r.optionIdx < counts.length) counts[r.optionIdx] += n;
  }

  const tally: PollTally = {
    id: poll.id,
    question: poll.question,
    options,
    closed: poll.closedAt != null,
    createdBy: poll.createdBy,
    totalVotes,
    counts,
  };
  tallies.set(pollId, tally);
  return tally;
}

/**
 * Builds the poll as a specific viewer is allowed to see it.
 *
 * Results stay hidden until you vote (or the poll closes), and that rule is
 * enforced here rather than in the client: sending counts down and hiding them
 * in the UI would put the answer in devtools for anyone curious enough to look.
 * The running total is always safe — it conveys participation without leaking
 * the split.
 */
export async function pollView(
  pollId: string,
  viewerId: string | null,
): Promise<PollView | null> {
  const tally = await pollTally(pollId);
  if (!tally) return null;

  let myVote: number | null = null;
  if (viewerId) {
    const [mine] = await db
      .select({ optionIdx: pollVotes.optionIdx })
      .from(pollVotes)
      .where(and(eq(pollVotes.pollId, pollId), eq(pollVotes.userId, viewerId)))
      .limit(1);
    if (mine) myVote = mine.optionIdx;
  }

  const revealed = tally.closed || myVote !== null;

  return {
    id: tally.id,
    question: tally.question,
    options: tally.options,
    closed: tally.closed,
    createdBy: tally.createdBy,
    totalVotes: tally.totalVotes,
    myVote,
    counts: revealed ? tally.counts : null,
  };
}

/** The room a poll lives in, so a vote can be broadcast to the right channel.
 * Polls are always attached to exactly one message. Served by the partial
 * messages_poll_id_idx; the equality on poll_id is what lets SQLite use it. */
async function roomForPoll(pollId: string): Promise<string | null> {
  const [row] = await db
    .select({ room: messages.room })
    .from(messages)
    .where(eq(messages.pollId, pollId))
    .limit(1);
  return row?.room ?? null;
}

export async function pollRoutes(fastify: FastifyInstance) {
  fastify.get("/api/polls/:id", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const { id } = req.params as { id: string };
    const view = await pollView(id, me.id);
    if (!view) return reply.status(404).send({ error: "Poll not found" });
    return reply.send(view);
  });

  fastify.post(
    "/api/polls/:id/vote",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const me = await getUserFromAccessToken(req);
      if (!me) return reply.status(401).send({ error: "Unauthorized" });
      const { id } = req.params as { id: string };
      const { option } = (req.body as { option?: number }) ?? {};

      const [poll] = await db
        .select()
        .from(polls)
        .where(eq(polls.id, id))
        .limit(1);
      if (!poll) return reply.status(404).send({ error: "Poll not found" });
      if (poll.closedAt)
        return reply.status(409).send({ error: "This poll is closed" });

      let optionCount = 0;
      try {
        const parsed = JSON.parse(poll.optionsJson);
        if (Array.isArray(parsed)) optionCount = parsed.length;
      } catch {
        /* falls through to the range check below */
      }
      if (
        typeof option !== "number" ||
        !Number.isInteger(option) ||
        option < 0 ||
        option >= optionCount
      )
        return reply.status(400).send({ error: "Invalid option" });

      // Single-choice: the (poll_id, user_id) primary key means changing your
      // mind is an update, never a second row.
      await db
        .insert(pollVotes)
        .values({
          pollId: id,
          userId: me.id,
          optionIdx: option,
          votedAt: new Date().toISOString(),
        })
        .onConflictDoUpdate({
          target: [pollVotes.pollId, pollVotes.userId],
          set: { optionIdx: option, votedAt: new Date().toISOString() },
        });

      tallies.delete(id);
      const view = await pollView(id, me.id);
      const room = await roomForPoll(id);
      // Carries the running total and the closed flag, which are the same for
      // everyone and safe to show before voting, so a client that has not voted
      // can update without asking. The split is not in here: every recipient's
      // view of it differs depending on whether they have voted, so a client
      // that may see it still refetches.
      if (room)
        broadcast(room, {
          type: "poll_update",
          pollId: id,
          totalVotes: view?.totalVotes,
          closed: view?.closed,
        });

      return reply.send(view);
    },
  );

  fastify.post("/api/polls/:id/close", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const { id } = req.params as { id: string };

    const [poll] = await db
      .select()
      .from(polls)
      .where(eq(polls.id, id))
      .limit(1);
    if (!poll) return reply.status(404).send({ error: "Poll not found" });
    if (poll.closedAt)
      return reply.status(409).send({ error: "Already closed" });

    const perms = await getEffectivePermissions(me);
    const isOwner = poll.createdBy === me.id;
    if (!isOwner && !can(perms, PERMISSIONS.MANAGE_POLLS))
      return reply.status(403).send({ error: "Not allowed to close this poll" });
    const staffAction = !isOwner && can(perms, PERMISSIONS.MANAGE_POLLS);
    if (staffAction) {
      const targetAccess = await canModerateUser(me, poll.createdBy);
      if (!targetAccess.allowed)
        return reply.status(targetAccess.status).send({ error: targetAccess.error });
    }

    await db
      .update(polls)
      .set({ closedAt: new Date().toISOString() })
      .where(eq(polls.id, id));
    tallies.delete(id);

    const view = await pollView(id, me.id);
    const room = await roomForPoll(id);
    if (room)
      broadcast(room, {
        type: "poll_update",
        pollId: id,
        totalVotes: view?.totalVotes,
        closed: view?.closed,
      });

    if (staffAction)
      await writeAuditEvent({
        type: "poll.closed",
        actor: { id: me.id, username: me.username },
        target: { label: `${poll.question} (${id})` },
        at: new Date().toISOString(),
      });

    return reply.send(view);
  });

  fastify.delete("/api/polls/:id", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const { id } = req.params as { id: string };

    const [poll] = await db
      .select()
      .from(polls)
      .where(eq(polls.id, id))
      .limit(1);
    if (!poll) return reply.status(404).send({ error: "Poll not found" });

    const perms = await getEffectivePermissions(me);
    const isOwner = poll.createdBy === me.id;
    if (!isOwner && !can(perms, PERMISSIONS.MANAGE_POLLS))
      return reply.status(403).send({ error: "Not allowed to delete this poll" });
    const staffAction = !isOwner && can(perms, PERMISSIONS.MANAGE_POLLS);
    if (staffAction) {
      const targetAccess = await canModerateUser(me, poll.createdBy);
      if (!targetAccess.allowed)
        return reply.status(targetAccess.status).send({ error: targetAccess.error });
    }

    const room = await roomForPoll(id);

    // Done by hand rather than leaning on the ON DELETE clauses: this database
    // never sets PRAGMA foreign_keys = ON (see server/data/db.ts), so SQLite
    // records those rules but never enforces them. Relying on the cascade here
    // would strand the votes and leave the message pointing at a poll that no
    // longer exists, which renders as a permanently broken card.
    await db.delete(pollVotes).where(eq(pollVotes.pollId, id));
    await db
      .update(messages)
      .set({ pollId: null })
      .where(eq(messages.pollId, id));
    await db.delete(polls).where(eq(polls.id, id));
    tallies.delete(id);

    // No total: the card refetches, gets a 404 and shows the poll as gone.
    if (room) broadcast(room, { type: "poll_update", pollId: id });

    if (staffAction)
      await writeAuditEvent({
        type: "poll.deleted",
        actor: { id: me.id, username: me.username },
        target: { label: `${poll.question} (${id})` },
        at: new Date().toISOString(),
      });

    return reply.send({ ok: true });
  });
}
