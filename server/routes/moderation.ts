import { randomUUID } from "crypto";
import { isIP } from "node:net";
import {
  DENY_VOTES_REQUIRED,
  approveDeletion,
  castDenyVote,
  deleteAccountNow,
  deletionPending,
  listPendingDeletions,
} from "../lib/accountDeletion";
import { likeContains } from "../lib/search";
import { defaultPfp } from "../lib/avatar";
import { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  and,
  count,
  desc,
  eq,
  getTableColumns,
  gt,
  gte,
  inArray,
  isNotNull,
  like,
  lte,
  ne,
  notInArray,
  notLike,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { db } from "../data/db";
import {
  accountDeletions,
  aiUsageDaily,
  banAppeals,
  channels,
  coinLedger,
  customBadges,
  deletedAccounts,
  filterHits,
  hardwareBans,
  ipAllowlist,
  messageReports,
  messages,
  riskEvents,
  roles,
  shopItems,
  users,
  userCustomBadges,
  userDevices,
  userRoles,
  warnings,
} from "../data/schema";
import { realClientIp } from "../lib/request-ip";
import {
  checkIpIntelligence,
  invalidateIpCache,
  isWatched,
  recentBlockedSignups,
} from "../lib/intelligence";
import {
  createViewAsToken,
  getUserFromAccessToken,
  hashPassword,
  revokeAllSessions,
  normalizeUsername,
  validateUsername,
  VIEW_AS_TTL_SECONDS,
} from "../lib/auth";
import {
  ALLOWED_BADGE_ICONS,
  HEX_COLOR_RE,
  PERMISSIONS,
  can,
  getEffectivePermissions,
  isOwner,
} from "../lib/permissions";
import { credit, earnedToday, ledgerItemId, ledgerLabel } from "../lib/economy";
import { onlineUserIds } from "../lib/realtime";
import { broadcastUserUpdate } from "../lib/userMeta";
import { customTagCount, MAX_EQUIPPED_NAME_TAGS, trimNameTags } from "../lib/shopTags";
import {
  ACTION_LABELS,
  viaOf,
  writeAuditEvent,
  type AuditActor,
  type AuditEvent,
  type Via,
} from "../lib/auditLog";
import { getChatLogChannel } from "../lib/chatLog";
import { setMessageAvatars } from "../lib/messageBatches";
import { requireActor, type Actor } from "../lib/requireActor";
import { listViewAs, recordViewAs } from "../lib/viewAsLog";
import { listStaffLog, STAFF_LOG_QUERY_MAX, type StaffLogKind } from "../lib/staffLog";
import { canViewChannel, queueChannelActivity } from "./chat";
import { MODERATOR_PERMISSIONS, canModerateUser, moderationLevel, staffUserIds } from "../lib/moderationHierarchy";
import { postModNotice } from "../lib/modNotices";
import { checkChatAccess } from "../lib/chatAccess";
import {
  MAX_FILTER_MESSAGE_LENGTH,
  MAX_FILTER_WORDS,
  invalidateWordFilter,
  listFilterWords,
  normalizeFilterAction,
  normalizeFilterMatch,
  normalizeFilterWord,
} from "../lib/wordFilter";
import { filterWords } from "../data/schema";
import { MAX_DISPLAY_NAME_LENGTH } from "../config/constants";
import {
  clampPauseMinutes,
  DM_ACCESS_MODES,
  PLAY_ACCESS_MODES,
  getLockdown,
  setLockdown,
  type Lockdown,
} from "../lib/siteSettings";
import {
  AUTO_MUTE_MINUTES,
  AUTO_MUTE_REASON_PREFIX,
  AUTOMOD_ISSUER,
  autoMuteReason,
  barrierFor,
  NOT_EXCUSED,
  countActiveInfractions,
  infractionActive,
  recordInfraction,
} from "../lib/infractions";
import { invalidateUser } from "../lib/userCache";
import {
  activityIdBound,
  getSeen,
  listVisits,
  onlineStatuses,
  queryActivity,
  summarizeUser,
} from "../lib/userActivity";
import { FILTER_CATS, type ActivityCat } from "../lib/activitySessions";
import {
  DISCLOSE_ALL,
  MAX_BAN_DAYS,
  MAX_MOD_REASON_LENGTH,
  MAX_MUTE_MINUTES,
  auditTarget,
  banAccount,
  deleteRecentMessages,
  disclosureFor,
  notifyUser,
  parseDeleteHours,
  type DeleteWindow,
  type Disclosure,
} from "../lib/modActions";
import { CHERRIBOT_ID, CHERRIBOT_USERNAME, postAsCherribot } from "../lib/cherribot";
import { notifyMentions } from "../lib/mentions";
import { MAX_MESSAGE_LENGTH } from "../lib/messageLimits";
import { GateBusyError } from "../lib/concurrencyGate";
import {
  applySteps,
  assist,
  describeApply,
  parseAssistant,
  prefillSuggestion,
} from "../lib/reportAssistant";
import {
  CROWDED_DEVICE_ACCOUNTS,
  MAX_ALT_SUGGESTIONS,
  findStrongAltLinks,
  summarizeAlts,
} from "../lib/userDevices";
import { currentBanForAppeal } from "../lib/appeals";
import { getTrust } from "../lib/trust";
import { isVcMuteReason, setVoicePublish } from "../lib/voiceMute";
import { evictFromLockedVoice } from "../lib/voiceLock";
import { dismissedCounts, isReportingBlocked, reportingBlocked } from "../lib/reportsAuto";
import {
  HW_BAN_LEVELS,
  activeHardwareBan,
  deviceKeyFacts,
  hwBanBlocks,
  hwBanExpiry,
  hwBanLive,
  hwKeyAliases,
  isHardwareKey,
  isHwBanLevel,
  liftDeviceBansFor,
  planHwBan,
  upsertHardwareBan,
  type DeviceKeyFact,
} from "../lib/hardwareBans";
import {
  allowGate,
  allowKind,
  maskKey,
  maskRef,
  redactIps,
  riskTier,
  riskTierOf,
  shapeAllowValue,
  validAllowValue,
} from "../lib/riskView";
import { removeFromVoice } from "../lib/livekit";


export const MIN_APPEAL_LENGTH = 10;
export const MAX_APPEAL_LENGTH = 2000;
export const MAX_BOT_POST_BATCH = 100;
const REASON_REQUIRED = "A reason is required";

// Timeouts, bans and kicks all need a reason so the next moderator (and the
// member's appeal) can see why. Null when blank.
function modReason(raw: unknown): string | null {
  return String(raw ?? "").trim().slice(0, MAX_MOD_REASON_LENGTH) || null;
}
// Permanent bans are stored as 9999-12-31; anything past this is one.
const PERMANENT_BAN_THRESHOLD_MS = new Date("9000-01-01").getTime();

// The audit log (staff actions) is its own permission, VIEW_AUDIT_LOG, so it
// no longer depends on who can see the #logs channel. The message log still
// follows the chat-log channel's view roles; with chat logging off there is
// no channel to ask, and only owners see that stored history.
async function canReadLog(me: Actor, perms: number, kind: StaffLogKind): Promise<boolean> {
  if (kind === "audit") return can(perms, PERMISSIONS.VIEW_AUDIT_LOG);
  const channel = await getChatLogChannel();
  return channel
    ? canViewChannel(me.id, perms, channel)
    : can(perms, PERMISSIONS.ADMINISTRATOR);
}

const auditActor = (actor: Actor): AuditActor => ({
  id: actor.id,
  username: actor.username,
});

const disclosure = async (me: Actor, raw: unknown) =>
  disclosureFor(raw as { announce?: unknown; audit?: unknown } | undefined, await isOwner(me));

// The optional "delete their recent messages" on a ban or timeout. It is a
// purge of that member, so it needs the purge permission on top. Sends the
// refusal itself and returns undefined then; 0 is keep everything.
async function deleteWindowOf(
  me: Actor,
  raw: unknown,
  reply: FastifyReply,
): Promise<DeleteWindow | 0 | undefined> {
  const hours = parseDeleteHours((raw as { deleteHours?: unknown } | undefined)?.deleteHours);
  if (hours === null) {
    reply.status(400).send({ error: "deleteHours must be 1 or 24" });
    return undefined;
  }
  if (hours && !can(await getEffectivePermissions(me), PERMISSIONS.PURGE_MESSAGES)) {
    reply.status(403).send({ error: "Missing Purge Messages" });
    return undefined;
  }
  return hours;
}

// A moderator can ban without appeal. The account's flag counts only while
// its ban is active; the device's flag counts while the device ban exists.
async function appealBlocked(username: string | null, fingerprint: string | null) {
  if (username) {
    const [u] = await db
      .select({ until: users.chatBannedUntil, noAppeal: users.banNoAppeal })
      .from(users)
      .where(eq(users.username, username))
      .limit(1);
    if (u?.noAppeal && u.until && new Date(u.until).getTime() > Date.now()) return true;
  }
  if (fingerprint) {
    const hw = await activeHardwareBan(fingerprint);
    if (hw?.noAppeal) return true;
  }
  return false;
}

async function audit(
  actor: Actor,
  event: Omit<AuditEvent, "actor" | "at">,
): Promise<void> {
  await writeAuditEvent({
    ...event,
    actor: auditActor(actor),
    at: new Date().toISOString(),
  });
}

type Infraction = { userId: string; kind: string; issuedBy: string };

/** Marks an infraction excused, or with `hide` deletes it, and lifts
 * whatever it alone was holding in place. Shared by excusing one from the
 * profile and approving an appeal of it. The caller has already checked it
 * may moderate the member, and that only an owner hides. */
async function excuseInfraction(
  me: Actor,
  id: string,
  warning: Infraction,
  show: Disclosure = DISCLOSE_ALL,
  room?: string | null,
  hide = false,
): Promise<void> {
  if (hide) await db.delete(warnings).where(eq(warnings.id, id));
  else
    await db
      .update(warnings)
      .set({ excusedAt: new Date().toISOString(), excusedBy: me.username })
      .where(eq(warnings.id, id));
  const target = await auditTarget(warning.userId);
  if (show.audit)
    await audit(me, {
      type: "member.warning_removed",
      target,
      note: hide ? "Removed from their record" : "Excused, kept on their record",
    });
  if (target.username && show.announce) await postModNotice("excused", target.username, { room });
  // The slowmode lifts by itself, being computed from the count. The
  // timeout is stored, so it has to be cleared. Only one the system
  // applied, though: the prefix keeps a moderator's own timeout out of it.
  const count = await countActiveInfractions(warning.userId);
  if (!barrierFor(count).autoMute)
    await db
      .update(users)
      .set({ chatMutedUntil: null, muteReason: null })
      .where(
        and(
          eq(users.id, warning.userId),
          like(users.muteReason, `${AUTO_MUTE_REASON_PREFIX}%`),
        ),
      );
  // Excusing CherriBot's spam timeout means it misfired, so the timeout it
  // set goes with it. One a moderator set since then is theirs and stays.
  if (warning.issuedBy === AUTOMOD_ISSUER && warning.kind === "mute")
    await db
      .update(users)
      .set({ chatMutedUntil: null, muteReason: null, mutedBy: null })
      .where(and(eq(users.id, warning.userId), eq(users.mutedBy, CHERRIBOT_ID)));
  invalidateUser(warning.userId);
}

/** Report categories. `child_safety` exists so the thing that must not wait in
 * a queue behind spam can be sorted to the top — it changes ordering only, and
 * never takes an automatic action against an account. */
export const REPORT_CATEGORIES = [
  "child_safety",
  "harassment",
  "sexual_content",
  "violence",
  "spam",
  "other",
] as const;
export type ReportCategory = (typeof REPORT_CATEGORIES)[number];

/** Messages either side of the reported one, copied into the report so it
 * survives deletion. Context matters: a single line rarely shows whether
 * something was a threat, a joke, or the end of a long escalation. */
async function snapshotAround(room: string, messageId: number, span = 15) {
  const before = await db
    .select()
    .from(messages)
    .where(and(eq(messages.room, room), lte(messages.id, messageId)))
    .orderBy(desc(messages.id))
    .limit(span);
  const after = await db
    .select()
    .from(messages)
    .where(and(eq(messages.room, room), gt(messages.id, messageId)))
    .orderBy(messages.id)
    .limit(5);

  return [...before.reverse(), ...after].map((m) => ({
    id: m.id,
    sentAt: m.sentAt,
    fromUserId: m.fromUserId,
    username: m.username,
    content: m.content,
    imageUrl: m.imageUrl,
    reported: m.id === messageId,
  }));
}

// users.watch_reason is JSON written by watchAccount; a row it cannot read
// still says it is watched.
function watchLabel(raw: string | null): string {
  try {
    const label = JSON.parse(raw ?? "null")?.label;
    return typeof label === "string" && label ? label : "Watched";
  } catch {
    return "Watched";
  }
}

// blocked_signups stores reasons as a JSON array string; hand mods the array.
function safeParseReasons(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

/** Usernames a hardware-ban preview names; the count covers the rest. */
export const HW_BAN_PREVIEW_NAMES = 8;
/** Longest search the activity console accepts. */
export const ACTIVITY_QUERY_MAX = 100;

// The ban dialog offers these to ban alongside: accounts linked to the one
// just banned (findStrongAltLinks), strongest first with the reasons in
// words, not already banned, and ones the moderator may act on. The keys
// that link them stay on the server, and the full alt list stays behind
// MANAGE_PROFILES. A medium link is sent too: the dialog leaves it unticked.
async function altBanSuggestions(me: Actor, userId: string) {
  const links = await findStrongAltLinks(userId);
  if (!links.length) return [];
  const nowIso = new Date().toISOString();
  const rows = await db
    .select({
      id: users.id,
      username: users.username,
      display: users.display,
      bannedUntil: users.chatBannedUntil,
    })
    .from(users)
    .where(inArray(users.id, links.map((l) => l.id)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out: { id: string; username: string; display: string | null; strength: string; why: string[] }[] = [];
  for (const link of links) {
    const r = byId.get(link.id);
    if (!r) continue;
    if (r.bannedUntil && r.bannedUntil > nowIso) continue;
    // An owner may act on themselves, but never offer banning your own
    // account because it shares a device with the one just banned.
    if (r.id === me.id) continue;
    if (!(await canModerateUser(me, r.id)).allowed) continue;
    out.push({ id: r.id, username: r.username, display: r.display, strength: link.strength, why: link.why });
    if (out.length >= MAX_ALT_SUGGESTIONS) break;
  }
  return out;
}

/** The unban itself, shared by /api/mod/unban and undoing an autoban
 * (routes/risk.ts) so both clear the same things. Says whether a ban was in
 * force. The caller has already checked it may moderate the member. */
export async function liftAccountBan(userId: string): Promise<boolean> {
  // Mirror the ban path: the device bans added on the way in are lifted on
  // the way out so an unban actually restores access.
  const [target] = await db
    .select({
      bannedUntil: users.chatBannedUntil,
      lastFingerprint: users.lastFingerprint,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const wasBanned =
    !!target?.bannedUntil && new Date(target.bannedUntil).getTime() > Date.now();

  await db
    .update(users)
    .set({
      chatBannedUntil: null,
      chatMutedUntil: null,
      banReason: null,
      muteReason: null,
      mutedBy: null,
      banNoAppeal: false,
    })
    .where(eq(users.id, userId));
  invalidateUser(userId);

  if (target?.lastFingerprint)
    await db
      .delete(hardwareBans)
      .where(eq(hardwareBans.fingerprint, target.lastFingerprint));
  await liftDeviceBansFor(userId);
  return wasBanned;
}

// ponytail: holders past this are not checked. Bans are not placed on
// crowded keys, so a live one has a handful.
const DEVICE_HOLDERS_MAX = 200;
const USER_DEVICE_KEYS_MAX = 500;

/** The keys an account's own devices go by: every did, hardware hash and
 * legacy fingerprint it was seen with, and its last fingerprint. */
export async function userDeviceKeys(userId: string, lastFingerprint: string | null | undefined): Promise<string[]> {
  const rows = await db
    .select({ key: userDevices.fingerprint })
    .from(userDevices)
    .where(eq(userDevices.userId, userId))
    .limit(USER_DEVICE_KEYS_MAX);
  const keys = new Set(rows.map((r) => r.key));
  if (lastFingerprint) keys.add(lastFingerprint);
  return [...keys];
}

// A masked device key as maskKey writes it (riskView.ts): kind prefix, a dash,
// 8 base32 characters. Live bans are scanned to match one back to its row;
// the cap bounds that scan, and is far above the live bans prod carries.
const MASKED_KEY = /^(fp|hw|dev)-[a-z2-7]{8}$/;
const MASKED_KEY_SCAN = 20_000;

/** Lifting a device ban lets every account on that device back in, so, as
 * with placing one, the actor must be able to moderate each of them. An
 * account that no longer exists is skipped. */
export async function deviceHoldersAccess(
  me: Actor,
  key: string,
): Promise<Awaited<ReturnType<typeof canModerateUser>>> {
  const [used, last] = await Promise.all([
    db.select({ id: userDevices.userId }).from(userDevices).where(eq(userDevices.fingerprint, key)).limit(DEVICE_HOLDERS_MAX),
    db.select({ id: users.id }).from(users).where(eq(users.lastFingerprint, key)).limit(DEVICE_HOLDERS_MAX),
  ]);
  for (const id of new Set([...used, ...last].map((r) => r.id))) {
    const access = await canModerateUser(me, id);
    if (!access.allowed && access.status !== 404) return access;
  }
  return { allowed: true };
}

/** deviceHoldersAccess for a level's keys at once. A member sits below anyone
 * who can place a device ban, so only staff on the keys (and the actor, who may be on
 * the same school laptop) are asked: a fleet key's thousands of accounts never
 * are, and no holder cap lets a staff member past unchecked. */
async function levelHoldersAccess(
  me: Actor,
  keys: string[],
): Promise<Awaited<ReturnType<typeof canModerateUser>>> {
  const ask = [...new Set([...(await staffUserIds()), me.id])];
  const [used, last] = await Promise.all([
    db
      .selectDistinct({ id: userDevices.userId })
      .from(userDevices)
      .where(and(inArray(userDevices.fingerprint, keys), inArray(userDevices.userId, ask))),
    db
      .select({ id: users.id })
      .from(users)
      .where(and(inArray(users.lastFingerprint, keys), inArray(users.id, ask))),
  ]);
  for (const id of new Set([...used, ...last].map((r) => r.id))) {
    const access = await canModerateUser(me, id);
    if (!access.allowed && access.status !== 404) return access;
  }
  return { allowed: true };
}

// ponytail: a fleet hash carries hundreds of accounts. Past this many rows the
// preview's count stops growing; a count that high already reads as a fleet.
const HW_HOLDERS_SCAN = 5_000;

/** What each ban level would reach for the preview: counts and a few names,
 * never a key. "Other accounts" are everyone else who used one of the level's
 * keys under either spelling: who loses chat. */
async function hwBanLevels(userId: string, facts: DeviceKeyFact[]) {
  // Every key is in the `all` level, and so in the lookup.
  const all = facts.map((f) => f.key);
  const lookup = [...new Set(all.flatMap(hwKeyAliases))];
  const [devices, last, bans] = await Promise.all([
    db
      .select({ id: userDevices.userId, key: userDevices.fingerprint })
      .from(userDevices)
      .where(inArray(userDevices.fingerprint, lookup))
      .limit(HW_HOLDERS_SCAN),
    db
      .select({ id: users.id, key: users.lastFingerprint })
      .from(users)
      .where(inArray(users.lastFingerprint, lookup))
      .limit(HW_HOLDERS_SCAN),
    db
      .select({ key: hardwareBans.fingerprint })
      .from(hardwareBans)
      .where(and(inArray(hardwareBans.fingerprint, all), hwBanLive())),
  ]);
  const byKey = new Map<string, Set<string>>();
  for (const r of [...devices, ...last]) {
    if (!r.key) continue;
    const ids = byKey.get(r.key) ?? new Set<string>();
    byKey.set(r.key, ids.add(r.id));
  }
  const holders = (key: string) => new Set(hwKeyAliases(key).flatMap((k) => [...(byKey.get(k) ?? [])]));
  const banned = new Set(bans.map((b) => b.key));
  const usable = new Map(facts.map((f) => [f.key, f.usable]));

  const levels = HW_BAN_LEVELS.map((level) => {
    const keys = [...planHwBan(facts, level, 0).keys()];
    const others = new Set(keys.flatMap((k) => [...holders(k)]));
    others.delete(userId);
    return {
      level,
      keys: keys.length,
      others: [...others],
      fleet: keys.some(
        (k) => (isHardwareKey(k) && !usable.get(k)) || holders(k).size >= CROWDED_DEVICE_ACCOUNTS,
      ),
      alreadyBanned: keys.filter((k) => banned.has(k)).length,
    };
  });
  const named = [...new Set(levels.flatMap((l) => l.others.slice(0, HW_BAN_PREVIEW_NAMES)))];
  const names = new Map(
    (await db.select({ id: users.id, username: users.username }).from(users).where(inArray(users.id, named))).map(
      (u) => [u.id, u.username],
    ),
  );
  return Object.fromEntries(
    levels.map(({ level, others, ...rest }) => [
      level,
      {
        ...rest,
        otherAccounts: others.length,
        usernames: others.slice(0, HW_BAN_PREVIEW_NAMES).flatMap((id) => names.get(id) ?? []),
      },
    ]),
  );
}

/** CherriBot's automatic bans (lib/screening.ts) give a reason starting with
 * this, and staff type their own: users has no banned_by, so this is how a
 * ban in force is told to still be the autoban's. */
const AUTOBAN_REASON_PREFIX = "Automatic";
export const isAutobanReason = (reason: string | null | undefined) => !!reason?.startsWith(AUTOBAN_REASON_PREFIX);

async function requireModeratableTarget(
  actor: Actor,
  targetId: string,
  reply: FastifyReply,
): Promise<boolean> {
  const decision = await canModerateUser(actor, targetId);
  if (decision.allowed) return true;
  reply.status(decision.status).send({ error: decision.error });
  return false;
}

// Run once a new infraction is on record. At the threshold it applies the
// automatic timeout, but only ever to lengthen one: a moderator's longer
// timeout, and the reason they gave for it, both stand. Callers notify, so a
// timeout that trips the threshold reaches the user as one message, not two.
export async function applyInfractionBarrier(
  actor: Actor,
  userId: string,
  logAudit = true,
  via?: Via,
) {
  const count = await countActiveInfractions(userId);
  const [row] = await db
    .select({ until: users.chatMutedUntil, reason: users.muteReason })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const live =
    row?.until && new Date(row.until).getTime() > Date.now() ? row : null;
  const standing = {
    count,
    until: live?.until ?? null,
    reason: live?.reason ?? null,
    autoMuted: false,
  };
  if (!barrierFor(count).autoMute) return standing;
  const until = new Date(Date.now() + AUTO_MUTE_MINUTES * 60_000).toISOString();
  if (live?.until && live.until >= until) return standing;

  const reason = autoMuteReason(count);
  await db
    .update(users)
    .set({ chatMutedUntil: until, muteReason: reason, mutedBy: null })
    .where(eq(users.id, userId));
  invalidateUser(userId);
  if (logAudit)
    await audit(actor, {
      type: "member.auto_muted",
      target: await auditTarget(userId),
      duration: `${AUTO_MUTE_MINUTES} minutes`,
      reason,
      via,
    });
  return { count, until, reason, autoMuted: true };
}

export async function moderationRoutes(fastify: FastifyInstance) {

  fastify.post("/api/mod/mute", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MUTE_MEMBERS });
    if (!me) return;

    const { userId, minutes, reason, room } =
      (req.body as { userId?: string; minutes?: number; reason?: string; room?: string }) ?? {};
    if (!userId) return reply.status(400).send({ error: "Missing userId" });
    if (!(await requireModeratableTarget(me, userId, reply))) return;
    const show = await disclosure(me, req.body);
    const via = viaOf(req);
    const mins = Math.min(Math.max(Number(minutes) || 0, 0), MAX_MUTE_MINUTES);
    const until =
      mins > 0 ? new Date(Date.now() + mins * 60_000).toISOString() : null;
    const muteReason = modReason(reason);
    if (until && !muteReason) return reply.status(400).send({ error: REASON_REQUIRED });
    const deleteHours = await deleteWindowOf(me, req.body, reply);
    if (deleteHours === undefined) return;
    // A timeout is an infraction only when it starts one. Re-timing somebody
    // who is already timed out is a correction, not a second offence, and
    // that includes a moderator shortening an automatic timeout, which
    // re-running the barrier would simply put back.
    const [before] = await db
      .select({
        until: users.chatMutedUntil,
        mutedBy: users.mutedBy,
        muteReason: users.muteReason,
        voiceMuted: users.voiceMuted,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    const wasMuted =
      !!before?.until && new Date(before.until).getTime() > Date.now();
    // Trial mods hold MUTE_MEMBERS but not BAN_MEMBERS: they can take back or
    // change a timeout they gave, not overrule someone else's (or an
    // automatic one). Re-timing counts too, or a one-minute timeout would lift
    // a day-long one.
    if (
      wasMuted &&
      before?.mutedBy !== me.id &&
      !can(await getEffectivePermissions(me), PERMISSIONS.BAN_MEMBERS)
    )
      return reply
        .status(403)
        .send({ error: "Only whoever set this timeout, or a moderator who can ban, can change it" });
    await db
      .update(users)
      .set({
        chatMutedUntil: until,
        muteReason: until ? muteReason : null,
        mutedBy: until ? me.id : null,
      })
      .where(eq(users.id, userId));
    invalidateUser(userId);
    // Lifting the chat half of a VC mute lifts the voice half with it.
    if (!until && wasMuted && before?.voiceMuted && isVcMuteReason(before.muteReason)) {
      await db
        .update(users)
        .set({ voiceMuted: false, voiceMutedUntil: null })
        .where(eq(users.id, userId));
      void setVoicePublish(userId, true);
    }
    if (show.audit)
      await audit(me, {
        type: until ? "member.muted" : "member.unmuted",
        target: await auditTarget(userId),
        duration: until ? `${mins} minutes` : undefined,
        reason: muteReason,
        via,
      });
    let final = { until, reason: muteReason };
    let mutedBy = until ? me.id : null;
    if (until && !wasMuted) {
      await recordInfraction({
        userId,
        kind: "mute",
        // warnings.reason is NOT NULL; the route already refused a blank one.
        reason: muteReason ?? `Timed out for ${mins} minutes`,
        issuedBy: me.username,
      });
      const barrier = await applyInfractionBarrier(me, userId, show.audit, via);
      final = barrier;
      if (barrier.autoMuted) mutedBy = null;
    }
    if (final.until) {
      void removeFromVoice(userId);
      notifyUser(userId, { type: "muted", until: final.until, reason: final.reason });
    }
    const target = await auditTarget(userId);
    if (target.username && show.announce) {
      if (until)
        await postModNotice("muted", target.username, { minutes: mins, reason: muteReason, room });
      else if (wasMuted) await postModNotice("unmuted", target.username, { room });
    }
    const wiped =
      until && deleteHours
        ? await deleteRecentMessages(auditActor(me), userId, deleteHours, { audit: show.audit, via })
        : undefined;
    return reply.send({
      success: true,
      until: final.until,
      reason: final.reason,
      mutedBy,
      ...(wiped && { deletedMessages: wiped.deleted, deleteNote: wiped.note }),
    });
  });


  fastify.post("/api/mod/ban", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.BAN_MEMBERS });
    if (!me) return;

    const { userId, days, reason, room, noAppeal: rawNoAppeal } =
      (req.body as {
        userId?: string;
        days?: number;
        reason?: string;
        room?: string;
        noAppeal?: boolean;
      }) ?? {};
    const noAppeal = rawNoAppeal === true;
    if (!userId) return reply.status(400).send({ error: "Missing userId" });
    if (!(await requireModeratableTarget(me, userId, reply))) return;
    const dayCount = Math.min(Math.max(Number(days) || 0, 0), MAX_BAN_DAYS);
    const banReason = modReason(reason);
    if (!banReason) return reply.status(400).send({ error: REASON_REQUIRED });
    const deleteHours = await deleteWindowOf(me, req.body, reply);
    if (deleteHours === undefined) return;

    const show = await disclosure(me, req.body);
    const via = viaOf(req);
    const { until, hwBanned } = await banAccount(auditActor(me), userId, {
      days: dayCount,
      reason: banReason,
      noAppeal,
      room,
      show,
      via,
    });
    const wiped = deleteHours
      ? await deleteRecentMessages(auditActor(me), userId, deleteHours, { audit: show.audit, via })
      : undefined;
    return reply.send({
      success: true,
      until,
      reason: banReason,
      hwBanned,
      altSuggestions: await altBanSuggestions(me, userId),
      ...(wiped && { deletedMessages: wiped.deleted, deleteNote: wiped.note }),
    });
  });


  fastify.post("/api/mod/unban", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.BAN_MEMBERS });
    if (!me) return;
    const { userId, room } = (req.body as { userId?: string; room?: string }) ?? {};
    if (!userId) return reply.status(400).send({ error: "Missing userId" });
    if (!(await requireModeratableTarget(me, userId, reply))) return;

    const auditUser = await auditTarget(userId);
    const wasBanned = await liftAccountBan(userId);

    const show = await disclosure(me, req.body);
    if (show.audit) await audit(me, { type: "member.unbanned", target: auditUser });
    if (wasBanned && auditUser.username && show.announce)
      await postModNotice("unbanned", auditUser.username, { room });
    return reply.send({ success: true });
  });

  // Everyone currently banned, for the Bans tab: account bans with their
  // reason and expiry, plus device bans and the accounts on that device.
  // Below the owner a key goes out as its masked ref (riskView.ts), the
  // owner gets it whole; rows are lifted by `id`.
  fastify.get("/api/mod/bans", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.BAN_MEMBERS });
    if (!me) return;
    const owner = (await riskTierOf(me)) === "owner";
    const nowIso = new Date().toISOString();
    const banned = await db
      .select({
        id: users.id,
        username: users.username,
        display: users.display,
        pfp: users.pfp,
        until: users.chatBannedUntil,
        reason: users.banReason,
        lastFingerprint: users.lastFingerprint,
      })
      .from(users)
      .where(gt(users.chatBannedUntil, nowIso))
      .orderBy(desc(users.chatBannedUntil));
    const devices = await db
      .select()
      .from(hardwareBans)
      .where(hwBanLive(nowIso))
      .orderBy(desc(hardwareBans.createdAt));
    const deviceFingerprints = new Set(devices.map((d) => d.fingerprint));
    const holders = devices.length
      ? await db
          .select({ username: users.username, lastFingerprint: users.lastFingerprint })
          .from(users)
          .where(inArray(users.lastFingerprint, devices.map((d) => d.fingerprint)))
      : [];
    const onKeys = devices.length
      ? await db
          .select({ id: users.id, username: users.username, key: userDevices.fingerprint })
          .from(userDevices)
          .innerJoin(users, eq(users.id, userDevices.userId))
          .where(inArray(userDevices.fingerprint, devices.map((d) => d.fingerprint)))
      : [];
    const onBannedDevice = new Set(onKeys.map((u) => u.id));
    const holdersByFingerprint = new Map<string, Set<string>>();
    for (const h of [
      ...holders.map((x) => ({ key: x.lastFingerprint, username: x.username })),
      ...onKeys,
    ]) {
      if (!h.key) continue;
      const set = holdersByFingerprint.get(h.key) ?? new Set<string>();
      set.add(h.username);
      holdersByFingerprint.set(h.key, set);
    }
    return reply.send({
      accounts: banned.map((b) => ({
        id: b.id,
        username: b.username,
        display: b.display,
        pfp: b.pfp,
        until: b.until,
        permanent: !!b.until && new Date(b.until).getTime() > PERMANENT_BAN_THRESHOLD_MS,
        reason: b.reason,
        deviceBanned:
          onBannedDevice.has(b.id) || (!!b.lastFingerprint && deviceFingerprints.has(b.lastFingerprint)),
      })),
      devices: devices.map((d) => ({
        id: d.id,
        fingerprint: owner ? d.fingerprint : maskKey(d.fingerprint),
        fingerprintPrefix: owner ? d.fingerprint.slice(0, 12) : maskKey(d.fingerprint),
        reason: d.reason,
        bannedBy: d.bannedBy,
        createdAt: d.createdAt,
        expiresAt: d.expiresAt,
        usernames: [...(holdersByFingerprint.get(d.fingerprint) ?? [])],
      })),
    });
  });


  // MANAGE_PROFILES reads it too, for the images & GIFs toggle's label,
  // VIEW_ACTIVITY for the last-seen line, and the trust and device-ban holders
  // for their own fields.
  fastify.get("/api/mod/status/:id", async (req, reply) => {
    const me = await requireActor(req, reply, {
      perm:
        PERMISSIONS.MUTE_MEMBERS |
        PERMISSIONS.BAN_MEMBERS |
        PERMISSIONS.MANAGE_PROFILES |
        PERMISSIONS.VIEW_ACTIVITY |
        PERMISSIONS.MANAGE_TRUST |
        PERMISSIONS.MANAGE_NETWORK_BANS,
    });
    if (!me) return;
    const { id } = req.params as { id: string };
    const [u] = await db
      .select({
        mutedUntil: users.chatMutedUntil,
        bannedUntil: users.chatBannedUntil,
        muteReason: users.muteReason,
        mutedBy: users.mutedBy,
        banReason: users.banReason,
        mediaRevoked: users.mediaRevoked,
        dmsDisabled: users.dmsDisabled,
        activityBlocked: users.activityBlocked,
        lastFingerprint: users.lastFingerprint,
        deviceBanExempt: users.deviceBanExempt,
        watchedUntil: users.watchedUntil,
        watchReason: users.watchReason,
      })
      .from(users)
      .where(eq(users.id, id))
      .limit(1);
    if (!u) return reply.status(404).send({ error: "Not found" });
    const [deletion] = await db
      .select({ dueAt: accountDeletions.dueAt })
      .from(accountDeletions)
      .where(and(eq(accountDeletions.userId, id), eq(accountDeletions.status, "pending")))
      .limit(1);
    const now = Date.now();
    // Moderators read this route too; last seen is for VIEW_ACTIVITY.
    const myPerms = await getEffectivePermissions(me);
    const seen = can(myPerms, PERMISSIONS.VIEW_ACTIVITY) ? await getSeen(id) : undefined;
    // Owners get the per-person console switch, for anyone their roles would
    // otherwise let in (or who is already blocked). Owners themselves can't be.
    let activityAccess: { blocked: boolean } | undefined;
    if (can(myPerms, PERMISSIONS.ADMINISTRATOR)) {
      const theirs = await getEffectivePermissions({ id });
      if (!(theirs & PERMISSIONS.ADMINISTRATOR) && (u.activityBlocked || (theirs & PERMISSIONS.VIEW_ACTIVITY))) {
        activityAccess = { blocked: u.activityBlocked };
      }
    }
    // Whether their device is banned, even if their own account is not: that
    // is exactly the case a profile has to offer a way out of.
    const trust = can(myPerms, PERMISSIONS.MANAGE_TRUST)
      ? await getTrust(id, await getEffectivePermissions({ id }))
      : undefined;
    // Only a ban that keeps someone out (hwBanBlocks): an automatic one on a
    // hardware hash is a sign-up signal, and the profile has nothing to lift.
    const deviceBanned = can(myPerms, PERMISSIONS.MANAGE_NETWORK_BANS)
      ? (
          await db
            .select({ fingerprint: hardwareBans.fingerprint, sourceUserId: hardwareBans.sourceUserId })
            .from(hardwareBans)
            .where(and(inArray(hardwareBans.fingerprint, await userDeviceKeys(id, u.lastFingerprint)), hwBanLive()))
        ).some(hwBanBlocks)
      : undefined;
    const banned = !!u.bannedUntil && new Date(u.bannedUntil).getTime() > now;
    // For the risk dossier's audience: why they are watched, and the autoban
    // that put them where they are, which is what Undo keys on.
    const risk = riskTier({ ...me, permissions: myPerms }) !== "none";
    let watch: { until: string; label: string } | null | undefined;
    let autoban: { eventId: number } | null | undefined;
    if (risk) {
      watch = isWatched(u.watchedUntil, now)
        ? { until: u.watchedUntil!, label: watchLabel(u.watchReason) }
        : null;
      autoban = null;
      // A ban a person placed since is not the autoban's to undo.
      if (banned && isAutobanReason(u.banReason)) {
        const [last] = await db
          .select({ id: riskEvents.id, event: riskEvents.event })
          .from(riskEvents)
          .where(
            and(
              eq(riskEvents.userId, id),
              inArray(riskEvents.event, ["autoban", "autoban_undone"]),
              eq(riskEvents.enforced, true),
            ),
          )
          .orderBy(desc(riskEvents.at), desc(riskEvents.id))
          .limit(1);
        if (last?.event === "autoban") autoban = { eventId: last.id };
      }
    }
    return reply.send({
      trust: trust && { trusted: trust.trusted, via: trust.via, override: trust.override },
      deviceBanned,
      deviceBanExempt: can(myPerms, PERMISSIONS.MANAGE_NETWORK_BANS) ? u.deviceBanExempt : undefined,
      muted: !!u.mutedUntil && new Date(u.mutedUntil).getTime() > now,
      mutedUntil: u.mutedUntil,
      muteReason: u.muteReason,
      mutedBy: u.mutedBy,
      banned,
      bannedUntil: u.bannedUntil,
      banReason: u.banReason,
      mediaRevoked: u.mediaRevoked,
      dmsDisabled: can(myPerms, PERMISSIONS.MANAGE_ROLES) ? u.dmsDisabled : undefined,
      deletionDueAt: deletion?.dueAt ?? null,
      seen,
      activityAccess,
      watch,
      autoban,
    });
  });

  // Takes the activity console from one person, whatever their roles grant
  // (applied in getEffectivePermissions). Owner-only: the tool watches staff
  // as much as anyone, so a manager must not be able to switch a peer back on.
  fastify.post("/api/mod/activity-access", async (req, reply) => {
    const me = await requireActor(req, reply, { owner: true });
    if (!me) return;
    const body = (req.body ?? {}) as { userId?: unknown; blocked?: unknown };
    const userId = String(body.userId ?? "").trim();
    if (!userId || typeof body.blocked !== "boolean") {
      return reply.status(400).send({ error: "userId and blocked are required" });
    }
    const target = await auditTarget(userId);
    if (!target.username) return reply.status(404).send({ error: "User not found" });
    await db.update(users).set({ activityBlocked: body.blocked }).where(eq(users.id, userId));
    invalidateUser(userId);
    await audit(me, {
      type: body.blocked ? "account.activity_blocked" : "account.activity_unblocked",
      target,
    });
    return reply.send({ success: true, blocked: body.blocked });
  });

  // Opens someone's account in a window of the owner's (src/lib/viewAs.ts),
  // signed in as them with their cloud save, for looking into what an account
  // is doing. What the token may not do is in viewAsRefused (lib/auth.ts).
  fastify.post("/api/mod/view-as", async (req, reply) => {
    const me = await requireActor(req, reply, { owner: true });
    if (!me) return;
    const userId = String((req.body as { userId?: unknown } | undefined)?.userId ?? "").trim();
    if (!userId) return reply.status(400).send({ error: "userId is required" });
    if (userId === me.id) return reply.status(400).send({ error: "That is your own account" });
    const target = await auditTarget(userId);
    if (!target.username) return reply.status(404).send({ error: "User not found" });
    // The owners' own log, not the audit log every manager reads.
    recordViewAs(me.id, userId, "signed in", null);
    return reply.send({
      token: createViewAsToken(userId, target.username, me.id),
      username: target.username,
      expiresAt: new Date(Date.now() + VIEW_AS_TTL_SECONDS * 1000).toISOString(),
    });
  });

  // Owner only: CherriBot says free text in a channel, live, one message per
  // entry. The bot commands only carry their own fixed lines, and posting from
  // a script outside this process lands in the table without reaching anyone.
  // One audit entry per call, so a batch is not one audit post per message.
  fastify.post("/api/mod/bot/post", async (req, reply) => {
    const me = await requireActor(req, reply, { owner: true });
    if (!me) return;
    const body = (req.body as { room?: unknown; messages?: unknown } | undefined) ?? {};
    const room = String(body.room ?? "").trim();
    const list = Array.isArray(body.messages) ? body.messages.map((m) => String(m ?? "").trim()) : [];
    if (!room || list.length === 0 || list.some((m) => !m))
      return reply.status(400).send({ error: "room and a list of non-empty messages are required" });
    if (list.length > MAX_BOT_POST_BATCH)
      return reply.status(400).send({ error: `At most ${MAX_BOT_POST_BATCH} messages per call` });
    if (list.some((m) => m.length > MAX_MESSAGE_LENGTH))
      return reply.status(400).send({ error: "Message too long" });
    const [channel] = await db
      .select({ name: channels.name })
      .from(channels)
      .where(eq(channels.name, room))
      .limit(1);
    if (!channel) return reply.status(404).send({ error: "Channel not found" });
    const ids: number[] = [];
    for (const content of list) {
      const inserted = await postAsCherribot(channel.name, content);
      ids.push(inserted.id);
      void notifyMentions({
        content,
        room: channel.name,
        senderId: CHERRIBOT_ID,
        senderName: CHERRIBOT_USERNAME,
        canMentionEveryone: false,
      }).catch(() => {});
    }
    queueChannelActivity(channel.name);
    await audit(me, {
      type: "chat.bot_posted",
      target: { label: `#${channel.name}` },
      count: ids.length,
    });
    return reply.send({ ids });
  });

  fastify.get("/api/mod/view-as/log", async (req, reply) => {
    const me = await requireActor(req, reply, { owner: true });
    if (!me) return;
    const query = req.query as { user?: string; before?: string };
    const before = Number(query.before);
    const entries = await listViewAs({
      userId: String(query.user ?? "").trim() || undefined,
      before: Number.isSafeInteger(before) && before > 0 ? before : undefined,
    });
    return reply.send({ entries });
  });

  // The activity console (cherri://activity). No hierarchy check on purpose:
  // managers asked to see everyone's, whatever their sharing scope.
  const activityLimit = { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } };
  // Opening someone's trace is audited once per half hour, not on every poll.
  const ACTIVITY_VIEW_AUDIT_MS = 30 * 60_000;
  // ponytail: grows by one key per staff/user pair traced; trivial at this size
  const activityViews = new Map<string, number>();

  const cursorParam = (raw: string | undefined) => (raw ? Number(raw) : undefined);
  const validCursor = (n: number | undefined) => n === undefined || (Number.isSafeInteger(n) && n > 0);

  // Reads the query every console route shares. Sends the 400 or 404 itself
  // and returns null when the request should stop. Any read of one account's
  // activity is audited, whichever view it came from.
  async function activityQuery(req: FastifyRequest, reply: FastifyReply, me: Actor, needUser: boolean) {
    const query = req.query as {
      user?: string;
      before?: string;
      after?: string;
      until?: string;
      cat?: string;
      q?: string;
    };
    const before = cursorParam(query.before);
    const after = cursorParam(query.after);
    if (!validCursor(before) || !validCursor(after)) {
      reply.status(400).send({ error: "Invalid cursor" });
      return null;
    }
    const cat = query.cat ? (query.cat as ActivityCat) : undefined;
    if (cat && !FILTER_CATS.includes(cat)) {
      reply.status(400).send({ error: "Unknown category" });
      return null;
    }
    const q = String(query.q ?? "").trim();
    if (q.length > ACTIVITY_QUERY_MAX) {
      reply.status(400).send({ error: "Search is too long" });
      return null;
    }
    let until: number | undefined;
    if (query.until) {
      const t = Date.parse(query.until);
      if (!Number.isFinite(t)) {
        reply.status(400).send({ error: "Invalid date" });
        return null;
      }
      until = await activityIdBound(new Date(t).toISOString());
    }
    const handle = String(query.user ?? "").trim().replace(/^@/, "");
    let user: { id: string; username: string; display: string; pfp: string; createdAt: string } | null =
      null;
    if (handle) {
      [user = null] = await db
        .select({
          id: users.id,
          username: users.username,
          display: users.display,
          pfp: users.pfp,
          createdAt: users.createdAt,
        })
        .from(users)
        .where(or(eq(users.id, handle), eq(users.username, handle)))
        .limit(1);
      if (!user) {
        reply.status(404).send({ error: "User not found" });
        return null;
      }
      const key = `${me.id}:${user.id}`;
      if (Date.now() - (activityViews.get(key) ?? 0) > ACTIVITY_VIEW_AUDIT_MS) {
        activityViews.set(key, Date.now());
        await audit(me, {
          type: "account.activity_viewed",
          target: { id: user.id, username: user.username },
        });
      }
    } else if (needUser) {
      reply.status(400).send({ error: "Pick a user" });
      return null;
    }
    return {
      user,
      filter: { cat, q: q || undefined },
      before: until === undefined ? before : Math.min(before ?? until, until),
      after,
    };
  }

  fastify.get("/api/mod/activity", activityLimit, async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.VIEW_ACTIVITY });
    if (!me) return;
    const query = await activityQuery(req, reply, me, false);
    if (!query) return;
    const result = await queryActivity({
      ...query.filter,
      userId: query.user?.id,
      before: query.before,
      after: query.after,
    });
    const ids = [...new Set(result.entries.map((e) => e.userId))];
    const people = ids.length
      ? await db
          .select({ id: users.id, username: users.username, display: users.display, pfp: users.pfp })
          .from(users)
          .where(inArray(users.id, ids))
      : [];
    return reply.send({
      ...result,
      users: Object.fromEntries(people.map(({ id, ...person }) => [id, person])),
    });
  });

  fastify.get("/api/mod/activity/visits", activityLimit, async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.VIEW_ACTIVITY });
    if (!me) return;
    const query = await activityQuery(req, reply, me, true);
    if (!query) return;
    return reply.send(await listVisits(query.user!.id, { ...query.filter, before: query.before }));
  });

  fastify.get("/api/mod/activity/summary", activityLimit, async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.VIEW_ACTIVITY });
    if (!me) return;
    const query = await activityQuery(req, reply, me, true);
    if (!query) return;
    const user = query.user!;
    const [summary, seen] = await Promise.all([summarizeUser(user.id), getSeen(user.id)]);
    return reply.send({ user, seen, ...summary });
  });

  // One string per 5 s for every open console, like /api/presence: building
  // it reads every online account.
  const ONLINE_TTL_MS = 5_000;
  let onlineSnapshot: { at: number; json: string } | null = null;
  fastify.get("/api/mod/online", activityLimit, async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.VIEW_ACTIVITY });
    if (!me) return;
    if (onlineSnapshot && Date.now() - onlineSnapshot.at < ONLINE_TTL_MS) {
      return reply.type("application/json").send(onlineSnapshot.json);
    }
    const statuses = onlineStatuses();
    const people = new Map<string, { id: string; username: string; display: string; pfp: string }>();
    for (let i = 0; i < statuses.length; i += 500) {
      const chunk = statuses.slice(i, i + 500).map((s) => s.id);
      for (const person of await db
        .select({ id: users.id, username: users.username, display: users.display, pfp: users.pfp })
        .from(users)
        .where(inArray(users.id, chunk))) {
        people.set(person.id, person);
      }
    }
    const list = statuses.flatMap((s) => {
      const person = people.get(s.id);
      return person ? [{ ...person, idle: s.idle, status: s.status }] : [];
    });
    // Whoever just changed what they are doing first.
    list.sort((a, b) => (b.status?.at ?? "").localeCompare(a.status?.at ?? ""));
    onlineSnapshot = { at: Date.now(), json: JSON.stringify({ count: list.length, users: list }) };
    return reply.type("application/json").send(onlineSnapshot.json);
  });


  fastify.post("/api/mod/kick", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.KICK_MEMBERS });
    if (!me) return;
    const { userId, reason: rawReason, room } =
      (req.body as { userId?: string; reason?: string; room?: string }) ?? {};
    if (!userId) return reply.status(400).send({ error: "Missing userId" });
    if (!(await requireModeratableTarget(me, userId, reply))) return;
    const reason = modReason(rawReason);
    if (!reason) return reply.status(400).send({ error: REASON_REQUIRED });
    // A kick just revokes the session and force-disconnects — unlike a ban,
    // the user can immediately log back in.
    await revokeAllSessions(userId);
    void removeFromVoice(userId);
    notifyUser(userId, { type: "kicked", reason });
    const target = await auditTarget(userId);
    const show = await disclosure(me, req.body);
    if (show.audit)
      await audit(me, {
        type: "member.kicked",
        target,
        reason,
      });
    if (target.username && show.announce)
      await postModNotice("kicked", target.username, { reason, room });
    return reply.send({ success: true });
  });



  fastify.post("/api/mod/warn", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.WARN_MEMBERS });
    if (!me) return;
    const { userId, reason, room } =
      (req.body as { userId?: string; reason?: string; room?: string }) ?? {};
    if (!userId || !reason?.trim())
      return reply.status(400).send({ error: "Missing userId or reason" });
    if (!(await requireModeratableTarget(me, userId, reply))) return;
    const warning = await recordInfraction({
      userId,
      kind: "warn",
      reason: String(reason).slice(0, MAX_MOD_REASON_LENGTH),
      issuedBy: me.username,
    });
    const warnedUser = await auditTarget(userId);
    const show = await disclosure(me, req.body);
    const via = viaOf(req);
    if (show.audit)
      await audit(me, {
        type: "member.warned",
        target: warnedUser,
        reason: warning.reason,
        via,
      });
    if (warnedUser.username && show.announce)
      await postModNotice("warned", warnedUser.username, { reason: warning.reason, room });
    const barrier = await applyInfractionBarrier(me, userId, show.audit, via);
    notifyUser(userId, {
      type: "warned",
      reason: warning.reason,
      count: barrier.count,
      slowmodeSeconds: barrierFor(barrier.count).slowmodeSeconds,
    });
    if (barrier.autoMuted) {
      void removeFromVoice(userId);
      notifyUser(userId, {
        type: "muted",
        until: barrier.until,
        reason: barrier.reason,
      });
    }
    return reply.send({
      success: true,
      warning,
      count: barrier.count,
      autoMutedUntil: barrier.autoMuted ? barrier.until : null,
    });
  });

  fastify.get("/api/mod/warnings/:userId", async (req, reply) => {
    const me = await requireActor(req, reply);
    if (!me) return;
    const { userId } = req.params as { userId: string };
    const staff = can(await getEffectivePermissions(me), PERMISSIONS.WARN_MEMBERS);
    if (userId !== me.id && !staff) return reply.status(403).send({ error: "Missing permission" });
    const rows = await db
      .select()
      .from(warnings)
      .where(eq(warnings.userId, userId))
      .orderBy(desc(warnings.createdAt));
    // `active` is the server's call: the window is policy the client has no
    // business re-deriving. A member reading their own record gets no staff
    // names, as on /api/me/standing: only CherriBot is named.
    return reply.send(
      rows.map((r) => ({
        ...r,
        ...(staff
          ? {}
          : { issuedBy: r.issuedBy === AUTOMOD_ISSUER ? AUTOMOD_ISSUER : "Staff", excusedBy: null }),
        active: infractionActive(r),
        excused: !!r.excusedAt,
      })),
    );
  });

  // Excuses by default: the row stays on their record, marked. `hide=1`
  // deletes it as if it never happened, which only an owner may do.
  fastify.delete("/api/mod/warnings/:id", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.WARN_MEMBERS });
    if (!me) return;
    const { id } = req.params as { id: string };
    const query = req.query as { room?: string; hide?: string } | undefined;
    const hide = query?.hide === "1";
    if (hide && !(await isOwner(me))) return reply.status(403).send({ error: "Owner only" });
    const [warning] = await db
      .select({
        userId: warnings.userId,
        kind: warnings.kind,
        issuedBy: warnings.issuedBy,
        excusedAt: warnings.excusedAt,
      })
      .from(warnings)
      .where(eq(warnings.id, id))
      .limit(1);
    if (warning && !(await requireModeratableTarget(me, warning.userId, reply)))
      return;
    // Already excused: its timeouts were lifted and the notice sent then, so
    // there is nothing left to do but hide it.
    if (warning?.excusedAt) {
      if (hide) await db.delete(warnings).where(eq(warnings.id, id));
    } else if (warning)
      // The channel the moderator was in, so the notice lands where they are
      // and not only in the default channel; unusable ones fall back there.
      await excuseInfraction(me, id, warning, await disclosure(me, req.query), query?.room, hide);
    return reply.send({ success: true });
  });



  fastify.post("/api/mod/report", {
    config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
  }, async (req, reply) => {
    const me = await requireActor(req, reply);
    if (!me) return;
    const blocked = await checkChatAccess(me.id, req);
    if (blocked)
      return reply.status(403).send({ error: "You are banned from chat", reason: blocked.reason });
    // No timeout check: a timed-out member still has to be able to report
    // whoever is harassing them.
    if (await isReportingBlocked(me.id))
      return reply.status(403).send({
        error: "You can't send more reports: too many of yours were dismissed.",
      });
    const { messageId, reason, category } =
      (req.body as { messageId?: number; reason?: string; category?: string }) ?? {};
    if (!messageId || !reason?.trim())
      return reply.status(400).send({ error: "Missing messageId or reason" });

    const id = Number(messageId);
    const [target] = await db
      .select({
        id: messages.id,
        room: messages.room,
        fromUserId: messages.fromUserId,
      })
      .from(messages)
      .where(eq(messages.id, id))
      .limit(1);

    // Evidence is copied now, not looked up later. Anyone can delete their own
    // messages, and declining a DM deletes the whole room — either way the
    // report would otherwise point at nothing by the time a mod opens it.
    const snapshot = target?.room ? await snapshotAround(target.room, id) : [];

    const report = {
      id: randomUUID(),
      messageId: id,
      reporterId: me.id,
      reason: String(reason).slice(0, 300),
      category: REPORT_CATEGORIES.includes(String(category) as ReportCategory)
        ? String(category)
        : "other",
      reportedUserId: target?.fromUserId ?? null,
      conversationId: target?.room ?? null,
      snapshot: JSON.stringify(snapshot),
      status: "pending" as const,
      createdAt: new Date().toISOString(),
    };
    await db.insert(messageReports).values(report);
    prefillSuggestion(report.id);
    return reply.send({ success: true, report });
  });

  fastify.get("/api/mod/access", async (req, reply) => {
    const me = await requireActor(req, reply);
    if (!me) return;
    const perms = await getEffectivePermissions(me);
    const [audit, chat] = await Promise.all([
      canReadLog(me, perms, "audit"),
      canReadLog(me, perms, "chat"),
    ]);
    const tier = riskTier({ ...me, permissions: perms });
    return {
      panel: audit || chat || can(perms, MODERATOR_PERMISSIONS),
      audit,
      chat,
      activity: can(perms, PERMISSIONS.VIEW_ACTIVITY),
      risk: tier !== "none",
      riskTier: tier,
      labels: ACTION_LABELS,
    };
  });

  fastify.get("/api/mod/logs", async (req, reply) => {
    const me = await requireActor(req, reply);
    if (!me) return;
    const query = req.query as Record<string, string | undefined>;
    const kind = query.kind === "chat" ? "chat" : query.kind === "audit" ? "audit" : null;
    if (!kind) return reply.status(400).send({ error: "kind must be audit or chat" });
    if (!(await canReadLog(me, await getEffectivePermissions(me), kind))) {
      return reply.status(403).send({ error: "Missing permission" });
    }
    const text = (value: string | undefined) =>
      String(value ?? "").trim().slice(0, STAFF_LOG_QUERY_MAX) || undefined;
    const before = Number(query.before);
    return listStaffLog({
      kind,
      type: text(query.type),
      actor: text(query.actor)?.replace(/^@/, ""),
      target: text(query.target)?.replace(/^@/, ""),
      q: text(query.q),
      before: Number.isInteger(before) && before > 0 ? before : undefined,
      limit: Number(query.limit) || undefined,
    });
  });

  fastify.get("/api/mod/reports", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_REPORTS });
    if (!me) return;
    const { status, userId } = (req.query as { status?: string; userId?: string }) ?? {};
    // "past" is everything already handled, newest decision first. Ordering
    // it by filing date buried a report resolved today under a day of newer
    // ones, so it looked like it took a day to show up.
    const past = status === "past";
    const rows = await db
      .select()
      .from(messageReports)
      .where(and(
        past
          ? inArray(messageReports.status, ["resolved", "dismissed"])
          : status
            ? eq(messageReports.status, status)
            : undefined,
        userId ? eq(messageReports.reportedUserId, String(userId)) : undefined,
      ))
      .orderBy(past ? desc(messageReports.resolvedAt) : desc(messageReports.createdAt))
      .limit(200);
    const personIds = Array.from(
      new Set(rows.flatMap((r) => [r.reporterId, r.reportedUserId ?? ""]).filter(Boolean)),
    );
    const people = personIds.length
      ? await db
          .select({ id: users.id, username: users.username, display: users.display })
          .from(users)
          .where(inArray(users.id, personIds))
      : [];
    const messageIds = Array.from(new Set(rows.map((r) => r.messageId)));
    const msgs = messageIds.length
      ? await db
          .select({
            id: messages.id,
            content: messages.content,
            username: messages.username,
            fromUserId: messages.fromUserId,
            room: messages.room,
          })
          .from(messages)
          .where(inArray(messages.id, messageIds))
      : [];
    const byPerson = new Map(people.map((u) => [u.id, u]));
    const byMessage = new Map(msgs.map((m) => [m.id, m]));
    const dismissed = await dismissedCounts([...new Set(rows.map((r) => r.reporterId))]);

    const out = rows.map((r) => {
      let snapshot: unknown[] = [];
      try {
        const parsed = JSON.parse(r.snapshot ?? "[]");
        if (Array.isArray(parsed)) snapshot = parsed;
      } catch {
        // A malformed snapshot costs the context, not the report.
      }
      const live = byMessage.get(r.messageId) ?? null;
      return {
        ...r,
        reporter: byPerson.get(r.reporterId) ?? null,
        reporterDismissed: dismissed.get(r.reporterId) ?? 0,
        reporterBlocked: reportingBlocked(dismissed.get(r.reporterId) ?? 0),
        reported: r.reportedUserId ? (byPerson.get(r.reportedUserId) ?? null) : null,
        message: live,
        // Tells the mod UI the message is gone and the snapshot is all there
        // is — which is itself worth knowing, since deletion after a report is
        // a signal of its own.
        messageDeleted: !live,
        snapshot,
        assistant: parseAssistant(r.assistant),
      };
    });

    // Child-safety first, then newest. Ordering only — nothing here acts on an
    // account by itself. Past reports keep the decision order from the query.
    const priority = (c: string) => (c === "child_safety" ? 0 : 1);
    if (!past)
      out.sort(
        (a, b) =>
          priority(a.category) - priority(b.category) ||
          (a.createdAt < b.createdAt ? 1 : -1),
      );
    return reply.send(out);
  });

  // Gives someone filing reports back their chance after the dismissed-report
  // limit locked them out. Their dismissed reports stay on record; only ones
  // dismissed from now on count.
  fastify.post("/api/mod/reporters/:userId/reset", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_REPORTS });
    if (!me) return;
    const { userId } = req.params as { userId: string };
    const target = await auditTarget(userId);
    if (!target.username) return reply.status(404).send({ error: "User not found" });
    await db
      .update(users)
      .set({ reportsResetAt: new Date().toISOString() })
      .where(eq(users.id, userId));
    await audit(me, { type: "report.reporter_reset", target });
    return reply.send({ success: true });
  });

  // Waits for the suggestion, but answers 202 before Cloudflare's 100 s origin
  // timeout would turn a slow model into a 524; the client asks again.
  const ASSIST_WAIT_MS = 80_000;
  const isFresh = (req: FastifyRequest) => (req.query as { fresh?: string } | undefined)?.fresh === "1";
  fastify.post("/api/mod/reports/:id/assist", {
    // Only "ask again" spends money on purpose; the client re-polling a
    // pending card must not run into the limit.
    config: { rateLimit: { max: 20, timeWindow: "10 minutes", allowList: (req) => !isFresh(req) } },
  }, async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_REPORTS });
    if (!me) return;
    const { id } = req.params as { id: string };
    const [report] = await db
      .select({ status: messageReports.status })
      .from(messageReports)
      .where(eq(messageReports.id, id))
      .limit(1);
    if (!report) return reply.status(404).send({ error: "Report not found" });
    if (report.status !== "pending")
      return reply.status(409).send({ error: "This report was already handled" });
    let result: Awaited<ReturnType<typeof assist>> | "pending";
    try {
      result = await Promise.race([
        assist(id, { fresh: isFresh(req) }),
        Bun.sleep(ASSIST_WAIT_MS).then(() => "pending" as const),
      ]);
    } catch (error) {
      if (error instanceof GateBusyError)
        return reply.status(503).send({ error: "The report assistant is busy. Try again in a minute." });
      throw error;
    }
    if (result === "pending") return reply.status(202).send({ status: "pending" });
    if (!result) return reply.status(409).send({ error: "This report was already handled" });
    return reply.send({ assistant: result });
  });

  // One audit entry per Apply, after its steps ran (each of which logged
  // itself). No pending check: Apply usually just resolved the report.
  fastify.post("/api/mod/reports/:id/assist/applied", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_REPORTS });
    if (!me) return;
    const { id } = req.params as { id: string };
    const [report] = await db
      .select({ assistant: messageReports.assistant, reportedUserId: messageReports.reportedUserId })
      .from(messageReports)
      .where(eq(messageReports.id, id))
      .limit(1);
    const stored = parseAssistant(report?.assistant ?? null);
    if (!report || stored?.status !== "ready")
      return reply.status(404).send({ error: "No suggestion for this report" });
    const body = (req.body as { offered?: unknown; picked?: unknown; ran?: unknown } | undefined) ?? {};
    await audit(me, {
      type: "report.assistant_applied",
      target: report.reportedUserId ? await auditTarget(report.reportedUserId) : { label: id },
      changes: describeApply(stored, {
        offered: applySteps(body.offered),
        picked: applySteps(body.picked),
        ran: applySteps(body.ran),
      }),
      note: `Report ${id}, model ${stored.model}`,
    });
    return reply.send({ success: true });
  });

  for (const action of ["resolve", "dismiss"] as const) {
    fastify.post(`/api/mod/reports/:id/${action}`, async (req, reply) => {
      const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_REPORTS });
      if (!me) return;
      const { id } = req.params as { id: string };
      const resolvedAt = new Date().toISOString();
      // Only a pending report moves. Two mods clicking at once, or the report
      // assistant sweeping a user's other reports, must not rewrite who
      // handled it or log it twice.
      const [report] = await db
        .update(messageReports)
        .set({
          status: action === "resolve" ? "resolved" : "dismissed",
          resolvedBy: me.username,
          resolvedAt,
        })
        .where(and(eq(messageReports.id, id), eq(messageReports.status, "pending")))
        .returning({ category: messageReports.category });
      if (!report) return reply.send({ success: true, alreadyHandled: true });
      await audit(me, {
        type: action === "resolve" ? "report.resolved" : "report.dismissed",
        target: { label: id },
        category: report.category,
        via: viaOf(req),
      });
      return reply.send({ success: true, resolvedBy: me.username, resolvedAt });
    });
  }

  // Clears the whole pending queue in one go. Resolve only, never dismiss:
  // dismissals count against the reporter's filing limit, and a bulk click
  // must not lock people out. Child-safety reports stay for a human.
  fastify.post("/api/mod/reports/resolve-all", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_REPORTS });
    if (!me) return;
    const closed = await db
      .update(messageReports)
      .set({ status: "resolved", resolvedBy: me.username, resolvedAt: new Date().toISOString() })
      .where(and(eq(messageReports.status, "pending"), ne(messageReports.category, "child_safety")))
      .returning({ id: messageReports.id });
    const [{ n: skipped }] = await db
      .select({ n: count() })
      .from(messageReports)
      .where(and(eq(messageReports.status, "pending"), eq(messageReports.category, "child_safety")));
    if (closed.length) await audit(me, { type: "report.bulk_resolved", count: closed.length });
    return reply.send({ success: true, resolved: closed.length, skipped: Number(skipped) });
  });

  // Word filter attempts, reviewed like reports: pending until someone
  // resolves (acted on it) or dismisses (a false positive) each one.
  fastify.get("/api/mod/filter-hits", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_REPORTS });
    if (!me) return;
    const { status } = (req.query as { status?: string }) ?? {};
    const past = status === "past";
    const rows = await db
      .select()
      .from(filterHits)
      .where(
        past
          ? inArray(filterHits.status, ["resolved", "dismissed"])
          : eq(filterHits.status, "pending"),
      )
      .orderBy(past ? desc(filterHits.resolvedAt) : desc(filterHits.createdAt))
      .limit(200);
    const userIds = Array.from(new Set(rows.map((r) => r.userId)));
    const people = userIds.length
      ? await db
          .select({ id: users.id, username: users.username, display: users.display })
          .from(users)
          .where(inArray(users.id, userIds))
      : [];
    const byId = new Map(people.map((u) => [u.id, u]));
    return reply.send(
      rows.map((r) => {
        let words: string[] = [];
        try {
          const parsed = JSON.parse(r.words);
          if (Array.isArray(parsed)) words = parsed.map(String);
        } catch {
          // A malformed row still shows the message.
        }
        return { ...r, words, user: byId.get(r.userId) ?? null };
      }),
    );
  });

  for (const action of ["resolve", "dismiss"] as const) {
    fastify.post(`/api/mod/filter-hits/:id/${action}`, async (req, reply) => {
      const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_REPORTS });
      if (!me) return;
      const { id } = req.params as { id: string };
      const [hit] = await db
        .select({ userId: filterHits.userId })
        .from(filterHits)
        .where(eq(filterHits.id, id))
        .limit(1);
      if (!hit) return reply.status(404).send({ error: "Attempt not found" });
      const resolvedAt = new Date().toISOString();
      await db
        .update(filterHits)
        .set({
          status: action === "resolve" ? "resolved" : "dismissed",
          resolvedBy: me.username,
          resolvedAt,
        })
        .where(eq(filterHits.id, id));
      await audit(me, {
        type: action === "resolve" ? "filter.hit_resolved" : "filter.hit_dismissed",
        target: await auditTarget(hit.userId),
      });
      return reply.send({ success: true, resolvedBy: me.username, resolvedAt });
    });
  }

  fastify.post("/api/mod/filter-hits/resolve-all", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_REPORTS });
    if (!me) return;
    const closed = await db
      .update(filterHits)
      .set({ status: "resolved", resolvedBy: me.username, resolvedAt: new Date().toISOString() })
      .where(eq(filterHits.status, "pending"))
      .returning({ id: filterHits.id });
    if (closed.length) await audit(me, { type: "filter.hits_bulk_resolved", count: closed.length });
    return reply.send({ success: true, resolved: closed.length });
  });

  // --- Paginated member list for the all-members mod tab ------------------
  // The public /api/members returns up to 1000 rows in a single shot for the
  // Members page. That's fine for a small server, but the mod tab needs
  // server-side search + real paging so it doesn't stall on a big instance.
  // Badge strings that mean "this account has Plus", as stored in the JSON
  // badges column on either a user or a role. Mirrors PLUS_BADGES.
  const PLUS_BADGE_STRINGS = ["PLUS", "PREMIUM", "CHERRI+", "OWNER"];

  /** Role ids whose name matches any of `names` (substring, case-insensitive). */
  async function roleIdsMatching(names: string[]): Promise<number[]> {
    if (!names.length) return [];
    const rows = await db
      .select({ id: roles.id })
      .from(roles)
      .where(or(...names.map((n) => likeContains(roles.name, n))));
    return rows.map((r) => r.id);
  }

  async function userIdsWithRoles(roleIds: number[]): Promise<string[]> {
    if (!roleIds.length) return [];
    const rows = await db
      .selectDistinct({ userId: userRoles.userId })
      .from(userRoles)
      .where(inArray(userRoles.roleId, roleIds));
    return rows.map((r) => r.userId);
  }

  // The members tab searches the whole user table server-side (it is paginated
  // — the client only ever holds one page), so the structured filters the UI
  // parses out of the search box have to be expressible in SQL here. Each
  // param is independent and ANDed; absent params don't constrain anything.
  fastify.get("/api/mod/members", async (req, reply) => {
    // Any bit that acts on a member can look members up: trial mods warn and
    // time out but don't kick, and were shown this list only to get a 403.
    const me = await requireActor(req, reply, {
      perm:
        PERMISSIONS.KICK_MEMBERS |
        PERMISSIONS.WARN_MEMBERS |
        PERMISSIONS.MUTE_MEMBERS |
        PERMISSIONS.BAN_MEMBERS,
    });
    if (!me) return;
    const query = req.query as Record<string, string | undefined>;
    const rawPage = Number(query.page ?? "1");
    const rawLimit = Number(query.limit ?? "50");
    const page = Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 1;
    const limit = Math.min(
      100,
      Math.max(10, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 50),
    );
    const offset = (page - 1) * limit;

    const list = (raw?: string) =>
      (raw ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    const flag = (raw?: string) => (raw === "1" ? true : raw === "0" ? false : undefined);
    /** A query param that may be repeated, e.g. ?q=new&q=name. */
    const repeated = (raw: string | string[] | undefined) =>
      (Array.isArray(raw) ? raw : raw === undefined ? [] : [raw])
        .map((s) => s.trim())
        .filter(Boolean);

    const conditions: SQL[] = [];

    const multi = req.query as Record<string, string | string[] | undefined>;

    // One term per bare word, each ANDed, as the member directory's search
    // does (server/lib/memberQuery.ts). A single joined string would demand a contiguous match and miss
    // people whose words are in a different order or spread across fields.
    for (const word of repeated(multi.q)) {
      const text = or(
        likeContains(users.username, word),
        likeContains(users.display, word),
        likeContains(users.id, word),
        likeContains(sql`coalesce(${users.bio}, '')`, word),
      );
      if (text) conditions.push(text);
    }

    // `@handle` terms: whole-username matches, ORed with each other. Once the
    // username column collates NOCASE this is case-insensitive for free.
    const handles = repeated(multi.handle);
    if (handles.length) conditions.push(inArray(users.username, handles));

    const roleNames = list(query.role);
    if (roleNames.length) {
      const ids = await userIdsWithRoles(await roleIdsMatching(roleNames));
      // No role matched the name, so nothing can match the filter.
      if (!ids.length) return reply.send({ items: [], total: 0, page, limit });
      conditions.push(inArray(users.id, ids));
    }

    const hasRole = flag(query.hasRole);
    if (hasRole !== undefined) {
      const anyRole = sql`exists (select 1 from ${userRoles} where ${userRoles.userId} = ${users.id})`;
      conditions.push(hasRole ? anyRole : sql`not ${anyRole}`);
    }

    const wantsOnline = flag(query.online);
    if (wantsOnline !== undefined) {
      const ids = onlineUserIds();
      if (wantsOnline) {
        if (!ids.length) return reply.send({ items: [], total: 0, page, limit });
        conditions.push(inArray(users.id, ids));
      } else if (ids.length) {
        conditions.push(notInArray(users.id, ids));
      }
    }

    const badgeNames = list(query.badge);
    if (badgeNames.length) {
      // Badges live on the user row and on their roles; either counts, same as
      // the client-side badge display.
      const roleIds = await db
        .select({ id: roles.id, badges: roles.badges })
        .from(roles);
      const matchingRoleIds = roleIds
        .filter((r) =>
          badgeNames.some((b) => (r.badges ?? "").toLowerCase().includes(b.toLowerCase())),
        )
        .map((r) => r.id);
      const viaRole = await userIdsWithRoles(matchingRoleIds);
      const byUserBadge = or(
        ...badgeNames.map((b) => likeContains(sql`coalesce(${users.badges}, '')`, b)),
      );
      const combined = viaRole.length
        ? or(byUserBadge, inArray(users.id, viaRole))
        : byUserBadge;
      if (combined) conditions.push(combined);
    }

    const wantsPlus = flag(query.plus);
    if (wantsPlus !== undefined) {
      const now = new Date().toISOString();
      const plusRoles = await db
        .select({ id: roles.id, badges: roles.badges })
        .from(roles);
      const plusRoleIds = plusRoles
        .filter((r) => {
          const b = (r.badges ?? "").toUpperCase();
          return PLUS_BADGE_STRINGS.some((p) => b.includes(p));
        })
        .map((r) => r.id);
      const viaRole = await userIdsWithRoles(plusRoleIds);
      // Same three sources as hasPlusEntitlement: a badge, a day-pass, or a
      // live Stripe subscription.
      const parts = [
        ...PLUS_BADGE_STRINGS.map((p) =>
          like(sql`upper(coalesce(${users.badges}, ''))`, `%${p}%`),
        ),
        sql`coalesce(${users.plusUntil}, '') > ${now}`,
        // Mirrors stripeGrantIsLive: a missing period end does not disqualify
        // an otherwise-active subscription.
        sql`${users.stripeStatus} in ('active','trialing') and (${users.stripePeriodEnd} is null or ${users.stripePeriodEnd} = '' or ${users.stripePeriodEnd} > ${now})`,
      ];
      if (viaRole.length) parts.push(inArray(users.id, viaRole));
      const isPlus = or(...parts);
      if (isPlus) conditions.push(wantsPlus ? isPlus : sql`not (${isPlus})`);
    }

    const hasBio = flag(query.hasBio);
    if (hasBio !== undefined) {
      const wrote = sql`trim(coalesce(${users.bio}, '')) <> ''`;
      conditions.push(hasBio ? wrote : sql`not (${wrote})`);
    }

    // createdAt is stored as an ISO string, which sorts lexicographically.
    if (query.after) conditions.push(sql`${users.createdAt} > ${query.after}`);
    if (query.before) conditions.push(sql`${users.createdAt} < ${query.before}`);

    const where = conditions.length ? and(...conditions) : undefined;

    const [countRow] = await db
      .select({ n: sql<number>`count(*)` })
      .from(users)
      .where(where ?? sql`1=1`);
    // Count first, page second (the reverse of /api/mod/coins below). The page
    // walks the username index and stops once it is full, so it is cheap
    // while there are rows to return; with none at or past the offset it
    // reads every user and returns nothing. The count says which.
    const total = Number(countRow?.n ?? 0);
    if (total <= offset) return reply.send({ items: [], total, page, limit });
    const rows = await db
      .select({
        id: users.id,
        username: users.username,
        display: users.display,
        pfp: users.pfp,
        badges: users.badges,
        bio: users.bio,
        bannedUntil: users.chatBannedUntil,
        banReason: users.banReason,
      })
      .from(users)
      .where(where ?? sql`1=1`)
      .orderBy(users.username)
      .limit(limit)
      .offset(offset);
    // The panel draws a presence dot per row and had nothing to draw it from,
    // so everyone rendered as offline. Ban state rides along for the same
    // reason: without it the row offered "Ban" on people already banned.
    const online = new Set(onlineUserIds());
    const nowMs = Date.now();
    return reply.send({
      items: rows.map((u) => ({
        ...u,
        online: online.has(u.id),
        bannedUntil:
          u.bannedUntil && new Date(u.bannedUntil).getTime() > nowMs ? u.bannedUntil : null,
        banReason:
          u.bannedUntil && new Date(u.bannedUntil).getTime() > nowMs ? u.banReason : null,
      })),
      total,
      page,
      limit,
    });
  });

  // --- AI usage -----------------------------------------------------------
  // Staff have no daily limit on the assistant (routes/ai.ts), so this is how
  // their use stays visible. Counts only: ai_usage_daily never holds what was
  // asked or answered.
  fastify.get("/api/mod/ai-usage", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_PROFILES });
    if (!me) return;
    // UTC days, the same key routes/ai.ts writes.
    const daysAgo = (n: number) =>
      new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
    const requestsSince = (day: string) =>
      sql<number>`sum(case when ${aiUsageDaily.day} >= ${day} then ${aiUsageDaily.requests} else 0 end)`;
    const month = sql<number>`sum(${aiUsageDaily.requests})`;
    const items = await db
      .select({
        id: users.id,
        username: users.username,
        display: users.display,
        pfp: users.pfp,
        today: requestsSince(daysAgo(0)),
        week: requestsSince(daysAgo(6)),
        month,
        inputChars: sql<number>`sum(${aiUsageDaily.inputChars})`,
        images: sql<number>`sum(${aiUsageDaily.images})`,
        lastAt: sql<string>`max(${aiUsageDaily.updatedAt})`,
      })
      .from(aiUsageDaily)
      .innerJoin(users, eq(users.id, aiUsageDaily.userId))
      // The music DJ's lines are counted in the same table (dj:user:<id>), and
      // are not assistant use.
      .where(
        and(
          eq(aiUsageDaily.tier, "staff"),
          gte(aiUsageDaily.day, daysAgo(29)),
          notLike(aiUsageDaily.actorId, "dj:%"),
        ),
      )
      .groupBy(users.id)
      .orderBy(desc(month));
    return reply.send({ items });
  });

  // --- Credits ------------------------------------------------------------
  // Owner-only wallet administration. Grants and deductions both land in the
  // coin ledger through economy.credit(), so the balance stays derivable from
  // the ledger and the user gets the usual live wallet_delta push.

  // Max a single adjustment may move, in either direction. Guards against a
  // fat-fingered extra zero more than against malice — the caller is already
  // an owner and could just do it twice.
  const MAX_ADJUSTMENT = 1_000_000;

  // Balances and the ledger are read-only for Admin+ (MANAGE_PROFILES);
  // changing a balance stays owner-only below.
  fastify.get("/api/mod/coins", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_PROFILES });
    if (!me) return;
    const query = req.query as { q?: string; page?: string; limit?: string };
    const q = query.q?.trim().toLowerCase() ?? "";
    const rawPage = Number(query.page ?? "1");
    const rawLimit = Number(query.limit ?? "50");
    const page = Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 1;
    const limit = Math.min(
      100,
      Math.max(10, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 50),
    );

    const where = q
      ? or(
          likeContains(users.username, q),
          likeContains(users.display, q),
          likeContains(users.id, q),
        )
      : undefined;
    const offset = (page - 1) * limit;

    const rows = await db
      .select({
        id: users.id,
        username: users.username,
        display: users.display,
        pfp: users.pfp,
        coins: users.coins,
      })
      .from(users)
      .where(where ?? sql`1=1`)
      // Richest first: an owner opening this is usually looking for outliers,
      // and alphabetical order buries them.
      .orderBy(desc(users.coins), users.username)
      .limit(limit)
      .offset(offset);
    // Page first, count second (the reverse of /api/mod/members above).
    // Nothing indexes this order, so the page reads every match either way,
    // and one that comes back short has already seen the last of them. Only a
    // full page, or an empty one past the end, leaves the total unknown.
    let total = offset + rows.length;
    if (rows.length === limit || (!rows.length && offset > 0)) {
      const [countRow] = await db
        .select({ n: sql<number>`count(*)` })
        .from(users)
        .where(where ?? sql`1=1`);
      total = Number(countRow?.n ?? 0);
    }
    return reply.send({
      items: rows,
      total,
      page,
      limit,
    });
  });

  fastify.get("/api/mod/coins/:userId", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_PROFILES });
    if (!me) return;
    const { userId } = req.params as { userId: string };
    const [u] = await db
      .select({ id: users.id, username: users.username, coins: users.coins })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!u) return reply.status(404).send({ error: "Not found" });
    const recent = await db
      .select({
        id: coinLedger.id,
        delta: coinLedger.delta,
        reason: coinLedger.reason,
        createdAt: coinLedger.createdAt,
      })
      .from(coinLedger)
      .where(eq(coinLedger.userId, userId))
      .orderBy(desc(coinLedger.createdAt))
      .limit(25);
    return reply.send({ ...u, earnedToday: await earnedToday(userId), recent });
  });

  // Every coin movement, newest first. Pages by rowid, which is insertion
  // order: the id is a UUID and created_at has no index, and walking the
  // table backwards needs neither. `all` leaves out per-message earnings,
  // nine in ten rows, which would bury everything a staff member is after.
  const LEDGER_PAGE = 50;
  const LEDGER_TYPES: Record<string, SQL | undefined> = {
    // Casino rows are left out of `all` for the same reason: a busy #casino writes
    // two per bet.
    all: sql`${coinLedger.reason} != 'message' AND ${coinLedger.reason} NOT LIKE 'casino:%'`,
    purchases: like(coinLedger.reason, "buy:%"),
    gifts: like(coinLedger.reason, "gift%"),
    staff: or(like(coinLedger.reason, "admin%"), like(coinLedger.reason, "refund%")),
    earnings: or(eq(coinLedger.reason, "message"), like(coinLedger.reason, "achievement:%")),
    casino: like(coinLedger.reason, "casino:%"),
    play: like(coinLedger.reason, "play:%"),
  };
  fastify.get("/api/mod/ledger", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_PROFILES });
    if (!me) return;
    const query = req.query as { q?: string; userId?: string; type?: string; before?: string };
    const conds: SQL[] = [LEDGER_TYPES[query.type ?? "all"] ?? LEDGER_TYPES.all!];
    const userId = String(query.userId ?? "").trim();
    const q = String(query.q ?? "").trim().replace(/^@/, "").toLowerCase();
    if (userId) conds.push(eq(coinLedger.userId, userId));
    else if (q) {
      const matches = await db
        .select({ id: users.id })
        .from(users)
        .where(
          or(likeContains(users.username, q), likeContains(users.display, q), eq(users.id, q)),
        )
        .limit(50);
      if (!matches.length) return reply.send({ rows: [], nextCursor: null });
      conds.push(inArray(coinLedger.userId, matches.map((m) => m.id)));
    }
    const before = Number(query.before);
    if (Number.isInteger(before) && before > 0) conds.push(sql`coin_ledger.rowid < ${before}`);
    const rows = await db
      .select({
        cursor: sql<number>`coin_ledger.rowid`,
        userId: coinLedger.userId,
        username: users.username,
        delta: coinLedger.delta,
        reason: coinLedger.reason,
        createdAt: coinLedger.createdAt,
      })
      .from(coinLedger)
      .leftJoin(users, eq(users.id, coinLedger.userId))
      .where(and(...conds))
      .orderBy(sql`coin_ledger.rowid desc`)
      .limit(LEDGER_PAGE + 1);
    const page = rows.slice(0, LEDGER_PAGE);
    const itemIds = [...new Set(page.map((r) => ledgerItemId(r.reason)).filter((id) => id !== null))];
    const items = new Map(
      itemIds.length
        ? (
            await db
              .select({ id: shopItems.id, name: shopItems.name })
              .from(shopItems)
              .where(inArray(shopItems.id, itemIds))
          ).map((i) => [i.id, i.name] as const)
        : [],
    );
    return reply.send({
      rows: page.map((r) => ({ ...r, label: ledgerLabel(r.reason, items) })),
      nextCursor: rows.length > LEDGER_PAGE ? page[page.length - 1].cursor : null,
    });
  });

  fastify.post("/api/mod/coins/adjust", async (req, reply) => {
    const me = await requireActor(req, reply, { owner: true });
    if (!me) return;
    const { userId, amount, note } =
      (req.body as { userId?: string; amount?: number; note?: string }) ?? {};
    if (!userId) return reply.status(400).send({ error: "Missing userId" });
    if (!(await requireModeratableTarget(me, userId, reply))) return;
    const delta = Math.trunc(Number(amount));
    if (!Number.isFinite(delta) || delta === 0)
      return reply.status(400).send({ error: "Amount must be a non-zero number" });
    if (Math.abs(delta) > MAX_ADJUSTMENT)
      return reply
        .status(400)
        .send({ error: `Keep adjustments under ${MAX_ADJUSTMENT.toLocaleString()}` });

    const [target] = await db
      .select({ coins: users.coins, username: users.username })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!target) return reply.status(404).send({ error: "Not found" });

    // Never push a wallet negative — a deduction bigger than the balance takes
    // it to zero instead, and we report back what actually moved so the panel
    // can say so rather than showing the number that was typed.
    const applied = delta < 0 ? -Math.min(target.coins, -delta) : delta;
    if (applied === 0)
      return reply.status(400).send({ error: "Nothing to take — balance is already 0" });

    // `admin_` prefix keeps this exempt from the daily earn cap (see
    // CAP_EXEMPT_REASON) — staff grants aren't earning. The note rides along in
    // the reason so the ledger explains itself; refId records who did it.
    const trimmed = note?.trim().slice(0, 120);
    const reason = `${applied > 0 ? "admin_grant" : "admin_deduct"}${trimmed ? `: ${trimmed}` : ""}`;
    await credit(userId, applied, reason, me.id, { by: me.username });

    await audit(me, {
      type: "account.coins_adjusted",
      target: { id: userId, username: target.username },
      amount: applied,
      note: trimmed,
    });

    return reply.send({
      success: true,
      applied,
      clamped: applied !== delta,
      coins: target.coins + applied,
    });
  });

  // --- Ban appeals --------------------------------------------------------
  // Public POST: banned users can submit even when their IP/HW is blocked,
  // since this route lives outside the register/login access-ban gate. Hard
  // rate-limit per IP so it can't be spammed. Mods review under /api/mod.
  fastify.post(
    "/api/appeals",
    { config: { rateLimit: { max: 2, timeWindow: "1 hour" } } },
    async (req, reply) => {
      const body =
        (req.body as {
          username?: string;
          email?: string;
          message?: string;
          fingerprint?: string;
        }) ?? {};
      const message = String(body.message ?? "").trim();
      if (!message || message.length < MIN_APPEAL_LENGTH)
        return reply
          .status(400)
          .send({ error: `Tell us what happened (at least ${MIN_APPEAL_LENGTH} characters).` });
      if (message.length > MAX_APPEAL_LENGTH)
        return reply
          .status(400)
          .send({ error: `Keep it under ${MAX_APPEAL_LENGTH} characters.` });

      // If the caller is signed in, prefer their real username/email over
      // anything typed into the form — the in-chat ban screen submits with
      // auth, and we want a mod reviewing the appeal to see the actual
      // account, not whatever text was in the field.
      const me = await getUserFromAccessToken(req).catch(() => null);
      const username = me?.username
        ? me.username
        : typeof body.username === "string"
          ? body.username.trim().slice(0, 40) || null
          : null;
      const email = me?.email
        ? me.email
        : typeof body.email === "string"
          ? body.email.trim().toLowerCase().slice(0, 160) || null
          : null;
      const fingerprint =
        typeof body.fingerprint === "string" ? body.fingerprint.slice(0, 200) || null : null;
      if (await appealBlocked(username, fingerprint))
        return reply.status(403).send({ error: "This ban can't be appealed." });
      const ban = await currentBanForAppeal(username, fingerprint);
      // One appeal per ban, whatever staff decided; the unique ban_key settles
      // two submissions racing each other.
      const inserted = await db
        .insert(banAppeals)
        .values({
          id: randomUUID(),
          username,
          email,
          ip: realClientIp(req),
          fingerprint,
          message: message.slice(0, MAX_APPEAL_LENGTH),
          status: "pending",
          createdAt: new Date().toISOString(),
          banReason: ban?.reason ? ban.reason.slice(0, 300) : null,
          banKey: ban?.key ?? null,
        })
        .onConflictDoNothing()
        .returning({ id: banAppeals.id });
      if (!inserted.length)
        return reply.status(409).send({ error: "You've already appealed this ban." });
      return reply.send({ ok: true });
    },
  );

  // A member contesting one of CherriBot's infractions, from their account
  // standing. Signed in, so no per-IP limit (a school is one IP): the unique
  // warning_id already caps it at one appeal per infraction. Staff-issued
  // infractions are a conversation with staff, not a queue.
  fastify.post("/api/me/infractions/:id/appeal", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const { id } = req.params as { id: string };
    const message = String((req.body as { message?: unknown } | null)?.message ?? "").trim();
    if (message.length < MIN_APPEAL_LENGTH)
      return reply
        .status(400)
        .send({ error: `Tell us what happened (at least ${MIN_APPEAL_LENGTH} characters).` });
    if (message.length > MAX_APPEAL_LENGTH)
      return reply.status(400).send({ error: `Keep it under ${MAX_APPEAL_LENGTH} characters.` });
    const [warning] = await db
      .select({
        issuedBy: warnings.issuedBy,
        kind: warnings.kind,
        createdAt: warnings.createdAt,
        excusedAt: warnings.excusedAt,
      })
      .from(warnings)
      .where(and(eq(warnings.id, id), eq(warnings.userId, me.id)))
      .limit(1);
    if (!warning || warning.issuedBy !== AUTOMOD_ISSUER)
      return reply.status(404).send({ error: "Infraction not found" });
    if (warning.excusedAt)
      return reply.status(400).send({ error: "This infraction has already been excused." });
    if (!infractionActive(warning))
      return reply.status(400).send({ error: "This infraction has already expired." });
    const inserted = await db
      .insert(banAppeals)
      .values({
        id: randomUUID(),
        username: me.username,
        email: me.email,
        ip: realClientIp(req),
        message,
        status: "pending",
        warningId: id,
        createdAt: new Date().toISOString(),
      })
      .onConflictDoNothing()
      .returning({ id: banAppeals.id });
    if (!inserted.length)
      return reply.status(409).send({ error: "You've already appealed this." });
    return reply.send({ ok: true });
  });

  fastify.get("/api/mod/appeals", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.VIEW_APPEALS });
    if (!me) return;
    const status = (req.query as { status?: string })?.status;
    const rows = await db
      .select({ ...getTableColumns(banAppeals), infractionReason: warnings.reason })
      .from(banAppeals)
      .leftJoin(warnings, eq(warnings.id, banAppeals.warningId))
      .where(status === "all" ? sql`1=1` : eq(banAppeals.status, status ?? "pending"))
      .orderBy(desc(banAppeals.createdAt))
      .limit(200);
    // Every appeals reader sees these, so below the owner the address and
    // the device go out as refs, as on every other staff list.
    if ((await riskTierOf(me)) === "owner") return reply.send(rows);
    return reply.send(
      rows.map((r) => ({ ...r, ip: maskRef(r.ip, "ip"), fingerprint: r.fingerprint ? maskKey(r.fingerprint) : null })),
    );
  });

  fastify.post("/api/mod/appeals/:id/approve", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.VIEW_APPEALS });
    if (!me) return;
    const { id } = req.params as { id: string };
    const [appeal] = await db
      .select()
      .from(banAppeals)
      .where(eq(banAppeals.id, id))
      .limit(1);
    if (!appeal) return reply.status(404).send({ error: "Appeal not found" });

    // An infraction appeal excuses that infraction and nothing else; the ban
    // branch below would also unban them. Already excused or gone means
    // someone excused it by hand, so there is only the appeal left to close.
    if (appeal.warningId) {
      const [warning] = await db
        .select({ userId: warnings.userId, kind: warnings.kind, issuedBy: warnings.issuedBy })
        .from(warnings)
        .where(and(eq(warnings.id, appeal.warningId), NOT_EXCUSED))
        .limit(1);
      if (warning) {
        if (!(await requireModeratableTarget(me, warning.userId, reply))) return;
        await excuseInfraction(me, appeal.warningId, warning);
      }
    } else {
      // Lift the matching device ban, and clear the user's chat ban if we can
      // locate them by the username they gave. Silent on unknowns — the appeal
      // just gets marked reviewed.
      if (appeal.fingerprint)
        await db
          .delete(hardwareBans)
          .where(eq(hardwareBans.fingerprint, appeal.fingerprint));
      if (appeal.username) {
        const [u] = await db
          .select({ id: users.id, lastFingerprint: users.lastFingerprint })
          .from(users)
          .where(eq(users.username, appeal.username))
          .limit(1);
        if (u) {
          if (!(await requireModeratableTarget(me, u.id, reply))) return;
          await db
            .update(users)
            .set({
              chatBannedUntil: null,
              chatMutedUntil: null,
              banReason: null,
              muteReason: null,
              mutedBy: null,
              banNoAppeal: false,
            })
            .where(eq(users.id, u.id));
          invalidateUser(u.id);
          // The bans other accounts' bans placed on their devices come off
          // too, or the approved account stays locked out by them. One staff
          // placed by hand (no source) stays: that was a decision about the
          // device itself.
          const keys = await userDeviceKeys(u.id, u.lastFingerprint);
          if (keys.length)
            await db
              .delete(hardwareBans)
              .where(and(inArray(hardwareBans.fingerprint, keys), isNotNull(hardwareBans.sourceUserId)));
          await liftDeviceBansFor(u.id);
        }
      }
    }

    await db
      .update(banAppeals)
      .set({
        status: "approved",
        reviewedBy: me.username,
        reviewedAt: new Date().toISOString(),
      })
      .where(eq(banAppeals.id, id));
    await audit(me, {
      type: "appeal.approved",
      target: { label: id },
    });
    return reply.send({ success: true });
  });

  // Reject only: approving an appeal is an unban, which is never a bulk click.
  fastify.post("/api/mod/appeals/reject-all", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.VIEW_APPEALS });
    if (!me) return;
    const closed = await db
      .update(banAppeals)
      .set({ status: "rejected", reviewedBy: me.username, reviewedAt: new Date().toISOString() })
      .where(eq(banAppeals.status, "pending"))
      .returning({ id: banAppeals.id });
    if (closed.length) await audit(me, { type: "appeal.bulk_rejected", count: closed.length });
    return reply.send({ success: true, rejected: closed.length });
  });

  fastify.post("/api/mod/appeals/:id/reject", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.VIEW_APPEALS });
    if (!me) return;
    const { id } = req.params as { id: string };
    const [appeal] = await db
      .select({ id: banAppeals.id })
      .from(banAppeals)
      .where(eq(banAppeals.id, id))
      .limit(1);
    await db
      .update(banAppeals)
      .set({
        status: "rejected",
        reviewedBy: me.username,
        reviewedAt: new Date().toISOString(),
      })
      .where(eq(banAppeals.id, id));
    if (appeal)
      await audit(me, { type: "appeal.rejected", target: { label: id } });
    return reply.send({ success: true });
  });



  // --- Word filter ---------------------------------------------------------
  // Managers curate it; every send checks it (lib/wordFilter.ts). A blocked
  // message is refused and echoed to staff over the notify socket.
  // Report handlers can read the list (not change it): the attempts they
  // review name the word that hit, so the list itself is no secret to them.
  fastify.get("/api/mod/filter", async (req, reply) => {
    const me = await requireActor(req, reply, {
      perm: PERMISSIONS.MANAGE_FILTER | PERMISSIONS.MANAGE_REPORTS,
    });
    if (!me) return;
    return reply.send(await listFilterWords());
  });

  fastify.post("/api/mod/filter", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_FILTER });
    if (!me) return;
    const body = (req.body ?? {}) as { word?: unknown; action?: unknown; match?: unknown };
    const word = normalizeFilterWord(body.word);
    if (typeof word !== "string") return reply.status(400).send({ error: word.error });
    const action = normalizeFilterAction(body.action);
    if (action && typeof action === "object") return reply.status(400).send({ error: action.error });
    const match = normalizeFilterMatch(body.match);
    if (typeof match !== "string") return reply.status(400).send({ error: match.error });
    const existing = await listFilterWords();
    if (existing.some((r) => r.word === word))
      return reply.status(409).send({ error: "That word is already filtered" });
    if (existing.length >= MAX_FILTER_WORDS)
      return reply.status(400).send({ error: `The filter holds at most ${MAX_FILTER_WORDS} words` });
    await db.insert(filterWords).values({
      word,
      action,
      matchMode: match,
      addedBy: me.username,
      createdAt: new Date().toISOString(),
    });
    invalidateWordFilter();
    await audit(me, { type: "filter.word_added", target: { label: word } });
    return reply.send({ ok: true, word, action, match });
  });

  fastify.patch("/api/mod/filter/:word", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_FILTER });
    if (!me) return;
    const word = normalizeFilterWord((req.params as { word: string }).word);
    if (typeof word !== "string") return reply.status(400).send({ error: word.error });
    const body = (req.body ?? {}) as { action?: unknown; match?: unknown };
    const patch: { action?: string | null; matchMode?: string } = {};
    const changes: string[] = [];
    if ("action" in body) {
      const action = normalizeFilterAction(body.action);
      if (action && typeof action === "object") return reply.status(400).send({ error: action.error });
      patch.action = action;
      changes.push(`action: ${action ?? "default"}`);
    }
    if ("match" in body) {
      const match = normalizeFilterMatch(body.match);
      if (typeof match !== "string") return reply.status(400).send({ error: match.error });
      patch.matchMode = match;
      changes.push(`match: ${match}`);
    }
    if (changes.length === 0) return reply.status(400).send({ error: "Nothing to update" });
    const [updated] = await db
      .update(filterWords)
      .set(patch)
      .where(eq(filterWords.word, word))
      .returning();
    if (!updated) return reply.status(404).send({ error: "That word isn't filtered" });
    invalidateWordFilter();
    await audit(me, {
      type: "filter.word_updated",
      target: { label: word },
      changes: changes.join(", "),
    });
    return reply.send({ ok: true, word, action: updated.action, match: updated.matchMode });
  });

  fastify.delete("/api/mod/filter/:word", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_FILTER });
    if (!me) return;
    const word = normalizeFilterWord((req.params as { word: string }).word);
    if (typeof word !== "string") return reply.status(400).send({ error: word.error });
    await db.delete(filterWords).where(eq(filterWords.word, word));
    invalidateWordFilter();
    await audit(me, { type: "filter.word_removed", target: { label: word } });
    return reply.send({ ok: true });
  });

  // Site-wide filter settings: the enforcement switch, the default action for
  // words without their own, and the refusal text. The list survives being
  // switched off, so a moderator can lift the filter for an event and put it
  // back without retyping it.
  const filterSettingsOf = (l: Lockdown) => ({
    enabled: l.wordFilterEnabled,
    action: l.wordFilterAction,
    message: l.wordFilterMessage,
    automod: l.automodEnabled,
  });

  fastify.get("/api/mod/filter/settings", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_FILTER });
    if (!me) return;
    return reply.send(filterSettingsOf(await getLockdown()));
  });

  fastify.post("/api/mod/filter/settings", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_FILTER });
    if (!me) return;
    const body = (req.body ?? {}) as {
      enabled?: unknown;
      action?: unknown;
      message?: unknown;
      automod?: unknown;
    };
    const patch: Partial<Lockdown> = {};
    const changes: string[] = [];
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== "boolean")
        return reply.status(400).send({ error: "enabled must be true or false" });
      patch.wordFilterEnabled = body.enabled;
    }
    if (body.automod !== undefined) {
      if (typeof body.automod !== "boolean")
        return reply.status(400).send({ error: "automod must be true or false" });
      patch.automodEnabled = body.automod;
    }
    if (body.action !== undefined) {
      const action = normalizeFilterAction(body.action);
      if (!action || typeof action === "object")
        return reply.status(400).send({ error: "action must be block, censor or flag" });
      patch.wordFilterAction = action;
      changes.push(`action: ${action}`);
    }
    if (body.message !== undefined) {
      const message = String(body.message ?? "").replace(/\s+/g, " ").trim();
      if (message.length > MAX_FILTER_MESSAGE_LENGTH)
        return reply.status(400).send({
          error: `The message must be ${MAX_FILTER_MESSAGE_LENGTH} characters or fewer`,
        });
      patch.wordFilterMessage = message || null;
      changes.push(message ? "message: custom" : "message: default");
    }
    if (Object.keys(patch).length === 0)
      return reply.status(400).send({ error: "Nothing to update" });
    const next = await setLockdown(patch, me.id);
    if (patch.wordFilterEnabled !== undefined)
      await audit(me, { type: patch.wordFilterEnabled ? "filter.enabled" : "filter.disabled" });
    if (patch.automodEnabled !== undefined)
      await audit(me, { type: patch.automodEnabled ? "automod.enabled" : "automod.disabled" });
    if (changes.length)
      await audit(me, { type: "filter.settings_changed", changes: changes.join(", ") });
    return reply.send(filterSettingsOf(next));
  });

  // --- IP intelligence: allowlist, refusal log, and a lookup for debugging a
  // "it blocked me" report without touching the DB. See lib/intelligence.ts.

  fastify.post("/api/mod/ip-allow", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_NETWORK_BANS });
    if (!me) return;
    const { ip, note } = (req.body as { ip?: string; note?: string }) ?? {};
    const raw = typeof ip === "string" ? ip.trim() : "";
    if (!raw) return reply.status(400).send({ error: "No IP to allow" });
    // The same gates as the risk console's allow list: open to every ban
    // holder, `0.0.0.0/0` here switched the network check off for everyone.
    const kind = allowKind(raw);
    const denied = allowGate(kind, await riskTierOf(me));
    if (denied) return reply.status(403).send({ error: denied });
    const target = validAllowValue(kind, raw);
    if (!target) return reply.status(400).send({ error: `Not a valid ${kind}` });
    const now = new Date().toISOString();
    await db
      .insert(ipAllowlist)
      .values({
        id: randomUUID(),
        ip: target,
        note: note ? String(note).slice(0, 300) : null,
        addedBy: me.username,
        createdAt: now,
      })
      .onConflictDoUpdate({
        target: ipAllowlist.ip,
        set: { note: note ? String(note).slice(0, 300) : null, addedBy: me.username },
      });
    // Otherwise a cached block verdict would keep the user out for the rest of
    // the TTL despite the allowlist entry.
    await invalidateIpCache(target);
    await audit(me, {
      type: "network.ip_allowed",
      note: note ? String(note).slice(0, 300) : null,
    });
    return reply.send({ success: true, ip: target });
  });

  fastify.delete("/api/mod/ip-allow/:ip", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_NETWORK_BANS });
    if (!me) return;
    // Allowlist entries can be CIDRs, and a raw slash in the path would never
    // reach this route, so ?ip= is accepted as the escape hatch for those.
    const fromQuery = (req.query as { ip?: string }).ip;
    const raw = (fromQuery || (req.params as { ip: string }).ip || "").trim();
    if (!raw) return reply.status(400).send({ error: "No IP to remove" });
    // Gated as adding is, or a removal would answer which address a ref is.
    const kind = allowKind(raw);
    const denied = allowGate(kind, await riskTierOf(me));
    if (denied) return reply.status(403).send({ error: denied });
    const target = kind === "asn" ? raw.toUpperCase() : raw;
    await db.delete(ipAllowlist).where(eq(ipAllowlist.ip, target));
    await invalidateIpCache(target);
    await audit(me, { type: "network.ip_allow_removed" });
    return reply.send({ success: true, ip: target });
  });

  // Below the owner, addresses go out as `net-` refs (riskView.ts) and an
  // ASN only from Admin up; the same holds for the routes after this one.
  fastify.get("/api/mod/ip-allowlist", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_NETWORK_BANS });
    if (!me) return;
    const tier = await riskTierOf(me);
    const rows = await db.select().from(ipAllowlist).orderBy(desc(ipAllowlist.createdAt));
    if (tier === "owner") return reply.send(rows);
    return reply.send(
      rows.map((r) => ({ ...r, ip: shapeAllowValue(r.ip, tier), note: r.note && redactIps(r.note) })),
    );
  });

  fastify.get("/api/mod/blocked-signups", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_NETWORK_BANS });
    if (!me) return;
    const { limit } = req.query as { limit?: string };
    const rows = await recentBlockedSignups(Number.parseInt(limit ?? "100", 10) || 100);
    const owner = (await riskTierOf(me)) === "owner";
    return reply.send(
      rows.map((row) => ({
        ...row,
        ip: owner ? row.ip : maskRef(row.ip, "ip"),
        fingerprint: owner || !row.fingerprint ? row.fingerprint : maskKey(row.fingerprint),
        reasons: safeParseReasons(row.reasons),
      })),
    );
  });

  fastify.get("/api/mod/ip-check/:ip", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_NETWORK_BANS });
    if (!me) return;
    const { ip } = req.params as { ip: string };
    if (!ip || isIP(ip) === 0) return reply.status(400).send({ error: "Not a valid IP" });
    const verdict = await checkIpIntelligence(ip, req.log);
    // Below the owner the reply carries neither the address nor its ref: a
    // ref here would let anyone confirm which address a `net-` ref in a
    // dossier stands for, one guess at a time.
    if ((await riskTierOf(me)) !== "owner") return reply.send({ ...verdict, ip: null });
    return reply.send(verdict);
  });

  // What a manual device ban on this user would hit. The fingerprint stays
  // server-side; staff see only the accounts on it, because identical school
  // laptops share one and a single hardware ban can chat-ban dozens of them.
  fastify.get("/api/mod/hw-ban/preview/:userId", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_NETWORK_BANS });
    if (!me) return;
    const { userId } = req.params as { userId: string };
    if (!(await requireModeratableTarget(me, userId, reply))) return;
    const [u] = await db
      .select({ lastFingerprint: users.lastFingerprint })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    const fingerprint = u?.lastFingerprint;
    const facts = await deviceKeyFacts(userId, fingerprint);
    if (!facts.length) return reply.status(400).send({ error: "No device fingerprint on file to ban" });
    // The fields before `levels` are about the last fingerprint alone, for
    // panels that predate levels. Same account set banAccount weighs for its
    // automatic device ban.
    const accounts = fingerprint
      ? await db
          .select({ username: users.username })
          .from(users)
          .where(
            or(
              eq(users.lastFingerprint, fingerprint),
              inArray(
                users.id,
                db
                  .select({ id: userDevices.userId })
                  .from(userDevices)
                  .where(eq(userDevices.fingerprint, fingerprint)),
              ),
            ),
          )
      : [];
    const existing = fingerprint ? await activeHardwareBan(fingerprint) : null;
    return reply.send({
      accounts: accounts.length,
      usernames: accounts.slice(0, HW_BAN_PREVIEW_NAMES).map((a) => a.username),
      crowded: accounts.length >= CROWDED_DEVICE_ACCOUNTS,
      alreadyBanned: !!existing,
      levels: await hwBanLevels(userId, facts),
    });
  });

  fastify.post("/api/mod/hw-ban", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_NETWORK_BANS });
    if (!me) return;
    const { userId, fingerprint, reason, days, level } =
      (req.body as { userId?: string; fingerprint?: string; reason?: string; days?: number; level?: unknown }) ?? {};
    // Blank or 0 is permanent, like an account ban.
    const dayCount = Math.min(Math.max(Number(days) || 0, 0), MAX_BAN_DAYS);
    // One button for every key the account was seen with, at the strictness
    // staff picked. Without `level` (older panels, a fingerprint from the
    // Risk tab) it is the single-key ban below, unchanged.
    if (level !== undefined) {
      if (!isHwBanLevel(level)) return reply.status(400).send({ error: "Unknown ban level" });
      if (!userId) return reply.status(400).send({ error: "Missing userId" });
      if (!(await requireModeratableTarget(me, userId, reply))) return;
      const [u] = await db
        .select({ lastFingerprint: users.lastFingerprint })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      const plan = planHwBan(await deviceKeyFacts(userId, u?.lastFingerprint), level, dayCount);
      if (!plan.size) return reply.status(400).send({ error: "Nothing of theirs to ban at that level" });
      const keys = [...plan.keys()];
      const access = await levelHoldersAccess(me, keys);
      if (!access.allowed) return reply.status(access.status).send({ error: access.error });
      const why = reason ? String(reason).slice(0, 300) : null;
      // No source account: a ban placed by hand blocks even on a hardware
      // hash (hwBanBlocks), and lifting the account's ban leaves it. Extend
      // only, so a shared key's longer ban from another moderator stands.
      for (const [key, expiresAt] of plan)
        await upsertHardwareBan({ fingerprint: key, reason: why, bannedBy: me.username, expiresAt, extendOnly: true });
      await audit(me, {
        type: "network.hardware_banned",
        reason: why,
        duration: dayCount > 0 ? `${dayCount} days` : "permanent",
        changes: `${level} level`,
        count: keys.length,
      });
      const owner = (await riskTierOf(me)) === "owner";
      return reply.send({ success: true, banned: keys.length, level, keys: owner ? keys : keys.map(maskKey) });
    }
    let target = fingerprint;
    if (userId && !(await requireModeratableTarget(me, userId, reply))) return;
    if (!target && userId) {
      const [u] = await db
        .select({ lastFingerprint: users.lastFingerprint })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      target = u?.lastFingerprint ?? undefined;
    }
    if (!target) return reply.status(400).send({ error: "No device fingerprint on file to ban" });
    if (!userId) {
      const matches = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.lastFingerprint, target));
      for (const match of matches)
        if (!(await requireModeratableTarget(me, match.id, reply))) return;
    }
    await upsertHardwareBan({
      fingerprint: target,
      reason: reason ? String(reason).slice(0, 300) : null,
      bannedBy: me.username,
      expiresAt: hwBanExpiry(dayCount),
    });
    await audit(me, {
      type: "network.hardware_banned",
      reason: reason ? String(reason).slice(0, 300) : null,
      duration: dayCount > 0 ? `${dayCount} days` : "permanent",
    });
    const owner = (await riskTierOf(me)) === "owner";
    return reply.send({ success: true, fingerprint: owner ? target : maskKey(target) });
  });

  // Lifts the bans on this user's devices from their profile, for when a
  // device is banned but their account is not (or no longer is). Staff asked
  // for this member by name, so every ban on a key they used comes off,
  // whoever's ban placed it: the whole device, every account on it. A key
  // also used by someone the actor cannot moderate is left as it is.
  fastify.post("/api/mod/hw-ban/lift", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_NETWORK_BANS });
    if (!me) return;
    const { userId } = (req.body as { userId?: string }) ?? {};
    if (!userId) return reply.status(400).send({ error: "Missing userId" });
    if (!(await requireModeratableTarget(me, userId, reply))) return;
    const [u] = await db
      .select({ lastFingerprint: users.lastFingerprint })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    const keys = await userDeviceKeys(userId, u?.lastFingerprint);
    // Their own keys' bans, and the ones their account's ban placed (their
    // browsers and machine, banned along with it).
    const rows = await db
      .select({ id: hardwareBans.id, key: hardwareBans.fingerprint })
      .from(hardwareBans)
      .where(
        or(
          and(inArray(hardwareBans.fingerprint, keys), hwBanLive()),
          eq(hardwareBans.sourceUserId, userId),
        ),
      );
    if (!rows.length) return reply.status(404).send({ error: "That device isn't banned" });
    // A key can be someone else's device too. As with lifting one by id, the
    // actor must be able to moderate every account on it; the rest stay.
    const lift: string[] = [];
    let denied: { status: number; error: string } | null = null;
    for (const r of rows) {
      const access = await deviceHoldersAccess(me, r.key);
      if (access.allowed) lift.push(r.id);
      else denied ??= access;
    }
    if (!lift.length && denied) return reply.status(denied.status).send({ error: denied.error });
    await db.delete(hardwareBans).where(inArray(hardwareBans.id, lift));
    await audit(me, { type: "network.hardware_unbanned", target: await auditTarget(userId) });
    return reply.send({ success: true, skipped: rows.length - lift.length });
  });

  // Excludes one account from device bans, or puts it back under them. For
  // the person caught by a ban on a device a classroom shares: the ban stays
  // on the device for everyone else, and their own account bans still apply.
  fastify.post("/api/mod/hw-ban/exempt", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_NETWORK_BANS });
    if (!me) return;
    const { userId, exempt } = (req.body as { userId?: string; exempt?: unknown }) ?? {};
    if (!userId || typeof exempt !== "boolean")
      return reply.status(400).send({ error: "Invalid userId or exempt" });
    if (!(await requireModeratableTarget(me, userId, reply))) return;
    const target = await auditTarget(userId);
    await db.update(users).set({ deviceBanExempt: exempt }).where(eq(users.id, userId));
    await audit(me, {
      type: exempt ? "network.hardware_ban_exempted" : "network.hardware_ban_included",
      target,
    });
    return reply.send({ success: true, exempt });
  });

  // The Bans tab lifts by row id: below the owner it never has the key.
  fastify.delete("/api/mod/hw-ban/id/:id", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_NETWORK_BANS });
    if (!me) return;
    const { id } = req.params as { id: string };
    const [row] = await db
      .select({ key: hardwareBans.fingerprint })
      .from(hardwareBans)
      .where(eq(hardwareBans.id, id))
      .limit(1);
    if (!row) return reply.status(404).send({ error: "Device ban not found" });
    const access = await deviceHoldersAccess(me, row.key);
    if (!access.allowed) return reply.status(access.status).send({ error: access.error });
    await db.delete(hardwareBans).where(eq(hardwareBans.id, id));
    await audit(me, { type: "network.hardware_unbanned" });
    return reply.send({ success: true });
  });

  fastify.delete("/api/mod/hw-ban/:fingerprint", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_NETWORK_BANS });
    if (!me) return;
    const { fingerprint: given } = req.params as { fingerprint: string };
    // A mod panel loaded before keys were masked still lifts by the value the
    // list showed it, which below the owner is now a ref (fp-/hw-/dev-…).
    // Matched back to its row here, or the delete found nothing and the old
    // panel reported a lift that never happened.
    let fingerprint = given;
    if (MASKED_KEY.test(given)) {
      const live = await db
        .select({ fingerprint: hardwareBans.fingerprint })
        .from(hardwareBans)
        .where(hwBanLive())
        .limit(MASKED_KEY_SCAN);
      const hit = live.find((r) => maskKey(r.fingerprint) === given);
      if (!hit) return reply.status(404).send({ error: "That device ban isn't there any more. Reload the page." });
      fingerprint = hit.fingerprint;
    }
    const access = await deviceHoldersAccess(me, fingerprint);
    if (!access.allowed) return reply.status(access.status).send({ error: access.error });
    const removed = await db
      .delete(hardwareBans)
      .where(eq(hardwareBans.fingerprint, fingerprint))
      .returning({ id: hardwareBans.id });
    // No audit row for a lift that lifted nothing.
    if (!removed.length) return reply.status(404).send({ error: "That device ban isn't there any more. Reload the page." });
    await audit(me, { type: "network.hardware_unbanned" });
    return reply.send({ success: true });
  });

  fastify.get("/api/mod/hw-bans", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_NETWORK_BANS });
    if (!me) return;
    const rows = await db.select().from(hardwareBans).where(hwBanLive()).orderBy(desc(hardwareBans.createdAt));
    if ((await riskTierOf(me)) === "owner") return reply.send(rows);
    return reply.send(rows.map((r) => ({ ...r, fingerprint: maskKey(r.fingerprint) })));
  });


  // Raid controls: lock every channel at once, and pause account creation.
  // Nothing is broadcast, matching a single-channel lock: other clients find
  // out from their next channel list, or from the 403 on their next send.
  fastify.get("/api/mod/lockdown", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.LOCKDOWN });
    if (!me) return;
    return reply.send(await getLockdown());
  });

  fastify.post("/api/mod/lockdown", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.LOCKDOWN });
    if (!me) return;
    const body = (req.body ?? {}) as {
      chatLocked?: unknown;
      voiceLocked?: unknown;
      signupsPausedMinutes?: unknown;
    };
    if (body.chatLocked !== undefined && typeof body.chatLocked !== "boolean")
      return reply.status(400).send({ error: "chatLocked must be true or false" });
    if (body.voiceLocked !== undefined && typeof body.voiceLocked !== "boolean")
      return reply.status(400).send({ error: "voiceLocked must be true or false" });
    if (
      body.chatLocked === undefined &&
      body.voiceLocked === undefined &&
      body.signupsPausedMinutes === undefined
    )
      return reply.status(400).send({ error: "Nothing to update" });

    const patch: Partial<Lockdown> = {};
    if (body.chatLocked !== undefined) patch.chatLocked = body.chatLocked;
    if (body.voiceLocked !== undefined) patch.voiceLocked = body.voiceLocked;
    const minutes = clampPauseMinutes(body.signupsPausedMinutes);
    if (body.signupsPausedMinutes !== undefined)
      patch.signupsPausedUntil = minutes
        ? new Date(Date.now() + minutes * 60_000).toISOString()
        : null;
    const next = await setLockdown(patch, me.id);

    if (patch.chatLocked !== undefined)
      await audit(me, {
        type: patch.chatLocked ? "lockdown.chat_locked" : "lockdown.chat_unlocked",
      });
    if (patch.voiceLocked !== undefined) {
      await audit(me, {
        type: patch.voiceLocked ? "lockdown.voice_locked" : "lockdown.voice_unlocked",
      });
      if (patch.voiceLocked) void evictFromLockedVoice().catch(() => {});
    }
    if (patch.signupsPausedUntil !== undefined)
      await audit(me, {
        type: minutes ? "lockdown.signups_paused" : "lockdown.signups_resumed",
        duration: minutes ? `${minutes} minutes` : undefined,
      });
    return reply.send(next);
  });

  // Owner-only: who may use direct messages at all. Off until opened up.
  fastify.get("/api/mod/dm-access", async (req, reply) => {
    const me = await requireActor(req, reply, { owner: true });
    if (!me) return;
    return reply.send({ access: (await getLockdown()).dmAccess });
  });

  fastify.post("/api/mod/dm-access", async (req, reply) => {
    const me = await requireActor(req, reply, { owner: true });
    if (!me) return;
    const access = String(((req.body ?? {}) as { access?: unknown }).access ?? "").trim();
    if (!(DM_ACCESS_MODES as readonly string[]).includes(access))
      return reply.status(400).send({ error: "access must be off, staff or everyone" });
    const previous = (await getLockdown()).dmAccess;
    const next = await setLockdown({ dmAccess: access as (typeof DM_ACCESS_MODES)[number] }, me.id);
    await audit(me, { type: "dms.access_changed", changes: `${previous} → ${next.dmAccess}` });
    return reply.send({ access: next.dmAccess });
  });

  // Owner-only: who may use Playables at all. Off until opened up.
  fastify.get("/api/mod/play-access", async (req, reply) => {
    const me = await requireActor(req, reply, { owner: true });
    if (!me) return;
    return reply.send({ access: (await getLockdown()).playAccess });
  });

  fastify.post("/api/mod/play-access", async (req, reply) => {
    const me = await requireActor(req, reply, { owner: true });
    if (!me) return;
    const access = String(((req.body ?? {}) as { access?: unknown }).access ?? "").trim();
    if (!(PLAY_ACCESS_MODES as readonly string[]).includes(access))
      return reply.status(400).send({ error: "access must be off, staff or everyone" });
    const previous = (await getLockdown()).playAccess;
    const next = await setLockdown({ playAccess: access as (typeof PLAY_ACCESS_MODES)[number] }, me.id);
    await audit(me, { type: "play.access_changed", changes: `${previous} → ${next.playAccess}` });
    return reply.send({ access: next.playAccess });
  });

  // Grants/revokes a custom tag (icon optional, color, text) directly on a
  // user via userCustomBadges, bypassing roles entirely — this is how you
  // give someone a tag without also grouping them into a role's online-list
  // section or changing their username color, since both of those are driven
  // purely by role data (topRoles/roleColors), not by badges. Each grant owns
  // a dedicated customBadges row (not shared/reused), so removing it deletes
  // the row outright rather than leaving an orphan. Gated on MANAGE_BADGES,
  // not MANAGE_ROLES like role-badge editing in roles.ts/customBadges.ts:
  // tagging one person is not the same power as reshaping a role.
  fastify.get("/api/mod/user-badges/:userId", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_BADGES });
    if (!me) return;
    const { userId } = req.params as { userId: string };
    const rows = await db
      .select({
        id: customBadges.id,
        title: customBadges.title,
        icon: customBadges.icon,
        color: customBadges.color,
      })
      .from(userCustomBadges)
      .innerJoin(customBadges, eq(customBadges.id, userCustomBadges.badgeId))
      .where(eq(userCustomBadges.userId, userId));
    return reply.send(rows);
  });

  fastify.post("/api/mod/user-badge", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_BADGES });
    if (!me) return;
    const { userId, title, icon, color } =
      (req.body as { userId?: string; title?: string; icon?: string | null; color?: string | null }) ?? {};
    const text = title?.trim().slice(0, 24);
    if (!userId || !text) return reply.status(400).send({ error: "Missing userId or text" });
    if (!(await requireModeratableTarget(me, userId, reply))) return;
    const iconRaw = icon ? String(icon).trim() : null;
    const badgeIcon = iconRaw && ALLOWED_BADGE_ICONS.has(iconRaw) ? iconRaw : null;
    const colorRaw = color ? String(color).trim() : null;
    if (!colorRaw || !HEX_COLOR_RE.test(colorRaw))
      return reply.status(400).send({ error: "Valid color required" });
    const [u] = await db.select({ id: users.id, username: users.username }).from(users).where(eq(users.id, userId)).limit(1);
    if (!u) return reply.status(404).send({ error: "Not found" });
    if ((await customTagCount(userId)) >= MAX_EQUIPPED_NAME_TAGS)
      return reply.status(409).send({
        error: `This account already has ${MAX_EQUIPPED_NAME_TAGS} custom tags. Remove one first.`,
      });

    const [badge] = await db
      .insert(customBadges)
      .values({
        title: text,
        icon: badgeIcon,
        color: colorRaw,
        createdBy: me.id,
        createdAt: new Date().toISOString(),
      })
      .returning();
    await db.insert(userCustomBadges).values({ userId, badgeId: badge.id });
    await trimNameTags(userId);
    invalidateUser(userId);
    await broadcastUserUpdate(userId);
    await audit(me, {
      type: "account.user_badge_added",
      target: { id: userId, username: u.username },
      changes: text,
    });
    return reply.send({ success: true, badge });
  });

  fastify.delete("/api/mod/user-badge/:badgeId", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_BADGES });
    if (!me) return;
    const { badgeId } = req.params as { badgeId: string };
    const { userId } = (req.body as { userId?: string }) ?? {};
    if (!userId) return reply.status(400).send({ error: "Missing userId" });
    if (!(await requireModeratableTarget(me, userId, reply))) return;
    const user = await auditTarget(userId);
    await db.delete(customBadges).where(eq(customBadges.id, Number(badgeId)));
    await broadcastUserUpdate(userId);
    await audit(me, { type: "account.user_badge_removed", target: user });
    return reply.send({ success: true });
  });



  // Whoever sets a password can sign in as that account, so RESET_PASSWORDS
  // is implied for managers and only an owner can put it on a role
  // (OWNER_GRANT_ONLY). The hierarchy check keeps a holder off other
  // managers and owners.
  fastify.post("/api/mod/reset-password", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.RESET_PASSWORDS });
    if (!me) return;
    const { userId, newPassword } =
      (req.body as { userId?: string; newPassword?: string }) ?? {};
    if (!userId || !newPassword || newPassword.length < 8)
      return reply.status(400).send({ error: "Missing userId or password too short" });
    if (!(await requireModeratableTarget(me, userId, reply))) return;
    const user = await auditTarget(userId);
    await db
      .update(users)
      .set({ passwordHash: await hashPassword(newPassword) })
      .where(eq(users.id, userId));
    await revokeAllSessions(userId);
    notifyUser(userId, { type: "password_reset" });
    await audit(me, { type: "account.password_reset", target: user });
    return reply.send({ success: true });
  });

  // Renames and avatar resets are MANAGE_PROFILES (the Admin tier);
  // terminations stay MANAGE_ACCOUNTS. Managers hold both implicitly. The
  // hierarchy check below is what keeps an admin from renaming a manager.
  fastify.post("/api/mod/reset-username", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_PROFILES });
    if (!me) return;
    const { userId, newUsername } =
      (req.body as { userId?: string; newUsername?: string }) ?? {};
    const username = normalizeUsername(newUsername);
    if (!userId || !username || !validateUsername(username))
      return reply.status(400).send({ error: "Invalid userId or username" });
    if (!(await requireModeratableTarget(me, userId, reply))) return;
    const [existing] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.username, username))
      .limit(1);
    if (existing) return reply.status(409).send({ error: "Username already exists" });
    const user = await auditTarget(userId);
    await db.update(users).set({ username }).where(eq(users.id, userId));
    invalidateUser(userId);
    notifyUser(userId, { type: "username_reset", username });
    // Without this other people's open clients kept showing the old name.
    await broadcastUserUpdate(userId);
    await audit(me, {
      type: "account.username_reset",
      target: user,
      changes: `${user.username ?? userId} → ${username}`,
    });
    return reply.send({ success: true, username });
  });

  // Same tier as a username reset: a display name shows beside every message,
  // so an offensive one is the same moderation problem as an offensive
  // username, just without the uniqueness check.
  fastify.post("/api/mod/reset-display", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_PROFILES });
    if (!me) return;
    const { userId, newDisplay } =
      (req.body as { userId?: string; newDisplay?: string }) ?? {};
    // Mirrors the self-service PATCH: control and format characters are
    // stripped because a newline in a display name breaks the message row.
    const display = String(newDisplay ?? "")
      .replace(/[\p{Cc}\p{Cf}]/gu, "")
      .trim();
    if (!userId || !display)
      return reply.status(400).send({ error: "Invalid userId or display name" });
    if (display.length > MAX_DISPLAY_NAME_LENGTH)
      return reply.status(400).send({
        error: `Display name must be ${MAX_DISPLAY_NAME_LENGTH} characters or fewer.`,
      });
    if (!(await requireModeratableTarget(me, userId, reply))) return;
    const [before] = await db
      .select({ display: users.display })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!before) return reply.status(404).send({ error: "Not found" });
    const user = await auditTarget(userId);
    await db.update(users).set({ display }).where(eq(users.id, userId));
    invalidateUser(userId);
    notifyUser(userId, { type: "display_reset", display });
    // Other people's open clients render the name from user_meta.
    await broadcastUserUpdate(userId);
    await audit(me, {
      type: "account.display_reset",
      target: user,
      changes: `${before.display} → ${display}`,
    });
    return reply.send({ success: true, display });
  });

  fastify.post("/api/mod/reset-pfp", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_PROFILES });
    if (!me) return;
    const { userId } = (req.body as { userId?: string }) ?? {};
    if (!userId) return reply.status(400).send({ error: "Missing userId" });
    if (!(await requireModeratableTarget(me, userId, reply))) return;
    const [u] = await db
      .select({ username: users.username })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!u) return reply.status(404).send({ error: "Not found" });
    const pfp = defaultPfp(u.username);
    await db.update(users).set({ pfp }).where(eq(users.id, userId));
    // Messages copy the avatar when sent and chat falls back to that copy,
    // so a reset alone left the offending picture on every old message.
    await setMessageAvatars(userId, pfp);
    invalidateUser(userId);
    notifyUser(userId, { type: "pfp_reset", pfp });
    await broadcastUserUpdate(userId);
    await audit(me, {
      type: "account.avatar_reset",
      target: { id: userId, username: u.username },
    });
    return reply.send({ success: true, pfp });
  });

  // A banner and a bio sit on the profile card for anyone who opens it, so an
  // offensive one is the same problem as an offensive avatar, at the same
  // tier. Each clears only its own field. The audit entry names the person and
  // not the text: the audit feed is posted into a channel, and quoting a bio
  // there would show it again.
  for (const [route, field, event, notice] of [
    ["reset-banner", "banner", "account.banner_reset", "banner_reset"],
    ["reset-bio", "bio", "account.bio_reset", "bio_reset"],
  ] as const) {
    fastify.post(`/api/mod/${route}`, async (req, reply) => {
      const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_PROFILES });
      if (!me) return;
      const { userId } = (req.body as { userId?: string }) ?? {};
      if (!userId) return reply.status(400).send({ error: "Missing userId" });
      if (!(await requireModeratableTarget(me, userId, reply))) return;
      const user = await auditTarget(userId);
      await db
        .update(users)
        .set(field === "banner" ? { banner: null } : { bio: "" })
        .where(eq(users.id, userId));
      invalidateUser(userId);
      // Their own open pages hold the old one and would save it back.
      notifyUser(userId, { type: notice });
      await audit(me, { type: event, target: user });
      return reply.send({ success: true });
    });
  }

  fastify.post("/api/mod/media", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_PROFILES });
    if (!me) return;
    const { userId, revoked } = (req.body as { userId?: string; revoked?: unknown }) ?? {};
    if (!userId || typeof revoked !== "boolean")
      return reply.status(400).send({ error: "Invalid userId or revoked" });
    if (!(await requireModeratableTarget(me, userId, reply))) return;
    const user = await auditTarget(userId);
    await db.update(users).set({ mediaRevoked: revoked }).where(eq(users.id, userId));
    notifyUser(userId, { type: "media_revoked", revoked });
    await audit(me, {
      type: revoked ? "account.media_revoked" : "account.media_restored",
      target: user,
    });
    return reply.send({ success: true, revoked });
  });

  // Manager tier and up (MANAGE_ROLES marks it): direct messages off or back
  // on for one person. Enforced in lib/dmGate.ts and the /api/dms hook.
  fastify.post("/api/mod/dms", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_ROLES });
    if (!me) return;
    const { userId, disabled } = (req.body as { userId?: string; disabled?: unknown }) ?? {};
    if (!userId || typeof disabled !== "boolean")
      return reply.status(400).send({ error: "Invalid userId or disabled" });
    if (!(await requireModeratableTarget(me, userId, reply))) return;
    const user = await auditTarget(userId);
    await db.update(users).set({ dmsDisabled: disabled }).where(eq(users.id, userId));
    await audit(me, {
      type: disabled ? "account.dms_disabled" : "account.dms_enabled",
      target: user,
    });
    return reply.send({ success: true, disabled });
  });

  // Accounts that logged in from any device this one did. Fingerprints stay
  // server-side; a crowded match (a fingerprint on many accounts, usually
  // identical school laptops) is marked so staff read it as a hint only.
  fastify.get("/api/mod/alts/:userId", async (req, reply) => {
    const me = await requireActor(req, reply, {
      perm: PERMISSIONS.VIEW_ALTS | PERMISSIONS.MANAGE_PROFILES,
    });
    if (!me) return;
    const { userId } = req.params as { userId: string };
    if (!(await requireModeratableTarget(me, userId, reply))) return;
    const devices = (
      await db
        .select({ fingerprint: userDevices.fingerprint })
        .from(userDevices)
        .where(eq(userDevices.userId, userId))
    ).map((d) => d.fingerprint);
    if (devices.length === 0) return reply.send({ devices: 0, accounts: [] });
    const counts = await db
      .select({ fingerprint: userDevices.fingerprint, n: sql<number>`count(*)` })
      .from(userDevices)
      .where(inArray(userDevices.fingerprint, devices))
      .groupBy(userDevices.fingerprint);
    const rows = await db
      .select({
        userId: userDevices.userId,
        fingerprint: userDevices.fingerprint,
        lastSeen: userDevices.lastSeen,
      })
      .from(userDevices)
      .where(inArray(userDevices.fingerprint, devices))
      // ponytail: a cap, not paging; the busiest prod fingerprint had 92 accounts.
      .limit(5000);
    const matches = summarizeAlts(
      userId,
      rows,
      new Map(counts.map((c) => [c.fingerprint, Number(c.n)])),
    );
    const matchIds = matches.map((m) => m.userId);
    const people = matchIds.length
      ? await db
          .select({
            id: users.id,
            username: users.username,
            display: users.display,
            pfp: users.pfp,
            createdAt: users.createdAt,
            bannedUntil: users.chatBannedUntil,
            mutedUntil: users.chatMutedUntil,
          })
          .from(users)
          .where(inArray(users.id, matchIds))
      : [];
    const byId = new Map(people.map((p) => [p.id, p]));
    const missing = matchIds.filter((id) => !byId.has(id));
    if (missing.length) {
      const deleted = await db
        .select({
          id: deletedAccounts.userId,
          username: deletedAccounts.username,
          createdAt: deletedAccounts.createdAt,
          bannedUntil: deletedAccounts.chatBannedUntil,
        })
        .from(deletedAccounts)
        .where(inArray(deletedAccounts.userId, missing));
      for (const d of deleted) {
        byId.set(d.id, {
          id: d.id,
          username: `${d.username} (deleted)`,
          display: "Deleted User",
          pfp: "",
          createdAt: d.createdAt,
          bannedUntil: d.bannedUntil,
          mutedUntil: null,
        });
      }
    }
    const now = Date.now();
    return reply.send({
      devices: devices.length,
      accounts: matches.flatMap((m) => {
        const p = byId.get(m.userId);
        if (!p) return [];
        return [{
          id: p.id,
          username: p.username,
          display: p.display,
          pfp: p.pfp,
          createdAt: p.createdAt,
          banned: !!p.bannedUntil && new Date(p.bannedUntil).getTime() > now,
          // Still timed out: worth knowing when checking for evasion, since
          // a fresh account next to a timed-out one is the usual pattern.
          timedOut: !!p.mutedUntil && new Date(p.mutedUntil).getTime() > now,
          sharedDevices: m.sharedDevices,
          crowdedDevices: m.crowdedDevices,
          lastSeen: m.lastSeen,
        }];
      }),
    });
  });

  async function terminateOne(userId: string) {
    notifyUser(userId, { type: "terminated" });
    await deleteAccountNow(userId);
  }

  fastify.post("/api/mod/terminate", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_ACCOUNTS });
    if (!me) return;
    const { userId } = (req.body as { userId?: string }) ?? {};
    if (!userId) return reply.status(400).send({ error: "Missing userId" });
    // Owners may moderate themselves, but deleting your own account from the
    // mod panel is unrecoverable and leaves the site without its owner.
    if (userId === me.id)
      return reply.status(400).send({ error: "You can't terminate your own account" });
    if (!(await requireModeratableTarget(me, userId, reply))) return;
    const user = await auditTarget(userId);
    await terminateOne(userId);
    await audit(me, { type: "account.terminated", target: user });
    return reply.send({ success: true });
  });

  // --- Self-deletion review -----------------------------------------------
  // A self-deletion waits 7 days (lib/accountDeletion.ts). Deleting it early
  // is terminate's bar; keeping the account takes two staff or one manager.
  fastify.get("/api/mod/deletions", async (req, reply) => {
    const me = await requireActor(req, reply, {
      perm: PERMISSIONS.BAN_MEMBERS | PERMISSIONS.MANAGE_ACCOUNTS,
    });
    if (!me) return;
    return reply.send({
      deletions: await listPendingDeletions(me.id),
      denyVotesRequired: DENY_VOTES_REQUIRED,
    });
  });

  fastify.post("/api/mod/deletions/:userId/approve", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.MANAGE_ACCOUNTS });
    if (!me) return;
    const userId = String((req.params as { userId?: string }).userId ?? "").trim();
    if (userId === me.id)
      return reply.status(400).send({ error: "You can't review your own deletion" });
    if (!(await requireModeratableTarget(me, userId, reply))) return;
    if (!(await deletionPending(userId)))
      return reply.status(404).send({ error: "No pending deletion for this account" });
    await approveDeletion(auditActor(me), userId);
    return reply.send({ success: true });
  });

  fastify.post("/api/mod/deletions/:userId/deny-vote", async (req, reply) => {
    const me = await requireActor(req, reply, { perm: PERMISSIONS.BAN_MEMBERS });
    if (!me) return;
    const userId = String((req.params as { userId?: string }).userId ?? "").trim();
    if (userId === me.id)
      return reply.status(400).send({ error: "You can't review your own deletion" });
    // A lower tier can't keep a higher tier's account around.
    if (!(await requireModeratableTarget(me, userId, reply))) return;
    if (!(await deletionPending(userId)))
      return reply.status(404).send({ error: "No pending deletion for this account" });
    const level = moderationLevel({ ...me, permissions: await getEffectivePermissions(me) });
    const result = await castDenyVote(auditActor(me), level, userId);
    if (!result) return reply.status(409).send({ error: "You already voted" });
    return reply.send({ success: true, denied: result.denied });
  });

  // --- Bulk actions -------------------------------------------------------
  // The members page can select many users at once. These run the same
  // per-user logic as the single-target routes rather than a bulk SQL path,
  // so ledger entries, content retirement and live pushes stay identical —
  // the only thing batching buys is one round-trip instead of N.
  //
  // Batches are capped: an accidental "select all" across a big user table
  // shouldn't be one request that deletes everything, and a cap keeps the
  // request inside a sane time budget for a single-threaded SQLite writer.
  const MAX_BULK = 200;

  function readBulkIds(req: FastifyRequest, reply: FastifyReply): string[] | null {
    const raw = (req.body as { userIds?: unknown })?.userIds;
    if (!Array.isArray(raw) || raw.length === 0) {
      reply.status(400).send({ error: "Missing userIds" });
      return null;
    }
    const ids = [...new Set(raw.map(String).filter(Boolean))];
    if (ids.length > MAX_BULK) {
      reply
        .status(400)
        .send({ error: `Too many users at once — ${MAX_BULK} max per batch` });
      return null;
    }
    return ids;
  }

  fastify.post("/api/mod/bulk/terminate", async (req, reply) => {
    const me = await requireActor(req, reply, { owner: true });
    if (!me) return;
    const ids = readBulkIds(req, reply);
    if (!ids) return;

    // Terminating yourself mid-batch would delete the session authorizing the
    // rest of it, so it is skipped rather than rejected — selecting everyone
    // and expecting the other 199 to go through is the reasonable reading.
    const targets = ids.filter((id) => id !== me.id);
    const done: string[] = [];
    const failed: string[] = [];
    for (const id of targets) {
      try {
        const decision = await canModerateUser(me, id);
        if (!decision.allowed) {
          failed.push(id);
          continue;
        }
        await terminateOne(id);
        done.push(id);
      } catch (err) {
        console.error(`[mod] bulk terminate failed for ${id}`, err);
        failed.push(id);
      }
    }
    await audit(me, {
      type: "account.bulk_terminated",
      count: done.length,
      failedCount: failed.length,
    });
    return reply.send({
      success: true,
      terminated: done.length,
      failed,
      skippedSelf: targets.length !== ids.length,
    });
  });

  fastify.post("/api/mod/bulk/coins", async (req, reply) => {
    const me = await requireActor(req, reply, { owner: true });
    if (!me) return;
    const ids = readBulkIds(req, reply);
    if (!ids) return;
    const { amount, note } = (req.body as { amount?: number; note?: string }) ?? {};
    const delta = Math.trunc(Number(amount));
    if (!Number.isFinite(delta) || delta === 0)
      return reply.status(400).send({ error: "Amount must be a non-zero number" });
    if (Math.abs(delta) > MAX_ADJUSTMENT)
      return reply
        .status(400)
        .send({ error: `Keep adjustments under ${MAX_ADJUSTMENT.toLocaleString()}` });

    const rows = await db
      .select({ id: users.id, coins: users.coins })
      .from(users)
      .where(inArray(users.id, ids));

    const trimmed = note?.trim().slice(0, 120);
    const reason = `${delta > 0 ? "admin_grant" : "admin_deduct"}${trimmed ? `: ${trimmed}` : ""}`;
    let changed = 0;
    let clamped = 0;
    let skippedProtected = 0;
    for (const row of rows) {
      const decision = await canModerateUser(me, row.id);
      if (!decision.allowed) {
        skippedProtected++;
        continue;
      }
      // Same clamp as the single-user route: a deduction bigger than the
      // balance empties the wallet instead of pushing it negative.
      const applied = delta < 0 ? -Math.min(row.coins, -delta) : delta;
      if (applied === 0) continue;
      if (applied !== delta) clamped++;
      await credit(row.id, applied, reason, me.id, { by: me.username });
      changed++;
    }
    await audit(me, {
      type: "account.bulk_coins_adjusted",
      count: changed,
      amount: delta,
      note: trimmed,
    });
    return reply.send({
      success: true,
      changed,
      clamped,
      missing: ids.length - rows.length,
      skippedProtected,
    });
  });
}
