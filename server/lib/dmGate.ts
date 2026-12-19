/**
 * Who may start, reply to or join a direct message, and how fast they may send.
 *
 * Every control is about contact structure (trust tier, friendship, blocks,
 * declines, volume) and never inspects message text. The rules are a pure
 * function, `decideDmAccess`, so they can be tested without a database; the
 * async wrappers only gather facts. Trust is read through getTrust on every
 * open and every send, so an infraction demotes a sender immediately.
 */
import { and, eq, gte, inArray, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { db } from "../data/db";
import {
  conversationMembers,
  conversations,
  dmDeclines,
  friends,
  messages,
  users,
} from "../data/schema";
import {
  DMS_ENABLED,
  DM_DECLINE_COOLDOWN_DAYS,
  DM_GROUP_MAX_MEMBERS,
  DM_REQUESTS_PER_DAY,
  DM_SEND_PER_MINUTE_LIMITED,
  DM_SEND_PER_MINUTE_TRUSTED,
} from "../config/constants";
import { isBlockedEither } from "./blocks";
import { dmTier, getTrust, type TrustTier } from "./trust";
import { MODERATOR_PERMISSIONS, can } from "./permissions";
import { staffUserIds } from "./moderationHierarchy";
import { getLockdown, type DmAccess } from "./siteSettings";

export type DmAction = "open" | "reply" | "group" | "image" | "link";

export interface DmFacts {
  enabled: boolean;
  senderTier: TrustTier;
  isFriend: boolean;
  blocked: boolean;
  recipientAlreadyMessaged: boolean;
  declinedRecently: boolean;
  requestsToday: number;
  action: DmAction;
  /** Sender's 1:1 is still an unaccepted request between non-friends. Images and links wait for the yes. */
  pendingRequest?: boolean;
}

export type DmDecision =
  | { ok: true; needsRequest: boolean }
  | { ok: false; error: string; status: 403 | 429 };

export const DM_ERR = {
  off: "Direct messages are turned off right now.",
  staffOnly: "Direct messages are only open to staff right now.",
  disabled: "Staff turned off direct messages for you.",
  // Same wording for a block as for any other refusal about a person, so the
  // sender cannot use it to learn who blocked them.
  cantMessage: "You can't message this user.",
  locked: "Your account can't use direct messages yet.",
  limitedStart: "Your account can only reply to people who have messaged you or are your friends.",
  limitedMedia: "Your account can't send images or links in direct messages yet.",
  groupFriends: "You can only add friends to a group.",
  groupLimited: "Your account can't use group messages yet.",
  pendingMedia: "You can only send text until they accept your message request.",
  tooMany: "You've started too many new conversations today. Try again tomorrow.",
} as const;

/** The env kill switch beats the owner's setting; either closes DMs. */
export async function currentDmAccess(): Promise<DmAccess> {
  if (!DMS_ENABLED) return "off";
  return (await getLockdown()).dmAccess;
}

/** Whether DMs are open to a caller with these permission bits under `access`. */
export function dmOpenTo(access: DmAccess, perms: number): boolean {
  if (access === "everyone") return true;
  return access === "staff" && can(perms, MODERATOR_PERMISSIONS);
}

/** The refusal for `access` and a sender, or null when they may go on. */
export function dmAccessDenial(access: DmAccess, perms: number): DmDecision | null {
  if (access === "off") return deny(DM_ERR.off);
  if (!dmOpenTo(access, perms)) return deny(DM_ERR.staffOnly);
  return null;
}

/**
 * Staff's per-user switch (users.dms_disabled, POST /api/mod/dms): true when
 * it is set on any of `ids`. The routes' hook refuses the person themselves
 * with DM_ERR.disabled; the checks below refuse reaching them with the same
 * vague wording as a block.
 */
export async function anyDmsDisabled(ids: string[]): Promise<boolean> {
  if (!ids.length) return false;
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(inArray(users.id, ids), eq(users.dmsDisabled, true)))
    .limit(1);
  return !!row;
}

/** In staff mode every other member must be staff too; a mixed thread stays shut. */
async function othersAreStaff(access: DmAccess, others: string[]): Promise<boolean> {
  if (access !== "staff") return true;
  const staff = new Set(await staffUserIds());
  return others.every((id) => staff.has(id));
}

const deny = (error: string, status: 403 | 429 = 403): DmDecision => ({ ok: false, error, status });

export function decideDmAccess(f: DmFacts): DmDecision {
  if (!f.enabled) return deny(DM_ERR.off);
  if (f.senderTier === "locked") return deny(DM_ERR.locked);
  if (f.blocked) return deny(DM_ERR.cantMessage);

  if (f.senderTier === "limited") {
    if (f.action === "image" || f.action === "link") return deny(DM_ERR.limitedMedia);
    if (f.action === "group") return deny(DM_ERR.groupLimited);
    if (f.action === "open") return deny(DM_ERR.limitedStart);
    if (!f.recipientAlreadyMessaged && !f.isFriend) return deny(DM_ERR.limitedStart);
    return { ok: true, needsRequest: false };
  }

  // trusted
  switch (f.action) {
    case "group":
      return f.isFriend ? { ok: true, needsRequest: false } : deny(DM_ERR.groupFriends);
    case "image":
    case "link":
      return f.pendingRequest && !f.isFriend
        ? deny(DM_ERR.pendingMedia)
        : { ok: true, needsRequest: false };
    case "reply":
      return { ok: true, needsRequest: false };
    case "open":
      if (f.isFriend) return { ok: true, needsRequest: false };
      // Deliberately vague: confirming a decline tells a persistent sender what it achieved.
      if (f.declinedRecently) return deny(DM_ERR.cantMessage);
      if (f.requestsToday >= DM_REQUESTS_PER_DAY) return deny(DM_ERR.tooMany, 429);
      return { ok: true, needsRequest: true };
  }
}

/* ------------------------------------------------------------ fact gathering */

export async function areFriends(a: string, b: string): Promise<boolean> {
  const [row] = await db
    .select({ id: friends.id })
    .from(friends)
    .where(
      and(
        eq(friends.status, "accepted"),
        or(
          and(eq(friends.userOneId, a), eq(friends.userTwoId, b)),
          and(eq(friends.userOneId, b), eq(friends.userTwoId, a)),
        ),
      ),
    )
    .limit(1);
  return !!row;
}

async function declinedRecently(senderId: string, recipientId: string): Promise<boolean> {
  const cutoff = new Date(Date.now() - Math.max(0, DM_DECLINE_COOLDOWN_DAYS) * 86_400_000).toISOString();
  const [row] = await db
    .select({ id: dmDeclines.id })
    .from(dmDeclines)
    .where(
      and(
        eq(dmDeclines.fromUserId, senderId),
        eq(dmDeclines.userId, recipientId),
        gte(dmDeclines.createdAt, cutoff),
      ),
    )
    .limit(1);
  return !!row;
}

/**
 * Pending outbound requests only: the sender's own row is accepted (they
 * opened it) while the peer's is not. Plain membership would punish a popular
 * user for requests other people sent them.
 */
async function requestsInLastDay(senderId: string): Promise<number> {
  const dayAgo = new Date(Date.now() - 86_400_000).toISOString();
  const peer = alias(conversationMembers, "peer_member");
  const [row] = await db
    .select({ n: sql<number>`count(*)` })
    .from(conversationMembers)
    .innerJoin(conversations, eq(conversations.id, conversationMembers.conversationId))
    .innerJoin(
      peer,
      and(eq(peer.conversationId, conversationMembers.conversationId), ne(peer.userId, senderId)),
    )
    .where(
      and(
        eq(conversationMembers.userId, senderId),
        eq(conversationMembers.accepted, true),
        eq(peer.accepted, false),
        eq(conversations.kind, "dm"),
        gte(conversations.createdAt, dayAgo),
      ),
    );
  return Number(row?.n ?? 0);
}

/** Can `senderId` open a 1:1 with `targetId`? */
export async function checkOpen(
  senderId: string,
  senderPerms: number,
  targetId: string,
): Promise<DmDecision> {
  const access = await currentDmAccess();
  const closed = dmAccessDenial(access, senderPerms);
  if (closed) return closed;
  if (!(await othersAreStaff(access, [targetId]))) return deny(DM_ERR.staffOnly);
  if (await anyDmsDisabled([targetId])) return deny(DM_ERR.cantMessage);
  const [trust, blocked, isFriend] = await Promise.all([
    getTrust(senderId, senderPerms),
    isBlockedEither(senderId, targetId),
    areFriends(senderId, targetId),
  ]);
  const [declined, requestsToday] = isFriend
    ? [false, 0]
    : await Promise.all([declinedRecently(senderId, targetId), requestsInLastDay(senderId)]);
  return decideDmAccess({
    enabled: true,
    senderTier: dmTier(trust),
    isFriend,
    blocked,
    recipientAlreadyMessaged: false,
    declinedRecently: declined,
    requestsToday,
    action: "open",
  });
}

/** Can `senderId` create a group with these members (excluding themselves)? */
export async function checkGroup(
  senderId: string,
  senderPerms: number,
  memberIds: string[],
): Promise<DmDecision> {
  const access = await currentDmAccess();
  const closed = dmAccessDenial(access, senderPerms);
  if (closed) return closed;
  const others = [...new Set(memberIds)].filter((id) => id !== senderId);
  if (!(await othersAreStaff(access, others))) return deny(DM_ERR.staffOnly);
  if (await anyDmsDisabled(others)) return deny(DM_ERR.cantMessage);
  const trust = await getTrust(senderId, senderPerms);
  if (dmTier(trust) !== "trusted") {
    return decideDmAccess({
      enabled: true, senderTier: dmTier(trust), isFriend: false, blocked: false,
      recipientAlreadyMessaged: false, declinedRecently: false, requestsToday: 0, action: "group",
    });
  }
  if (others.length + 1 > DM_GROUP_MAX_MEMBERS) {
    return deny(`Groups can have at most ${DM_GROUP_MAX_MEMBERS} members.`);
  }
  for (const id of others) {
    const [blocked, isFriend] = await Promise.all([isBlockedEither(senderId, id), areFriends(senderId, id)]);
    const d = decideDmAccess({
      enabled: true, senderTier: dmTier(trust), isFriend, blocked,
      recipientAlreadyMessaged: false, declinedRecently: false, requestsToday: 0, action: "group",
    });
    if (!d.ok) return d;
  }
  return { ok: true, needsRequest: false };
}

/** Can `senderId` send into `conversationId` right now? Rate limiting is separate (takeSendToken). */
export async function checkSend(
  senderId: string,
  senderPerms: number,
  conversationId: string,
  content: { hasImage?: boolean; hasLink?: boolean } = {},
): Promise<DmDecision> {
  const access = await currentDmAccess();
  const closed = dmAccessDenial(access, senderPerms);
  if (closed) return closed;
  const [conv] = await db
    .select({ kind: conversations.kind })
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .limit(1);
  if (!conv) return deny(DM_ERR.cantMessage);
  const members = await db
    .select({ userId: conversationMembers.userId, accepted: conversationMembers.accepted })
    .from(conversationMembers)
    .where(eq(conversationMembers.conversationId, conversationId));
  if (!members.some((m) => m.userId === senderId)) return deny(DM_ERR.cantMessage);
  if (!(await othersAreStaff(access, members.map((m) => m.userId).filter((id) => id !== senderId))))
    return deny(DM_ERR.staffOnly);

  const trust = await getTrust(senderId, senderPerms);
  const action: DmAction = content.hasImage ? "image" : content.hasLink ? "link" : "reply";
  const base = {
    enabled: true,
    senderTier: dmTier(trust),
    recipientAlreadyMessaged: false,
    declinedRecently: false,
    requestsToday: 0,
  };

  if (conv.kind !== "dm") {
    // Groups: a limited sender is refused outright; otherwise every other
    // member must still be unblocked, and a friend is not required to keep talking.
    if (dmTier(trust) === "limited") return deny(DM_ERR.groupLimited);
    for (const m of members) {
      if (m.userId === senderId) continue;
      if (await isBlockedEither(senderId, m.userId)) return deny(DM_ERR.cantMessage);
    }
    return decideDmAccess({ ...base, isFriend: true, blocked: false, action });
  }

  const peer = members.find((m) => m.userId !== senderId);
  if (!peer || (await anyDmsDisabled([peer.userId]))) return deny(DM_ERR.cantMessage);
  const [blocked, isFriend, [theirs]] = await Promise.all([
    isBlockedEither(senderId, peer.userId),
    areFriends(senderId, peer.userId),
    db
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.room, conversationId), eq(messages.fromUserId, peer.userId)))
      .limit(1),
  ]);
  return decideDmAccess({
    ...base,
    isFriend,
    blocked,
    recipientAlreadyMessaged: !!theirs,
    pendingRequest: !peer.accepted,
    action,
  });
}

/* ------------------------------------------------------------- rate limiter */

const WINDOW_MS = 60_000;
const sent = new Map<string, number[]>();

export type SendToken = { ok: true } | { ok: false; error: string; status: 429; retryAfterMs: number };

/** Sliding one-minute window per sender. Call once per message that is about to be sent. */
export function takeSendToken(userId: string, tier: TrustTier, now = Date.now()): SendToken {
  const limit =
    tier === "trusted" ? DM_SEND_PER_MINUTE_TRUSTED : tier === "limited" ? DM_SEND_PER_MINUTE_LIMITED : 0;
  const recent = (sent.get(userId) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= limit) {
    if (recent.length) sent.set(userId, recent);
    else sent.delete(userId);
    return {
      ok: false,
      error: "You're sending messages too fast. Slow down a little.",
      status: 429,
      retryAfterMs: recent.length ? WINDOW_MS - (now - recent[0]) : WINDOW_MS,
    };
  }
  recent.push(now);
  sent.set(userId, recent);
  if (sent.size > 5000) {
    for (const [id, ts] of sent) if (!ts.some((t) => now - t < WINDOW_MS)) sent.delete(id);
  }
  return { ok: true };
}

export function resetSendLimiter(): void {
  sent.clear();
}
