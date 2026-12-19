import { promises as fs } from "fs";
import path from "path";
import { and, eq, inArray, lte, sql } from "drizzle-orm";
import { db } from "../data/db";
import {
  accountDeletionVotes,
  accountDeletions,
  achievements,
  aiUsageDaily,
  cloudSaveOrigins,
  cloudSaves,
  coinLedger,
  conversationMembers,
  conversations,
  deletedAccounts,
  dmDeclines,
  dmSafetyNotices,
  emailVerifications,
  friends,
  playlistCollaborators,
  playlists,
  profileViewLog,
  pushSubscriptions,
  roms,
  sessions,
  userActivityLog,
  userBlocks,
  userCustomBadges,
  userDevices,
  userEquipped,
  userInventory,
  userIps,
  userRoles,
  users,
} from "../data/schema";
import { writeAuditEvent, type AuditActor } from "./auditLog";
import { revokeAllSessions } from "./auth";
import { removeFromVoice } from "./livekit";
import { CHERRIBOT_ACTOR, auditTarget, notifyUser } from "./modActions";
import { LEVEL, staffUserIds } from "./moderationHierarchy";
import { broadcastMany } from "./realtime";
import { ipNetKey } from "./request-ip";
import { DELETED_USER_ID, retireUserContent } from "./retireUser";
import { clearTaste } from "./taste";
import { invalidateUser } from "./userCache";
import { cleanDeviceKey } from "./userDevices";

export const DELETION_HOLD_MS = 7 * 24 * 60 * 60 * 1000;
export const DENY_VOTES_REQUIRED = 2;
const SWEEP_INTERVAL_MS = 10 * 60 * 1000;

const UPLOADS_ROOT = path.join(process.cwd(), "public", "uploads");
const ROMS_ROOT = path.join(process.cwd(), "server", "data", "roms");

async function removeUploadedAsset(url: string | null | undefined): Promise<void> {
  if (!url || (!url.startsWith("/uploads/pfps/") && !url.startsWith("/uploads/banners/"))) return;
  const relative = url.slice("/uploads/".length).split("?")[0];
  const abs = path.join(UPLOADS_ROOT, relative);
  if (abs !== UPLOADS_ROOT && !abs.startsWith(UPLOADS_ROOT + path.sep)) return;
  await fs.unlink(abs).catch(() => {});
}

/** Every way an account gets deleted goes through here. A deleted account
 * once stayed in a voice call for hours: LiveKit keeps the participant until
 * someone removes it, and nothing did.
 *
 * Personal/account data (profile, credentials, saves, ROMs, playlists, taste,
 * friends, inventory, roles, sessions) is explicitly purged because SQLite
 * runs with foreign keys off. IP/device/anti-abuse trails (`user_ips`,
 * `user_devices`, `risk_events`, `warnings`, `hardware_bans`, and a minimal
 * `deleted_accounts` tombstone) are intentionally preserved so deleting an
 * account never erases alt-linking or ban-evasion history. */
export async function deleteAccountNow(userId: string): Promise<void> {
  if (userId === DELETED_USER_ID) return;
  await removeFromVoice(userId);

  const [account] = await db
    .select({
      username: users.username,
      lastIp: users.lastIp,
      lastFingerprint: users.lastFingerprint,
      createdAt: users.createdAt,
      chatBannedUntil: users.chatBannedUntil,
      banReason: users.banReason,
      banNoAppeal: users.banNoAppeal,
      pfp: users.pfp,
      banner: users.banner,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (account) {
    const deletedAt = new Date().toISOString();
    // Snapshot only the minimal anti-abuse fields needed for alt/evasion
    // checks; personal profile fields, email and credentials are discarded.
    await db
      .insert(deletedAccounts)
      .values({
        userId,
        username: account.username,
        lastIp: account.lastIp,
        createdAt: account.createdAt,
        deletedAt,
        chatBannedUntil: account.chatBannedUntil,
        banReason: account.banReason,
        banNoAppeal: account.banNoAppeal,
      })
      .onConflictDoUpdate({
        target: deletedAccounts.userId,
        set: {
          username: account.username,
          lastIp: account.lastIp,
          deletedAt,
          chatBannedUntil: account.chatBannedUntil,
          banReason: account.banReason,
          banNoAppeal: account.banNoAppeal,
        },
      });
    // Guarantee lastIp (plus its IPv6 /64 net key) and lastFingerprint are in
    // the history tables before the users row goes, even if recordIp's
    // throttle skipped a write or the account predates user_ips.
    if (account.lastIp) {
      const net = ipNetKey(account.lastIp);
      const ips = net === account.lastIp ? [account.lastIp] : [account.lastIp, net];
      await db
        .insert(userIps)
        .values(ips.map((ip) => ({ userId, ip, firstSeen: account.createdAt, lastSeen: deletedAt })))
        .onConflictDoNothing();
    }
    const fp = cleanDeviceKey(account.lastFingerprint);
    if (fp) {
      await db
        .insert(userDevices)
        .values({ userId, fingerprint: fp, firstSeen: account.createdAt, lastSeen: deletedAt })
        .onConflictDoNothing();
    }
  }

  // The posts stay, attributed to the placeholder, so channel history keeps
  // reading as a conversation. Use the purge tools if the content is the problem.
  await retireUserContent(userId);
  // Foreign keys are off in this database, so ON DELETE CASCADE never runs:
  // every personal table has to be cleared by hand via indexed lookups.
  clearTaste(userId);
  await db.delete(sessions).where(eq(sessions.userId, userId));
  await db.delete(cloudSaves).where(eq(cloudSaves.userId, userId));
  await db.delete(cloudSaveOrigins).where(eq(cloudSaveOrigins.userId, userId));
  await db.delete(roms).where(eq(roms.userId, userId));
  const ownedPlaylists = await db
    .select({ id: playlists.id })
    .from(playlists)
    .where(eq(playlists.ownerId, userId));
  if (ownedPlaylists.length) {
    await db
      .delete(playlistCollaborators)
      .where(inArray(playlistCollaborators.playlistId, ownedPlaylists.map((p) => p.id)));
  }
  await db.delete(playlistCollaborators).where(eq(playlistCollaborators.userId, userId));
  await db.delete(playlists).where(eq(playlists.ownerId, userId));
  await db.delete(friends).where(eq(friends.userOneId, userId));
  await db.delete(friends).where(eq(friends.userTwoId, userId));
  await db.delete(userBlocks).where(eq(userBlocks.blockerId, userId));
  await db.delete(userBlocks).where(eq(userBlocks.blockedId, userId));
  await db.delete(userInventory).where(eq(userInventory.userId, userId));
  await db.delete(userEquipped).where(eq(userEquipped.userId, userId));
  await db.delete(achievements).where(eq(achievements.userId, userId));
  await db.delete(coinLedger).where(eq(coinLedger.userId, userId));
  await db.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, userId));
  await db.delete(userRoles).where(eq(userRoles.userId, userId));
  await db.delete(userCustomBadges).where(eq(userCustomBadges.userId, userId));
  await db.delete(emailVerifications).where(eq(emailVerifications.userId, userId));
  await db.delete(profileViewLog).where(eq(profileViewLog.profileUserId, userId));
  await db.delete(userActivityLog).where(eq(userActivityLog.userId, userId));
  const joinedConvs = await db
    .select({ id: conversationMembers.conversationId })
    .from(conversationMembers)
    .where(eq(conversationMembers.userId, userId));
  await db.delete(conversationMembers).where(eq(conversationMembers.userId, userId));
  if (joinedConvs.length) {
    await db
      .update(conversations)
      .set({ ownerId: null })
      .where(
        and(
          inArray(conversations.id, joinedConvs.map((c) => c.id)),
          eq(conversations.ownerId, userId),
        ),
      );
  }
  await db.delete(dmDeclines).where(eq(dmDeclines.userId, userId));
  await db.delete(dmSafetyNotices).where(eq(dmSafetyNotices.userId, userId));
  await db
    .delete(aiUsageDaily)
    .where(inArray(aiUsageDaily.actorId, [`user:${userId}`, `dj:user:${userId}`]));
  await db.delete(users).where(eq(users.id, userId));
  invalidateUser(userId);

  if (account) {
    await removeUploadedAsset(account.pfp);
    await removeUploadedAsset(account.banner);
  }
  if (userId && path.basename(userId) === userId && userId !== "." && userId !== "..") {
    await fs.rm(path.join(ROMS_ROOT, userId), { recursive: true, force: true }).catch(() => {});
  }
}

/** Whether a vote to keep the account cancels its deletion. Below manager it
 * takes DENY_VOTES_REQUIRED different staff, so one moderator can't hold on
 * to an account its owner asked to have deleted. */
export function denialReached(votes: number, voterLevel: number): boolean {
  return voterLevel >= LEVEL.MANAGER || votes >= DENY_VOTES_REQUIRED;
}

/** Open mod panels refetch on this; the push itself carries nothing. */
export function deletionsChanged(): void {
  void staffUserIds()
    .then((ids) =>
      broadcastMany(
        ids.map((id) => `user:${id}`),
        { type: "account_deletions_changed" },
      ),
    )
    .catch((err) => console.error("[deletions] staff push failed", err));
}

/** Self-deletion. The account and its posts stay for DELETION_HOLD_MS so
 * staff can still open the profile and ban; what lets the person act
 * (sessions, access tokens, voice) goes now. */
export async function requestAccountDeletion(user: AuditActor): Promise<void> {
  const now = new Date();
  const row = {
    requestedAt: now.toISOString(),
    dueAt: new Date(now.getTime() + DELETION_HOLD_MS).toISOString(),
    status: "pending" as const,
    decidedBy: null,
    decidedAt: null,
  };
  await db
    .insert(accountDeletions)
    .values({ userId: user.id, ...row })
    .onConflictDoUpdate({ target: accountDeletions.userId, set: row });
  // A request after a denial starts its review over.
  await db.delete(accountDeletionVotes).where(eq(accountDeletionVotes.userId, user.id));
  await revokeAllSessions(user.id);
  await removeFromVoice(user.id);
  // Chat signs every open tab out on this.
  notifyUser(user.id, { type: "terminated" });
  const self = { id: user.id, username: user.username };
  await writeAuditEvent({
    type: "account.deletion_requested",
    actor: self,
    target: self,
    at: row.requestedAt,
  });
  deletionsChanged();
}

export async function deletionPending(userId: string): Promise<boolean> {
  const [row] = await db
    .select({ status: accountDeletions.status })
    .from(accountDeletions)
    .where(eq(accountDeletions.userId, userId))
    .limit(1);
  return row?.status === "pending";
}

/** Pending requests, soonest first, with who has voted to keep each one. */
export async function listPendingDeletions(viewerId: string) {
  const rows = await db
    .select({
      userId: accountDeletions.userId,
      username: users.username,
      display: users.display,
      pfp: users.pfp,
      requestedAt: accountDeletions.requestedAt,
      dueAt: accountDeletions.dueAt,
    })
    .from(accountDeletions)
    .innerJoin(users, eq(users.id, accountDeletions.userId))
    .where(eq(accountDeletions.status, "pending"))
    .orderBy(accountDeletions.dueAt);
  const votes = rows.length
    ? await db
        .select({
          userId: accountDeletionVotes.userId,
          staffId: accountDeletionVotes.staffId,
          username: users.username,
        })
        .from(accountDeletionVotes)
        .leftJoin(users, eq(users.id, accountDeletionVotes.staffId))
        .where(inArray(accountDeletionVotes.userId, rows.map((r) => r.userId)))
        .orderBy(accountDeletionVotes.at)
    : [];
  return rows.map((r) => {
    const mine = votes.filter((v) => v.userId === r.userId);
    return {
      ...r,
      votes: mine.length,
      voters: mine.map((v) => v.username ?? "deleted"),
      voted: mine.some((v) => v.staffId === viewerId),
    };
  });
}

/** Staff approval: the account goes now instead of at due_at. */
export async function approveDeletion(staff: AuditActor, userId: string): Promise<void> {
  const target = await auditTarget(userId);
  await deleteAccountNow(userId);
  const at = new Date().toISOString();
  await db
    .update(accountDeletions)
    .set({ status: "approved", decidedBy: staff.id, decidedAt: at })
    .where(eq(accountDeletions.userId, userId));
  await writeAuditEvent({ type: "account.deletion_approved", actor: staff, target, at });
  deletionsChanged();
}

/** One staff member's vote to keep the account. Null when they had already
 * voted, otherwise whether this vote cancelled the deletion. */
export async function castDenyVote(
  staff: AuditActor,
  staffLevel: number,
  userId: string,
): Promise<{ denied: boolean } | null> {
  const at = new Date().toISOString();
  const inserted = await db
    .insert(accountDeletionVotes)
    .values({ userId, staffId: staff.id, at })
    .onConflictDoNothing()
    .returning({ staffId: accountDeletionVotes.staffId });
  if (inserted.length === 0) return null;
  const target = await auditTarget(userId);
  await writeAuditEvent({ type: "account.deletion_vote", actor: staff, target, at });
  const [{ n } = { n: 0 }] = await db
    .select({ n: sql<number>`count(*)` })
    .from(accountDeletionVotes)
    .where(eq(accountDeletionVotes.userId, userId));
  const denied = denialReached(Number(n), staffLevel);
  if (denied) {
    await db
      .update(accountDeletions)
      .set({ status: "denied", decidedBy: staff.id, decidedAt: at })
      .where(eq(accountDeletions.userId, userId));
    await writeAuditEvent({ type: "account.deletion_denied", actor: staff, target, at });
  }
  deletionsChanged();
  return { denied };
}

/** Deletes every pending request past its due time. */
export async function sweepDueDeletions(now = new Date()): Promise<number> {
  const at = now.toISOString();
  const due = await db
    .select({ userId: accountDeletions.userId })
    .from(accountDeletions)
    .where(and(eq(accountDeletions.status, "pending"), lte(accountDeletions.dueAt, at)));
  let done = 0;
  for (const { userId } of due) {
    // One failure must not hold up the rest, or every sweep after it.
    try {
      const target = await auditTarget(userId);
      await deleteAccountNow(userId);
      await db
        .update(accountDeletions)
        .set({ status: "done", decidedAt: at })
        .where(eq(accountDeletions.userId, userId));
      // No username: terminated while it waited, so nothing was left to delete.
      if (target.username)
        await writeAuditEvent({ type: "account.deleted", actor: CHERRIBOT_ACTOR, target, at });
      done++;
    } catch (err) {
      console.error(`[deletions] deleting ${userId} failed`, err);
    }
  }
  if (done > 0) deletionsChanged();
  return done;
}

export function startDeletionSweep(): void {
  const run = () =>
    sweepDueDeletions()
      .then((n) => {
        if (n > 0) console.log(`[deletions] deleted ${n} accounts past their hold`);
      })
      .catch((err) => console.error("[deletions] sweep failed", err));
  run();
  const timer = setInterval(run, SWEEP_INTERVAL_MS);
  timer.unref?.();
}
