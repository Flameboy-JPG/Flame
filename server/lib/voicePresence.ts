import { broadcastToPresenceWatchers } from "./realtime";

export type VoiceParticipant = {
  userId: string;
  username: string;
  pfp: string;
  /** A moderator revoked their publish permission. */
  serverMuted: boolean;
};

type Entry = VoiceParticipant & { lastSeen: number };

// Voice presence is ephemeral by nature (who's in a call right now), so it's
// kept purely in memory rather than persisted — a DB round trip per
// join/leave/heartbeat would be pure overhead for state nobody needs after
// the process restarts. Keyed by LiveKit room name (e.g. "channel:general",
// "dm:<conversationId>").
const rooms = new Map<string, Map<string, Entry>>();

const STALE_AFTER_MS = 45_000;
const SWEEP_INTERVAL_MS = 15_000;

// The chat sidebar used to poll /api/voice/rooms every 6 seconds per tab to
// notice a join or leave. Now every change goes to the presence watchers (the
// same sockets that take presence deltas), one frame per second at most,
// whatever the churn. A bare nudge made every open chat tab refetch at once,
// so rooms everyone may see carry their roster in the frame.
const NOTIFY_DEBOUNCE_MS = 1_000;
let notifyTimer: ReturnType<typeof setTimeout> | null = null;
const changedRooms = new Set<string>();
// Which rooms every signed-in user may see. Set by the voice routes so this
// module stays free of the channel tables; until then no roster is pushed.
let openRooms: (names: string[]) => Promise<Set<string>> = async () => new Set();

export function setOpenVoiceRooms(fn: typeof openRooms) {
  openRooms = fn;
}

/** The voice_rooms_changed payload. Exported for the test. */
export async function voiceRoomsChanged(names: string[]) {
  let open = new Set<string>();
  try {
    open = await openRooms(names);
  } catch {
    // Names only: tabs that list a room refetch it through the per-user filter.
  }
  return {
    type: "voice_rooms_changed" as const,
    // A restricted room is only a name: just the tabs that list it refetch,
    // through the per-user filter in /api/voice/rooms.
    rooms: names.map((name) => (open.has(name) ? { name, participants: snapshot(name) } : { name })),
  };
}

function notifyChanged(roomName: string) {
  changedRooms.add(roomName);
  if (notifyTimer) return;
  notifyTimer = setTimeout(() => {
    notifyTimer = null;
    const names = [...changedRooms];
    changedRooms.clear();
    void voiceRoomsChanged(names).then(broadcastToPresenceWatchers);
  }, NOTIFY_DEBOUNCE_MS);
  notifyTimer.unref?.();
}

function snapshot(roomName: string): VoiceParticipant[] {
  const room = rooms.get(roomName);
  if (!room) return [];
  return [...room.values()].map((e) => ({
    userId: e.userId,
    username: e.username,
    pfp: e.pfp,
    serverMuted: e.serverMuted,
  }));
}

export function joinVoicePresence(
  roomName: string,
  participant: Omit<VoiceParticipant, "serverMuted"> & { serverMuted?: boolean },
) {
  let room = rooms.get(roomName);
  if (!room) {
    room = new Map();
    rooms.set(roomName, room);
  }
  // The caller passes the stored mute (users.voice_muted); without one a
  // rejoin keeps what the roster already had.
  const serverMuted =
    participant.serverMuted ?? room.get(participant.userId)?.serverMuted ?? false;
  room.set(participant.userId, { ...participant, serverMuted, lastSeen: Date.now() });
  notifyChanged(roomName);
}

/** Called periodically by connected clients so a crashed tab gets swept instead of lingering forever. */
export function heartbeatVoicePresence(roomName: string, userId: string): boolean {
  const room = rooms.get(roomName);
  const entry = room?.get(userId);
  if (!entry) return false;
  entry.lastSeen = Date.now();
  return true;
}

export function leaveVoicePresence(roomName: string, userId: string) {
  const room = rooms.get(roomName);
  if (!room || !room.delete(userId)) return;
  if (room.size === 0) rooms.delete(roomName);
  notifyChanged(roomName);
}

/** Records a moderator's server mute so the roster shows it and the menu offers the reverse. */
export function setVoiceServerMuted(roomName: string, userId: string, muted: boolean): boolean {
  const entry = rooms.get(roomName)?.get(userId);
  if (!entry) return false;
  entry.serverMuted = muted;
  notifyChanged(roomName);
  return true;
}

export function getVoiceParticipants(roomName: string): VoiceParticipant[] {
  return snapshot(roomName);
}

const sweep = setInterval(() => {
  const now = Date.now();
  for (const [roomName, room] of rooms) {
    for (const [userId, entry] of room) {
      if (now - entry.lastSeen > STALE_AFTER_MS) {
        room.delete(userId);
        notifyChanged(roomName);
      }
    }
    if (room.size === 0) rooms.delete(roomName);
  }
}, SWEEP_INTERVAL_MS);
sweep.unref?.();

/** Diagnostic sizes for /api/system/memory. */
export function voiceStats() {
  let occupants = 0;
  for (const r of rooms.values()) occupants += r.size;
  return { rooms: rooms.size, occupants };
}
