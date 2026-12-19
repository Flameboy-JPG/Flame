import { eq } from "drizzle-orm";
import { db } from "../data/db";
import { channels } from "../data/schema";
import { getRoomService, livekitRoomName, voiceChannelNames, removeFromVoice } from "./livekit";
import { PERMISSIONS, can, getEffectivePermissions } from "./permissions";
import { getTrust, trustHint } from "./trust";
import { getVoiceParticipants, leaveVoicePresence } from "./voicePresence";

export const VOICE_LOCKED_ERROR = "Voice is locked right now.";
export const VOICE_CHANNEL_LOCKED_ERROR = "Only managers can join this voice channel.";

/** Whether this member may be in a call while voice is locked: managers and up. */
export async function mayUseLockedVoice(userId: string): Promise<boolean> {
  return can(await getEffectivePermissions({ id: userId }), PERMISSIONS.LOCKDOWN);
}

/** Why this member may not be in a voice channel with these flags, or null.
 * The same two switches text channels hold posting to, read as joining: in a
 * call, talking is the posting. `perms` is fetched when not given. */
export async function voiceChannelRefusal(
  userId: string,
  chan: { locked: boolean; trustedOnly: boolean },
  perms?: number,
): Promise<string | null> {
  if (!chan.locked && !chan.trustedOnly) return null;
  const bits = perms ?? (await getEffectivePermissions({ id: userId }));
  if (chan.locked && !can(bits, PERMISSIONS.LOCKDOWN)) return VOICE_CHANNEL_LOCKED_ERROR;
  if (!chan.trustedOnly) return null;
  const trust = await getTrust(userId, bits);
  if (trust.trusted) return null;
  const why =
    trust.override === "revoked"
      ? "Staff have turned this off for your account."
      : trustHint(trust.progress);
  return `Only trusted members can join this voice channel. ${why}`.trim();
}

/** Puts out of one call everyone its lock or trusted-only switch now refuses.
 * Run when either is switched on: the webhook only sees new joins, so the
 * people it was switched on for would otherwise keep talking. Best effort,
 * like every removal. */
export async function evictFromVoiceChannel(room: string): Promise<number> {
  const [chan] = await db
    .select({ locked: channels.locked, trustedOnly: channels.trustedOnly })
    .from(channels)
    .where(eq(channels.name, room))
    .limit(1);
  if (!chan) return 0;
  const svc = getRoomService();
  const ids = new Set(getVoiceParticipants(room).map((p) => p.userId));
  // LiveKit's own list too: a client that never called /api/voice/join is in
  // the call without being on the roster.
  if (svc) {
    try {
      for (const p of await svc.listParticipants(livekitRoomName(room))) ids.add(p.identity);
    } catch {
      // No such room on LiveKit: nobody is in it.
    }
  }
  let removed = 0;
  for (const id of ids) {
    if (!(await voiceChannelRefusal(id, chan))) continue;
    try {
      await svc?.removeParticipant(livekitRoomName(room), id);
    } catch {
      // Already gone (a stale roster entry) is fine.
    }
    leaveVoicePresence(room, id);
    removed++;
  }
  return removed;
}

/** Puts everyone out of every call except those who may stay. Run when voice
 * is locked: a lock that only stopped new joins would leave the people it was
 * switched on for still talking. Best effort, like every removal. */
export async function evictFromLockedVoice(): Promise<number> {
  let removed = 0;
  const seen = new Set<string>();
  for (const room of await voiceChannelNames()) {
    for (const p of getVoiceParticipants(room)) {
      if (seen.has(p.userId)) continue;
      seen.add(p.userId);
      if (await mayUseLockedVoice(p.userId)) continue;
      await removeFromVoice(p.userId);
      removed++;
    }
  }
  return removed;
}
