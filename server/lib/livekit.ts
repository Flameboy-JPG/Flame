import { eq } from "drizzle-orm";
import { RoomServiceClient } from "livekit-server-sdk";
import { db } from "../data/db";
import { channels } from "../data/schema";
import { leaveVoicePresence } from "./voicePresence";

// LiveKit room names are namespaced so they can't collide with cherri-v2's
// rooms on the same shared LiveKit instance (it uses bare channel names /
// conversation ids as room names).
export const livekitRoomName = (room: string) => `v3-channel-${room}`;

// Server-side LiveKit URL is HTTP(S); LIVEKIT_URL is usually wss:// for
// the browser, so translate the scheme when it looks like a websocket URL.
function getLiveKitServerUrl(): string | null {
  const raw = process.env.LIVEKIT_SERVER_URL || process.env.LIVEKIT_URL;
  if (!raw) return null;
  if (/^wss:\/\//i.test(raw)) return raw.replace(/^wss:/i, "https:");
  if (/^ws:\/\//i.test(raw)) return raw.replace(/^ws:/i, "http:");
  return raw;
}

export function getRoomService(): RoomServiceClient | null {
  const url = getLiveKitServerUrl();
  const apiKey = process.env.LIVEKIT_API_KEY;
  const apiSecret = process.env.LIVEKIT_API_SECRET;
  if (!url || !apiKey || !apiSecret) return null;
  return new RoomServiceClient(url, apiKey, apiSecret);
}

// Voice channels change when a manager makes one, not per request.
const VOICE_CHANNELS_TTL_MS = 60_000;
let voiceChannelCache: { at: number; names: string[] } | null = null;
export async function voiceChannelNames(): Promise<string[]> {
  if (voiceChannelCache && Date.now() - voiceChannelCache.at < VOICE_CHANNELS_TTL_MS)
    return voiceChannelCache.names;
  const rows = await db
    .select({ name: channels.name })
    .from(channels)
    .where(eq(channels.kind, "voice"));
  voiceChannelCache = { at: Date.now(), names: rows.map((c) => c.name) };
  return voiceChannelCache.names;
}

// The rooms come from LiveKit itself: the in-memory roster lags (a closed
// tab lingers 45s, a restart empties it), and trusting it sent requests to a
// room the user had left, which LiveKit refused.
export async function findTargetRooms(
  svc: RoomServiceClient,
  targetUserId: string,
): Promise<string[]> {
  const found: string[] = [];
  for (const name of await voiceChannelNames()) {
    try {
      await svc.getParticipant(livekitRoomName(name), targetUserId);
      found.push(name);
    } catch {
      // getParticipant throws when the room or participant doesn't exist.
    }
  }
  return found;
}

/** Pulls a kicked, banned or timed-out user out of every call. The client
 * leaves on its own when told, which a modified one never does. Best effort:
 * voice being down or unconfigured must not fail the moderation action. */
export async function removeFromVoice(userId: string): Promise<void> {
  const svc = getRoomService();
  if (!svc) return;
  try {
    for (const room of await findTargetRooms(svc, userId)) {
      await svc.removeParticipant(livekitRoomName(room), userId);
      leaveVoicePresence(room, userId);
    }
  } catch (err) {
    console.warn("[livekit] removing a moderated user from voice failed", err);
  }
}
