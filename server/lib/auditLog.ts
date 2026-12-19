import { eq } from "drizzle-orm";
import { db } from "../data/db";
import { auditLogConfig, channels } from "../data/schema";
import { postAsCherribot } from "./cherribot";
import { PERMISSIONS, can } from "./permissions";
import { recordStaffLog, type StaffLogEntry } from "./staffLog";

export type AuditActor = { id: string; username: string };
export type AuditTarget = { id?: string; username?: string; label?: string };

export function canManageAudit(permissionBits: number): boolean {
  return can(permissionBits, PERMISSIONS.ADMINISTRATOR);
}

export function canUseAsAuditChannel(kind: string): boolean {
  return kind === "text";
}

export const AUDIT_EVENT_TYPES = [
  "member.muted", "member.unmuted", "member.banned", "member.unbanned",
  "member.kicked", "member.warned", "member.warning_removed", "member.auto_muted",
  "report.resolved", "report.dismissed", "appeal.approved", "appeal.rejected",
  "network.hardware_banned", "network.hardware_ban_exempted", "network.hardware_ban_included",
  "network.hardware_unbanned", "network.ip_allowed", "network.ip_allow_removed",
  "account.user_badge_added", "account.user_badge_removed",
  "account.password_reset", "account.username_reset", "account.display_reset",
  "account.avatar_reset", "account.banner_reset", "account.bio_reset", "account.media_revoked", "account.media_restored",
  "account.dms_disabled", "account.dms_enabled",
  "account.terminated", "account.bulk_terminated", "account.coins_adjusted",
  "account.bulk_coins_adjusted", "account.deletion_requested", "account.deletion_vote",
  "account.deletion_approved", "account.deletion_denied", "account.deleted",
  "account.activity_viewed", "account.activity_blocked", "account.activity_unblocked",
  "account.trust_changed", "account.view_as",
  "chat.category_created", "chat.category_updated",
  "chat.category_deleted", "chat.categories_reordered", "chat.channel_created",
  "chat.channel_updated", "chat.channel_deleted", "chat.channels_reordered",
  "chat.message_deleted", "chat.messages_purged", "chat.bot_posted", "role.created", "role.updated",
  "role.deleted", "role.reordered", "role.assigned", "role.unassigned",
  "badge.created", "badge.updated", "badge.deleted", "badge.attached",
  "badge.detached", "voice.disconnected", "voice.muted", "voice.unmuted",
  "poll.closed", "poll.deleted", "dm_flag.list", "dm_flag.resolve",
  "conversation.list", "conversation.view", "conversation.message_deleted", "audit.enabled", "audit.moved", "audit.disabled",
  "lockdown.chat_locked", "lockdown.chat_unlocked",
  "lockdown.voice_locked", "lockdown.voice_unlocked",
  "lockdown.signups_paused", "lockdown.signups_resumed",
  "dms.access_changed",
  "play.access_changed",
  "play.score_removed",
  "shop.tag_created", "shop.tag_updated", "shop.tag_deleted", "shop.tags_reordered",
  "shop.item_created", "shop.item_updated", "shop.item_deleted", "shop.items_reordered",
  "shop.collection_created", "shop.collection_updated", "shop.collection_deleted",
  "filter.word_added", "filter.word_removed", "filter.word_updated",
  "filter.enabled", "filter.disabled", "filter.settings_changed",
  "filter.hit_resolved", "filter.hit_dismissed", "automod.enabled", "automod.disabled",
  "report.assistant_failed", "report.assistant_applied",
  "report.auto_resolved", "filter.auto_resolved", "report.reporter_reset",
  "report.bulk_resolved", "filter.hits_bulk_resolved", "appeal.bulk_rejected",
  "account.risk_viewed", "watch.added", "watch.cleared", "watch.autoban_undone",
  "risk.link_cleared", "risk.mode_changed", "network.list_added", "network.list_removed",
  "release.force_reload",
] as const;

export type AuditEventType = (typeof AUDIT_EVENT_TYPES)[number];

/** How an action was taken, when not by hand. A fixed set rather than free
 * text: it comes from the client and is printed in the log headline. */
export type Via = "report_assistant";
const VIA_LABELS: Record<Via, string> = { report_assistant: "Report assistant" };

/** Reads `via` from the body, or the query for bodiless requests (DELETE,
 * resolve/dismiss). Anything outside the set is dropped, never logged. */
export function viaOf(req: { body?: unknown; query?: unknown }): Via | undefined {
  const raw =
    (req.body as { via?: unknown } | null | undefined)?.via ??
    (req.query as { via?: unknown } | null | undefined)?.via;
  return typeof raw === "string" && Object.hasOwn(VIA_LABELS, raw) ? (raw as Via) : undefined;
}

export function viaSuffix(via: Via | undefined): string {
  return via ? ` via ${VIA_LABELS[via]}` : "";
}

export type AuditEvent = {
  type: AuditEventType;
  actor: AuditActor;
  at: string;
  target?: AuditTarget;
  reason?: string | null;
  duration?: string;
  category?: string;
  role?: string;
  changes?: string;
  count?: number;
  failedCount?: number;
  amount?: number;
  note?: string | null;
  room?: string;
  previous?: string;
  via?: Via;
};

export const ACTION_LABELS: Record<AuditEventType, string> = {
  "member.muted": "timed out",
  "member.unmuted": "removed the timeout from",
  "member.banned": "banned",
  "member.unbanned": "unbanned",
  "member.kicked": "kicked",
  "member.warned": "warned",
  "member.warning_removed": "excused an infraction of",
  "member.auto_muted": "triggered an automatic timeout for",
  "report.resolved": "resolved report",
  "report.dismissed": "dismissed report",
  "report.bulk_resolved": "resolved every pending report",
  "filter.hits_bulk_resolved": "resolved every pending filter attempt",
  "appeal.bulk_rejected": "rejected every pending appeal",
  "report.auto_resolved": "closed the open reports against",
  "filter.auto_resolved": "closed the open filter attempts by",
  "report.reporter_reset": "cleared the dismissed-report count of",
  "appeal.approved": "approved appeal",
  "appeal.rejected": "rejected appeal",
  "network.hardware_banned": "added a device ban",
  "network.hardware_unbanned": "removed a device ban",
  "network.hardware_ban_exempted": "excluded an account from device bans",
  "network.hardware_ban_included": "put an account back under device bans",
  "network.ip_allowed": "added an IP allowlist entry",
  "network.ip_allow_removed": "removed an IP allowlist entry",
  "account.user_badge_added": "added a user badge to",
  "account.user_badge_removed": "removed a user badge from",
  "account.password_reset": "reset the password for",
  "account.username_reset": "reset the username for",
  "account.display_reset": "reset the display name for",
  "account.avatar_reset": "reset the avatar for",
  "account.banner_reset": "reset the banner for",
  "account.bio_reset": "reset the bio for",
  "account.media_revoked": "revoked images & GIFs for",
  "account.media_restored": "restored images & GIFs for",
  "account.dms_disabled": "turned off direct messages for",
  "account.dms_enabled": "turned direct messages back on for",
  "account.terminated": "terminated",
  "account.bulk_terminated": "bulk-terminated accounts",
  "account.coins_adjusted": "adjusted coins for",
  "account.bulk_coins_adjusted": "bulk-adjusted account coins",
  "account.deletion_requested": "requested deletion of",
  "account.deletion_vote": "voted to keep",
  "account.deletion_approved": "approved the deletion of",
  "account.deletion_denied": "cancelled the deletion of",
  "account.deleted": "completed the scheduled deletion of",
  "account.activity_viewed": "viewed the activity of",
  "account.trust_changed": "changed the trusted status of",
  "account.activity_blocked": "blocked the activity console for",
  "account.activity_unblocked": "gave the activity console back to",
  // Written until the owners' own log took sign-ins (lib/viewAsLog.ts); kept
  // so the entries already in the channel still read as a sentence.
  "account.view_as": "signed in as",
  "chat.category_created": "created category",
  "chat.category_updated": "updated category",
  "chat.category_deleted": "deleted category",
  "chat.categories_reordered": "reordered categories",
  "chat.channel_created": "created channel",
  "chat.channel_updated": "updated channel",
  "chat.channel_deleted": "deleted channel",
  "chat.channels_reordered": "reordered channels",
  "chat.message_deleted": "deleted a message by",
  "chat.messages_purged": "purged messages from",
  "chat.bot_posted": "posted as CherriBot",
  "role.created": "created role",
  "role.updated": "updated role",
  "role.deleted": "deleted role",
  "role.reordered": "reordered roles",
  "role.assigned": "assigned a role to",
  "role.unassigned": "removed a role from",
  "badge.created": "created badge",
  "badge.updated": "updated badge",
  "badge.deleted": "deleted badge",
  "badge.attached": "attached a badge to",
  "badge.detached": "detached a badge from",
  "voice.disconnected": "disconnected from voice",
  "voice.muted": "server-muted",
  "voice.unmuted": "server-unmuted",
  "poll.closed": "closed poll",
  "poll.deleted": "deleted poll",
  "dm_flag.list": "opened DM flags",
  "dm_flag.resolve": "resolved DM flag",
  "conversation.list": "listed private conversations",
  "conversation.view": "read private conversation",
  "conversation.message_deleted": "deleted a private message",
  "audit.enabled": "enabled audit logging in",
  "audit.moved": "moved audit logging to",
  "audit.disabled": "disabled audit logging",
  "lockdown.chat_locked": "locked every channel",
  "lockdown.voice_locked": "locked every voice channel",
  "lockdown.voice_unlocked": "unlocked the voice channels",
  "lockdown.chat_unlocked": "lifted the chat lockdown",
  "lockdown.signups_paused": "paused new sign-ups",
  "lockdown.signups_resumed": "resumed new sign-ups",
  "dms.access_changed": "changed DM access to",
  "play.access_changed": "changed Playables access to",
  "play.score_removed": "removed a Playables score for",
  "shop.tag_created": "added shop tag",
  "shop.tag_updated": "edited shop tag",
  "shop.tag_deleted": "removed shop tag",
  "shop.tags_reordered": "reordered the shop tags",
  "shop.item_created": "added shop item",
  "shop.item_updated": "edited shop item",
  "shop.item_deleted": "removed shop item",
  "shop.items_reordered": "reordered shop items",
  "shop.collection_created": "added shop collection",
  "shop.collection_updated": "edited shop collection",
  "shop.collection_deleted": "removed shop collection",
  "filter.word_added": "added a filtered word",
  "filter.word_removed": "removed a filtered word",
  "filter.word_updated": "changed a filtered word's settings",
  "filter.enabled": "turned the word filter on",
  "filter.disabled": "turned the word filter off",
  "filter.settings_changed": "changed the word filter settings",
  "filter.hit_resolved": "resolved a filter attempt by",
  "filter.hit_dismissed": "dismissed a filter attempt by",
  "automod.enabled": "turned automod on",
  "automod.disabled": "turned automod off",
  "report.assistant_failed": "couldn't finish a suggestion for report",
  "report.assistant_applied": "applied a report assistant suggestion to",
  "account.risk_viewed": "viewed the risk dossier of",
  "watch.added": "put a watch on",
  "watch.cleared": "cleared the watch on",
  "watch.autoban_undone": "undid the automatic ban of",
  "risk.link_cleared": "cleared an account link on",
  "risk.mode_changed": "changed the risk check mode",
  "network.list_added": "added a risk list entry",
  "network.list_removed": "removed a risk list entry",
  "release.force_reload": "broadcast a required client reload for",
};

function redact(value: string): string {
  return value
    .replace(
      /\b(token|password|secret|fingerprint)\s*[:=]\s*\S+/gi,
      "$1=[redacted]",
    )
    .replace(
      /(?<![\w:])(?:[0-9a-f]{0,4}:){2,}[0-9a-f]{0,4}(?![\w:])/gi,
      "[redacted]",
    )
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[redacted]");
}

function safeText(value: unknown, max = 300): string {
  return redact(String(value ?? "").replace(/[\r\n\t]+/g, " "))
    .replace(/@/g, "＠")
    .replace(/([\\`*_{}()#+.!|>~-])/g, "\\$1")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function actorLabel(actor: AuditActor): string {
  return `@${safeText(actor.username, 64) || "unknown"}`;
}

function targetLabel(target?: AuditTarget): string {
  if (!target) return "";
  if (target.username) return `@${safeText(target.username, 64)}`;
  return safeText(target.label ?? target.id ?? "unknown", 160);
}

function isNetworkEvent(type: AuditEventType): boolean {
  return type.startsWith("network.");
}

// A network event hides its target, but its free-text fields are typed by
// staff and can name the same thing: redact() only knows IPs, so an ASN, a
// typed device key or a bare hash pasted into a note would otherwise land in
// the channel and the stored log.
function redactNetworkValues(value: string): string {
  return redact(value)
    .replace(/\bAS\d{1,10}\b/gi, "[redacted]")
    .replace(/\b(?:did|hw):\S+/gi, "[redacted]")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "[redacted]")
    .replace(/\b[0-9a-f]{32,64}\b/gi, "[redacted]");
}

const NETWORK_TEXT_FIELDS = [
  "reason", "duration", "category", "role", "changes", "note", "room", "previous",
] as const;

function scrubNetworkEvent(event: AuditEvent): AuditEvent {
  if (!isNetworkEvent(event.type)) return event;
  const out = { ...event };
  for (const key of NETWORK_TEXT_FIELDS) {
    const value = out[key];
    if (typeof value === "string") out[key] = redactNetworkValues(value);
  }
  return out;
}

export function formatAuditEvent(raw: AuditEvent): string {
  const event = scrubNetworkEvent(raw);
  const action = ACTION_LABELS[event.type];
  const target = isNetworkEvent(event.type)
    ? ""
    : targetLabel(event.target);
  const timestamp = new Date(event.at).toISOString();
  const line = `🛡️ ${actorLabel(event.actor)} ${action}${target ? ` ${target}` : ""}${viaSuffix(event.via)} at ${timestamp}`;
  const details: string[] = [];
  if (isNetworkEvent(event.type)) details.push("Target: [redacted]");
  if (event.duration) details.push(`Duration: ${safeText(event.duration, 80)}`);
  if (event.reason) details.push(`Reason: ${safeText(event.reason)}`);
  if (event.category) details.push(`Category: ${safeText(event.category, 80)}`);
  if (event.role) details.push(`Role: ${safeText(event.role, 100)}`);
  if (event.changes) details.push(`Changes: ${safeText(event.changes, 500)}`);
  if (event.count !== undefined) details.push(`Count: ${event.count}`);
  if (event.failedCount) details.push(`Failed: ${event.failedCount}`);
  if (event.amount !== undefined) details.push(`Amount: ${event.amount}`);
  if (event.note) details.push(`Note: ${safeText(event.note, 160)}`);
  if (event.room) details.push(`Channel: #${safeText(event.room, 64)}`);
  if (event.previous) details.push(`Previous: #${safeText(event.previous, 64)}`);
  return [line, ...details].join("\n").slice(0, 1990);
}

/** What the mod panel stores: the same redaction the channel post gets, since
 * the panel's readers are exactly the channel's readers. */
export function auditLogEntry(raw: AuditEvent): StaffLogEntry {
  const { type, actor, at, target, ...rest } = scrubNetworkEvent(raw);
  const data: Record<string, unknown> = { ...rest };
  for (const key of ["reason", "changes", "note"] as const) {
    if (rest[key]) data[key] = redact(String(rest[key]));
  }
  const network = isNetworkEvent(type);
  if (!network && target?.label) data.targetLabel = redact(target.label);
  return {
    kind: "audit",
    type,
    at,
    actor,
    target: network || !target
      ? null
      : { id: target.id, username: target.username },
    data,
  };
}

export type AuditDependencies = {
  readChannel(): Promise<string | null>;
  saveChannel(channel: string | null, actor: AuditActor): Promise<void>;
  channelExists(channel: string): Promise<boolean>;
  post(room: string, content: string): Promise<unknown>;
  store(event: AuditEvent): Promise<unknown>;
  reportError(error: unknown): void;
};

export function createAuditLogger(deps: AuditDependencies) {
  // Stored and posted independently: a failed insert must not cost the
  // channel its entry, nor the other way round.
  const postSafely = async (room: string, event: AuditEvent) => {
    await deps.store(event).catch(deps.reportError);
    try {
      await deps.post(room, formatAuditEvent(event));
    } catch (error) {
      deps.reportError(error);
    }
  };

  const getAuditChannel = () => deps.readChannel();
  const isAuditChannel = async (channel: string) =>
    (await deps.readChannel()) === channel;

  const setAuditChannel = async (channel: string, actor: AuditActor) => {
    if (!(await deps.channelExists(channel))) throw new Error("Channel not found");
    const previous = await deps.readChannel();
    if (previous === channel) return "unchanged" as const;
    const at = new Date().toISOString();
    if (previous) {
      await postSafely(previous, {
        type: "audit.moved", actor, at, target: { label: `#${channel}` },
      });
    }
    await deps.saveChannel(channel, actor);
    await postSafely(channel, {
      type: "audit.enabled", actor, at, target: { label: `#${channel}` },
      previous: previous ?? undefined,
    });
    return previous ? "moved" as const : "enabled" as const;
  };

  const stopAuditLog = async (actor: AuditActor) => {
    const channel = await deps.readChannel();
    if (!channel) return "already_disabled" as const;
    await postSafely(channel, {
      type: "audit.disabled", actor, at: new Date().toISOString(),
    });
    await deps.saveChannel(null, actor);
    return "disabled" as const;
  };

  const writeAuditEvent = async (event: AuditEvent): Promise<void> => {
    try {
      const channel = await deps.readChannel();
      if (!channel) return;
      if (!(await deps.channelExists(channel))) {
        await deps.saveChannel(null, event.actor);
        return;
      }
      await postSafely(channel, event);
    } catch (error) {
      deps.reportError(error);
    }
  };

  return { getAuditChannel, isAuditChannel, setAuditChannel, stopAuditLog, writeAuditEvent };
}

const productionDependencies: AuditDependencies = {
  async readChannel() {
    const [row] = await db
      .select({ channelName: auditLogConfig.channelName })
      .from(auditLogConfig)
      .where(eq(auditLogConfig.id, 1))
      .limit(1);
    return row?.channelName ?? null;
  },
  async saveChannel(channel, actor) {
    await db.insert(auditLogConfig).values({
      id: 1,
      channelName: channel,
      updatedBy: actor.id,
      updatedAt: new Date().toISOString(),
    }).onConflictDoUpdate({
      target: auditLogConfig.id,
      set: {
        channelName: channel,
        updatedBy: actor.id,
        updatedAt: new Date().toISOString(),
      },
    });
  },
  async channelExists(channel) {
    const [row] = await db
      .select({ name: channels.name })
      .from(channels)
      .where(eq(channels.name, channel))
      .limit(1);
    return !!row;
  },
  post: postAsCherribot,
  store: (event) => recordStaffLog(auditLogEntry(event)),
  reportError(error) {
    console.error("[audit-log] delivery failed", error);
  },
};

export const {
  getAuditChannel,
  isAuditChannel,
  setAuditChannel,
  stopAuditLog,
  writeAuditEvent,
} = createAuditLogger(productionDependencies);
