import { eq, inArray } from "drizzle-orm";
import { db } from "../data/db";
import { messageReactions, messages, users } from "../data/schema";
import { banDevicesOf } from "./hardwareBans";
import { closeEvaderNetworks, getRiskMode, recordRiskEvent, watchAccount } from "./intelligence";
import { getAuditChannel, writeAuditEvent, type AuditActor, type AuditTarget, type Via } from "./auditLog";
import { AUTOMOD_TIMEOUT_MINUTES } from "./automod";
import { deletedEvent, getChatLogChannel, writeChatLogDeletions } from "./chatLog";
import { CHERRIBOT_ID } from "./cherribot";
import { AUTOMOD_ISSUER, recordInfraction } from "./infractions";
import { removeFromVoice } from "./livekit";
import { staffUserIds } from "./moderationHierarchy";
import { autoResolveAgainst } from "./reportsAuto";
import { formatDuration, postModNotice } from "./modNotices";
import { broadcast } from "./realtime";
import { invalidateUser } from "./userCache";
import { findStrongAltLinks } from "./userDevices";
import { deleteRecentUserMessages } from "./messageBatches";

// Moderation actions shared by the /api/mod routes and CherriBot's automod.
// Permission and hierarchy checks stay in the callers: automod has no
// session, and a route has already refused anyone who may not do this.

// Here rather than in the route so server/lib (the report assistant) can clamp
// to the same limits without importing a route module.
export const MAX_MUTE_MINUTES = 60 * 24 * 28;
export const MAX_BAN_DAYS = 3650;
export const MAX_MOD_REASON_LENGTH = 300;

export const CHERRIBOT_ACTOR: AuditActor = { id: CHERRIBOT_ID, username: AUTOMOD_ISSUER };

export type Disclosure = { announce: boolean; audit: boolean };
export const DISCLOSE_ALL: Disclosure = { announce: true, audit: true };

/** Owners may keep an action out of the chat notice, the audit log, or both.
 * Anyone else gets both whatever they send: the log is how staff answer for
 * what they did. "0" is false from a DELETE's query string. */
export function disclosureFor(
  raw: { announce?: unknown; audit?: unknown } | null | undefined,
  owner: boolean,
): Disclosure {
  const off = (v: unknown) => owner && (v === false || v === "0");
  return { announce: !off(raw?.announce), audit: !off(raw?.audit) };
}

export function notifyUser(userId: string, payload: Record<string, unknown>) {
  broadcast(`user:${userId}`, payload);
}

export async function auditTarget(userId: string): Promise<AuditTarget> {
  const [user] = await db
    .select({ username: users.username })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return { id: userId, username: user?.username };
}

// Only CherriBot signs its notices; staff stay out of them (see modNotices).
const noticeBy = (actor: AuditActor) => (actor.id === CHERRIBOT_ID ? AUTOMOD_ISSUER : undefined);

/** Bans the account; `days` 0 is permanent. Its devices follow
 * (banDevicesOf: its browsers, its hardware when that is one machine, and its
 * last legacy device once deviceBanWarranted says it is the offender's), and
 * the unbanned accounts most surely the same person are watched. Plain IP
 * bans were dropped: a shared network took out bystanders while the target
 * just switched to mobile data. A young account banned on a home network that
 * already holds a banned account closes that network to new accounts for a
 * while instead (closeEvaderNetworks). `deviceKeys` are the device bans it
 * placed (typed keys), and `hwBanned` whether there were any. */
export async function banAccount(
  actor: AuditActor,
  userId: string,
  opts: {
    days: number;
    reason: string;
    noAppeal: boolean;
    room?: string | null;
    show?: Disclosure;
    via?: Via;
  },
): Promise<{ until: string; hwBanned: boolean; deviceKeys: string[] }> {
  const { days, reason, noAppeal, room, show = DISCLOSE_ALL, via } = opts;
  const until =
    days > 0
      ? new Date(Date.now() + days * 86_400_000).toISOString()
      : new Date("9999-12-31").toISOString();
  const [target] = await db
    .select({ bannedUntil: users.chatBannedUntil })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  await db
    .update(users)
    .set({ chatBannedUntil: until, banReason: reason, banNoAppeal: noAppeal })
    .where(eq(users.id, userId));
  invalidateUser(userId);

  // After the account ban is written: the legacy device rule counts it. A
  // failure here must not undo or fail the account ban itself.
  let deviceKeys: string[] = [];
  try {
    deviceKeys = await banDevicesOf(userId, { days, noAppeal, bannedBy: actor.username });
  } catch (err) {
    console.error("[ban] device bans not placed", err);
  }
  try {
    await watchLinkedAccounts(userId);
  } catch (err) {
    console.error("[ban] linked accounts not watched", err);
  }
  await closeEvaderNetworks(userId);

  // Chat bans no longer log the user out of Cherri — they still have
  // access to music/games/movies, they just can't post/DM/join voice. The
  // client picks up the banner via /api/me/chat-status and the notify.
  void removeFromVoice(userId);
  notifyUser(userId, { type: "chat_banned", until, reason, appealable: !noAppeal });
  await autoResolveAgainst(userId, "Banned");
  // A temporary ban goes on the infraction history; a permanent one has no
  // "afterwards" for it to count in. As with a timeout, only when it starts
  // one: changing the length of a ban in force is a correction. The barrier
  // is not run here, since an automatic timeout on someone banned does nothing.
  const wasBanned = !!target?.bannedUntil && new Date(target.bannedUntil).getTime() > Date.now();
  if (days > 0 && !wasBanned)
    await recordInfraction({ userId, kind: "ban", reason, issuedBy: actor.username });
  const user = await auditTarget(userId);
  if (show.audit)
    await writeAuditEvent({
      type: "member.banned",
      actor,
      target: user,
      duration: days > 0 ? `${days} days` : "permanent",
      reason,
      note: noAppeal ? "No appeal" : undefined,
      via,
      at: new Date().toISOString(),
    });
  if (user.username && show.announce)
    await postModNotice("banned", user.username, { days, reason, room, by: noticeBy(actor) });
  return { until, hwBanned: deviceKeys.length > 0, deviceKeys };
}

export const LINK_WATCH_DAYS = 14;

/** Watches the accounts definitely or strongly linked to one just banned
 * (findStrongAltLinks), so a return on them is checked message by message.
 * Not staff, not an account already banned, and not one staff have vouched
 * for (trusted by hand, or exempt from device bans). In log mode the watch
 * is only written down. */
async function watchLinkedAccounts(bannedId: string): Promise<void> {
  const links = (await findStrongAltLinks(bannedId)).filter((l) => l.strength !== "medium");
  if (!links.length) return;
  const [rows, staff, mode] = await Promise.all([
    db
      .select({
        id: users.id,
        username: users.username,
        bannedUntil: users.chatBannedUntil,
        exempt: users.deviceBanExempt,
        trust: users.trustOverride,
      })
      .from(users)
      .where(inArray(users.id, links.map((l) => l.id))),
    staffUserIds(),
    getRiskMode(),
  ]);
  const skip = new Set(staff);
  const nowIso = new Date().toISOString();
  for (const row of rows) {
    if (skip.has(row.id) || row.exempt || row.trust === "granted") continue;
    if (row.bannedUntil && row.bannedUntil > nowIso) continue;
    const link = links.find((l) => l.id === row.id)!;
    const reason = {
      label: "Linked to a banned account",
      linkedUserIds: [bannedId],
      signals: link.kinds.map((k) => `linked_banned_${k}`),
    };
    if (mode === "enforce") await watchAccount(row.id, reason, LINK_WATCH_DAYS);
    else
      await recordRiskEvent({
        event: "watch",
        action: "watch",
        enforced: false,
        userId: row.id,
        username: row.username,
        signals: reason.signals,
        detail: { ...reason, days: LINK_WATCH_DAYS },
      });
  }
}

/** CherriBot's first word on spam: a nudge only they see. No infraction,
 * no public notice, since a fast typer trips this as easily as a spammer. */
export function automodWarn(userId: string, reason: string): void {
  notifyUser(userId, {
    type: "warned",
    reason: `${reason}. Slow down: next time you'll be timed out for ${formatDuration(AUTOMOD_TIMEOUT_MINUTES)}.`,
  });
}

/** CherriBot's timeout (spam, blocked links, screening strikes). It only ever
 * lengthens a timeout, so a moderator's longer one stands. The setter is
 * CherriBot, which keeps trial mods (who may only lift their own) from undoing
 * it, and the infraction is issued by CherriBot so excusing it lifts the
 * timeout again. Returns when the timeout in force ends. */
export async function automodTimeout(
  userId: string,
  reason: string,
  room: string | null,
  minutes = AUTOMOD_TIMEOUT_MINUTES,
): Promise<string> {
  const until = new Date(Date.now() + minutes * 60_000).toISOString();
  const [row] = await db
    .select({ until: users.chatMutedUntil })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (row?.until && row.until >= until) return row.until;
  await db
    .update(users)
    .set({ chatMutedUntil: until, muteReason: reason, mutedBy: CHERRIBOT_ID })
    .where(eq(users.id, userId));
  invalidateUser(userId);
  await recordInfraction({ userId, kind: "mute", reason, issuedBy: AUTOMOD_ISSUER });
  void removeFromVoice(userId);
  notifyUser(userId, { type: "muted", until, reason, automatic: true });
  const target = await auditTarget(userId);
  await writeAuditEvent({
    type: "member.muted",
    actor: CHERRIBOT_ACTOR,
    target,
    duration: `${minutes} minutes`,
    reason,
    at: new Date().toISOString(),
  });
  if (target.username)
    await postModNotice("muted", target.username, {
      minutes,
      reason,
      room,
      by: AUTOMOD_ISSUER,
    });
  return until;
}

/** CherriBot's warning as a real infraction (the spam nudge above is not one).
 * It counts toward the slowmode and timeout barriers like a staff warning,
 * and excusing it removes it. */
export async function automodWarnInfraction(
  userId: string,
  reason: string,
  room: string | null,
): Promise<void> {
  await recordInfraction({ userId, kind: "warn", reason, issuedBy: AUTOMOD_ISSUER });
  notifyUser(userId, { type: "warned", reason });
  const target = await auditTarget(userId);
  await writeAuditEvent({
    type: "member.warned",
    actor: CHERRIBOT_ACTOR,
    target,
    reason,
    at: new Date().toISOString(),
  });
  if (target.username)
    await postModNotice("warned", target.username, { reason, room, by: AUTOMOD_ISSUER });
}

/** Removes the messages an automod verdict was about, so the spam does not
 * stay on screen for everyone after the sender has been dealt with. */
export async function deleteAutomodMessages(ids: number[], room: string): Promise<void> {
  if (!ids.length) return;
  const rows = await db.select().from(messages).where(inArray(messages.id, ids));
  await db.delete(messageReactions).where(inArray(messageReactions.messageId, ids));
  await db.delete(messages).where(inArray(messages.id, ids));
  for (const messageId of ids) broadcast(room, { type: "delete", messageId });
  // The chat log is what staff have left of a message once it is gone.
  const at = new Date().toISOString();
  await writeChatLogDeletions(rows.map((row) => deletedEvent(row, CHERRIBOT_ACTOR, at)));
  await writeAuditEvent({
    type: "chat.message_deleted",
    actor: CHERRIBOT_ACTOR,
    target: { label: `#${room}` },
    changes: `${ids.length} spam messages`,
    at: new Date().toISOString(),
  });
}

/** The windows a ban or timeout may clear: the last hour or the last day. */
export const DELETE_WINDOW_HOURS = [1, 24] as const;
export type DeleteWindow = (typeof DELETE_WINDOW_HOURS)[number];

/** A request's `deleteHours`: 0 when absent (keep everything), null when it
 * is not one of the windows. */
export function parseDeleteHours(raw: unknown): DeleteWindow | 0 | null {
  if (raw === undefined || raw === null || raw === 0) return 0;
  return DELETE_WINDOW_HOURS.includes(raw as DeleteWindow) ? (raw as DeleteWindow) : null;
}

export const DELETE_NEEDS_CHAT_LOG =
  "Chat logging is off, so their messages were kept. Turn the chat log on to delete them with a ban or timeout.";

/** Deletes what a member posted in channels in the last `hours`, alongside a
 * ban or timeout. Refused while chat logging is off: a delete is hard, and
 * the log is the only copy staff keep for appeals and later reports. The
 * audit-log and chat-log channels are never touched. Returns how many went,
 * or `note` saying why none did. */
export async function deleteRecentMessages(
  actor: AuditActor,
  userId: string,
  hours: DeleteWindow,
  opts: { audit: boolean; via?: Via },
): Promise<{ deleted: number; note?: string }> {
  const [logChannel, auditChannel] = await Promise.all([getChatLogChannel(), getAuditChannel()]);
  if (!logChannel) return { deleted: 0, note: DELETE_NEEDS_CHAT_LOG };
  const at = new Date().toISOString();
  const deleted = await deleteRecentUserMessages(userId, new Date(Date.now() - hours * 3_600_000).toISOString(), {
    skipRooms: auditChannel ? [logChannel, auditChannel] : [logChannel],
    // Frames first, per slice, so no slice's frames wait behind the next one.
    onSlice: async (rows) => {
      for (const row of rows) broadcast(row.room!, { type: "delete", messageId: row.id });
      await writeChatLogDeletions(rows.map((row) => deletedEvent(row, actor, at, opts.via)));
    },
  });
  if (opts.audit && deleted)
    await writeAuditEvent({
      type: "chat.messages_purged",
      actor,
      target: await auditTarget(userId),
      duration: hours === 1 ? "last hour" : "last 24 hours",
      count: deleted,
      via: opts.via,
      at,
    });
  return { deleted };
}
