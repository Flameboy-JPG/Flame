import type { FastifyInstance, FastifyReply } from "fastify";
import { randomBytes, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { and, desc, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { db, sqlite } from "../data/db";
import {
  conversationMembers,
  conversations,
  dmDeclines,
  friends,
  messageReactions,
  messages,
  userBlocks,
  users,
} from "../data/schema";
import {
  DM_DECLINE_COOLDOWN_DAYS,
  DM_GROUP_MAX_MEMBERS,
  DM_MESSAGE_MAX,
} from "../config/constants";
import { getUserFromAccessToken } from "../lib/auth";
import { requireActor, type Actor } from "../lib/requireActor";
import { MODERATOR_PERMISSIONS, PERMISSIONS, can, getEffectiveBadges, getEffectivePermissions } from "../lib/permissions";
import { scanImageForLinks } from "../lib/imageLinkScan";
import { checkChatAccess } from "../lib/chatAccess";
import { DM_ERR, anyDmsDisabled, currentDmAccess, dmAccessDenial, dmOpenTo, checkGroup, checkOpen, checkSend, takeSendToken, type DmDecision } from "../lib/dmGate";
import { createDmFlag, DM_LINK_REASON, keepDeletedDm, pruneDmFlags, screenDm, type DmScreenResult } from "../lib/dmSafety";
import { afterDmSend, loadSafetyNotices, NOTICE_MIN_SCORE, pruneSafetyNotices, sendSafetyNotices, type SafetyNotice } from "../lib/dmPatterns";
import { dmTier, getTrust, trustHint, type TrustTier } from "../lib/trust";
import { storeSentMessage, type StoredMessage } from "../lib/sendMessage";
import { neutralizeHeadings } from "../lib/messageLimits";
import { extractLinks } from "../lib/linkAllow";
import { notifyUser } from "../lib/modActions";
import { extFor, magicBytesOk, moderateUpload, rejectionFor } from "../lib/imageModeration";
import { shrinkChatImage } from "../lib/chatImage";
import { reactionsForMessages } from "./chat";
import { resolveGiphyGif } from "./giphy";

export const DM_NAME_MAX = 64;
export const DM_REPORT_REASON_MAX = 500;
export const DM_PAGE_DEFAULT = 50;
export const DM_PAGE_MAX = 100;
export const DM_LIST_MAX = 200;
export const DM_UPLOAD_MAX_BYTES = 5 * 1024 * 1024;
/** Stricter than the channel upload threshold (0.55): a DM is private, so nobody else will report it. */
export const DM_IMAGE_BLOCK = 0.3;
/** An image scoring above this but under the block line is sent and goes to the review queue. */
export const DM_IMAGE_FLAG = 0.15;
export const DM_TYPING_GAP_MS = 3_000;
/** Messages a sender may post into a request the other side has not accepted. */
export const DM_PENDING_MESSAGE_CAP = 3;
export const DM_PENDING_CAP_ERROR = "Wait for them to accept your request.";
export const DM_JOB_INTERVAL_MS = 6 * 60 * 60 * 1000;

const DM_CONTEXT = 12;
const PRUNE_BATCH = 500;

type Member = {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string;
  badges: string[];
};

export type DmConversation = {
  id: string;
  kind: string;
  name: string | null;
  ownerId: string | null;
  members: Member[];
  lastMessageAt: string | null;
  lastMessage: { text: string; fromUserId: string; createdAt: string } | null;
  unread: number;
  request: "incoming" | "outgoing" | null;
  safetyNotice: SafetyNotice | null;
};

function parseBadges(raw: string): string[] {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((b): b is string => typeof b === "string") : [];
  } catch {
    return [];
  }
}

/** A live, non-deleted conversation the user belongs to, or null (the same answer for "no such id"). */
function loadMembership(conversationId: string, userId: string) {
  const row = db
    .select({
      id: conversations.id,
      kind: conversations.kind,
      name: conversations.name,
      ownerId: conversations.ownerId,
      accepted: conversationMembers.accepted,
      joinedAt: conversationMembers.joinedAt,
      hiddenAt: conversationMembers.hiddenAt,
    })
    .from(conversationMembers)
    .innerJoin(conversations, eq(conversations.id, conversationMembers.conversationId))
    .where(
      and(
        eq(conversationMembers.conversationId, conversationId),
        eq(conversationMembers.userId, userId),
        isNull(conversations.deletedAt),
      ),
    )
    .limit(1)
    .get();
  return row ?? null;
}

function memberIdsOf(conversationId: string): string[] {
  return db
    .select({ userId: conversationMembers.userId })
    .from(conversationMembers)
    .where(eq(conversationMembers.conversationId, conversationId))
    .all()
    .map((r) => r.userId);
}

/** Builds the per-viewer view of each conversation, in the order of `ids`. */
function buildConversations(viewerId: string, ids: string[]): DmConversation[] {
  if (!ids.length) return [];
  const convRows = db.select().from(conversations).where(inArray(conversations.id, ids)).all();
  const memberRows = db
    .select({
      conversationId: conversationMembers.conversationId,
      accepted: conversationMembers.accepted,
      lastReadAt: conversationMembers.lastReadAt,
      id: users.id,
      username: users.username,
      display: users.display,
      pfp: users.pfp,
      badges: users.badges,
    })
    .from(conversationMembers)
    .innerJoin(users, eq(users.id, conversationMembers.userId))
    .where(inArray(conversationMembers.conversationId, ids))
    .all();

  const marks = ids.map(() => "?").join(",");
  const lastRows = sqlite
    .query(
      `SELECT room, content, image_url AS imageUrl, from_user_id AS fromUserId, sent_at AS sentAt
       FROM messages WHERE id IN (SELECT MAX(id) FROM messages WHERE room IN (${marks}) GROUP BY room)`,
    )
    .all(...ids) as { room: string; content: string; imageUrl: string | null; fromUserId: string; sentAt: string }[];
  const unreadRows = sqlite
    .query(
      `SELECT m.room AS room, COUNT(*) AS n FROM messages m
       JOIN conversation_members cm ON cm.conversation_id = m.room AND cm.user_id = ?
       WHERE m.room IN (${marks}) AND m.from_user_id != ?
         AND (cm.last_read_at IS NULL OR m.sent_at > cm.last_read_at)
       GROUP BY m.room`,
    )
    .all(viewerId, ...ids, viewerId) as { room: string; n: number }[];
  const last = new Map(lastRows.map((r) => [r.room, r]));
  const unread = new Map(unreadRows.map((r) => [r.room, Number(r.n)]));

  const notices = loadSafetyNotices(viewerId, ids);
  const byId = new Map(convRows.map((c) => [c.id, c]));
  const out: DmConversation[] = [];
  for (const id of ids) {
    const c = byId.get(id);
    if (!c) continue;
    const rows = memberRows.filter((m) => m.conversationId === id);
    const mine = rows.find((m) => m.id === viewerId);
    let request: DmConversation["request"] = null;
    if (mine && !mine.accepted) request = "incoming";
    else if (c.kind === "dm" && rows.some((m) => m.id !== viewerId && !m.accepted)) request = "outgoing";
    const l = last.get(id);
    out.push({
      id: c.id,
      kind: c.kind,
      name: c.name,
      ownerId: c.ownerId,
      members: rows.map((m) => ({
        id: m.id,
        username: m.username,
        displayName: m.display,
        avatarUrl: m.pfp,
        badges: parseBadges(m.badges),
      })),
      lastMessageAt: c.lastMessageAt,
      lastMessage: l
        ? { text: l.content || (l.imageUrl ? "Sent an image" : ""), fromUserId: l.fromUserId, createdAt: l.sentAt }
        : null,
      unread: unread.get(id) ?? 0,
      request,
      safetyNotice: notices.get(id) ?? null,
    });
  }
  return out;
}

function pushConversation(conversationId: string, only?: string[]) {
  for (const uid of only ?? memberIdsOf(conversationId)) {
    const [conv] = buildConversations(uid, [conversationId]);
    if (conv) notifyUser(uid, { type: "dm_conversation", conversation: conv });
  }
}

async function serializeMessages(rows: StoredMessage[]) {
  const rx = await reactionsForMessages(rows.map((r) => r.id));
  return rows.map((r) => ({ ...r, reactions: rx.get(r.id) ?? [] }));
}

function toMessage(row: StoredMessage) {
  return { ...row, reactions: [] };
}

/** ~12 messages, both sides, oldest first: the classifier judges one message
 * by the thread it sits in (grooming only shows across messages). */
function recentContext(conversationId: string, senderId: string, excludeId?: number) {
  const rows = db
    .select({ username: messages.username, text: messages.content, from: messages.fromUserId, createdAt: messages.sentAt })
    .from(messages)
    .where(
      excludeId === undefined
        ? eq(messages.room, conversationId)
        : and(eq(messages.room, conversationId), lt(messages.id, excludeId)),
    )
    .orderBy(desc(messages.id))
    .limit(DM_CONTEXT)
    .all();
  return rows
    .reverse()
    .map((r) => ({ username: r.username, text: r.text, fromSender: r.from === senderId, createdAt: r.createdAt }));
}

/** Friends with every other member (a group is friends-only anyway). Kept here
 * because dmGate's helper is private; this only feeds the screening prompt. */
async function screenFacts(conversationId: string, senderId: string) {
  const others = memberIdsOf(conversationId).filter((u) => u !== senderId);
  let isFriend = others.length > 0;
  for (const o of others) {
    const [row] = await db
      .select({ id: friends.id })
      .from(friends)
      .where(
        and(
          eq(friends.status, "accepted"),
          or(
            and(eq(friends.userOneId, senderId), eq(friends.userTwoId, o)),
            and(eq(friends.userOneId, o), eq(friends.userTwoId, senderId)),
          ),
        ),
      )
      .limit(1);
    if (!row) isFriend = false;
  }
  const conv = db.select({ createdAt: conversations.createdAt }).from(conversations).where(eq(conversations.id, conversationId)).get();
  const born = conv ? Date.parse(conv.createdAt) : NaN;
  const conversationAgeHours = Number.isFinite(born) ? Math.max(0, (Date.now() - born) / 3_600_000) : undefined;
  return { isFriend, conversationAgeHours };
}

function deny(reply: FastifyReply, d: Extract<DmDecision, { ok: false }>) {
  return reply.status(d.status).send({ error: d.error });
}

/** A ban or active timeout stops DMs as it stops channel posts. */
async function chatBlocked(me: Actor, req: Parameters<typeof checkChatAccess>[1], reply: FastifyReply) {
  const blocked = await checkChatAccess(me.id, req);
  if (blocked) {
    reply.status(403).send({ error: "You are banned from chat", reason: blocked.reason });
    return true;
  }
  const [row] = await db
    .select({ until: users.chatMutedUntil })
    .from(users)
    .where(eq(users.id, me.id))
    .limit(1);
  if (row?.until && new Date(row.until).getTime() > Date.now()) {
    reply.status(403).send({ error: "You are timed out" });
    return true;
  }
  return false;
}

function tierFor(trust: Parameters<typeof dmTier>[0]): TrustTier {
  return dmTier(trust);
}

/** Everyone in a block relationship with `userId`, in either direction. */
function blockRelatedIds(userId: string): Set<string> {
  const rows = db
    .select({ a: userBlocks.blockerId, b: userBlocks.blockedId })
    .from(userBlocks)
    .where(or(eq(userBlocks.blockerId, userId), eq(userBlocks.blockedId, userId)))
    .all();
  return new Set(rows.map((r) => (r.a === userId ? r.b : r.a)));
}

/** True when `meId` has used up the messages allowed into a request the peer has not accepted. */
function pendingCapHit(conversationId: string, meId: string): boolean {
  const rows = db
    .select({ userId: conversationMembers.userId, accepted: conversationMembers.accepted })
    .from(conversationMembers)
    .where(eq(conversationMembers.conversationId, conversationId))
    .all();
  const mine = rows.find((r) => r.userId === meId);
  if (!mine?.accepted || !rows.some((r) => r.userId !== meId && !r.accepted)) return false;
  const [row] = db
    .select({ n: sql<number>`count(*)` })
    .from(messages)
    .where(and(eq(messages.room, conversationId), eq(messages.fromUserId, meId)))
    .all();
  return Number(row?.n ?? 0) >= DM_PENDING_MESSAGE_CAP;
}

/** Members who may be told what `actorId` does: nobody in a block relationship with them. */
function frameTargets(conversationId: string, actorId: string): string[] {
  const related = blockRelatedIds(actorId);
  return memberIdsOf(conversationId).filter((u) => u === actorId || !related.has(u));
}

/** Closes an incoming request and records the decline, so leaving cannot dodge the cooldown. */
function declineRequest(conversationId: string, meId: string) {
  const everyone = memberIdsOf(conversationId);
  const now = new Date().toISOString();
  db.transaction((tx) => {
    for (const uid of everyone)
      if (uid !== meId)
        tx.insert(dmDeclines).values({ id: randomUUID(), userId: meId, fromUserId: uid, createdAt: now }).run();
    // Soft delete: messages stay so a report or flag can still be reviewed.
    tx.update(conversations).set({ deletedAt: now }).where(eq(conversations.id, conversationId)).run();
  });
  for (const uid of everyone) notifyUser(uid, { type: "dm_removed", conversationId });
}

/** Hides a conversation for one member; a newer message brings it back. */
function hideFor(conversationId: string, meId: string) {
  db.update(conversationMembers)
    .set({ hiddenAt: new Date().toISOString() })
    .where(and(eq(conversationMembers.conversationId, conversationId), eq(conversationMembers.userId, meId)))
    .run();
  notifyUser(meId, { type: "dm_removed", conversationId });
}

const typingAt = new Map<string, number>();

/** Both halves of the periodic job: flags past retention, and decline records past the cooldown. */
export async function runDmMaintenance(now = Date.now()): Promise<{ flags: number; declines: number }> {
  const flags = await pruneDmFlags(now);
  pruneSafetyNotices(now);
  const cutoff = new Date(now - Math.max(0, DM_DECLINE_COOLDOWN_DAYS) * 86_400_000).toISOString();
  let declines = 0;
  for (;;) {
    const ids = db
      .select({ id: dmDeclines.id })
      .from(dmDeclines)
      .where(lt(dmDeclines.createdAt, cutoff))
      .limit(PRUNE_BATCH)
      .all()
      .map((r) => r.id);
    if (!ids.length) break;
    db.delete(dmDeclines).where(inArray(dmDeclines.id, ids)).run();
    declines += ids.length;
    // Yield between slices: bun:sqlite is synchronous.
    await new Promise((r) => setTimeout(r, 0));
  }
  return { flags, declines };
}

export function startDmJobs(): void {
  const run = () =>
    runDmMaintenance().catch((err) => console.error("[dm] maintenance failed", err));
  void run();
  setInterval(run, DM_JOB_INTERVAL_MS).unref?.();
}

async function autoFlag(
  conversationId: string,
  message: StoredMessage,
  screen: DmScreenResult,
  imageUrl?: string | null,
) {
  try {
    await createDmFlag({
      conversationId,
      messageId: message.id,
      senderId: message.fromUserId,
      source: "auto",
      labels: screen.labels,
      score: screen.score,
      excerpt: message.content,
      imageUrl: imageUrl ?? null,
    });
    if (screen.score >= NOTICE_MIN_SCORE) sendSafetyNotices(conversationId, message.fromUserId, screen.labels);
  } catch (err) {
    console.error("[dm] flag failed", err);
  }
}

export async function dmsRoutes(fastify: FastifyInstance) {
  // Ahead of auth so the switch needs no lookup and answers the same to everyone.
  fastify.addHook("onRequest", async (req, reply) => {
    if (req.url.split("?")[0] === "/api/dms/status") return;
    const access = await currentDmAccess();
    if (access === "off") {
      await reply.status(403).send({ error: DM_ERR.off });
      return reply;
    }
    // Signed-out callers fall through to the route's own 401.
    const who = await getUserFromAccessToken(req);
    if (!who) return;
    const denied = access === "everyone" ? null : dmAccessDenial(access, await getEffectivePermissions(who));
    if (denied && !denied.ok) {
      await reply.status(denied.status).send({ error: denied.error });
      return reply;
    }
    if (await anyDmsDisabled([who.id])) {
      await reply.status(403).send({ error: DM_ERR.disabled });
      return reply;
    }
  });

  fastify.get("/api/dms/status", async (req, reply) => {
    const me = await requireActor(req, reply);
    if (!me) return;
    const perms = await getEffectivePermissions(me);
    const trust = await getTrust(me.id, perms);
    const access = await currentDmAccess();
    const disabled = await anyDmsDisabled([me.id]);
    return reply.send({
      enabled: dmOpenTo(access, perms) && !disabled,
      disabled,
      access,
      tier: dmTier(trust),
      trusted: trust.trusted,
      progress: trust.progress,
      hint: trustHint(trust.progress),
    });
  });

  const listFor = (meId: string, wantRequests: boolean) => {
    const rows = db
      .select({
        id: conversations.id,
        lastMessageAt: conversations.lastMessageAt,
        createdAt: conversations.createdAt,
        hiddenAt: conversationMembers.hiddenAt,
      })
      .from(conversationMembers)
      .innerJoin(conversations, eq(conversations.id, conversationMembers.conversationId))
      .where(
        and(
          eq(conversationMembers.userId, meId),
          isNull(conversations.deletedAt),
          wantRequests ? eq(conversationMembers.accepted, false) : eq(conversationMembers.accepted, true),
        ),
      )
      .orderBy(desc(sql`coalesce(${conversations.lastMessageAt}, ${conversations.createdAt})`))
      .limit(DM_LIST_MAX)
      .all();
    return rows
      .filter((r) => !(r.hiddenAt && (r.lastMessageAt ?? "") <= r.hiddenAt))
      .map((r) => r.id);
  };

  const respondList = (meId: string, wantRequests: boolean) => {
    const ids = listFor(meId, wantRequests);
    const blockRelated = blockRelatedIds(meId);
    const convs = buildConversations(meId, ids).filter((c) => {
      // A 1:1 in a block relationship drops off the list for both sides while the block stands.
      if (c.kind !== "dm") return true;
      const peer = c.members.find((m) => m.id !== meId);
      return !(peer && blockRelated.has(peer.id));
    });
    // An outgoing request with no message yet is only a draft; it shows once something is sent.
    return convs.filter((c) => c.lastMessageAt !== null || c.request === null);
  };

  fastify.get("/api/dms", async (req, reply) => {
    const me = await requireActor(req, reply);
    if (!me) return;
    return reply.send({ conversations: respondList(me.id, false) });
  });

  fastify.get("/api/dms/requests", async (req, reply) => {
    const me = await requireActor(req, reply);
    if (!me) return;
    return reply.send({ conversations: respondList(me.id, true) });
  });

  fastify.post("/api/dms/open", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const me = await requireActor(req, reply);

    if (!me) return;
    if (await chatBlocked(me, req, reply)) return;
    const targetId = String((req.body as { userId?: unknown })?.userId ?? "").trim();
    if (!targetId) return reply.status(400).send({ error: "Missing userId" });
    if (targetId === me.id) return reply.status(400).send({ error: "You can't message yourself." });
    const perms = await getEffectivePermissions(me);

    const [target] = await db.select({ id: users.id }).from(users).where(eq(users.id, targetId)).limit(1);
    // Same wording as a block so the answer does not say which it was.
    if (!target) return reply.status(403).send({ error: DM_ERR.cantMessage });

    const mine = db
      .select({ id: conversationMembers.conversationId })
      .from(conversationMembers)
      .innerJoin(conversations, eq(conversations.id, conversationMembers.conversationId))
      .where(
        and(eq(conversationMembers.userId, me.id), eq(conversations.kind, "dm"), isNull(conversations.deletedAt)),
      )
      .all()
      .map((r) => r.id);
    const existing = mine.length
      ? db
          .select({ id: conversationMembers.conversationId })
          .from(conversationMembers)
          .where(and(eq(conversationMembers.userId, targetId), inArray(conversationMembers.conversationId, mine)))
          .limit(1)
          .get()
      : undefined;

    if (existing) {
      // Reopening is a reply in all but name, so it is held to the reply rules (kill switch,
      // locked, blocked, limited-needs-their-first-message) and not to the new-request limits.
      const gate = await checkSend(me.id, perms, existing.id);
      if (!gate.ok) return deny(reply, gate);
      return reply.send({ conversation: buildConversations(me.id, [existing.id])[0] });
    }

    const gate = await checkOpen(me.id, perms, targetId);
    if (!gate.ok) return deny(reply, gate);

    const id = randomUUID();
    const now = new Date().toISOString();
    db.transaction((tx) => {
      tx.insert(conversations).values({ id, kind: "dm", createdAt: now }).run();
      tx.insert(conversationMembers)
        .values([
          { conversationId: id, userId: me.id, joinedAt: now, accepted: true },
          { conversationId: id, userId: targetId, joinedAt: now, accepted: !gate.needsRequest },
        ])
        .run();
    });
    // The other side hears about it with the first message, not before.
    return reply.send({ conversation: buildConversations(me.id, [id])[0] });
  });

  fastify.post("/api/dms/group", { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, async (req, reply) => {
    const me = await requireActor(req, reply);
    if (!me) return;
    if (await chatBlocked(me, req, reply)) return;
    const body = (req.body as { userIds?: unknown; name?: unknown }) ?? {};
    if (!Array.isArray(body.userIds)) return reply.status(400).send({ error: "Pick at least one person" });
    const ids = [...new Set(body.userIds.map((v) => String(v ?? "").trim()).filter((v) => v && v !== me.id))];
    if (ids.length === 0) return reply.status(400).send({ error: "Pick at least one person" });
    if (ids.length + 1 > DM_GROUP_MAX_MEMBERS)
      return reply.status(400).send({ error: `Groups can have at most ${DM_GROUP_MAX_MEMBERS} members.` });
    const name = String(body.name ?? "").trim().slice(0, DM_NAME_MAX) || null;

    const gate = await checkGroup(me.id, await getEffectivePermissions(me), ids);
    if (!gate.ok) return deny(reply, gate);
    const found = db.select({ id: users.id }).from(users).where(inArray(users.id, ids)).all();
    if (found.length !== ids.length) return reply.status(400).send({ error: "Some of those people don't exist." });

    const id = randomUUID();
    const now = new Date().toISOString();
    db.transaction((tx) => {
      tx.insert(conversations).values({ id, kind: "group", name, ownerId: me.id, createdAt: now, lastMessageAt: now }).run();
      tx.insert(conversationMembers)
        .values([me.id, ...ids].map((userId) => ({ conversationId: id, userId, joinedAt: now, accepted: true })))
        .run();
    });
    pushConversation(id, ids);
    return reply.send({ conversation: buildConversations(me.id, [id])[0] });
  });

  fastify.patch("/api/dms/:id", async (req, reply) => {
    const me = await requireActor(req, reply);
    if (!me) return;
    const { id } = req.params as { id: string };
    const m = loadMembership(id, me.id);
    if (!m) return reply.status(404).send({ error: "Conversation not found" });
    if (m.kind !== "group") return reply.status(400).send({ error: "Only groups have a name." });
    if (m.ownerId !== me.id) return reply.status(403).send({ error: "Only the owner can rename the group." });
    const name = String((req.body as { name?: unknown })?.name ?? "").trim().slice(0, DM_NAME_MAX) || null;
    db.update(conversations).set({ name }).where(eq(conversations.id, id)).run();
    pushConversation(id);
    return reply.send({ conversation: buildConversations(me.id, [id])[0] });
  });

  fastify.post("/api/dms/:id/members", async (req, reply) => {
    const me = await requireActor(req, reply);
    if (!me) return;
    const { id } = req.params as { id: string };
    const m = loadMembership(id, me.id);
    if (!m) return reply.status(404).send({ error: "Conversation not found" });
    if (m.kind !== "group") return reply.status(400).send({ error: "Not a group." });
    if (m.ownerId !== me.id) return reply.status(403).send({ error: "Only the owner can add people." });
    const userId = String((req.body as { userId?: unknown })?.userId ?? "").trim();
    if (!userId) return reply.status(400).send({ error: "Missing userId" });
    const current = memberIdsOf(id);
    if (current.includes(userId)) return reply.status(400).send({ error: "Already in the group." });
    if (current.length + 1 > DM_GROUP_MAX_MEMBERS)
      return reply.status(400).send({ error: `Groups can have at most ${DM_GROUP_MAX_MEMBERS} members.` });
    const [target] = await db.select({ id: users.id }).from(users).where(eq(users.id, userId)).limit(1);
    if (!target) return reply.status(400).send({ error: "That person doesn't exist." });
    const gate = await checkGroup(me.id, await getEffectivePermissions(me), [userId]);
    if (!gate.ok) return deny(reply, gate);
    db.insert(conversationMembers)
      .values({ conversationId: id, userId, joinedAt: new Date().toISOString(), accepted: true })
      .run();
    pushConversation(id);
    return reply.send({ ok: true });
  });

  fastify.post("/api/dms/:id/members/remove", async (req, reply) => {
    const me = await requireActor(req, reply);
    if (!me) return;
    const { id } = req.params as { id: string };
    const m = loadMembership(id, me.id);
    if (!m) return reply.status(404).send({ error: "Conversation not found" });
    if (m.kind !== "group") return reply.status(400).send({ error: "Not a group." });
    if (m.ownerId !== me.id) return reply.status(403).send({ error: "Only the owner can remove people." });
    const userId = String((req.body as { userId?: unknown })?.userId ?? "").trim();
    if (!userId || userId === me.id) return reply.status(400).send({ error: "Use leave to leave the group." });
    if (!memberIdsOf(id).includes(userId)) return reply.status(404).send({ error: "Not in this group." });
    db.delete(conversationMembers)
      .where(and(eq(conversationMembers.conversationId, id), eq(conversationMembers.userId, userId)))
      .run();
    notifyUser(userId, { type: "dm_removed", conversationId: id });
    pushConversation(id);
    return reply.send({ ok: true });
  });

  fastify.post("/api/dms/:id/close", async (req, reply) => {
    const me = await requireActor(req, reply);
    if (!me) return;
    const { id } = req.params as { id: string };
    const m = loadMembership(id, me.id);
    if (!m) return reply.status(404).send({ error: "Conversation not found" });
    if (m.kind === "dm" && !m.accepted) declineRequest(id, me.id);
    else hideFor(id, me.id);
    return reply.send({ ok: true });
  });

  fastify.post("/api/dms/:id/leave", async (req, reply) => {
    const me = await requireActor(req, reply);
    if (!me) return;
    const { id } = req.params as { id: string };
    const m = loadMembership(id, me.id);
    if (!m) return reply.status(404).send({ error: "Conversation not found" });
    if (m.kind === "dm") {
      // A 1:1 is only closed for the one who leaves; the other side keeps their history.
      if (!m.accepted) declineRequest(id, me.id);
      else hideFor(id, me.id);
      return reply.send({ ok: true });
    }
    const now = new Date().toISOString();
    db.delete(conversationMembers)
      .where(and(eq(conversationMembers.conversationId, id), eq(conversationMembers.userId, me.id)))
      .run();
    const left = memberIdsOf(id);
    notifyUser(me.id, { type: "dm_removed", conversationId: id });
    if (left.length < 2) {
      db.update(conversations).set({ deletedAt: now }).where(eq(conversations.id, id)).run();
      for (const uid of left) notifyUser(uid, { type: "dm_removed", conversationId: id });
    } else {
      if (m.ownerId === me.id)
        db.update(conversations).set({ ownerId: left[0] }).where(eq(conversations.id, id)).run();
      pushConversation(id);
    }
    return reply.send({ ok: true });
  });

  fastify.post("/api/dms/:id/accept", async (req, reply) => {
    const me = await requireActor(req, reply);
    if (!me) return;
    const { id } = req.params as { id: string };
    const m = loadMembership(id, me.id);
    if (!m || m.accepted) return reply.status(404).send({ error: "Request not found" });
    db.update(conversationMembers)
      .set({ accepted: true })
      .where(and(eq(conversationMembers.conversationId, id), eq(conversationMembers.userId, me.id)))
      .run();
    pushConversation(id);
    return reply.send({ ok: true });
  });

  fastify.post("/api/dms/:id/decline", async (req, reply) => {
    const me = await requireActor(req, reply);
    if (!me) return;
    const { id } = req.params as { id: string };
    const m = loadMembership(id, me.id);
    if (!m || m.accepted) return reply.status(404).send({ error: "Request not found" });
    declineRequest(id, me.id);
    return reply.send({ ok: true });
  });

  fastify.get("/api/dms/:id/messages", async (req, reply) => {
    const me = await requireActor(req, reply);
    if (!me) return;
    const { id } = req.params as { id: string };
    const member = loadMembership(id, me.id);
    if (!member) return reply.status(404).send({ error: "Conversation not found" });
    const q = req.query as { before?: string; limit?: string };
    const before = q.before ? Number(q.before) : NaN;
    const limit = Math.min(Math.max(Number(q.limit) || DM_PAGE_DEFAULT, 1), DM_PAGE_MAX);
    // Someone added to a group does not get the history from before they joined.
    const base = member.kind === "group" ? and(eq(messages.room, id), gte(messages.sentAt, member.joinedAt)) : eq(messages.room, id);
    const where = Number.isFinite(before) ? and(base, lt(messages.id, before)) : base;
    const rows = db.select().from(messages).where(where).orderBy(desc(messages.id)).limit(limit + 1).all();
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit).reverse();
    const safetyNotice = loadSafetyNotices(me.id, [id]).get(id) ?? null;
    return reply.send({ messages: await serializeMessages(page), hasMore, safetyNotice });
  });

  /** Everything a send and an upload share once the content is known. */
  async function finishSend(opts: {
    me: Actor;
    conversationId: string;
    content: string;
    replyToId: number | null;
    imageUrl: string | null;
    screen: DmScreenResult;
    imageFlag: boolean;
    wasPending: boolean;
  }) {
    const { me, conversationId, content, replyToId, imageUrl, screen, imageFlag, wasPending } = opts;
    const prior = db
      .select({ lastMessageAt: conversations.lastMessageAt })
      .from(conversations)
      .where(eq(conversations.id, conversationId))
      .get();
    const now = new Date().toISOString();
    const hidden = db
      .select({ userId: conversationMembers.userId })
      .from(conversationMembers)
      .where(and(eq(conversationMembers.conversationId, conversationId), sql`${conversationMembers.hiddenAt} IS NOT NULL`))
      .all()
      .map((r) => r.userId);
    const { message } = storeSentMessage({
      fromUserId: me.id,
      username: me.username,
      avatarUrl: me.pfp,
      content,
      badges: JSON.stringify(await getEffectiveBadges(me)),
      sentAt: now,
      room: conversationId,
      replyToId,
      imageUrl,
    });
    db.transaction((tx) => {
      tx.update(conversations).set({ lastMessageAt: now }).where(eq(conversations.id, conversationId)).run();
      // Sending counts as reading, and a reply to a request is an implicit yes.
      tx.update(conversationMembers)
        .set({ lastReadAt: now, accepted: true })
        .where(and(eq(conversationMembers.conversationId, conversationId), eq(conversationMembers.userId, me.id)))
        .run();
      tx.update(conversationMembers)
        .set({ hiddenAt: null })
        .where(and(eq(conversationMembers.conversationId, conversationId), sql`${conversationMembers.hiddenAt} IS NOT NULL`))
        .run();
    });

    const wire = toMessage(message);
    // The first message is what makes a new conversation exist for the other side, and a
    // reply to a request changes both views; otherwise the message frame carries everything.
    const first = !prior?.lastMessageAt;
    if (first || wasPending) pushConversation(conversationId);
    else if (hidden.length) pushConversation(conversationId, hidden);
    for (const uid of memberIdsOf(conversationId))
      notifyUser(uid, { type: "dm_message", conversationId, message: wire });

    if (screen.action === "flag") await autoFlag(conversationId, message, screen, imageUrl);
    else if (imageFlag)
      await autoFlag(conversationId, message, { action: "flag", labels: ["image"], score: DM_IMAGE_FLAG, reason: undefined }, imageUrl);
    // After the response data is settled and off the send path: slow checks never delay or fail a send.
    const kind = db.select({ kind: conversations.kind }).from(conversations).where(eq(conversations.id, conversationId)).get()?.kind ?? "dm";
    afterDmSend({
      conversationId,
      kind,
      senderId: me.id,
      messageId: message.id,
      priorLastMessageAt: prior?.lastMessageAt ?? null,
    });
    return wire;
  }

  fastify.post("/api/dms/:id/messages", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const me = await requireActor(req, reply);
    if (!me) return;
    const { id } = req.params as { id: string };
    const member = loadMembership(id, me.id);
    if (!member) return reply.status(404).send({ error: "Conversation not found" });
    if (await chatBlocked(me, req, reply)) return;

    const body = (req.body as { text?: unknown; replyToId?: unknown; gifId?: unknown }) ?? {};
    const perms = await getEffectivePermissions(me);
    let text = String(body.text ?? "").trim();
    // Resolved through Giphy by id, as in channels: the client never names the URL, so
    // a GIF is a real rated-G entry and does not go through link screening.
    const gifUrl = body.gifId ? await resolveGiphyGif(body.gifId) : null;
    if (body.gifId && !gifUrl) return reply.status(400).send({ error: "That GIF can't be sent." });
    if (!text && !gifUrl) return reply.status(400).send({ error: "Empty message" });
    if (text.length > DM_MESSAGE_MAX) return reply.status(400).send({ error: "Message too long" });
    if (!can(perms, MODERATOR_PERMISSIONS)) text = neutralizeHeadings(text);

    // Trust is read fresh on every send, so an infraction demotes at once.
    const gate = await checkSend(me.id, perms, id, { hasLink: extractLinks(text).length > 0, hasImage: !!gifUrl });
    if (!gate.ok) return deny(reply, gate);
    const tier = tierFor(await getTrust(me.id, perms));
    if (tier === "locked") return reply.status(403).send({ error: DM_ERR.locked });
    if (gifUrl && tier !== "trusted") return reply.status(403).send({ error: DM_ERR.limitedMedia });
    if (pendingCapHit(id, me.id)) return reply.status(403).send({ error: DM_PENDING_CAP_ERROR });
    const token = takeSendToken(me.id, tier);
    if (!token.ok) {
      reply.header("Retry-After", String(Math.ceil(token.retryAfterMs / 1000)));
      return reply.status(429).send({ error: token.error, retryAfterMs: token.retryAfterMs });
    }

    let replyToId: number | null = null;
    const wanted = Number(body.replyToId);
    if (body.replyToId != null && Number.isInteger(wanted)) {
      const target = db
        .select({ id: messages.id })
        .from(messages)
        .where(and(eq(messages.id, wanted), eq(messages.room, id)))
        .get();
      replyToId = target?.id ?? null;
    }

    const screen = text
      ? await screenDm({ text, tier, anyLink: can(perms, PERMISSIONS.MANAGE_CHANNELS), context: recentContext(id, me.id), ...(await screenFacts(id, me.id)) })
      : ({ action: "allow", labels: [], score: 0 } as DmScreenResult);
    if (screen.action === "block") return reply.status(400).send({ error: screen.reason ?? "Message not sent." });

    const message = await finishSend({
      me,
      conversationId: id,
      content: text,
      replyToId,
      imageUrl: gifUrl,
      screen,
      imageFlag: false,
      wasPending: !member.accepted,
    });
    return reply.send({ message });
  });

  fastify.patch("/api/dms/:id/messages/:messageId", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const me = await requireActor(req, reply);
    if (!me) return;
    const { id, messageId } = req.params as { id: string; messageId: string };
    if (!loadMembership(id, me.id)) return reply.status(404).send({ error: "Conversation not found" });
    const msgId = Number(messageId);
    const msg = Number.isInteger(msgId)
      ? db.select().from(messages).where(and(eq(messages.id, msgId), eq(messages.room, id))).get()
      : undefined;
    if (!msg) return reply.status(404).send({ error: "Message not found" });
    if (msg.fromUserId !== me.id) return reply.status(403).send({ error: "You can only edit your own messages." });
    if (await chatBlocked(me, req, reply)) return;

    const perms = await getEffectivePermissions(me);
    let text = String((req.body as { text?: unknown })?.text ?? "").trim();
    if (!text && !msg.imageUrl) return reply.status(400).send({ error: "Empty message" });
    if (text.length > DM_MESSAGE_MAX) return reply.status(400).send({ error: "Message too long" });
    if (!can(perms, MODERATOR_PERMISSIONS)) text = neutralizeHeadings(text);
    if (text === msg.content) return reply.status(400).send({ error: "Nothing to update" });

    // Editing is a send as far as trust, blocks and screening go.
    const gate = await checkSend(me.id, perms, id, { hasLink: extractLinks(text).length > 0 });
    if (!gate.ok) return deny(reply, gate);
    const tier = tierFor(await getTrust(me.id, perms));
    if (tier === "locked") return reply.status(403).send({ error: DM_ERR.locked });
    const token = takeSendToken(me.id, tier);
    if (!token.ok) {
      reply.header("Retry-After", String(Math.ceil(token.retryAfterMs / 1000)));
      return reply.status(429).send({ error: token.error, retryAfterMs: token.retryAfterMs });
    }

    const screen = text
      ? await screenDm({ text, tier, anyLink: can(perms, PERMISSIONS.MANAGE_CHANNELS), context: recentContext(id, me.id, msg.id), ...(await screenFacts(id, me.id)) })
      : ({ action: "allow", labels: [], score: 0 } as DmScreenResult);
    if (screen.action === "block") return reply.status(400).send({ error: screen.reason ?? "Message not sent." });

    const editedAt = new Date().toISOString();
    db.update(messages).set({ content: text, editedAt }).where(eq(messages.id, msg.id)).run();
    const updated = db.select().from(messages).where(eq(messages.id, msg.id)).get() as StoredMessage;
    if (screen.action === "flag") await autoFlag(id, updated, screen, updated.imageUrl);

    const [wire] = await serializeMessages([updated]);
    for (const uid of frameTargets(id, me.id)) notifyUser(uid, { type: "dm_message_edit", conversationId: id, message: wire });
    return reply.send({ message: wire });
  });

  fastify.delete("/api/dms/:id/messages/:messageId", async (req, reply) => {
    const me = await requireActor(req, reply);
    if (!me) return;
    const { id, messageId } = req.params as { id: string; messageId: string };
    if (!loadMembership(id, me.id)) return reply.status(404).send({ error: "Conversation not found" });
    const msgId = Number(messageId);
    const msg = Number.isInteger(msgId)
      ? db.select().from(messages).where(and(eq(messages.id, msgId), eq(messages.room, id))).get()
      : undefined;
    if (!msg) return reply.status(404).send({ error: "Message not found" });
    if (msg.fromUserId !== me.id) return reply.status(403).send({ error: "You can only delete your own messages." });
    db.transaction((tx) => {
      keepDeletedDm(msg.id, me.id);
      tx.delete(messageReactions).where(eq(messageReactions.messageId, msg.id)).run();
      tx.delete(messages).where(eq(messages.id, msg.id)).run();
    });
    // The upload is public by URL, so deleting the message has to delete the file too.
    if (msg.imageUrl?.startsWith("/uploads/chat/dm-")) {
      await fs.rm(path.join(process.cwd(), "public", "uploads", "chat", path.basename(msg.imageUrl)), { force: true }).catch(() => {});
    }
    for (const uid of memberIdsOf(id)) notifyUser(uid, { type: "dm_message_delete", conversationId: id, messageId: msg.id });
    return reply.send({ ok: true });
  });

  fastify.post("/api/dms/:id/upload", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    const me = await requireActor(req, reply);
    if (!me) return;
    const { id } = req.params as { id: string };
    const member = loadMembership(id, me.id);
    if (!member) return reply.status(404).send({ error: "Conversation not found" });
    if (await chatBlocked(me, req, reply)) return;

    const data = await req.file({ limits: { fileSize: DM_UPLOAD_MAX_BYTES } });
    if (!data) return reply.status(400).send({ error: "No file uploaded" });
    const ext = extFor(data.mimetype);
    if (!ext) return reply.status(400).send({ error: "Only JPEG, PNG, GIF or WebP images are allowed" });
    let caption = String((data.fields.text as { value?: string } | undefined)?.value ?? "").trim();
    if (caption.length > DM_MESSAGE_MAX) return reply.status(400).send({ error: "Message too long" });
    const perms = await getEffectivePermissions(me);
    if (!can(perms, MODERATOR_PERMISSIONS)) caption = neutralizeHeadings(caption);
    const replyRaw = Number((data.fields.replyToId as { value?: string } | undefined)?.value);

    // Images are for trusted members, and not into a request that has not been accepted yet.
    const gate = await checkSend(me.id, perms, id, { hasImage: true, hasLink: extractLinks(caption).length > 0 });
    if (!gate.ok) return deny(reply, gate);
    const tier = tierFor(await getTrust(me.id, perms));
    if (tier !== "trusted") return reply.status(403).send({ error: DM_ERR.limitedMedia });
    if (pendingCapHit(id, me.id)) return reply.status(403).send({ error: DM_PENDING_CAP_ERROR });
    const token = takeSendToken(me.id, tier);
    if (!token.ok) {
      reply.header("Retry-After", String(Math.ceil(token.retryAfterMs / 1000)));
      return reply.status(429).send({ error: token.error, retryAfterMs: token.retryAfterMs });
    }

    const screen = caption
      ? await screenDm({ text: caption, tier, anyLink: can(perms, PERMISSIONS.MANAGE_CHANNELS), context: recentContext(id, me.id), ...(await screenFacts(id, me.id)) })
      : ({ action: "allow", labels: [], score: 0 } as DmScreenResult);
    if (screen.action === "block") return reply.status(400).send({ error: screen.reason ?? "Message not sent." });

    const fileBuffer = await data.toBuffer();
    if (data.file.truncated) return reply.status(413).send({ error: "Image too large (max 5 MB)" });
    if (!magicBytesOk(fileBuffer, data.mimetype))
      return reply.status(400).send({ error: "File content doesn't match its type" });

    // 192 random bits: the URL is public, so the name is the only thing keeping a private image private.
    const filename = `dm-${randomBytes(24).toString("hex")}.${ext}`;
    const mod = await moderateUpload({
      processed: fileBuffer,
      processedMime: data.mimetype,
      original: fileBuffer,
      filename,
      uploaderId: me.id,
      uploaderUsername: me.username,
      threshold: DM_IMAGE_BLOCK,
      // A private image nobody else can report: no verdict, no send.
      failClosed: true,
      mediumAbove: DM_IMAGE_FLAG,
    });
    if (mod.flagged) {
      const { status, error } = rejectionFor(mod);
      return reply.status(status).send({ error });
    }
    // A screenshot or QR code of a link is the next way round the text rule.
    if (!can(perms, PERMISSIONS.MANAGE_CHANNELS)) {
      const linkScan = await scanImageForLinks(fileBuffer, { mode: "chat", log: fastify.log });
      if (linkScan.blocked)
        return linkScan.unavailable
          ? reply.status(503).send({ error: linkScan.reason })
          : reply.status(400).send({ error: DM_LINK_REASON });
    }

    const uploadDir = path.join(process.cwd(), "public", "uploads", "chat");
    await fs.mkdir(uploadDir, { recursive: true });
    const shrunk = await shrinkChatImage(fileBuffer).catch(() => null);
    const storedName = shrunk ? filename.replace(/\.[^.]+$/, `.${shrunk.ext}`) : filename;
    await fs.writeFile(path.join(uploadDir, storedName), shrunk?.data ?? fileBuffer);

    let replyToId: number | null = null;
    if (Number.isInteger(replyRaw)) {
      replyToId =
        db.select({ id: messages.id }).from(messages).where(and(eq(messages.id, replyRaw), eq(messages.room, id))).get()?.id ?? null;
    }
    const message = await finishSend({
      me,
      conversationId: id,
      content: caption,
      replyToId,
      imageUrl: `/uploads/chat/${storedName}`,
      screen,
      imageFlag: !!mod.medium,
      wasPending: !member.accepted,
    });
    return reply.send({ message });
  });

  /** Read and typing are held to the same rules as a send, minus the content checks. */
  async function ambientGate(me: Actor, id: string, req: Parameters<typeof chatBlocked>[1], reply: FastifyReply) {
    const m = loadMembership(id, me.id);
    if (!m) {
      reply.status(404).send({ error: "Conversation not found" });
      return null;
    }
    if (await chatBlocked(me, req, reply)) return null;
    const perms = await getEffectivePermissions(me);
    const gate = await checkSend(me.id, perms, id);
    if (!gate.ok) {
      deny(reply, gate);
      return null;
    }
    if (tierFor(await getTrust(me.id, perms)) === "locked") {
      reply.status(403).send({ error: DM_ERR.locked });
      return null;
    }
    return m;
  }

  fastify.post("/api/dms/:id/read", async (req, reply) => {
    const me = await requireActor(req, reply);
    if (!me) return;
    const { id } = req.params as { id: string };
    if (!(await ambientGate(me, id, req, reply))) return;
    const at = new Date().toISOString();
    db.update(conversationMembers)
      .set({ lastReadAt: at })
      .where(and(eq(conversationMembers.conversationId, id), eq(conversationMembers.userId, me.id)))
      .run();
    for (const uid of frameTargets(id, me.id)) notifyUser(uid, { type: "dm_read", conversationId: id, userId: me.id, at });
    return reply.send({ ok: true });
  });

  fastify.post("/api/dms/:id/typing", async (req, reply) => {
    const me = await requireActor(req, reply);
    if (!me) return;
    const { id } = req.params as { id: string };
    const m = await ambientGate(me, id, req, reply);
    if (!m) return;
    const now = Date.now();
    const key = `${id}:${me.id}`;
    if (now - (typingAt.get(key) ?? 0) < DM_TYPING_GAP_MS) return reply.send({ ok: true });
    typingAt.set(key, now);
    if (typingAt.size > 5000) {
      for (const [k, t] of typingAt) if (now - t > DM_TYPING_GAP_MS) typingAt.delete(k);
    }
    // A typing frame for a request nobody has accepted would be a way to nudge a stranger.
    const pendingPeer = db
      .select({ userId: conversationMembers.userId })
      .from(conversationMembers)
      .where(and(eq(conversationMembers.conversationId, id), eq(conversationMembers.accepted, false)))
      .get();
    if (m.kind === "dm" && pendingPeer) return reply.send({ ok: true });
    for (const uid of frameTargets(id, me.id))
      if (uid !== me.id) notifyUser(uid, { type: "dm_typing", conversationId: id, userId: me.id, username: me.username });
    return reply.send({ ok: true });
  });

  fastify.post("/api/dms/:id/report", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    const me = await requireActor(req, reply);
    if (!me) return;
    const { id } = req.params as { id: string };
    if (!loadMembership(id, me.id)) return reply.status(404).send({ error: "Conversation not found" });
    const body = (req.body as { messageId?: unknown; reason?: unknown }) ?? {};
    const msgId = Number(body.messageId);
    const reason = String(body.reason ?? "").trim().slice(0, DM_REPORT_REASON_MAX);
    if (!reason) return reply.status(400).send({ error: "Say what's wrong." });
    const msg = Number.isInteger(msgId)
      ? db.select().from(messages).where(and(eq(messages.id, msgId), eq(messages.room, id))).get()
      : undefined;
    if (!msg) return reply.status(404).send({ error: "Message not found" });
    if (msg.fromUserId === me.id) return reply.status(400).send({ error: "You can't report your own message." });
    await createDmFlag({
      conversationId: id,
      messageId: msg.id,
      senderId: msg.fromUserId,
      reporterId: me.id,
      source: "report",
      labels: ["report", reason],
      score: 1,
      excerpt: msg.content,
      imageUrl: msg.imageUrl,
    });
    return reply.send({ ok: true });
  });
}
