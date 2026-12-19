import { and, eq, isNotNull, lte } from "drizzle-orm";
import { db } from "../data/db";
import { users } from "../data/schema";
import { MAX_MOD_REASON_LENGTH, MAX_MUTE_MINUTES } from "./modActions";
import { findTargetRooms, getRoomService, livekitRoomName } from "./livekit";
import { setVoiceServerMuted } from "./voicePresence";
import { invalidateUser } from "./userCache";

// A VC mute is a timeout that also takes the microphone: it sets the voice mute
// and the chat timeout together, and lifting either lifts both. The timeout's
// reason carries this prefix, which is both what the member sees and how a
// timeout is recognised as the chat half of a VC mute (a staff timeout that
// merely overlaps one is not touched).
export const VC_MUTE_PREFIX = "VC mute: ";
/** Anything longer than this is a permanent voice mute. */
export const MAX_VC_MUTE_MINUTES = 60 * 24 * 365;

export function vcMuteReason(reason: string): string {
  return `${VC_MUTE_PREFIX}${reason}`.slice(0, MAX_MOD_REASON_LENGTH + VC_MUTE_PREFIX.length);
}

export function isVcMuteReason(reason: string | null | undefined): boolean {
  return !!reason && reason.startsWith(VC_MUTE_PREFIX);
}

/** A voice mute with no end is permanent; one with an end holds until then. */
export function voiceMuteActive(
  row: { voiceMuted: boolean; voiceMutedUntil: string | null },
  now = Date.now(),
): boolean {
  if (!row.voiceMuted) return false;
  return row.voiceMutedUntil === null || new Date(row.voiceMutedUntil).getTime() > now;
}

/** Minutes of chat timeout that go with a VC mute: its own length, but chat
 * timeouts are capped, so a permanent (or very long) one gets the cap. */
export function chatMinutesFor(vcMinutes: number | null): number {
  return Math.min(vcMinutes ?? MAX_MUTE_MINUTES, MAX_MUTE_MINUTES);
}

/** Takes or gives back publish rights in every call they are in. Best effort:
 * the stored mute is what the next token is minted from, so a failure here
 * only delays the effect until they rejoin. Returns whether they were in a call. */
export async function setVoicePublish(userId: string, canPublish: boolean): Promise<boolean> {
  const svc = getRoomService();
  if (!svc) return false;
  try {
    const rooms = await findTargetRooms(svc, userId);
    for (const r of rooms) {
      await svc.updateParticipant(livekitRoomName(r), userId, undefined, {
        canPublish,
        canSubscribe: true,
        canPublishData: true,
      });
      setVoiceServerMuted(r, userId, !canPublish);
    }
    return rooms.length > 0;
  } catch (err) {
    console.warn("[voice] couldn't update publish rights", err);
    return false;
  }
}

/** Clears voice mutes whose time is up and gives those members their
 * microphone back. Called on a timer. */
export const dueVoiceMutes = (now: Date) =>
  db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.voiceMuted, true),
        // Keeps the query on users_voice_muted_until_idx; without it this is a scan of every account.
        isNotNull(users.voiceMutedUntil),
        lte(users.voiceMutedUntil, now.toISOString()),
      ),
    );

export async function expireVoiceMutes(now = new Date()): Promise<number> {
  const due = await dueVoiceMutes(now);
  for (const { id } of due) {
    await db
      .update(users)
      .set({ voiceMuted: false, voiceMutedUntil: null })
      .where(eq(users.id, id));
    invalidateUser(id);
    await setVoicePublish(id, true);
  }
  return due.length;
}
