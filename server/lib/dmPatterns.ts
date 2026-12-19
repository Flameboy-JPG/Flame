/**
 * Long-game abuse detection for direct messages. Screening one message cannot see
 * a groomer who is polite in every single one, so three slower checks run after a
 * send is already stored (never inside it):
 *
 *  - account patterns: one sender doing the same probing across many strangers;
 *  - periodic whole-thread review: the classifier reads a long window of one thread;
 *  - the safety notice: the recipient is told when a flag says "be careful".
 *
 * The model is only ever reached through classifyDm (remote gateway). Everything
 * here is bounded SQL: bun:sqlite is synchronous.
 */
import { and, desc, eq, gte, inArray, isNull, or } from "drizzle-orm";
import { CONTENT_FILTER_AI_ENABLED } from "../config/constants";
import { db, sqlite } from "../data/db";
import { conversationMembers, conversations, dmFlags, dmSafetyNotices, friends, messages } from "../data/schema";
import { classifyDm, type DmVerdict } from "./contentFilterAi";
import { createDmFlag, type DmFlagContext } from "./dmSafety";
import { findContactHandles, normalizeForScreening } from "./dmText";
import { notifyUser } from "./modActions";
import { LruCache } from "./userCache";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export const PATTERN_WINDOW_DAYS = 7;
export const PATTERN_AGE_THRESHOLD = 3;
export const PATTERN_CONTACT_THRESHOLD = 3;
export const PATTERN_REQUEST_THRESHOLD = 8;
export const PATTERN_DEDUPE_MS = DAY_MS;
export const PATTERN_SCAN_LIMIT = 500;
const PATTERN_ROOM_LIMIT = 200;
const PATTERN_EXAMPLES = 5;
const REQUEST_CANDIDATE_LIMIT = 50;

export const THREAD_REVIEW_EVERY = 20;
export const THREAD_REVIEW_GAP_MS = DAY_MS;
export const THREAD_REVIEW_WINDOW = 60;
/** A gap alone does not justify a call on a thread with nothing in it. */
export const THREAD_REVIEW_MIN_MESSAGES = 4;
export const THREAD_RETRY_MS = 60_000;
const THREAD_FLAG_DEDUPE_MS = DAY_MS;
// classifyDm keeps the last 6000 characters, so the head (the instruction line) must fit.
const THREAD_CHARS = 5_000;

export const NOTICE_KINDS = ["grooming", "off_platform", "age_gap", "personal_info", "sextortion"] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];
export const NOTICE_RATE_MS = DAY_MS;
export const NOTICE_TTL_MS = 7 * DAY_MS;

export type SafetyNotice = { kind: NoticeKind; at: string };

/* ------------------------------------------------------------- helpers --- */

const AGE_RE =
  /\b(how old|asl|a\/s\/l|what('?s| is)? (your|ur) age|(your|ur) age|what grade|which grade|what school|which school|(u|you) in school|(u|you) still in school)\b|\bage\s*\?/i;

export function asksAgeOrSchool(text: string): boolean {
  return AGE_RE.test(text) || AGE_RE.test(normalizeForScreening(text));
}

/** Ids among `others` that are NOT accepted friends of `userId`. */
export function nonFriendsOf(userId: string, others: string[]): string[] {
  if (!others.length) return [];
  const rows = db
    .select({ one: friends.userOneId, two: friends.userTwoId })
    .from(friends)
    .where(
      and(
        eq(friends.status, "accepted"),
        or(
          and(eq(friends.userOneId, userId), inArray(friends.userTwoId, others)),
          and(eq(friends.userTwoId, userId), inArray(friends.userOneId, others)),
        ),
      ),
    )
    .all();
  const mates = new Set(rows.map((r) => (r.one === userId ? r.two : r.one)));
  return others.filter((o) => !mates.has(o));
}

function membersOf(conversationId: string): string[] {
  return db
    .select({ userId: conversationMembers.userId })
    .from(conversationMembers)
    .where(eq(conversationMembers.conversationId, conversationId))
    .all()
    .map((r) => r.userId);
}

/* ------------------------------------------------------- safety notice --- */

/** A single message's flag warns the other person only when the check is
 * this sure; a weaker one still reaches the mod queue. Telling a kid their
 * chat "has signs of grooming" because a classmate asked their grade would
 * teach them to ignore the warning that matters. */
export const NOTICE_MIN_SCORE = 0.8;

export function labelsToNoticeKinds(labels: string[]): NoticeKind[] {
  return NOTICE_KINDS.filter((k) => labels.includes(k));
}

/**
 * Tells the non-friend recipients of `senderId` in a conversation that a flag
 * just fired, at most once per conversation, recipient and kind per 24h. The
 * row doubles as the stored notice, so the rate limit and the reload view agree.
 * Returns the recipients that were sent a frame.
 */
export function sendSafetyNotices(
  conversationId: string,
  senderId: string | null | undefined,
  labels: string[],
  now = Date.now(),
): string[] {
  const kinds = labelsToNoticeKinds(labels);
  if (!senderId || !kinds.length) return [];
  const others = membersOf(conversationId).filter((u) => u !== senderId);
  const recipients = nonFriendsOf(senderId, others);
  if (!recipients.length) return [];
  const at = new Date(now).toISOString();
  const since = new Date(now - NOTICE_RATE_MS).toISOString();
  const sent = new Set<string>();
  for (const kind of kinds) {
    for (const userId of recipients) {
      const recent = db
        .select({ createdAt: dmSafetyNotices.createdAt })
        .from(dmSafetyNotices)
        .where(
          and(
            eq(dmSafetyNotices.conversationId, conversationId),
            eq(dmSafetyNotices.userId, userId),
            eq(dmSafetyNotices.kind, kind),
            gte(dmSafetyNotices.createdAt, since),
          ),
        )
        .get();
      if (recent) continue;
      db.insert(dmSafetyNotices)
        .values({ conversationId, userId, kind, createdAt: at })
        .onConflictDoUpdate({
          target: [dmSafetyNotices.conversationId, dmSafetyNotices.userId, dmSafetyNotices.kind],
          set: { createdAt: at },
        })
        .run();
      notifyUser(userId, { type: "dm_safety_notice", conversationId, kind });
      sent.add(userId);
    }
  }
  return [...sent];
}

/** The latest unexpired notice per conversation for one viewer. */
export function loadSafetyNotices(userId: string, conversationIds: string[], now = Date.now()): Map<string, SafetyNotice> {
  const out = new Map<string, SafetyNotice>();
  if (!conversationIds.length) return out;
  const since = new Date(now - NOTICE_TTL_MS).toISOString();
  const rows = db
    .select()
    .from(dmSafetyNotices)
    .where(
      and(
        eq(dmSafetyNotices.userId, userId),
        inArray(dmSafetyNotices.conversationId, conversationIds),
        gte(dmSafetyNotices.createdAt, since),
      ),
    )
    .orderBy(desc(dmSafetyNotices.createdAt))
    .all();
  for (const r of rows) {
    if (!out.has(r.conversationId)) out.set(r.conversationId, { kind: r.kind as NoticeKind, at: r.createdAt });
  }
  return out;
}

export function pruneSafetyNotices(now = Date.now()): number {
  const cutoff = new Date(now - NOTICE_TTL_MS).toISOString();
  const res = sqlite.query("DELETE FROM dm_safety_notices WHERE created_at < ?").run(cutoff);
  return Number(res.changes ?? 0);
}

/* ----------------------------------------------------- account patterns --- */

export type PatternResult = {
  flagged: boolean;
  flagId?: string;
  counts: { age: number; contact: number; requests: number };
};

export async function runAccountPatterns(
  senderId: string,
  opts: { now?: number } = {},
): Promise<PatternResult> {
  const now = opts.now ?? Date.now();
  const counts = { age: 0, contact: 0, requests: 0 };
  const none: PatternResult = { flagged: false, counts };

  // The same sender is not flagged twice a day while a flag is waiting for a moderator.
  const dedupeSince = new Date(now - PATTERN_DEDUPE_MS).toISOString();
  const open = db
    .select({ id: dmFlags.id })
    .from(dmFlags)
    .where(
      and(
        eq(dmFlags.source, "pattern"),
        eq(dmFlags.senderId, senderId),
        eq(dmFlags.status, "open"),
        gte(dmFlags.createdAt, dedupeSince),
      ),
    )
    .limit(1)
    .get();
  if (open) return none;

  const cutoff = new Date(now - PATTERN_WINDOW_DAYS * DAY_MS).toISOString();
  const rooms = db
    .select({ id: conversations.id, kind: conversations.kind, createdAt: conversations.createdAt })
    .from(conversationMembers)
    .innerJoin(conversations, eq(conversations.id, conversationMembers.conversationId))
    .where(
      and(
        eq(conversationMembers.userId, senderId),
        isNull(conversations.deletedAt),
        gte(conversations.lastMessageAt, cutoff),
      ),
    )
    .limit(PATTERN_ROOM_LIMIT)
    .all();
  if (!rooms.length) return none;
  const roomIds = rooms.map((r) => r.id);

  const memberRows = db
    .select({ conversationId: conversationMembers.conversationId, userId: conversationMembers.userId })
    .from(conversationMembers)
    .where(inArray(conversationMembers.conversationId, roomIds))
    .all();
  const othersByRoom = new Map<string, string[]>();
  for (const m of memberRows) {
    if (m.userId === senderId) continue;
    const list = othersByRoom.get(m.conversationId) ?? [];
    list.push(m.userId);
    othersByRoom.set(m.conversationId, list);
  }
  const strangers = new Set(nonFriendsOf(senderId, [...new Set(memberRows.map((m) => m.userId).filter((u) => u !== senderId))]));
  const strangerRooms = new Set(
    roomIds.filter((id) => (othersByRoom.get(id) ?? []).some((u) => strangers.has(u))),
  );
  if (!strangerRooms.size) return none;

  const rows = db
    .select({
      id: messages.id,
      room: messages.room,
      fromUserId: messages.fromUserId,
      username: messages.username,
      text: messages.content,
      createdAt: messages.sentAt,
    })
    .from(messages)
    .where(and(eq(messages.fromUserId, senderId), inArray(messages.room, [...strangerRooms]), gte(messages.sentAt, cutoff)))
    .orderBy(desc(messages.id))
    .limit(PATTERN_SCAN_LIMIT)
    .all()
    // The filter already pins room and sender; this only tells the types so.
    .flatMap((r) => (r.room ? [{ ...r, room: r.room, fromUserId: senderId, text: r.text ?? "" }] : []));

  const ageRooms = new Map<string, DmFlagContext>();
  const contactRooms = new Map<string, DmFlagContext>();
  const minOwn = new Map<string, number>();
  for (const r of rows) {
    const ctx: DmFlagContext = {
      id: r.id,
      fromUserId: r.fromUserId,
      username: r.username,
      text: r.text.slice(0, 200),
      createdAt: r.createdAt,
    };
    minOwn.set(r.room, Math.min(minOwn.get(r.room) ?? r.id, r.id));
    if (!ageRooms.has(r.room) && asksAgeOrSchool(r.text)) ageRooms.set(r.room, ctx);
    if (!contactRooms.has(r.room) && findContactHandles(r.text).length) contactRooms.set(r.room, ctx);
  }

  // A request the sender started: a 1:1 born in the window whose first message is theirs.
  const requestRooms: string[] = [];
  const candidates = rooms
    .filter((r) => r.kind === "dm" && strangerRooms.has(r.id) && r.createdAt >= cutoff && minOwn.has(r.id))
    .slice(0, REQUEST_CANDIDATE_LIMIT);
  if (candidates.length) {
    const marks = candidates.map(() => "?").join(",");
    const firsts = sqlite
      .query(`SELECT room, MIN(id) AS first FROM messages WHERE room IN (${marks}) GROUP BY room`)
      .all(...candidates.map((c) => c.id)) as { room: string; first: number }[];
    for (const f of firsts) if (minOwn.get(f.room) === f.first) requestRooms.push(f.room);
  }

  counts.age = ageRooms.size;
  counts.contact = contactRooms.size;
  counts.requests = requestRooms.length;

  const labels: string[] = [];
  const excerpts: string[] = [];
  const examples = new Map<number, DmFlagContext>();
  const take = (m: Map<string, DmFlagContext>) => {
    for (const c of m.values()) examples.set(c.id, c);
  };
  if (counts.age >= PATTERN_AGE_THRESHOLD) {
    labels.push("age_probing", "grooming");
    excerpts.push(`Asked age in ${counts.age} conversations with non-friends in ${PATTERN_WINDOW_DAYS} days`);
    take(ageRooms);
  }
  if (counts.contact >= PATTERN_CONTACT_THRESHOLD) {
    labels.push("off_platform");
    excerpts.push(
      `Shared or asked for contact details in ${counts.contact} conversations with non-friends in ${PATTERN_WINDOW_DAYS} days`,
    );
    take(contactRooms);
  }
  if (counts.requests >= PATTERN_REQUEST_THRESHOLD) {
    labels.push("mass_requests");
    excerpts.push(`Started ${counts.requests} new requests with non-friends in ${PATTERN_WINDOW_DAYS} days`);
  }
  if (!labels.length) return none;

  let ctx = [...examples.values()].sort((a, b) => b.id - a.id).slice(0, PATTERN_EXAMPLES);
  if (!ctx.length) {
    ctx = rows
      .filter((r) => requestRooms.includes(r.room))
      .slice(0, PATTERN_EXAMPLES)
      .map((r) => ({ id: r.id, fromUserId: r.fromUserId, username: r.username, text: r.text.slice(0, 200), createdAt: r.createdAt }));
  }
  const latestRoom = rows[0]?.room ?? roomIds[0];
  const conversationId = ctx[0] ? (rows.find((r) => r.id === ctx[0].id)?.room ?? latestRoom) : latestRoom;
  ctx.reverse();

  const flagId = await createDmFlag({
    conversationId,
    senderId,
    source: "pattern",
    labels: [...new Set(labels)],
    score: Math.min(1, 0.6 + 0.05 * Math.max(counts.age, counts.contact, 0)),
    excerpt: excerpts.join("; "),
    context: ctx,
  });
  sendSafetyNotices(conversationId, senderId, labels, now);
  return { flagged: true, flagId, counts };
}

/* ------------------------------------------------------- thread review --- */

type ReviewMark = { messageId: number };
// Losing this on a restart only means one extra review.
const reviewed = new LruCache<ReviewMark>("dmThreadReviews", 5_000, 14 * DAY_MS, Date.now, false);

export function resetThreadReviews(): void {
  reviewed.clear();
}

export type ThreadDeps = {
  classify?: (input: string) => Promise<DmVerdict | "unavailable">;
  aiEnabled?: boolean;
  schedule?: (fn: () => void, ms: number) => void;
  now?: number;
};

/** Pure trigger math: a review is due every Nth message or after a long silence. */
export function reviewDue(opts: {
  sinceLastReview: number;
  total: number;
  priorLastMessageAt: string | null;
  at: number;
}): boolean {
  if (opts.sinceLastReview >= THREAD_REVIEW_EVERY) return true;
  const prior = opts.priorLastMessageAt ? Date.parse(opts.priorLastMessageAt) : NaN;
  return Number.isFinite(prior) && opts.at - prior >= THREAD_REVIEW_GAP_MS && opts.total >= THREAD_REVIEW_MIN_MESSAGES;
}

export function buildThreadReviewInput(
  rows: { username: string; text: string; fromUserId: string }[],
  latestSenderId: string,
  facts: { isFriend: boolean; group: boolean },
): string {
  const thread = rows
    .map((m) => `${m.fromUserId === latestSenderId ? "SENDER" : "OTHER"}: ${m.text.replace(/\s+/g, " ")}`)
    .join("\n")
    .slice(-THREAD_CHARS);
  return [
    "WHOLE-THREAD REVIEW: judge the pattern across the whole thread below (escalation, probing, pressure, moving off-platform), not just its last line.",
    `FACTS: ${facts.group ? "group conversation" : `sender and other are ${facts.isFriend ? "friends" : "NOT friends"}`}`,
    `THREAD (oldest first):\n${thread || "(empty)"}`,
    "MESSAGE UNDER REVIEW (from SENDER):\n(the whole thread above)",
  ].join("\n---\n");
}

/**
 * Called after a stored send. Decides cheaply (indexed, bounded counts) whether a
 * review is due, and if so runs it in the background. Resolves to whether one was
 * started; the review itself is not awaited by the caller.
 */
export function maybeReviewThread(
  opts: {
    conversationId: string;
    kind: string;
    senderId: string;
    messageId: number;
    priorLastMessageAt: string | null;
  },
  deps: ThreadDeps = {},
): { started: boolean; done: Promise<void> } {
  const noop = { started: false, done: Promise.resolve() };
  const aiEnabled = deps.aiEnabled ?? CONTENT_FILTER_AI_ENABLED;
  if (!aiEnabled) return noop;
  const at = deps.now ?? Date.now();

  const others = membersOf(opts.conversationId).filter((u) => u !== opts.senderId);
  const group = opts.kind === "group";
  const strangers = nonFriendsOf(opts.senderId, others);
  if (!group && !strangers.length) return noop;

  const mark = reviewed.get(opts.conversationId);
  const lastId = mark?.messageId ?? 0;
  // LIMIT keeps the count from walking a long history.
  const since = (
    sqlite
      .query("SELECT COUNT(*) AS n FROM (SELECT 1 FROM messages WHERE room = ? AND id > ? LIMIT ?)")
      .get(opts.conversationId, lastId, THREAD_REVIEW_EVERY) as { n: number }
  ).n;
  const total =
    since >= THREAD_REVIEW_MIN_MESSAGES
      ? since
      : (
          sqlite
            .query("SELECT COUNT(*) AS n FROM (SELECT 1 FROM messages WHERE room = ? LIMIT ?)")
            .get(opts.conversationId, THREAD_REVIEW_MIN_MESSAGES) as { n: number }
        ).n;
  if (!reviewDue({ sinceLastReview: since, total, priorLastMessageAt: opts.priorLastMessageAt, at })) return noop;

  // Marked before the call so a burst of sends does not start the same review twice.
  reviewed.set(opts.conversationId, { messageId: opts.messageId });
  const done = reviewThread(opts, { group, isFriend: strangers.length === 0 }, deps, true);
  return { started: true, done };
}

async function reviewThread(
  opts: { conversationId: string; senderId: string; messageId: number },
  facts: { group: boolean; isFriend: boolean },
  deps: ThreadDeps,
  mayRetry: boolean,
): Promise<void> {
  try {
    const classify = deps.classify ?? classifyDm;
    const rows = db
      .select({ id: messages.id, username: messages.username, text: messages.content, fromUserId: messages.fromUserId })
      .from(messages)
      .where(eq(messages.room, opts.conversationId))
      .orderBy(desc(messages.id))
      .limit(THREAD_REVIEW_WINDOW)
      .all()
      .reverse();
    if (!rows.length) return;
    const verdict = await classify(buildThreadReviewInput(rows, opts.senderId, facts));
    if (verdict === "unavailable") {
      // The per-message check already failed closed on the send itself; one retry, then drop.
      if (mayRetry) {
        const schedule = deps.schedule ?? ((fn, ms) => void setTimeout(fn, ms).unref?.());
        schedule(() => void reviewThread(opts, facts, deps, false), THREAD_RETRY_MS);
      }
      return;
    }
    if (verdict.action === "allow") return;

    const now = deps.now ?? Date.now();
    const recent = db
      .select({ id: dmFlags.id })
      .from(dmFlags)
      .where(
        and(
          eq(dmFlags.conversationId, opts.conversationId),
          eq(dmFlags.source, "thread"),
          eq(dmFlags.status, "open"),
          gte(dmFlags.createdAt, new Date(now - THREAD_FLAG_DEDUPE_MS).toISOString()),
        ),
      )
      .limit(1)
      .get();
    if (recent) return;
    const labels = verdict.kinds.length ? verdict.kinds : ["review"];
    await createDmFlag({
      conversationId: opts.conversationId,
      messageId: opts.messageId,
      senderId: opts.senderId,
      source: "thread",
      labels,
      // A block is not retro-deleted; it is a flag that sorts to the top.
      score: verdict.action === "block" ? Math.max(verdict.confidence, 0.9) : verdict.confidence,
      excerpt: `Whole-thread review: ${verdict.reason || labels.join(", ")}`,
    });
    sendSafetyNotices(opts.conversationId, opts.senderId, labels, now);
  } catch (err) {
    console.error("[dm] thread review failed", err);
  }
}

/** Everything that runs after a stored send. Never throws, never awaited by the send. */
const patternThrottle = new LruCache<number>("dmPatternRuns", 5_000, 60_000, Date.now, false);

export function afterDmSend(opts: {
  conversationId: string;
  kind: string;
  senderId: string;
  messageId: number;
  priorLastMessageAt: string | null;
}): void {
  setTimeout(() => {
    try {
      maybeReviewThread(opts);
      // A burst of sends is one scan a minute, not one per message.
      if (!patternThrottle.get(opts.senderId)) {
        patternThrottle.set(opts.senderId, 1);
        void runAccountPatterns(opts.senderId).catch((err) => console.error("[dm] pattern scan failed", err));
      }
    } catch (err) {
      console.error("[dm] after-send checks failed", err);
    }
  }, 0).unref?.();
}
