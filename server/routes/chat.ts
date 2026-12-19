import { FastifyInstance, type FastifyBaseLogger, type FastifyRequest } from "fastify";
import { promises as fs } from "fs";
import path from "path";
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, lt, ne, or, sql, type SQL } from "drizzle-orm";
import { db } from "../data/db";
import {
  channelCategories,
  channelPostRoles,
  channelViewRoles,
  channels,
  conversationMembers,
  conversations,
  filterHits,
  messageReactions,
  messages,
  userEquipped,
  userRoles,
  users,
} from "../data/schema";
import {
  getUserFromAccessToken,
  getUserFromTokenString,
} from "../lib/auth";
import {
  attachSocket,
  broadcast,
  broadcastMany,
  broadcastToPresenceWatchers,
} from "../lib/realtime";
import { typing } from "../lib/typing";
import {
  PERMISSIONS,
  bypassesChannelRoles,
  can,
  getEffectiveBadges,
  getEffectivePermissions,
  hasPlusEntitlement,
} from "../lib/permissions";
import { PLAYABLES_CHANNEL, isMatchRoom } from "../lib/play/thread";
import { notifyMentions, hasEveryoneToken, hasStaffToken, mentionPreview } from "../lib/mentions";
import { DEFAULT_FILTER_MESSAGE, filterMessage } from "../lib/wordFilter";
import { MODERATOR_PERMISSIONS, staffUserIds } from "../lib/moderationHierarchy";
import {
  FILTER_SPAM_REASON,
  LINK_MUTE_REASON,
  LINK_TIMEOUT_MINUTES,
  LINK_WARN_REASON,
  noteBlockedLink,
  noteFilterHit,
  noteMessage,
  noteShortMessage,
  spamReason,
  spamStrike,
} from "../lib/automod";
import {
  CHERRIBOT_ACTOR,
  automodTimeout,
  automodWarn,
  automodWarnInfraction,
  banAccount,
  deleteAutomodMessages,
  notifyUser,
} from "../lib/modActions";
import { messageIdBound } from "../lib/messageDates";
import { likeContains } from "../lib/search";
import { chatBlockFor, checkChatAccess, checkChatTimeout } from "../lib/chatAccess";
import { announceEarn, checkMessageMilestones } from "../lib/economy";
import { storeSentMessage } from "../lib/sendMessage";
import { isGiphyUrl, resolveGiphyGif } from "./giphy";
import { sanitizeLinkCheck } from "./linkcheck";
import { sanitizePartyInvite, sanitizeTrackShare } from "../lib/shareCards";
import {
  MAX_OPTIONS,
  MIN_OPTIONS,
  createPoll,
  sanitizePollDraft,
} from "./polls";
import { extFor, magicBytesOk, moderateUpload, rejectionFor } from "../lib/imageModeration";
import { scanImageForLinks } from "../lib/imageLinkScan";
import { shrinkChatImage } from "../lib/chatImage";
import { checkForbiddenContent, hasSuspicionSignal, refusalMessage } from "../lib/contentFilter";
import { classifyErp } from "../lib/contentFilterAi";
import { CHERRIBOT_ID, isBotCommand, MAX_QUESTION, postAsCherribot, runBotCommand } from "../lib/cherribot";
import {
  canManageAudit,
  canUseAsAuditChannel,
  getAuditChannel,
  isAuditChannel,
  setAuditChannel,
  stopAuditLog,
  viaOf,
  writeAuditEvent,
  type AuditEvent,
} from "../lib/auditLog";
import {
  canManageChatLog,
  canUseAsChatLogChannel,
  getChatLogChannel,
  isChatLogChannel,
  sentLogChannel,
  sentLogRow,
  setChatLogChannel,
  stopChatLog,
  writeChatLogDeletions,
  writeChatLogEvent,
} from "../lib/chatLog";
import { keepDeletedDm } from "../lib/dmSafety";
import { deleteRoomMessages } from "../lib/messageBatches";
import { canModerateUser } from "../lib/moderationHierarchy";
import { getLockdown } from "../lib/siteSettings";
import { postSlowmodeNotice } from "../lib/modNotices";
import { getTrust, trustHint } from "../lib/trust";
import { evictFromVoiceChannel } from "../lib/voiceLock";
import { screenContent, screenSlur, screenWall, type ScreenUser } from "../lib/screening";
import {
  MAX_MESSAGE_LENGTH,
  MAX_REQUEST_MESSAGE_LENGTH,
  mediaCooldownLeft,
  messageLimit,
  neutralizeHeadings,
} from "../lib/messageLimits";
import {
  asLink,
  blockedLinkHosts,
  checkCommandLink,
  LINKS_BLOCKED_ERROR,
  LINKS_BY_DM_ERROR,
  offersLinkByDm,
} from "../lib/linkAllow";
import {
  PERSONAL_SLOWMODE_SECONDS,
  barrierFor,
  countActiveInfractions,
} from "../lib/infractions";

const DEFAULT_CHANNEL = "general";
const CHANNEL_NAME_RE = /[^a-z0-9-]/g;
const MEDIA_REVOKED_ERROR = "You can't send images or GIFs.";

function normalizeChannelName(raw: string): string {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(CHANNEL_NAME_RE, "")
    .slice(0, 32);
}

// `a*` matches most of the index and the search route's IN-subquery
// materialises every rowid a term matches, so a 1-2 character term is matched
// as a whole word instead. Don't bound that subquery with ORDER BY rowid DESC
// LIMIT n: FTS5 walks a prefix term's doclists backwards ~10x slower than
// forwards whatever the LIMIT (measured on a 1M-row index).
const FTS_MIN_PREFIX = 3;
/** Builds an FTS5 MATCH expression: strips special chars per term and prefix-matches
 * each term of 3+ characters. Shorter terms match only the whole word. */
export function buildFtsQuery(raw: string): string | null {
  const terms = raw
    .trim()
    .split(/\s+/)
    .slice(0, 8)
    .map((t) => t.replace(/[^\p{L}\p{N}_]/gu, ""))
    .filter((t) => t.length > 0);
  if (terms.length === 0) return null;
  return terms.map((t) => (t.length >= FTS_MIN_PREFIX ? `"${t}"*` : `"${t}"`)).join(" ");
}

// What a staff `has:` search can ask for. Uploaded images live under
// /uploads; any other image_url is a GIF from Giphy.
const SEARCH_HAS = {
  link: or(
    likeContains(messages.content, "http://"),
    likeContains(messages.content, "https://"),
    likeContains(messages.content, "www."),
  )!,
  image: sql`${messages.imageUrl} LIKE '/uploads/%'`,
  gif: sql`${messages.imageUrl} NOT LIKE '/uploads/%'`,
  poll: isNotNull(messages.pollId),
  music: or(isNotNull(messages.trackShareJson), isNotNull(messages.sharedPlaylistId))!,
} satisfies Record<string, SQL>;
type SearchHas = keyof typeof SEARCH_HAS;

async function userHasAnyRole(
  userId: string,
  roleIds: number[],
): Promise<boolean> {
  if (roleIds.length === 0) return false;
  const [row] = await db
    .select({ roleId: userRoles.roleId })
    .from(userRoles)
    .where(
      and(eq(userRoles.userId, userId), inArray(userRoles.roleId, roleIds)),
    )
    .limit(1);
  return !!row;
}

async function getChannelRoleIds(
  channelName: string,
): Promise<{ postRoleIds: number[]; viewRoleIds: number[] }> {
  const [postRows, viewRows] = await Promise.all([
    db
      .select({ roleId: channelPostRoles.roleId })
      .from(channelPostRoles)
      .where(eq(channelPostRoles.channelName, channelName)),
    db
      .select({ roleId: channelViewRoles.roleId })
      .from(channelViewRoles)
      .where(eq(channelViewRoles.channelName, channelName)),
  ]);
  return {
    postRoleIds: postRows.map((r) => r.roleId),
    viewRoleIds: viewRows.map((r) => r.roleId),
  };
}

async function getUserRoleIdSet(userId: string): Promise<Set<number>> {
  const rows = await db
    .select({ roleId: userRoles.roleId })
    .from(userRoles)
    .where(eq(userRoles.userId, userId));
  return new Set(rows.map((r) => r.roleId));
}

function hasAnyRole(roleIdSet: Set<number>, roleIds: number[]): boolean {
  return roleIds.some((id) => roleIdSet.has(id));
}

/** The channels kept for wearers of a tag (channels.view_tag) that this user
 * is not wearing it for. Few channels carry one, so they are all read rather
 * than looked up per name. */
async function tagShutChannels(userId: string): Promise<Set<string>> {
  const tagged = await db
    .select({ name: channels.name, viewTag: channels.viewTag })
    .from(channels)
    .where(isNotNull(channels.viewTag));
  if (tagged.length === 0) return new Set();
  const worn = await db
    .select({ itemId: userEquipped.itemId })
    .from(userEquipped)
    .where(eq(userEquipped.userId, userId));
  const wornIds = new Set(worn.map((w) => w.itemId));
  return new Set(tagged.filter((c) => !wornIds.has(c.viewTag!)).map((c) => c.name));
}

async function getChannelRoleIdsBulk(
  channelNames: string[],
): Promise<Map<string, { postRoleIds: number[]; viewRoleIds: number[] }>> {
  const out = new Map<string, { postRoleIds: number[]; viewRoleIds: number[] }>();
  if (channelNames.length === 0) return out;
  const ensure = (name: string) => {
    let v = out.get(name);
    if (!v) {
      v = { postRoleIds: [], viewRoleIds: [] };
      out.set(name, v);
    }
    return v;
  };
  const [postRows, viewRows] = await Promise.all([
    db
      .select({ channelName: channelPostRoles.channelName, roleId: channelPostRoles.roleId })
      .from(channelPostRoles)
      .where(inArray(channelPostRoles.channelName, channelNames)),
    db
      .select({ channelName: channelViewRoles.channelName, roleId: channelViewRoles.roleId })
      .from(channelViewRoles)
      .where(inArray(channelViewRoles.channelName, channelNames)),
  ]);
  for (const r of postRows) ensure(r.channelName).postRoleIds.push(r.roleId);
  for (const r of viewRows) ensure(r.channelName).viewRoleIds.push(r.roleId);
  return out;
}

/** Whether a channel's role lists keep this user from reading or posting in
 * it. Locks and trusted-only are not part of it: those are switches staff
 * flip, not who the channel is for. */
async function shutOutByChannelRoles(
  userId: string,
  perms: number,
  channelName: string,
): Promise<boolean> {
  if (bypassesChannelRoles(perms)) return false;
  const [{ postRoleIds, viewRoleIds }, userRoleIds] = await Promise.all([
    getChannelRoleIds(channelName),
    getUserRoleIdSet(userId),
  ]);
  const open = (ids: number[]) => ids.length === 0 || hasAnyRole(userRoleIds, ids);
  return !open(viewRoleIds) || !open(postRoleIds);
}

/** MANAGE_CHANNELS below the manager tier, refused on a channel it is shut
 * out of: otherwise an admin could edit the post roles to let themselves in. */
const SHUT_OUT_EDIT_ERROR = "Only managers can change a channel you can't post in.";

/**
 * Which of these channels the user may see, answered in two queries total.
 *
 * canViewChannel() runs two queries per channel, so calling it in a loop is
 * three round-trips per channel per request. The bulk helpers it needs already
 * existed; nothing was using them together.
 */
export async function filterViewableChannels(
  userId: string,
  perms: number,
  channelNames: string[],
): Promise<Set<string>> {
  if (bypassesChannelRoles(perms)) return new Set(channelNames);
  if (channelNames.length === 0) return new Set();
  const [roleIdsByChannel, userRoleIds, tagShut] = await Promise.all([
    getChannelRoleIdsBulk(channelNames),
    getUserRoleIdSet(userId),
    tagShutChannels(userId),
  ]);
  const out = new Set<string>();
  for (const name of channelNames) {
    if (tagShut.has(name)) continue;
    const viewRoleIds = roleIdsByChannel.get(name)?.viewRoleIds ?? [];
    // No view roles configured means the channel is open to everyone.
    if (viewRoleIds.length === 0 || hasAnyRole(userRoleIds, viewRoleIds)) {
      out.add(name);
    }
  }
  return out;
}

export async function canViewChannel(
  userId: string,
  perms: number,
  channelName: string,
): Promise<boolean> {
  if (bypassesChannelRoles(perms)) return true;
  // A match thread is as public as #playables, whatever its roles are now.
  if (isMatchRoom(channelName)) return canViewChannel(userId, perms, PLAYABLES_CHANNEL);
  const [{ viewRoleIds }, tagShut] = await Promise.all([
    getChannelRoleIds(channelName),
    tagShutChannels(userId),
  ]);
  if (tagShut.has(channelName)) return false;
  if (viewRoleIds.length === 0) return true;
  return userHasAnyRole(userId, viewRoleIds);
}

// Cherribot's log entries are authored by an account with no permissions, so
// the hierarchy check that protects staff messages waves through anyone with
// MANAGE_MESSAGES. Only whoever may configure a log may delete from it.
async function logChannelDeleteError(
  room: string,
  perms: number,
): Promise<string | null> {
  if ((await isAuditChannel(room)) && !canManageAudit(perms))
    return "Only owners can delete from the audit log.";
  if ((await isChatLogChannel(room)) && !canManageChatLog(perms))
    return "Only owners can delete from the chat log.";
  return null;
}


async function channelPostAccess(
  userId: string,
  perms: number,
  channelName: string,
  channelLocked = false,
): Promise<{ view: boolean; post: boolean; locked: boolean; needsTrust: boolean }> {
  // A match thread follows #playables: its roles, its trust rule and its lock, on top
  // of the thread's own lock when the match ends.
  if (isMatchRoom(channelName)) {
    const [parent] = await db
      .select({ locked: channels.locked })
      .from(channels)
      .where(eq(channels.name, PLAYABLES_CHANNEL))
      .limit(1);
    return channelPostAccess(userId, perms, PLAYABLES_CHANNEL, channelLocked || !!parent?.locked);
  }
  // A site-wide lockdown is every channel locked at once. Folded in here so
  // the send, bot and upload paths all get it, and returned so their error
  // can say "locked" when the channel's own flag is off.
  const locked = channelLocked || (await getLockdown()).chatLocked;
  const manager = can(perms, PERMISSIONS.MANAGE_CHANNELS);
  // A lock sits on top of the usual rules rather than replacing them: staff
  // who manage channels are shut out too, and only LOCKDOWN holders keep
  // whatever posting rights they already had.
  const lockOk = !locked || can(perms, PERMISSIONS.LOCKDOWN);
  if (bypassesChannelRoles(perms))
    return { view: true, post: lockOk, locked, needsTrust: false };
  const [{ postRoleIds, viewRoleIds }, userRoleIds, tagShut] = await Promise.all([
    getChannelRoleIds(channelName),
    getUserRoleIdSet(userId),
    tagShutChannels(userId),
  ]);
  // Trusted-only channels: readable by whoever can see them, writable by the
  // trusted. Looked up here so every posting path gets it from one place.
  const [{ trustedOnly } = { trustedOnly: false }] = await db
    .select({ trustedOnly: channels.trustedOnly })
    .from(channels)
    .where(eq(channels.name, channelName))
    .limit(1);
  const roleOk = postRoleIds.length === 0 || hasAnyRole(userRoleIds, postRoleIds);
  const needsTrust =
    trustedOnly && roleOk && !manager && !(await getTrust(userId, perms)).trusted;
  return {
    view:
      !tagShut.has(channelName) &&
      (viewRoleIds.length === 0 || hasAnyRole(userRoleIds, viewRoleIds)),
    post: lockOk && roleOk && !needsTrust,
    locked,
    needsTrust,
  };
}

/** Images and GIFs are for trusted members (lib/trust.ts). Null when allowed;
 * otherwise the body of the 403, with what is still missing. */
async function untrustedMediaError(
  userId: string,
  perms: number,
): Promise<{ error: string; code: "not_trusted" } | null> {
  const trust = await getTrust(userId, perms);
  if (trust.trusted) return null;
  const why =
    trust.override === "revoked"
      ? "Staff have turned this off for your account."
      : trustHint(trust.progress);
  return { error: `Images and GIFs unlock once your account is trusted. ${why}`.trim(), code: "not_trusted" };
}

/** What to tell someone who may read a channel but not post in it. */
function postDeniedError(access: { locked: boolean; needsTrust: boolean }): string {
  if (access.locked) return "This channel is locked.";
  if (access.needsTrust)
    return "This channel is for trusted members. Keep chatting in the other channels and you'll unlock it.";
  return "You don't have permission to post here";
}

const lastPostAt = new Map<string, number>();
/** When each member last sent an image, GIF or song share (lib/messageLimits). */
const lastMediaAt = new Map<string, number>();
/** Minimum gap between one user's /flip, /roll and /8ball, in any channel. */
const BOT_COOLDOWN_MS = 10_000;
const slowmodeSweep = setInterval(() => {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  for (const [key, at] of lastPostAt) {
    if (at < cutoff) lastPostAt.delete(key);
  }
  for (const [key, at] of lastMediaAt) {
    if (at < cutoff) lastMediaAt.delete(key);
  }
}, 60 * 60 * 1000);
slowmodeSweep.unref?.();

// Clients only use channel_activity as a boolean unread marker. Coalesce bursts
// so a busy room does one fan-out instead of one per message, and keep that
// fan-out out of the sender's acknowledgement path. Only the chat page reads
// it, and its notify socket is the one that opts in to presence; addressing
// every `user:<id>` socket instead sent each frame twice per chat user (the
// ActivityReporter socket too) and to every user on other pages.
//
// The window is how late an unread dot may show. At 250 ms a busy room still
// sent four frames a second to every open chat page; the owner accepted a dot
// up to 2 s late.
const CHANNEL_ACTIVITY_WINDOW_MS = 1500;
const pendingChannelActivity = new Map<string, ReturnType<typeof setTimeout>>();
export function queueChannelActivity(room: string) {
  // No sidebar has a row for a thread, so the unread dot would land nowhere.
  if (isMatchRoom(room)) return;
  if (pendingChannelActivity.has(room)) return;
  const timer = setTimeout(() => {
    pendingChannelActivity.delete(room);
    broadcastToPresenceWatchers({ type: "channel_activity", room });
  }, CHANNEL_ACTIVITY_WINDOW_MS);
  timer.unref?.();
  pendingChannelActivity.set(room, timer);
}

// The checks every "post as someone in a channel" route repeats: chat ban,
// timeout, channel exists, and view/post access (which folds in locks and
// lockdown). Shared so the bot commands and the casino can't drift apart on
// who may speak where. Returns the reply to send rather than sending, so the
// caller keeps control of its own response.
export async function chatPostGate(
  user: NonNullable<Awaited<ReturnType<typeof getUserFromAccessToken>>>,
  req: FastifyRequest,
  room: string,
): Promise<
  | {
      channel: {
        name: string;
        kind: string;
        locked: boolean;
        slowmode: number;
        allowLinks: boolean;
        wordFilter: boolean;
      };
      perms: number;
      screenUser: ScreenUser;
    }
  | { error: { status: number; body: Record<string, unknown> } }
> {
  const blocked = await checkChatAccess(user.id, req);
  if (blocked)
    return {
      error: {
        status: 403,
        body: {
          error: "You are banned from chat",
          reason: blocked.reason,
          until: blocked.until ?? null,
        },
      },
    };
  const [mod] = await db
    .select({
      muted: users.chatMutedUntil,
      muteReason: users.muteReason,
      watchedUntil: users.watchedUntil,
      trustOverride: users.trustOverride,
      deviceBanExempt: users.deviceBanExempt,
    })
    .from(users)
    .where(eq(users.id, user.id))
    .limit(1);
  if (mod?.muted && new Date(mod.muted).getTime() > Date.now())
    return {
      error: {
        status: 403,
        body: {
          error: "You are timed out",
          reason: mod.muteReason ?? null,
          until: mod.muted,
        },
      },
    };

  const [row] = await db
    .select({
      name: channels.name,
      kind: channels.kind,
      locked: channels.locked,
      slowmode: channels.slowmode,
      allowAnyLink: channels.allowAnyLink,
      wordFilter: channels.wordFilter,
    })
    .from(channels)
    .where(eq(channels.name, room))
    .limit(1);
  if (!row) return { error: { status: 404, body: { error: "Channel not found" } } };

  const perms = await getEffectivePermissions(user);
  const access = await channelPostAccess(user.id, perms, row.name, row.locked);
  if (!access.view)
    return { error: { status: 403, body: { error: "Channel not found" } } };
  if (!access.post)
    return {
      error: {
        status: 403,
        body: {
          error: postDeniedError(access),
        },
      },
    };
  const { allowAnyLink, ...rest } = row;
  return { channel: { ...rest, allowLinks: allowAnyLink }, perms, screenUser: screenUserOf(user, mod) };
}

/** Slowmode can be sub-second, where rounding the remaining wait up to a whole
 * second would report a longer delay than the slowmode itself. */
// Infraction barrier: a slowmode that follows the person rather than the
// channel. Returns how long they still have to wait, or 0 after stamping their
// clock. Keyed on the bare user id, which can't collide with the per-channel
// `${channel}:${userId}` keys. A per-channel key would let them post once per
// window in every channel.
//
// Everyone is stamped, offender or not: the Map lookup is what keeps the
// COUNT off the hot path, so the query only runs for somebody posting twice
// inside the window.
// ponytail: stamps when the gate passes, not when the insert lands, so a
// message refused further down still costs an offender their window. Move the
// stamp beside the channel one if that ever matters.
async function personalSlowmodeWait(
  userId: string,
  perms: number,
  now: number,
): Promise<number> {
  const since = now - (lastPostAt.get(userId) ?? 0);
  if (
    since < PERSONAL_SLOWMODE_SECONDS * 1000 &&
    !can(perms, PERMISSIONS.MANAGE_CHANNELS | PERMISSIONS.SET_SLOWMODE)
  ) {
    const { slowmodeSeconds } = barrierFor(await countActiveInfractions(userId));
    const waitMs = slowmodeSeconds * 1000 - since;
    if (waitMs > 0) return waitMs;
  }
  lastPostAt.set(userId, now);
  return 0;
}

function formatWait(ms: number): string {
  const seconds = ms / 1000;
  return seconds < 1
    ? `${Math.max(0.1, Math.ceil(seconds * 10) / 10)}s`
    : `${Math.ceil(seconds)}s`;
}

export type ReactionGroup = { emoji: string; userIds: string[] };


export async function reactionsForMessages(
  ids: number[],
): Promise<Map<number, ReactionGroup[]>> {
  const out = new Map<number, ReactionGroup[]>();
  if (ids.length === 0) return out;
  const rows = await db
    .select()
    .from(messageReactions)
    .where(inArray(messageReactions.messageId, ids));
  for (const r of rows) {
    let groups = out.get(r.messageId);
    if (!groups) {
      groups = [];
      out.set(r.messageId, groups);
    }
    let g = groups.find((x) => x.emoji === r.emoji);
    if (!g) {
      g = { emoji: r.emoji, userIds: [] };
      groups.push(g);
    }
    g.userIds.push(r.userId);
  }
  return out;
}

async function ensureDefaultChannel(userId: string) {
  const [existing] = await db
    .select({ name: channels.name })
    .from(channels)
    .where(eq(channels.name, DEFAULT_CHANNEL))
    .limit(1);
  if (existing) return;
  try {
    await db.insert(channels).values({
      name: DEFAULT_CHANNEL,
      private: false,
      createdBy: userId,
      createdAt: new Date().toISOString(),
    });
  } catch {
    
  }
}

// Someone who keeps throwing filtered words at the filter is trying to get
// past it, not slipping up: CherriBot bans them, appealably. Staff are
// exempt, and the permission lookup only runs on the rare trip.
async function automodFilterSpam(userId: string, room: string) {
  if (can(await getEffectivePermissions({ id: userId }), MODERATOR_PERMISSIONS)) return;
  await banAccount(CHERRIBOT_ACTOR, userId, {
    days: 0,
    reason: FILTER_SPAM_REASON,
    noAppeal: false,
    room,
  });
}

// Logs a filter hit for the Filter tab and shows staff a copy in the channel.
function reportFilterHit(
  user: { id: string; username: string },
  room: string,
  content: string,
  words: string[],
  action: string,
  source: "message" | "edit" | "caption" | "image",
) {
  // A failed write must not change what the sender sees.
  void db
    .insert(filterHits)
    .values({
      id: crypto.randomUUID(),
      userId: user.id,
      room,
      content,
      words: JSON.stringify(words),
      action,
      source,
      createdAt: new Date().toISOString(),
    })
    .catch((err) => console.error("[filter] hit not recorded", err));
  void staffUserIds()
    .then((ids) =>
      broadcastMany(
        ids.filter((id) => id !== user.id).map((id) => `user:${id}`),
        {
          type: "filtered_message",
          room,
          from: { id: user.id, username: user.username },
          content: mentionPreview(content),
          word: words[0],
          words,
          action,
          at: new Date().toISOString(),
        },
      ),
    )
    .catch(() => {});
}

// Only cherri builds (and silently jitsi) may be linked, in every channel
// that hasn't opted into any link. A blocked attempt reaches staff like a
// word-filter hit, but doesn't count toward the automod ban: someone retrying
// an ordinary link shouldn't get banned for not knowing the rule.
async function linksPass(
  user: { id: string; username: string },
  room: string,
  content: string,
  source: "message" | "edit" | "caption",
): Promise<boolean> {
  if (!content.trim()) return true;
  const checkLink = checkCommandLink(content);
  const blocked = await blockedLinkHosts(checkLink ? `${content} ${checkLink}` : content);
  if (!blocked.length) return true;
  // A refused /check still runs, privately for the sender (the client gets
  // `private_check`), so it isn't an attempt to show anyone the link.
  if (!checkLink) {
    reportFilterHit(user, room, content, blocked, "block", source);
    void strikeBlockedLink(user.id, room).catch((err) =>
      console.error("[automod] link strike failed", err),
    );
  }
  return false;
}

// The link rule's other half: with links refused in the channel, the way
// round is to hand them out by DM ("can dm it" under "when is the link?").
// Refused, shown to staff and counted like a blocked link. Moderators are
// exempt: asking a member to DM them a link is how they collect evidence.
function dmLinkOffer(
  user: { id: string; username: string },
  perms: number,
  room: string,
  content: string,
  replyToId: number | null | undefined,
  source: "message" | "edit" | "caption",
): boolean {
  if (can(perms, MODERATOR_PERMISSIONS)) return false;
  const repliedTo = () =>
    (replyToId &&
      db
        .select({ content: messages.content })
        .from(messages)
        .where(and(eq(messages.id, replyToId), eq(messages.room, room)))
        .get()?.content) ||
    "";
  if (!offersLinkByDm(content, repliedTo)) return false;
  reportFilterHit(user, room, content, ["link by DM"], "block", source);
  void strikeBlockedLink(user.id, room).catch((err) =>
    console.error("[automod] link strike failed", err),
  );
  return true;
}

// A warning on the third blocked link in a day, then a 3 hour timeout for each
// one after, both as infractions. Staff are exempt, like the rest of automod.
async function strikeBlockedLink(userId: string, room: string): Promise<void> {
  if (!(await getLockdown()).automodEnabled) return;
  if (can(await getEffectivePermissions({ id: userId }), MODERATOR_PERMISSIONS)) return;
  const strike = noteBlockedLink(userId);
  if (strike === "warn") await automodWarnInfraction(userId, LINK_WARN_REASON, room);
  else if (strike === "mute")
    await automodTimeout(userId, LINK_MUTE_REASON, room, LINK_TIMEOUT_MINUTES);
}

// A /check card carries its URL outside `content`; without this a hand-built
// card would put any link in the room.
function withCardLink(content: string, linkCheckJson: string | null): string {
  const url = linkCheckJson ? (JSON.parse(linkCheckJson) as { url: string }).url : "";
  // No dot, no host: "/check foo" is a typo, not a link worth reporting.
  return url.includes(".") ? `${content} ${asLink(url)}` : content;
}

// The manager word list. Runs after the channel is known because a
// channel can opt out, and the site-wide switch can lift it entirely.
// Whatever the action, staff get a copy in the channel so they can see
// what was tried; nobody else does. `block` refuses the message, `censor`
// stars the words out and sends the rest, `flag` sends it untouched. Edits
// and image captions come through here too, or they'd be a way around it.
async function applyWordFilter(
  user: { id: string; username: string },
  room: string,
  content: string,
  channelFilter: boolean,
  source: "message" | "edit" | "caption",
): Promise<{ content: string } | { error: string }> {
  if (!content || !channelFilter) return { content };
  const lockdown = await getLockdown();
  if (!lockdown.wordFilterEnabled) return { content };
  const verdict = await filterMessage(content, lockdown.wordFilterAction);
  if (!verdict) return { content };
  reportFilterHit(user, room, content, verdict.words, verdict.action, source);
  if (noteFilterHit(user.id) && lockdown.automodEnabled)
    void automodFilterSpam(user.id, room).catch((err) =>
      console.error("[automod] ban failed", err),
    );
  if (verdict.action === "block")
    return { error: lockdown.wordFilterMessage ?? DEFAULT_FILTER_MESSAGE };
  return { content: verdict.action === "censor" ? verdict.text : content };
}

// Hard block for ERP / sexual solicitation, for every path that puts a user's
// text in a channel (send, edit, upload caption, /8ball). Two tiers: regex
// covers the unambiguous cases without any network call; the AI pass only
// fires when a lighter suspicion regex hits, and fails open on any error so a
// classifier outage cannot break chat. Returns the 400 body to send, or null.
async function erpRefusal(
  content: string,
  log: FastifyBaseLogger,
): Promise<{ error: string; code: string } | null> {
  let forbidden = checkForbiddenContent(content);
  if (!forbidden && hasSuspicionSignal(content)) {
    forbidden = await classifyErp(content, log);
  }
  return forbidden
    ? { error: refusalMessage(forbidden.reason), code: forbidden.label }
    : null;
}

// What screening reads about the sender: the session user plus the columns
// each path adds to the row it already reads for the ban or timeout check.
// The session row is cached, so the watch fields must come from that read.
function screenUserOf(
  user: { id: string; username: string; createdAt: string },
  row:
    | { watchedUntil: string | null; trustOverride: string | null; deviceBanExempt: boolean }
    | undefined,
): ScreenUser {
  return {
    id: user.id,
    username: user.username,
    createdAt: user.createdAt,
    watchedUntil: row?.watchedUntil ?? null,
    trustOverride: row?.trustOverride ?? null,
    deviceBanExempt: row?.deviceBanExempt ?? false,
  };
}

export async function chatRoutes(fastify: FastifyInstance) {
  const audit = async (
    actor: { id: string; username: string },
    event: Omit<AuditEvent, "actor" | "at">,
  ) => writeAuditEvent({
    ...event,
    actor: { id: actor.id, username: actor.username },
    at: new Date().toISOString(),
  });

  fastify.post("/api/chat/audit/start", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    if (!canManageAudit(await getEffectivePermissions(me)))
      return reply.status(403).send({ error: "Owner only" });

    const channelName = String(
      (req.body as { channelName?: string })?.channelName ?? "",
    );
    const [channel] = await db
      .select({ name: channels.name, kind: channels.kind })
      .from(channels)
      .where(eq(channels.name, channelName))
      .limit(1);
    if (!channel)
      return reply.status(404).send({ error: "Channel not found" });
    if (!canUseAsAuditChannel(channel.kind))
      return reply.status(400).send({ error: "Audit logging requires a text channel" });

    const state = await setAuditChannel(channel.name, {
      id: me.id,
      username: me.username,
    });
    return reply.send({ success: true, state, channelName: channel.name });
  });

  fastify.post("/api/chat/audit/stop", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    if (!canManageAudit(await getEffectivePermissions(me)))
      return reply.status(403).send({ error: "Owner only" });
    const state = await stopAuditLog({ id: me.id, username: me.username });
    return reply.send({ success: true, state });
  });

  fastify.post("/api/chat/chat-log/start", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    if (!canManageChatLog(await getEffectivePermissions(me)))
      return reply.status(403).send({ error: "Owner only" });

    const channelName = String(
      (req.body as { channelName?: string })?.channelName ?? "",
    );
    const [channel] = await db
      .select({ name: channels.name, kind: channels.kind })
      .from(channels)
      .where(eq(channels.name, channelName))
      .limit(1);
    if (!channel)
      return reply.status(404).send({ error: "Channel not found" });
    if (!canUseAsChatLogChannel(channel.kind))
      return reply.status(400).send({ error: "Chat logging requires a text channel" });

    const state = await setChatLogChannel(channel.name, {
      id: me.id,
      username: me.username,
    });
    return reply.send({ success: true, state, channelName: channel.name });
  });

  fastify.post("/api/chat/chat-log/stop", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    if (!canManageChatLog(await getEffectivePermissions(me)))
      return reply.status(403).send({ error: "Owner only" });
    const state = await stopChatLog({ id: me.id, username: me.username });
    return reply.send({ success: true, state });
  });
  
  fastify.get("/api/chat/channels", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });
    await ensureDefaultChannel(user.id);
    const rows = await db
      .select({
        name: channels.name,
        private: channels.private,
        kind: channels.kind,
        categoryId: channels.categoryId,
        position: channels.position,
        allowMedia: channels.allowMedia,
        allowAnyLink: channels.allowAnyLink,
        slowmode: channels.slowmode,
        locked: channels.locked,
        wordFilter: channels.wordFilter,
        trustedOnly: channels.trustedOnly,
      })
      .from(channels)
      .where(eq(channels.private, false))
      .orderBy(asc(channels.position), asc(channels.name));

    const [roleMap, perms, userRoleIdSet, tagShut] = await Promise.all([
      getChannelRoleIdsBulk(rows.map((r) => r.name)),
      getEffectivePermissions(user),
      getUserRoleIdSet(user.id),
      tagShutChannels(user.id),
    ]);
    const isManager = can(perms, PERMISSIONS.MANAGE_CHANNELS);
    const aboveRoles = bypassesChannelRoles(perms);
    const canPostLocked = can(perms, PERMISSIONS.LOCKDOWN);
    const { chatLocked } = await getLockdown();
    let trustOnce: ReturnType<typeof getTrust> | undefined;
    const visible = [];
    for (const ch of rows) {
      const { postRoleIds = [], viewRoleIds = [] } = roleMap.get(ch.name) ?? {};
      const canView =
        aboveRoles ||
        (!tagShut.has(ch.name) &&
          (viewRoleIds.length === 0 || hasAnyRole(userRoleIdSet, viewRoleIds)));
      if (!canView) continue;
      // Mirrors channelPostAccess: a lock overrides role grants and MANAGE_CHANNELS
      // alike, so the composer disables for moderators too rather than letting
      // them type into a 403.
      // A lockdown reads as every channel being locked, so the composer's
      // existing locked banner covers it with no new client state.
      // Voice has its own site-wide lock (voiceLocked), so a chat lockdown
      // must not mark every voice row locked and offer to unlock it.
      const locked = ch.locked || (chatLocked && ch.kind !== "voice");
      // Resolved once, and only when a channel needs it: the count behind it
      // is not free.
      const trustedOk =
        !ch.trustedOnly || isManager || (await (trustOnce ??= getTrust(user.id, perms))).trusted;
      const canPost =
        (!locked || canPostLocked) &&
        (aboveRoles || postRoleIds.length === 0 || hasAnyRole(userRoleIdSet, postRoleIds)) &&
        trustedOk;
      visible.push({ ...ch, locked, postRoleIds, viewRoleIds, canPost });
    }
    return reply.send(visible);
  });

  
  fastify.get("/api/chat/categories", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });
    const rows = await db
      .select()
      .from(channelCategories)
      .orderBy(asc(channelCategories.position), asc(channelCategories.id));
    return reply.send(rows);
  });

  
  fastify.post("/api/chat/categories", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });
    if (!can(await getEffectivePermissions(user), PERMISSIONS.MANAGE_CHANNELS))
      return reply.status(403).send({ error: "Missing Manage Channels" });
    const name = String((req.body as { name?: string })?.name ?? "")
      .trim()
      .slice(0, 32);
    if (!name) return reply.status(400).send({ error: "Name required" });
    const [created] = await db
      .insert(channelCategories)
      .values({ name, position: 0, createdAt: new Date().toISOString() })
      .returning();
    await audit(user, { type: "chat.category_created", target: { label: created.name } });
    return reply.send(created);
  });

  
  fastify.patch("/api/chat/categories/:id", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });
    if (!can(await getEffectivePermissions(user), PERMISSIONS.MANAGE_CHANNELS))
      return reply.status(403).send({ error: "Missing Manage Channels" });
    const id = Number((req.params as { id: string }).id);
    const body = req.body as { name?: string; position?: number };
    const patch: Record<string, unknown> = {};
    if (body.name !== undefined)
      patch.name = String(body.name).trim().slice(0, 32);
    if (body.position !== undefined) patch.position = Number(body.position) || 0;
    if (Object.keys(patch).length === 0)
      return reply.status(400).send({ error: "Nothing to update" });
    const [updated] = await db
      .update(channelCategories)
      .set(patch)
      .where(eq(channelCategories.id, id))
      .returning();
    if (!updated) return reply.status(404).send({ error: "Category not found" });
    await audit(user, {
      type: "chat.category_updated",
      target: { label: updated.name },
      changes: Object.keys(patch).join(", "),
    });
    return reply.send(updated);
  });

  
  fastify.delete("/api/chat/categories/:id", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });
    if (!can(await getEffectivePermissions(user), PERMISSIONS.MANAGE_CHANNELS))
      return reply.status(403).send({ error: "Missing Manage Channels" });
    const id = Number((req.params as { id: string }).id);
    const [category] = await db
      .select({ name: channelCategories.name })
      .from(channelCategories)
      .where(eq(channelCategories.id, id))
      .limit(1);
    
    await db
      .update(channels)
      .set({ categoryId: null })
      .where(eq(channels.categoryId, id));
    await db.delete(channelCategories).where(eq(channelCategories.id, id));
    if (category)
      await audit(user, { type: "chat.category_deleted", target: { label: category.name } });
    return reply.send({ success: true });
  });

  
  fastify.post("/api/chat/categories/reorder", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });
    if (!can(await getEffectivePermissions(user), PERMISSIONS.MANAGE_CHANNELS))
      return reply.status(403).send({ error: "Missing Manage Channels" });
    const items =
      (req.body as { items?: { id: number; position: number }[] })?.items ?? [];
    for (const it of items) {
      await db
        .update(channelCategories)
        .set({ position: Number(it.position) || 0 })
        .where(eq(channelCategories.id, Number(it.id)));
    }
    if (items.length)
      await audit(user, { type: "chat.categories_reordered", count: items.length });
    return reply.send({ success: true });
  });

  
  fastify.post("/api/chat/channels/reorder", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });
    if (!can(await getEffectivePermissions(user), PERMISSIONS.MANAGE_CHANNELS))
      return reply.status(403).send({ error: "Missing Manage Channels" });
    const items =
      (
        req.body as {
          items?: { name: string; categoryId: number | null; position: number }[];
        }
      )?.items ?? [];
    for (const it of items) {
      await db
        .update(channels)
        .set({
          categoryId: it.categoryId == null ? null : Number(it.categoryId),
          position: Number(it.position) || 0,
        })
        .where(eq(channels.name, String(it.name)));
    }
    if (items.length)
      await audit(user, { type: "chat.channels_reordered", count: items.length });
    return reply.send({ success: true });
  });

  
  fastify.post("/api/chat/channels", {
    config: { rateLimit: { max: 5, timeWindow: "1 minute" } },
  }, async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });

    
    const perms = await getEffectivePermissions(user);
    if (!can(perms, PERMISSIONS.MANAGE_CHANNELS))
      return reply.status(403).send({ error: "Missing Manage Channels" });

    const name = normalizeChannelName(
      (req.body as { name?: string })?.name ?? "",
    );
    if (!name) return reply.status(400).send({ error: "Invalid channel name" });
    const [existing] = await db
      .select({ name: channels.name })
      .from(channels)
      .where(eq(channels.name, name))
      .limit(1);
    if (existing)
      return reply.status(409).send({ error: "Channel already exists" });


    const body = req.body as { postRoleIds?: unknown; viewRoleIds?: unknown; kind?: unknown };
    const postRoleIds = Array.isArray(body.postRoleIds)
      ? [...new Set(body.postRoleIds.map(Number).filter(Number.isFinite))]
      : [];
    const viewRoleIds = Array.isArray(body.viewRoleIds)
      ? [...new Set(body.viewRoleIds.map(Number).filter(Number.isFinite))]
      : [];
    const kind = body.kind === "voice" ? "voice" : "text";

    await db.insert(channels).values({
      name,
      private: false,
      kind,
      createdBy: user.id,
      createdAt: new Date().toISOString(),
    });
    if (postRoleIds.length)
      await db
        .insert(channelPostRoles)
        .values(postRoleIds.map((roleId) => ({ channelName: name, roleId })));
    if (viewRoleIds.length)
      await db
        .insert(channelViewRoles)
        .values(viewRoleIds.map((roleId) => ({ channelName: name, roleId })));
    await audit(user, {
      type: "chat.channel_created",
      target: { label: `#${name}` },
      changes: `kind=${kind}`,
    });
    return reply.send({
      name,
      private: false,
      kind,
      postRoleIds,
      viewRoleIds,
      // An admin may make a channel for a role they don't hold.
      canPost: !(await shutOutByChannelRoles(user.id, perms, name)),
    });
  });

  
  fastify.patch("/api/chat/channels/:name", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });
    const actorPerms = await getEffectivePermissions(user);
    const { name } = req.params as { name: string };
    const body = req.body as {
      postRoleIds?: unknown;
      viewRoleIds?: unknown;
      categoryId?: number | null;
      position?: number;
      allowMedia?: boolean;
      allowAnyLink?: boolean;
      slowmode?: number;
      locked?: boolean;
      wordFilter?: boolean;
      trustedOnly?: boolean;
    };
    if (!can(actorPerms, PERMISSIONS.MANAGE_CHANNELS)) {
      // SET_SLOWMODE reaches this endpoint for slowmode and nothing else, so a
      // mod can calm a channel without the rest of MANAGE_CHANNELS. Any other
      // key in the body, and it is an ordinary MANAGE_CHANNELS request.
      const keys = Object.keys(body ?? {});
      const slowmodeOnly = keys.length > 0 && keys.every((k) => k === "slowmode");
      if (!slowmodeOnly || !can(actorPerms, PERMISSIONS.SET_SLOWMODE))
        return reply.status(403).send({ error: "Missing Manage Channels" });
      if (!(await canViewChannel(user.id, actorPerms, name)))
        return reply.status(403).send({ error: "Channel not found" });
    } else if (await shutOutByChannelRoles(user.id, actorPerms, name))
      return reply.status(403).send({ error: SHUT_OUT_EDIT_ERROR });
    const patch: Record<string, unknown> = {};
    if (body.categoryId !== undefined)
      patch.categoryId = body.categoryId == null ? null : Number(body.categoryId);
    if (body.position !== undefined) patch.position = Number(body.position) || 0;
    if (body.allowMedia !== undefined) patch.allowMedia = !!body.allowMedia;
    if (body.allowAnyLink !== undefined) patch.allowAnyLink = !!body.allowAnyLink;
    if (body.wordFilter !== undefined) patch.wordFilter = !!body.wordFilter;
    if (body.trustedOnly !== undefined) patch.trustedOnly = !!body.trustedOnly;
    if (body.locked !== undefined) {
      // Stricter than everything else on this endpoint. MANAGE_CHANNELS is a
      // staff permission, and staff able to unlock could simply unlock and
      // post — the lock would gate nothing.
      if (!can(actorPerms, PERMISSIONS.LOCKDOWN))
        return reply.status(403).send({ error: "Missing Lockdown" });
      patch.locked = !!body.locked;
    }
    if (body.slowmode !== undefined) {
      // Sub-second slowmode is allowed. The column is declared INTEGER, but
      // that is only an affinity in SQLite -- a non-integral value is kept as
      // REAL and reads back as 0.5, so this needs no migration. Rounded to
      // 0.01s so a float from the wire cannot store a value nobody can retype.
      const n = Number(body.slowmode);
      const seconds = Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
      patch.slowmode = Math.min(Math.max(seconds, 0), 21600);
    }

    let postRoleIds: number[] | undefined;
    let viewRoleIds: number[] | undefined;
    if (body.postRoleIds !== undefined)
      postRoleIds = Array.isArray(body.postRoleIds)
        ? [...new Set(body.postRoleIds.map(Number).filter(Number.isFinite))]
        : [];
    if (body.viewRoleIds !== undefined)
      viewRoleIds = Array.isArray(body.viewRoleIds)
        ? [...new Set(body.viewRoleIds.map(Number).filter(Number.isFinite))]
        : [];

    if (
      Object.keys(patch).length === 0 &&
      postRoleIds === undefined &&
      viewRoleIds === undefined
    )
      return reply.status(400).send({ error: "Nothing to update" });

    const [before] =
      patch.slowmode !== undefined
        ? await db
            .select({ slowmode: channels.slowmode })
            .from(channels)
            .where(eq(channels.name, name))
            .limit(1)
        : [];
    let updated;
    if (Object.keys(patch).length > 0) {
      [updated] = await db
        .update(channels)
        .set(patch)
        .where(eq(channels.name, name))
        .returning();
      if (!updated) return reply.status(404).send({ error: "Channel not found" });
    } else {
      [updated] = await db
        .select()
        .from(channels)
        .where(eq(channels.name, name))
        .limit(1);
      if (!updated) return reply.status(404).send({ error: "Channel not found" });
    }

    if (postRoleIds !== undefined) {
      await db
        .delete(channelPostRoles)
        .where(eq(channelPostRoles.channelName, name));
      if (postRoleIds.length)
        await db
          .insert(channelPostRoles)
          .values(postRoleIds.map((roleId) => ({ channelName: name, roleId })));
    }
    if (viewRoleIds !== undefined) {
      await db
        .delete(channelViewRoles)
        .where(eq(channelViewRoles.channelName, name));
      if (viewRoleIds.length)
        await db
          .insert(channelViewRoles)
          .values(viewRoleIds.map((roleId) => ({ channelName: name, roleId })));
    }

    if (before && typeof patch.slowmode === "number" && patch.slowmode !== before.slowmode)
      await postSlowmodeNotice(name, patch.slowmode);
    // Joins are checked, but the people already in the call are not until
    // they rejoin, so a lock would leave the ones it was meant for talking.
    if (updated.kind === "voice" && (patch.locked === true || patch.trustedOnly === true))
      void evictFromVoiceChannel(name).catch(() => {});

    const { postRoleIds: pIds, viewRoleIds: vIds } = await getChannelRoleIds(name);
    const changeKeys = [
      ...Object.keys(patch),
      ...(postRoleIds !== undefined ? ["post roles"] : []),
      ...(viewRoleIds !== undefined ? ["view roles"] : []),
    ];
    await audit(user, {
      type: "chat.channel_updated",
      target: { label: `#${name}` },
      changes: changeKeys.join(", "),
    });
    return reply.send({ ...updated, postRoleIds: pIds, viewRoleIds: vIds });
  });

  
  fastify.delete("/api/chat/channels/:name", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });
    const perms = await getEffectivePermissions(user);
    if (!can(perms, PERMISSIONS.MANAGE_CHANNELS))
      return reply.status(403).send({ error: "Missing Manage Channels" });
    const { name } = req.params as { name: string };
    if (await shutOutByChannelRoles(user.id, perms, name))
      return reply.status(403).send({ error: SHUT_OUT_EDIT_ERROR });
    if (name === DEFAULT_CHANNEL)
      return reply.status(400).send({ error: "Can't delete #general" });
    if (await isAuditChannel(name))
      return reply.status(409).send({
        error: "Move logging with /startlog or disable it with /stoplog first.",
      });
    if (await isChatLogChannel(name))
      return reply.status(409).send({
        error: "Move chat logging with /startchatlog or disable it with /stopchatlog first.",
      });
    // In slices, and before the channel row goes: one DELETE over a log
    // channel froze the process for as long as it took. If the process dies
    // part-way the channel is still listed, and deleting it again finishes.
    await deleteRoomMessages(name);
    await db.delete(channelPostRoles).where(eq(channelPostRoles.channelName, name));
    await db.delete(channelViewRoles).where(eq(channelViewRoles.channelName, name));
    await db.delete(channels).where(eq(channels.name, name));
    await audit(user, { type: "chat.channel_deleted", target: { label: `#${name}` } });
    return reply.send({ success: true });
  });

  
  fastify.get("/api/chat/channels/:name/messages", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });
    const { name } = req.params as { name: string };

    const [chan] = await db
      .select({
        name: channels.name,
        private: channels.private,
      })
      .from(channels)
      .where(eq(channels.name, name))
      .limit(1);
    if (!chan) return reply.status(404).send({ error: "Channel not found" });
    const perms = await getEffectivePermissions(user);
    if (!(await canViewChannel(user.id, perms, chan.name)))
      return reply.status(403).send({ error: "Channel not found" });

    const q = req.query as { before?: string; after?: string; limit?: string };
    const before = q.before ? Number(q.before) : undefined;
    const after = q.after ? Number(q.after) : undefined;
    const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 100);

    
    
    if (after !== undefined && Number.isFinite(after)) {
      const newer = await db
        .select()
        .from(messages)
        .where(and(eq(messages.room, name), gt(messages.id, after)))
        .orderBy(asc(messages.id))
        .limit(limit);
      const rx = await reactionsForMessages(newer.map((r) => r.id));
      return reply.send(
        newer.map((r) => ({ ...r, reactions: rx.get(r.id) ?? [] })),
      );
    }

    const where =
      before && Number.isFinite(before)
        ? and(eq(messages.room, name), lt(messages.id, before))
        : eq(messages.room, name);

    const rows = await db
      .select()
      .from(messages)
      .where(where)
      .orderBy(desc(messages.id))
      .limit(limit);

    const reactions = await reactionsForMessages(rows.map((r) => r.id));
    const withReactions = rows.map((r) => ({
      ...r,
      reactions: reactions.get(r.id) ?? [],
    }));

    return reply.send(withReactions.reverse());
  });


  // Message search. Everyone can search one channel (in=<room>, what the
  // client sends by default) or everything they can see (in=all) by text.
  // Staff, meaning anyone holding a moderation bit (trial mods included),
  // also get Discord-style filters. Nobody searches past view roles or into
  // a DM they aren't in.
  fastify.get(
    "/api/chat/search",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const user = await getUserFromAccessToken(req);
      if (!user) return reply.status(401).send({ error: "Unauthorized" });

      const query = req.query as Record<string, string | string[] | undefined>;
      const one = (key: string) => {
        const raw = query[key];
        return String((Array.isArray(raw) ? raw[0] : raw) ?? "").trim();
      };
      const many = (key: string) => {
        const raw = query[key];
        return (Array.isArray(raw) ? raw : raw === undefined ? [] : [raw])
          .flatMap((v) => String(v).split(","))
          .map((v) => v.trim().replace(/^[@#]/, ""))
          .filter(Boolean)
          .slice(0, 10);
      };
      const empty = { results: [], nextCursor: null };

      const ftsQuery = buildFtsQuery(one("q"));
      const from = many("from");
      const mentions = many("mentions");
      const has = many("has");
      const author = one("author");
      const before = one("before");
      const after = one("after");
      if (has.some((h) => !(h in SEARCH_HAS)))
        return reply.status(400).send({ error: `has: is one of ${Object.keys(SEARCH_HAS).join(", ")}` });
      if (author && author !== "bot" && author !== "user")
        return reply.status(400).send({ error: "author: is bot or user" });
      const beforeMs = before ? new Date(before).getTime() : null;
      const afterMs = after ? new Date(after).getTime() : null;
      if (Number.isNaN(beforeMs) || Number.isNaN(afterMs))
        return reply.status(400).send({ error: "Dates look like 2026-09-25" });

      const staffFilter =
        from.length > 0 || mentions.length > 0 || has.length > 0 || !!author || !!before || !!after;
      const perms = await getEffectivePermissions(user);
      if (staffFilter && !can(perms, MODERATOR_PERMISSIONS))
        return reply.status(403).send({ error: "Filters are for staff" });
      if (!ftsQuery && !staffFilter) return reply.send(empty);

      const limit = Math.min(Math.max(Number(one("limit")) || 25, 1), 50);
      const cursor = Number(one("cursor")) || null;

      // The rooms this caller may search, decided before the query rather
      // than by filtering its results, so a page is always full.
      const scope = one("in") || "all";
      let rooms: string[];
      if (scope === "all") {
        // Not match threads: no page can open a result from one yet, and the room list
        // would grow by one per match.
        const names = (await db.select({ name: channels.name }).from(channels).where(ne(channels.kind, "match"))).map((c) => c.name);
        const viewable = await filterViewableChannels(user.id, perms, names);
        // The chat log repeats every message and the audit log is staff
        // actions; both are searchable only by name.
        const logs = new Set([await getChatLogChannel(), await getAuditChannel()]);
        const dms = await db
          .select({ id: conversationMembers.conversationId })
          .from(conversationMembers)
          .where(eq(conversationMembers.userId, user.id));
        rooms = [...[...viewable].filter((n) => !logs.has(n)), ...dms.map((d) => d.id)];
      } else {
        const [chan] = await db
          .select({ name: channels.name })
          .from(channels)
          .where(eq(channels.name, scope))
          .limit(1);
        const allowed = chan
          ? await canViewChannel(user.id, perms, chan.name)
          : (
              await db
                .select({ id: conversationMembers.conversationId })
                .from(conversationMembers)
                .where(
                  and(
                    eq(conversationMembers.conversationId, scope),
                    eq(conversationMembers.userId, user.id),
                  ),
                )
                .limit(1)
            ).length > 0;
        if (!allowed) return reply.status(404).send({ error: "Channel not found" });
        rooms = [scope];
      }
      if (rooms.length === 0) return reply.send(empty);

      // The unary plus keeps SQLite off the room index for a many-room
      // search: walking ids newest-first stops after one page, where the index
      // would gather and sort every message in every room first.
      const conds: SQL[] = [
        rooms.length === 1
          ? eq(messages.room, rooms[0])
          : sql`+${messages.room} IN ${rooms}`,
      ];
      if (ftsQuery)
        conds.push(sql`${messages.id} IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ${ftsQuery})`);
      if (from.length) {
        // users.username is NOCASE, so this matches regardless of case.
        const ids = (
          await db.select({ id: users.id }).from(users).where(inArray(users.username, from))
        ).map((u) => u.id);
        if (ids.length === 0) return reply.send(empty);
        conds.push(inArray(messages.fromUserId, ids));
      }
      // ponytail: a substring match, so @al also finds @alice; mentions are
      // only stored as text in the message.
      if (mentions.length)
        conds.push(or(...mentions.map((name) => likeContains(messages.content, `@${name}`)))!);
      if (has.length) conds.push(or(...has.map((h) => SEARCH_HAS[h as SearchHas]))!);
      if (author === "bot") conds.push(eq(messages.fromUserId, CHERRIBOT_ID));
      if (author === "user") conds.push(ne(messages.fromUserId, CHERRIBOT_ID));
      if (afterMs !== null) conds.push(gte(messages.id, await messageIdBound(new Date(afterMs).toISOString())));
      if (beforeMs !== null) conds.push(lt(messages.id, await messageIdBound(new Date(beforeMs).toISOString())));
      if (cursor) conds.push(lt(messages.id, cursor));

      // ponytail: a filter-only staff search for something rare walks every
      // message in scope before giving up (about a second on prod's 1.25M).
      // Back the common filters with FTS if staff hit that.
      const rows = await db
        .select({
          id: messages.id,
          fromUserId: messages.fromUserId,
          username: messages.username,
          display: users.display,
          avatarUrl: messages.avatarUrl,
          content: messages.content,
          badges: messages.badges,
          sentAt: messages.sentAt,
          room: messages.room,
          toUserId: messages.toUserId,
          replyToId: messages.replyToId,
          imageUrl: messages.imageUrl,
        })
        .from(messages)
        .leftJoin(users, eq(users.id, messages.fromUserId))
        .where(and(...conds))
        .orderBy(desc(messages.id))
        .limit(limit + 1);
      const results = rows.slice(0, limit);
      return reply.send({
        results,
        nextCursor: rows.length > limit ? results[results.length - 1].id : null,
      });
    },
  );


  fastify.post("/api/chat/channels/:name/messages", {
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
  }, async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });

    const { name } = req.params as { name: string };
    const body = req.body as {
      content?: string;
      replyToId?: number;
      gifId?: string;
      gifUrl?: string;
      trackShare?: Record<string, unknown>;
      sharedPlaylistId?: string;
      partyInvite?: Record<string, unknown>;
      linkCheck?: Record<string, unknown>;
      poll?: Record<string, unknown>;
    };
    // Reassigned below when the word filter censors part of it.
    let content = String(body?.content ?? "").trim();
    // The id is resolved through Giphy rather than trusting a URL from the
    // client: that is what keeps a message to a real, rated-G entry from the
    // corpus the picker searches. `gifUrl` is the older client's path and is
    // held to the CDN's GIF paths -- drop it once those clients are gone.
    const gifUrl = body?.gifId
      ? await resolveGiphyGif(body.gifId)
      : body?.gifUrl && isGiphyUrl(body.gifUrl)
        ? body.gifUrl
        : null;
    if ((body?.gifId || body?.gifUrl) && !gifUrl)
      return reply.status(400).send({ error: "That GIF can't be sent." });
    const trackShareJson = sanitizeTrackShare(body?.trackShare);
    const sharedPlaylistId = body?.sharedPlaylistId ?? null;
    const partyInviteJson = sanitizePartyInvite(body?.partyInvite);
    const linkCheckJson = sanitizeLinkCheck(body?.linkCheck);
    // Validated up front so a malformed poll is rejected before any of the
    // channel work below; the row itself is only written once the send is
    // certain to succeed, so a rejected message never leaves an orphan poll.
    const pollDraft = sanitizePollDraft(body?.poll);
    if (body?.poll && !pollDraft)
      return reply.status(400).send({
        error: `A poll needs a question and ${MIN_OPTIONS}-${MAX_OPTIONS} distinct options`,
      });
    if (
      !content &&
      !gifUrl &&
      !trackShareJson &&
      !sharedPlaylistId &&
      !partyInviteJson &&
      !linkCheckJson &&
      !pollDraft
    )
      return reply.status(400).send({ error: "Empty message" });
    // The real cap depends on the sender's rank, which is looked up with the
    // channel below; this only turns away what nobody may send.
    if (content.length > MAX_REQUEST_MESSAGE_LENGTH)
      return reply.status(400).send({ error: "Message too long" });

    // Hard block for ERP / sexual solicitation. Runs before the ban check so a
    // policy refusal reads as one, rather than as a phantom ban.
    const erp = await erpRefusal(content, fastify.log);
    if (erp) return reply.status(400).send(erp);

    // One read of the sender's row for the ban, the timeout and the media
    // switch: it used to be read once for the ban and again for the rest.
    const [mod] = await db
      .select({
        chatBannedUntil: users.chatBannedUntil,
        banReason: users.banReason,
        banNoAppeal: users.banNoAppeal,
        lastFingerprint: users.lastFingerprint,
        deviceBanExempt: users.deviceBanExempt,
        muted: users.chatMutedUntil,
        muteReason: users.muteReason,
        mediaRevoked: users.mediaRevoked,
        watchedUntil: users.watchedUntil,
        trustOverride: users.trustOverride,
      })
      .from(users)
      .where(eq(users.id, user.id))
      .limit(1);
    const blocked = await chatBlockFor(mod, req);
    if (blocked)
      return reply.status(403).send({
        error: "You are banned from chat",
        reason: blocked.reason,
        until: blocked.until ?? null,
      });
    const now = Date.now();
    if (mod?.muted && new Date(mod.muted).getTime() > now)
      return reply.status(403).send({
        error: "You are timed out",
        reason: mod.muteReason ?? null,
        until: mod.muted,
      });

    const [channel] = await db
      .select({
        name: channels.name,
        private: channels.private,
        allowAnyLink: channels.allowAnyLink,
        allowMedia: channels.allowMedia,
        slowmode: channels.slowmode,
        locked: channels.locked,
        wordFilter: channels.wordFilter,
      })
      .from(channels)
      .where(eq(channels.name, name))
      .limit(1);
    if (!channel) return reply.status(404).send({ error: "Channel not found" });

    const perms = await getEffectivePermissions(user);
    const isManager = can(perms, PERMISSIONS.MANAGE_CHANNELS);
    const access = await channelPostAccess(
      user.id,
      perms,
      channel.name,
      channel.locked,
    );
    if (!access.view)
      return reply.status(403).send({ error: "Channel not found" });
    if (!access.post)
      return reply.status(403).send({
        error: postDeniedError(access),
      });
    if (content.length > messageLimit(perms))
      return reply.status(400).send({ error: "Message too long" });
    // Big text is for moderators.
    if (!can(perms, MODERATOR_PERMISSIONS)) content = neutralizeHeadings(content);

    // Ahead of the word filter, which would refuse the message first and so
    // stop a disguised slur from ever reaching its ban.
    const screenUser = screenUserOf(user, mod);
    const screenCtx = { room: name, path: "send" as const, req, log: fastify.log };
    const slur = await screenSlur(screenUser, perms, content, screenCtx);
    if (slur) return reply.status(slur.status).send(slur.body);
    const wall = await screenWall(screenUser, perms, content, screenCtx);
    if (wall) return reply.status(wall.status).send(wall.body);

    const filtered = await applyWordFilter(user, name, content, channel.wordFilter, "message");
    if ("error" in filtered)
      return reply.status(400).send({ error: filtered.error, code: "word_filter" });
    content = filtered.content;
    if (pollDraft && !can(perms, PERMISSIONS.CREATE_POLLS))
      return reply
        .status(403)
        .send({ error: "You don't have permission to create polls" });
    if (
      !isManager &&
      !channel.allowAnyLink &&
      !(await linksPass(user, channel.name, withCardLink(content, linkCheckJson), "message"))
    )
      return reply.status(403).send({
        error: LINKS_BLOCKED_ERROR,
        ...(checkCommandLink(content) ? { code: "private_check" } : {}),
      });
    if (
      !channel.allowAnyLink &&
      dmLinkOffer(user, perms, channel.name, content, body?.replyToId, "message")
    )
      return reply.status(403).send({ error: LINKS_BY_DM_ERROR });
    if (gifUrl && !isManager && !channel.allowMedia)
      return reply
        .status(403)
        .send({ error: "Media isn't allowed in this channel", code: "media_not_allowed" });
    if (gifUrl && mod?.mediaRevoked)
      return reply.status(403).send({ error: MEDIA_REVOKED_ERROR });
    if (gifUrl) {
      const denied = await untrustedMediaError(user.id, perms);
      if (denied) return reply.status(403).send(denied);
    }
    // GIFs and song shares share one gap with image uploads, so alternating
    // between them is no way around it.
    const sendsMedia = !!gifUrl || !!trackShareJson;
    if (sendsMedia && !can(perms, MODERATOR_PERMISSIONS)) {
      const waitMs = mediaCooldownLeft(lastMediaAt.get(user.id), now);
      if (waitMs > 0)
        return reply.status(429).send({ error: `Media cooldown: wait ${formatWait(waitMs)}` });
    }
    if (
      !can(perms, PERMISSIONS.MANAGE_CHANNELS | PERMISSIONS.SET_SLOWMODE) &&
      channel.slowmode > 0
    ) {
      const key = `${name}:${user.id}`;
      const last = lastPostAt.get(key) ?? 0;
      const waitMs = channel.slowmode * 1000 - (now - last);
      if (waitMs > 0)
        return reply.status(429).send({
          error: `Slowmode: wait ${formatWait(waitMs)}`,
        });
    }
    const personalWaitMs = await personalSlowmodeWait(user.id, perms, now);
    if (personalWaitMs > 0)
      return reply.status(429).send({
        error: `You're in slowmode after recent infractions: wait ${formatWait(personalWaitMs)}`,
      });

    // SCREEN HOOK (send): every cheap rejection has run, nothing is stored yet.
    // A rejection from the LLM pre-check belongs here, so a screened-out
    // message never gets a poll row, a coin or a log copy.
    const screened = await screenContent(screenUser, perms, content, screenCtx);
    if (screened) return reply.status(screened.status).send(screened.body);

    // Written last: every rejection path above has been cleared, so this row is
    // always claimed by the message inserted immediately below.
    const pollId = pollDraft ? await createPoll(user.id, pollDraft) : null;

    const badges = JSON.stringify(await getEffectiveBadges(user));
    const logChannel = await sentLogChannel(name, { id: user.id, username: user.username });
    // The message, the sender's coin and the log channel's copy in one commit.
    // Everything that announces them comes after it, further down.
    const { message: inserted, earned, logCopy } = storeSentMessage(
      {
        fromUserId: user.id,
        username: user.username,
        avatarUrl: user.pfp,
        content,
        badges,
        sentAt: new Date().toISOString(),
        room: name,
        replyToId: body?.replyToId ?? null,
        imageUrl: gifUrl,
        trackShareJson,
        sharedPlaylistId,
        partyInviteJson,
        linkCheckJson,
        pollId,
        // Stamped here so the client can render the @everyone chip without
        // having to know the sender's permissions. `inserted` below is what
        // gets broadcast, returned, and later re-read by history, so this one
        // assignment reaches every path the message travels.
        mentionsEveryone:
          can(perms, PERMISSIONS.MENTION_EVERYONE) && hasEveryoneToken(content),
        mentionsStaff: can(perms, PERMISSIONS.PING_STAFF) && hasStaffToken(content),
      },
      logChannel ? (message) => sentLogRow(logChannel, message) : undefined,
    );
    if (channel.slowmode > 0) lastPostAt.set(`${name}:${user.id}`, now);
    if (sendsMedia) lastMediaAt.set(user.id, now);
    // Counted after the insert, so only messages that actually posted add up.
    if (!can(perms, MODERATOR_PERMISSIONS)) {
      // Both windows are always fed, so a burst that is also short messages
      // doesn't leave a full window behind to trip the other rule next time.
      const shortIds = noteShortMessage(user.id, content, inserted.id, now);
      const spam = noteMessage(user.id, content || gifUrl || "", now) ?? (shortIds ? "short" : null);
      if (spam && (await getLockdown()).automodEnabled) {
        if (spam === "short" && shortIds)
          void deleteAutomodMessages(shortIds, name).catch((err) =>
            console.error("[automod] delete failed", err),
          );
        if (spamStrike(user.id, now) === "warn") automodWarn(user.id, spamReason(spam));
        else
          void automodTimeout(user.id, spamReason(spam), name).catch((err) =>
            console.error("[automod] timeout failed", err),
          );
      }
    }

    // The coin and the log copy are committed already; what is left is to say
    // so. One tick later, so they still go out behind the message and the
    // sender's acknowledgement, as they did while they were background writes.
    // Errors here must not fail the message send.
    void Promise.resolve()
      .then(() => {
        if (earned) announceEarn(earned);
        if (logCopy?.room) broadcast(logCopy.room, logCopy);
        // As before, a send whose coin could not be written skips this.
        if (earned) return checkMessageMilestones(user.id);
      })
      .catch(() => {});

    // Before the message goes out, so no frame behind it still says "typing".
    typing.stop(name, user.id);
    broadcast(name, inserted);

    queueChannelActivity(name);
    // The message is already durable and broadcast. Mention fan-out must not
    // hold the sender's HTTP acknowledgement behind another lookup.
    void notifyMentions({
      content,
      room: name,
      senderId: user.id,
      senderName: user.username,
      canMentionEveryone: can(perms, PERMISSIONS.MENTION_EVERYONE),
      canPingStaff: can(perms, PERMISSIONS.PING_STAFF),
    }).catch(() => {});
    return reply.send(inserted);
  });

  // /flip, /roll and /8ball in a channel. The caller has to be able to post
  // here — the bot speaks on their behalf, so it must not become a way to put
  // text in a channel you're locked out of — and the result is rolled server
  // side, since a client-decided "Heads" is just a claim.
  fastify.post("/api/chat/channels/:name/bot", {
    config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
  }, async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });

    const { name } = req.params as { name: string };
    const body = req.body as {
      command?: string;
      arg?: string;
      replyToId?: number;
    };
    const command = String(body?.command ?? "").toLowerCase();
    if (!isBotCommand(command))
      return reply.status(400).send({ error: "Unknown command" });

    const gate = await chatPostGate(user, req, name);
    if ("error" in gate)
      return reply.status(gate.error.status).send(gate.error.body);
    const { channel, perms, screenUser } = gate;
    const screenCtx = { room: channel.name, path: "bot" as const, req, log: fastify.log };

    let arg = String(body?.arg ?? "");
    // /8ball posts the question back, so it has to pass the same filter and
    // link rule as a message or it's a way to say anything in any channel.
    if (command === "8ball") {
      // Cut to what gets posted first, so text that never reaches the channel
      // can't trip the filter or bloat the filter log.
      arg = arg.trim().slice(0, MAX_QUESTION);
      // The bot would otherwise say, as itself, what a send of the same text
      // is refused for.
      const erp = await erpRefusal(arg, fastify.log);
      if (erp) return reply.status(400).send(erp);
      const slur = await screenSlur(screenUser, perms, arg, screenCtx);
      if (slur) return reply.status(slur.status).send(slur.body);
      const filtered = await applyWordFilter(user, channel.name, arg, channel.wordFilter, "message");
      if ("error" in filtered)
        return reply.status(400).send({ error: filtered.error, code: "word_filter" });
      arg = filtered.content;
      if (
        !can(perms, PERMISSIONS.MANAGE_CHANNELS) &&
        !channel.allowLinks &&
        !(await linksPass(user, channel.name, arg, "message"))
      )
        return reply.status(403).send({ error: LINKS_BLOCKED_ERROR });
    }
    const result = runBotCommand(command, arg, user.username);
    if ("error" in result) return reply.status(400).send({ error: result.error });
    const now = Date.now();
    // Keyed per user, not per channel, so hopping channels doesn't reset it;
    // `!` can't appear in a channel name, so it never clashes with slowKey.
    // Channel slowmode shares the messages route's key, so a command can't
    // stand in for the message slowmode just refused.
    const botKey = `!bot:${user.id}`;
    const slowKey = `${channel.name}:${user.id}`;
    if (!can(perms, PERMISSIONS.MANAGE_CHANNELS | PERMISSIONS.SET_SLOWMODE)) {
      const botWaitMs = BOT_COOLDOWN_MS - (now - (lastPostAt.get(botKey) ?? 0));
      if (botWaitMs > 0)
        return reply.status(429).send({
          error: `Slow down: wait ${formatWait(botWaitMs)}`,
        });
      if (channel.slowmode > 0) {
        const waitMs =
          channel.slowmode * 1000 - (now - (lastPostAt.get(slowKey) ?? 0));
        if (waitMs > 0)
          return reply.status(429).send({
            error: `Slowmode: wait ${formatWait(waitMs)}`,
          });
      }
    }
    // /8ball echoes the question back, so without this the bot is a way to
    // keep talking through a personal slowmode.
    const personalWaitMs = await personalSlowmodeWait(user.id, perms, now);
    if (personalWaitMs > 0)
      return reply.status(429).send({
        error: `You're in slowmode after recent infractions: wait ${formatWait(personalWaitMs)}`,
      });

    // SCREEN HOOK (bot): only /8ball carries user text (`arg`, already cut to
    // MAX_QUESTION). Screen it here, after the cooldowns and before the bot
    // posts it as itself.
    if (command === "8ball") {
      const screened = await screenContent(screenUser, perms, arg, screenCtx);
      if (screened) return reply.status(screened.status).send(screened.body);
    }
    const inserted = await postAsCherribot(
      channel.name,
      result.content,
      body?.replyToId ?? null,
    );
    lastPostAt.set(botKey, now);
    if (channel.slowmode > 0) lastPostAt.set(slowKey, now);
    await writeChatLogEvent({
      type: "message.sent",
      messageId: inserted.id,
      author: { id: inserted.fromUserId, username: inserted.username },
      room: channel.name,
      at: inserted.sentAt,
      content: inserted.content,
    });
    queueChannelActivity(channel.name);
    return reply.send(inserted);
  });


  fastify.post("/api/chat/messages/:id/react", {
    config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
  }, async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });

    const blocked = await checkChatAccess(user.id, req);
    if (blocked)
      return reply.status(403).send({ error: "You are banned from chat", reason: blocked.reason });
    const timeout = await checkChatTimeout(user.id);
    if (timeout)
      return reply
        .status(403)
        .send({ error: "You are timed out", reason: timeout.reason, until: timeout.until });

    const id = Number((req.params as { id: string }).id);
    if (!Number.isFinite(id))
      return reply.status(400).send({ error: "Invalid message id" });
    const emoji = String((req.body as { emoji?: string })?.emoji ?? "").trim();
    if (!emoji || emoji.length > 16)
      return reply.status(400).send({ error: "Invalid emoji" });

    const [msg] = await db
      .select({ id: messages.id, room: messages.room })
      .from(messages)
      .where(eq(messages.id, id))
      .limit(1);
    if (!msg) return reply.status(404).send({ error: "Message not found" });

    // A room that is not a channel is a DM: only a member of a live
    // conversation may react, and everyone else gets the same 404 as for a
    // missing id so ids can't be probed.
    const [reactChannel] = msg.room
      ? await db.select({ name: channels.name }).from(channels).where(eq(channels.name, msg.room)).limit(1)
      : [];
    let dmMembers: string[] | null = null;
    if (!reactChannel) {
      const rows = msg.room
        ? await db
            .select({ userId: conversationMembers.userId })
            .from(conversationMembers)
            .innerJoin(conversations, eq(conversations.id, conversationMembers.conversationId))
            .where(and(eq(conversationMembers.conversationId, msg.room), sql`${conversations.deletedAt} is null`))
        : [];
      if (!rows.some((r) => r.userId === user.id))
        return reply.status(404).send({ error: "Message not found" });
      dmMembers = rows.map((r) => r.userId);
    }

    const [existing] = await db
      .select({ messageId: messageReactions.messageId })
      .from(messageReactions)
      .where(
        and(
          eq(messageReactions.messageId, id),
          eq(messageReactions.userId, user.id),
          eq(messageReactions.emoji, emoji),
        ),
      )
      .limit(1);

    if (existing) {
      await db
        .delete(messageReactions)
        .where(
          and(
            eq(messageReactions.messageId, id),
            eq(messageReactions.userId, user.id),
            eq(messageReactions.emoji, emoji),
          ),
        );
    } else {
      await db.insert(messageReactions).values({
        messageId: id,
        userId: user.id,
        emoji,
        createdAt: new Date().toISOString(),
      });
    }

    const groups = (await reactionsForMessages([id])).get(id) ?? [];
    const payload = { type: "reaction", messageId: id, reactions: groups };
    // Nothing streams a DM room, so a broadcast to it would reach no one;
    // members hear it on their own notify socket.
    if (dmMembers) {
      for (const uid of dmMembers)
        notifyUser(uid, { ...payload, type: "dm_reaction", conversationId: msg.room });
    } else if (msg.room) broadcast(msg.room, payload);
    return reply.send(payload);
  });

  // Edits are author-only: Manage Messages lets a mod remove a message, not
  // rewrite it under someone else's name. Channels only: DMs edit through
  // /api/dms/:id/messages/:messageId.
  fastify.patch("/api/chat/messages/:id", {
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
  }, async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });

    const id = Number((req.params as { id: string }).id);
    if (!Number.isFinite(id))
      return reply.status(400).send({ error: "Invalid message id" });

    const editBody = req.body as {
      content?: string;
      linkCheck?: Record<string, unknown>;
    };
    let content = String(editBody?.content ?? "").trim();
    if (content.length > MAX_REQUEST_MESSAGE_LENGTH)
      return reply.status(400).send({ error: "Message too long" });
    const linkCheckJson = sanitizeLinkCheck(editBody?.linkCheck);

    const [msg] = await db
      .select({
        id: messages.id,
        room: messages.room,
        author: messages.fromUserId,
        content: messages.content,
        imageUrl: messages.imageUrl,
        trackShareJson: messages.trackShareJson,
        sharedPlaylistId: messages.sharedPlaylistId,
        partyInviteJson: messages.partyInviteJson,
        linkCheckJson: messages.linkCheckJson,
        replyToId: messages.replyToId,
      })
      .from(messages)
      .where(eq(messages.id, id))
      .limit(1);
    if (!msg) return reply.status(404).send({ error: "Message not found" });
    // Not a channel means a DM conversation id (or no room). DM edits go
    // through PATCH /api/dms/:id/messages/:messageId, which screens the text;
    // editing here would skip that.
    const [editRoom] = msg.room
      ? await db.select({ name: channels.name }).from(channels).where(eq(channels.name, msg.room)).limit(1)
      : [];
    if (!editRoom) return reply.status(404).send({ error: "Message not found" });
    if (msg.author !== user.id)
      return reply.status(403).send({ error: "You can only edit your own messages" });
    const editPerms = await getEffectivePermissions(user);
    if (content.length > messageLimit(editPerms))
      return reply.status(400).send({ error: "Message too long" });
    if (!can(editPerms, MODERATOR_PERMISSIONS)) content = neutralizeHeadings(content);

    // A link-check card is only ever swapped for another link-check card --
    // that's the loading placeholder resolving into its result. Refusing it on
    // messages that never had one stops the edit route from being a way to
    // staple a report onto arbitrary history.
    if (linkCheckJson && !msg.linkCheckJson)
      return reply.status(400).send({ error: "Nothing to update" });

    // A message with no attachment can't be emptied out -- that's a delete.
    const hasAttachment =
      !!msg.imageUrl ||
      !!msg.trackShareJson ||
      !!msg.sharedPlaylistId ||
      !!msg.partyInviteJson ||
      !!msg.linkCheckJson;
    if (!content && !hasAttachment)
      return reply.status(400).send({ error: "Empty message" });
    if (content === msg.content && !linkCheckJson)
      return reply.status(400).send({ error: "Nothing to update" });

    // Looked up here, ahead of the ban read, so the ERP block can sit where
    // the send path has it and still skip DMs: a DM send has no such filter,
    // so a DM edit must not gain one.
    const [channel] = msg.room
      ? await db
          .select({
            name: channels.name,
            allowAnyLink: channels.allowAnyLink,
            locked: channels.locked,
            wordFilter: channels.wordFilter,
          })
          .from(channels)
          .where(eq(channels.name, msg.room))
          .limit(1)
      : [];
    // The send path's ERP block, on the new text only. Without it, sending
    // clean text and editing it into the refused kind is the way around.
    if (channel && content !== msg.content) {
      const erp = await erpRefusal(content, fastify.log);
      if (erp) return reply.status(400).send(erp);
    }

    const blocked = await checkChatAccess(user.id, req);
    if (blocked)
      return reply.status(403).send({
        error: "You are banned from chat",
        reason: blocked.reason,
        until: blocked.until ?? null,
      });
    const [mod] = await db
      .select({
        muted: users.chatMutedUntil,
        muteReason: users.muteReason,
        watchedUntil: users.watchedUntil,
        trustOverride: users.trustOverride,
        deviceBanExempt: users.deviceBanExempt,
      })
      .from(users)
      .where(eq(users.id, user.id))
      .limit(1);
    if (mod?.muted && new Date(mod.muted).getTime() > Date.now())
      return reply.status(403).send({
        error: "You are timed out",
        reason: mod.muteReason ?? null,
        until: mod.muted,
      });
    const screenUser = screenUserOf(user, mod);
    const screenCtx = { room: msg.room ?? "", path: "edit" as const, req, log: fastify.log };

    // Channel rules still apply to the new text, or an edit would be a way
    // around a no-links channel.
    let isServerChannel = false;
    if (msg.room) {
      if (channel) {
        isServerChannel = true;
        const perms = await getEffectivePermissions(user);
        const isManager = can(perms, PERMISSIONS.MANAGE_CHANNELS);
        // The same gate a send goes through. A lock that only stopped new
        // posts left every message already in the channel open to being
        // rewritten into spam, and the same goes for a post role someone has
        // since lost or a trusted-only channel they never earned.
        const access = await channelPostAccess(
          user.id,
          perms,
          channel.name,
          channel.locked,
        );
        if (!access.view)
          return reply.status(403).send({ error: "Channel not found" });
        if (!access.post)
          return reply.status(403).send({ error: postDeniedError(access) });
        // Word filter before the link rule, as a send runs them: the link
        // rule used to see text the filter had not censored yet. Edits are not
        // fed to noteMessage/noteShortMessage; those count messages sent, and
        // an edit adds none. A filter hit still counts toward the filter-spam
        // ban, through applyWordFilter.
        if (content !== msg.content) {
          // Ahead of the word filter, as on a send.
          const slur = await screenSlur(screenUser, editPerms, content, screenCtx);
          if (slur) return reply.status(slur.status).send(slur.body);
          const wall = await screenWall(screenUser, editPerms, content, screenCtx);
          if (wall) return reply.status(wall.status).send(wall.body);
          const filtered = await applyWordFilter(
            user,
            channel.name,
            content,
            channel.wordFilter,
            "edit",
          );
          if ("error" in filtered)
            return reply.status(400).send({ error: filtered.error, code: "word_filter" });
          content = filtered.content;
        }
        if (
          !isManager &&
          !channel.allowAnyLink &&
          !(await linksPass(user, channel.name, withCardLink(content, linkCheckJson), "edit"))
        )
          return reply.status(403).send({ error: LINKS_BLOCKED_ERROR });
        if (
          content !== msg.content &&
          !channel.allowAnyLink &&
          dmLinkOffer(user, perms, channel.name, content, msg.replyToId, "edit")
        )
          return reply.status(403).send({ error: LINKS_BY_DM_ERROR });
      }
    }

    // SCREEN HOOK (edit): every cheap rejection has run and the row is still
    // the old text. Screen `content` here when it differs from msg.content.
    // Only channels get here: DM edits are refused above and go through
    // PATCH /api/dms/:id/messages/:messageId, which screens them.
    if (isServerChannel && content !== msg.content) {
      const screened = await screenContent(screenUser, editPerms, content, screenCtx);
      if (screened) return reply.status(screened.status).send(screened.body);
    }

    const editedAt = new Date().toISOString();
    const [updated] = await db
      .update(messages)
      .set({
        content,
        editedAt,
        ...(linkCheckJson ? { linkCheckJson } : {}),
      })
      .where(eq(messages.id, id))
      .returning();

    if (msg.room)
      broadcast(msg.room, {
        type: "edit",
        messageId: id,
        content,
        editedAt,
        // Sent so other clients swap the loading card for the result too --
        // without it they'd sit on the spinner until they reloaded.
        ...(linkCheckJson ? { linkCheckJson } : {}),
      });
    if (msg.room && isServerChannel && content !== msg.content)
      await writeChatLogEvent({
        type: "message.edited",
        messageId: id,
        author: { id: user.id, username: user.username },
        room: msg.room,
        at: editedAt,
        previousContent: msg.content,
        content,
      });
    return reply.send(updated);
  });


  fastify.delete("/api/chat/messages/:id", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });
    const id = Number((req.params as { id: string }).id);
    if (!Number.isFinite(id))
      return reply.status(400).send({ error: "Invalid message id" });

    const [msg] = await db
      .select({
        id: messages.id,
        room: messages.room,
        author: messages.fromUserId,
        username: messages.username,
        content: messages.content,
        imageUrl: messages.imageUrl,
        trackShareJson: messages.trackShareJson,
        sharedPlaylistId: messages.sharedPlaylistId,
        partyInviteJson: messages.partyInviteJson,
        linkCheckJson: messages.linkCheckJson,
        pollId: messages.pollId,
      })
      .from(messages)
      .where(eq(messages.id, id))
      .limit(1);
    if (!msg) return reply.status(404).send({ error: "Message not found" });

    // A DM's room is a conversation id. Its author deletes through
    // DELETE /api/dms/:id/messages/:messageId; here only a reviewer may, and
    // that is audited. MANAGE_MESSAGES never reaches private rooms.
    const [deleteChannel] = msg.room
      ? await db.select({ name: channels.name }).from(channels).where(eq(channels.name, msg.room)).limit(1)
      : [];
    const isDm = !deleteChannel;
    if (isDm) {
      const perms = await getEffectivePermissions(user);
      if (!can(perms, PERMISSIONS.VIEW_CONVERSATIONS))
        return reply.status(404).send({ error: "Message not found" });
    }

    const isAuthor = msg.author === user.id && !isDm;
    if (isDm && msg.author !== user.id) {
      const decision = await canModerateUser(user, msg.author);
      if (!decision.allowed)
        return reply.status(decision.status).send({ error: decision.error });
    } else if (!isAuthor) {
      const perms = await getEffectivePermissions(user);
      if (!can(perms, PERMISSIONS.MANAGE_MESSAGES))
        return reply.status(403).send({ error: "Missing Manage Messages" });
      const logError = msg.room
        ? await logChannelDeleteError(msg.room, perms)
        : null;
      if (logError) return reply.status(403).send({ error: logError });
      const decision = await canModerateUser(user, msg.author);
      if (!decision.allowed)
        return reply.status(decision.status).send({ error: decision.error });
    }

    let isServerChannel = false;
    if (msg.room) {
      try {
        const [serverChannel] = await db
          .select({ name: channels.name })
          .from(channels)
          .where(eq(channels.name, msg.room))
          .limit(1);
        isServerChannel = !!serverChannel;
      } catch (error) {
        fastify.log.error(error, "chat log source lookup failed");
      }
    }

    const via = isAuthor ? undefined : viaOf(req);
    if (isDm) keepDeletedDm(id, user.id);
    await db.delete(messageReactions).where(eq(messageReactions.messageId, id));
    await db.delete(messages).where(eq(messages.id, id));
    if (msg.room && !isDm)
      broadcast(msg.room, { type: "delete", messageId: id });
    if (msg.room && isServerChannel)
      await writeChatLogEvent({
        type: "message.deleted",
        messageId: id,
        author: { id: msg.author, username: msg.username },
        actor: { id: user.id, username: user.username },
        room: msg.room,
        at: new Date().toISOString(),
        content: msg.content,
        imageUrl: msg.imageUrl,
        attachments: [
          ...(msg.imageUrl ? ["image"] : []),
          ...(msg.trackShareJson ? ["track"] : []),
          ...(msg.sharedPlaylistId ? ["playlist"] : []),
          ...(msg.partyInviteJson ? ["party invite"] : []),
          ...(msg.linkCheckJson ? ["link check"] : []),
          ...(msg.pollId ? ["poll"] : []),
        ],
        via,
      });
    if (isDm) {
      if (msg.room) {
        for (const m of await db
          .select({ userId: conversationMembers.userId })
          .from(conversationMembers)
          .where(eq(conversationMembers.conversationId, msg.room)))
          notifyUser(m.userId, { type: "dm_message_delete", conversationId: msg.room, messageId: id });
      }
      await audit(user, {
        type: "conversation.message_deleted",
        target: { id: msg.author, username: msg.username },
        room: msg.room ?? undefined,
        changes: `message ${id}`,
        via,
      });
    } else if (!isAuthor)
      await audit(user, {
        type: "chat.message_deleted",
        target: { id: msg.author, username: msg.username },
        room: msg.room ?? undefined,
        changes: `message ${id}`,
        via,
      });
    return reply.send({ success: true });
  });

  
  fastify.post("/api/chat/channels/:name/purge", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });
    const perms = await getEffectivePermissions(user);
    if (!can(perms, PERMISSIONS.PURGE_MESSAGES))
      return reply.status(403).send({ error: "Missing Purge Messages" });
    const { name } = req.params as { name: string };
    // Purge took the room name on trust, so it reached channels the actor
    // cannot even see.
    const [channel] = await db
      .select({ name: channels.name })
      .from(channels)
      .where(eq(channels.name, name))
      .limit(1);
    if (!channel) return reply.status(404).send({ error: "Channel not found" });
    if (!(await canViewChannel(user.id, perms, name)))
      return reply.status(403).send({ error: "Channel not found" });
    const logError = await logChannelDeleteError(name, perms);
    if (logError) return reply.status(403).send({ error: logError });
    const count = Math.min(
      Math.max(Number((req.body as { count?: number })?.count) || 0, 1),
      100,
    );
    const rows = await db
      .select({
        id: messages.id,
        author: messages.fromUserId,
        username: messages.username,
        content: messages.content,
        imageUrl: messages.imageUrl,
        trackShareJson: messages.trackShareJson,
        sharedPlaylistId: messages.sharedPlaylistId,
        partyInviteJson: messages.partyInviteJson,
        linkCheckJson: messages.linkCheckJson,
        pollId: messages.pollId,
      })
      .from(messages)
      .where(eq(messages.room, name))
      .orderBy(desc(messages.id))
      .limit(count);
    // One hierarchy lookup per author, not per message: a purge is usually a
    // few people's messages, and each lookup is several queries.
    const mayDelete = new Map<string, boolean>([[user.id, true]]);
    for (const author of new Set(rows.map((row) => row.author)))
      if (!mayDelete.has(author))
        mayDelete.set(author, (await canModerateUser(user, author)).allowed);
    const purged = rows.filter((row) => mayDelete.get(row.author));
    const ids = purged.map((row) => row.id);
    if (ids.length) {
      await db
        .delete(messageReactions)
        .where(inArray(messageReactions.messageId, ids));
      await db.delete(messages).where(inArray(messages.id, ids));
      for (const id of ids) broadcast(name, { type: "delete", messageId: id });
      const at = new Date().toISOString();
      await writeChatLogDeletions(
        purged.map((row) => ({
          type: "message.deleted",
          messageId: row.id,
          author: { id: row.author, username: row.username },
          actor: { id: user.id, username: user.username },
          room: name,
          at,
          content: row.content,
          imageUrl: row.imageUrl,
          attachments: [
            ...(row.imageUrl ? ["image"] : []),
            ...(row.trackShareJson ? ["track"] : []),
            ...(row.sharedPlaylistId ? ["playlist"] : []),
            ...(row.partyInviteJson ? ["party invite"] : []),
            ...(row.linkCheckJson ? ["link check"] : []),
            ...(row.pollId ? ["poll"] : []),
          ],
        })),
      );
    }
    await audit(user, {
      type: "chat.messages_purged",
      target: { label: `#${name}` },
      count: ids.length,
    });
    return reply.send({
      success: true,
      deleted: ids.length,
      skippedProtected: rows.length - ids.length,
    });
  });

  
  fastify.post("/api/chat/channels/:name/upload", {
    config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
  }, async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });
    const blocked = await checkChatAccess(user.id, req);
    if (blocked)
      return reply.status(403).send({ error: "You are banned from chat", reason: blocked.reason });
    // Must be hasPlusEntitlement, not a badge check: users.badges only holds
    // permanently-granted badges, so a Stripe subscriber or a day-pass holder
    // (whose PLUS badge is synthesised at read time) was shown the upload
    // button by the client — which reads effective badges — and then rejected
    // here.
    if (!(await hasPlusEntitlement(user)))
      return reply
        .status(403)
        .send({ error: "Image uploads are available for Plus users only." });

    const { name } = req.params as { name: string };
    const data = await req.file({ limits: { fileSize: 5 * 1024 * 1024 } });
    if (!data) return reply.status(400).send({ error: "No file uploaded" });
    const ext = extFor(data.mimetype);
    if (!ext)
      return reply
        .status(400)
        .send({ error: "Only JPEG, PNG, GIF or WebP images are allowed" });

    // The caption is shown as text, so it meets the send path's ERP block, and
    // as early as a send does: ahead of the gates below, so a refusal doesn't
    // also stamp the sender's slowmode.
    const rawCaption = String((data.fields.caption as { value?: string } | undefined)?.value ?? "")
      .trim()
      .slice(0, MAX_MESSAGE_LENGTH);
    const erp = await erpRefusal(rawCaption, fastify.log);
    if (erp) return reply.status(400).send(erp);

    const [mute] = await db
      .select({
        until: users.chatMutedUntil,
        mediaRevoked: users.mediaRevoked,
        watchedUntil: users.watchedUntil,
        trustOverride: users.trustOverride,
        deviceBanExempt: users.deviceBanExempt,
      })
      .from(users)
      .where(eq(users.id, user.id))
      .limit(1);
    if (mute?.until && new Date(mute.until).getTime() > Date.now())
      return reply.status(403).send({ error: "You are muted" });
    if (mute?.mediaRevoked) return reply.status(403).send({ error: MEDIA_REVOKED_ERROR });

    const [channel] = await db
      .select({
        name: channels.name,
        private: channels.private,
        allowMedia: channels.allowMedia,
        allowAnyLink: channels.allowAnyLink,
        slowmode: channels.slowmode,
        locked: channels.locked,
        wordFilter: channels.wordFilter,
      })
      .from(channels)
      .where(eq(channels.name, name))
      .limit(1);
    if (!channel) return reply.status(404).send({ error: "Channel not found" });

    const perms = await getEffectivePermissions(user);
    const isManager = can(perms, PERMISSIONS.MANAGE_CHANNELS);
    const access = await channelPostAccess(
      user.id,
      perms,
      channel.name,
      channel.locked,
    );
    if (!access.view)
      return reply.status(403).send({ error: "Channel not found" });
    if (!access.post)
      return reply.status(403).send({
        error: postDeniedError(access),
      });
    if (!isManager && !channel.allowMedia)
      return reply
        .status(403)
        .send({ error: "Media isn't allowed in this channel", code: "media_not_allowed" });
    const untrusted = await untrustedMediaError(user.id, perms);
    if (untrusted) return reply.status(403).send(untrusted);
    if (
      !can(perms, PERMISSIONS.MANAGE_CHANNELS | PERMISSIONS.SET_SLOWMODE) &&
      channel.slowmode > 0
    ) {
      const last = lastPostAt.get(`${name}:${user.id}`) ?? 0;
      const waitMs = channel.slowmode * 1000 - (Date.now() - last);
      if (waitMs > 0)
        return reply
          .status(429)
          .send({ error: `Slowmode: wait ${formatWait(waitMs)}` });
    }
    const personalWaitMs = await personalSlowmodeWait(user.id, perms, Date.now());
    if (personalWaitMs > 0)
      return reply.status(429).send({
        error: `You're in slowmode after recent infractions: wait ${formatWait(personalWaitMs)}`,
      });
    if (!can(perms, MODERATOR_PERMISSIONS)) {
      const waitMs = mediaCooldownLeft(lastMediaAt.get(user.id), Date.now());
      if (waitMs > 0)
        return reply.status(429).send({ error: `Media cooldown: wait ${formatWait(waitMs)}` });
    }

    // Ahead of the word filter, as on a send.
    const screenUser = screenUserOf(user, mute);
    const screenCtx = { room: name, path: "caption" as const, req, log: fastify.log };
    const slur = await screenSlur(screenUser, perms, rawCaption, screenCtx);
    if (slur) return reply.status(slur.status).send(slur.body);
    const filteredCaption = await applyWordFilter(
      user,
      name,
      rawCaption,
      channel.wordFilter,
      "caption",
    );
    if ("error" in filteredCaption)
      return reply.status(400).send({ error: filteredCaption.error, code: "word_filter" });
    const caption = filteredCaption.content;
    if (!isManager && !channel.allowAnyLink && !(await linksPass(user, name, caption, "caption")))
      return reply.status(403).send({ error: LINKS_BLOCKED_ERROR });
    if (!channel.allowAnyLink && dmLinkOffer(user, perms, name, caption, null, "caption"))
      return reply.status(403).send({ error: LINKS_BY_DM_ERROR });
    const replyRaw = (data.fields.replyToId as { value?: string } | undefined)
      ?.value;
    const replyToId = replyRaw ? Number(replyRaw) : null;

    const uploadDir = path.join(process.cwd(), "public", "uploads", "chat");
    await fs.mkdir(uploadDir, { recursive: true });
    const filename = `${user.id}-${Date.now()}.${ext}`;

    const fileBuffer = await data.toBuffer();

    if (data.file.truncated)
      return reply.status(413).send({ error: "Image too large (max 5 MB)" });
    if (!magicBytesOk(fileBuffer, data.mimetype))
      return reply
        .status(400)
        .send({ error: "File content doesn't match its type" });

    const mod = await moderateUpload({
      processed: fileBuffer,
      processedMime: data.mimetype,
      original: fileBuffer,
      filename,
      uploaderId: user.id,
      uploaderUsername: user.username,
      threshold: 0.55,
    });
    if (mod.flagged) {
      const { status, error } = rejectionFor(mod);
      return reply.status(status).send({ error });
    }
    if (!isManager && !channel.allowAnyLink) {
      const linkScan = await scanImageForLinks(fileBuffer, { mode: "chat", log: fastify.log });
      if (linkScan.blocked) {
        if (linkScan.unavailable) {
          return reply.status(503).send({ error: linkScan.reason });
        }
        reportFilterHit(
          user,
          name,
          caption || "[image]",
          linkScan.hosts?.length ? linkScan.hosts : ["image:link"],
          "block",
          "image",
        );
        void strikeBlockedLink(user.id, name).catch((err) =>
          console.error("[automod] link strike failed", err),
        );
        return reply.status(403).send({ error: LINKS_BLOCKED_ERROR });
      }
    }
    // SCREEN HOOK (caption): the last rejection point. Screen `caption` here,
    // after the cheap checks and the image moderation call, and before the
    // file is written, so a screened-out caption leaves nothing on disk.
    const screened = await screenContent(screenUser, perms, caption, screenCtx);
    if (screened) return reply.status(screened.status).send(screened.body);

    // A busy or failing transform just means the original is stored, as it
    // always was; the upload itself has already passed every check.
    const shrunk = await shrinkChatImage(fileBuffer).catch(() => null);
    const storedName = shrunk ? filename.replace(/\.[^.]+$/, `.${shrunk.ext}`) : filename;
    await fs.writeFile(path.join(uploadDir, storedName), shrunk?.data ?? fileBuffer);

    const imageUrl = `/uploads/chat/${storedName}`;
    const [inserted] = await db
      .insert(messages)
      .values({
        fromUserId: user.id,
        username: user.username,
        avatarUrl: user.pfp,
        content: caption,
        badges: JSON.stringify(await getEffectiveBadges(user)),
        sentAt: new Date().toISOString(),
        room: name,
        replyToId: replyToId && Number.isFinite(replyToId) ? replyToId : null,
        imageUrl,
      })
      .returning();
    if (channel.slowmode > 0) lastPostAt.set(`${name}:${user.id}`, Date.now());
    lastMediaAt.set(user.id, Date.now());

    broadcast(name, inserted);
    await writeChatLogEvent({
      type: "message.sent",
      messageId: inserted.id,
      author: { id: inserted.fromUserId, username: inserted.username },
      room: name,
      at: inserted.sentAt,
      content: inserted.content,
      attachments: ["image"],
    });
    return reply.send(inserted);
  });

  
  fastify.get(
    "/api/chat/channels/:name/stream",
    { websocket: true },
    async (socket, req) => {
      const { name } = req.params as { name: string };
      const token = (req.query as { token?: string })?.token;
      const user = await getUserFromTokenString(token);
      if (!user) return socket.close(1008, "Unauthorized");

      const [chan] = await db
        .select({
          name: channels.name,
          private: channels.private,
        })
        .from(channels)
        .where(eq(channels.name, name))
        .limit(1);
      // Only channels have a stream. Skipping the check for unknown rooms
      // used to let any signed-in user subscribe to any key at all.
      if (!chan) return socket.close(1008, "Forbidden");
      const perms = await getEffectivePermissions(user);
      if (!(await canViewChannel(user.id, perms, chan.name)))
        return socket.close(1008, "Forbidden");
      attachSocket(socket, name);
      // Typing is ephemeral and client-debounced, so a single-byte ping over the
      // already-open stream socket is cheaper than a REST round trip or a DB write.
      // The client sends one every 2.5s while typing; the batcher sends a room
      // one frame a second at most, so a modified client cannot turn it into a
      // fan-out amplifier.
      socket.on("message", (raw: Buffer | string) => {
        if (String(raw) !== "typing") return;
        typing.ping(name, user.id, user.display || user.username);
      });
    },
  );
}
