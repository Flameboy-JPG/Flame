import { broadcast } from "./realtime";

// One frame per room per interval however many people are typing. A frame per
// ping made ten typers in a 1,000-socket room 4,000 sends a second.
export const TYPING_FRAME_INTERVAL_MS = 1000;

// The client pings every 2.5 s while typing and drops a name 3 s after the
// last frame that carried it. A ping that lands just behind a frame waits up
// to a second for the next one, which stretches that gap to 3.5 s and makes
// the name blink. So a frame carries everyone who pinged in the last 3 s: the
// typer who is about to be delayed was already named in the frame that delays
// them. Longer than this and a name outlives its typer for no reason.
export const TYPING_HOLD_MS = 3000;

export type TypingFrame = {
  type: "typing";
  users: { userId: string; username: string }[];
  // One of `users`, for builds published before the batched frame. They read
  // a single typer from here and ignore the list, and a copy of the app on a
  // CDN or in a bucket keeps running long after a deploy. Without it they
  // never show anyone typing.
  userId: string;
  username: string;
};

// Method syntax on purpose: it lets the global clearTimeout, which only takes
// its own timer type, stand in for one that takes whatever setTimeout returned.
type Clock = {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
};

type Room = {
  typers: Map<string, { username: string; at: number }>;
  sentAt: number;
  // A ping has arrived that no frame has carried yet.
  pending: boolean;
  timer: unknown;
  // Frames sent, which picks the typer an old build is shown.
  turn: number;
};

const realClock: Clock = {
  now: Date.now,
  setTimeout: (fn, ms) => {
    const timer = setTimeout(fn, ms);
    timer.unref?.();
    return timer;
  },
  clearTimeout,
};

export function createTypingBatcher(
  send: (room: string, frame: TypingFrame) => void,
  clock: Clock = realClock,
) {
  const rooms = new Map<string, Room>();

  function flush(name: string, room: Room) {
    const now = clock.now();
    const users: TypingFrame["users"] = [];
    for (const [userId, typer] of room.typers) {
      if (now - typer.at > TYPING_HOLD_MS) room.typers.delete(userId);
      else users.push({ userId, username: typer.username });
    }
    if (room.pending && users.length > 0) {
      // A different one each frame. An old build holds a name for 3 s, so with
      // a few typers it ends up showing all of them, and it skips a frame that
      // names itself, so the same one every time would show its owner nobody.
      const shown = users[room.turn++ % users.length];
      send(name, { type: "typing", users, userId: shown.userId, username: shown.username });
      room.sentAt = now;
    }
    room.pending = false;
    if (room.typers.size === 0) {
      rooms.delete(name);
      return;
    }
    // Keeps ticking, without sending, until the last typer has aged out, so a
    // room nobody types in again does not sit in the map forever.
    room.timer = clock.setTimeout(
      () => flush(name, room),
      TYPING_FRAME_INTERVAL_MS,
    );
  }

  return {
    ping(name: string, userId: string, username: string) {
      let room = rooms.get(name);
      if (!room) {
        room = { typers: new Map(), sentAt: -Infinity, pending: false, timer: null, turn: 0 };
        rooms.set(name, room);
      }
      const now = clock.now();
      room.typers.set(userId, { username, at: now });
      room.pending = true;
      // The timer armed by that frame sends this one.
      if (now - room.sentAt < TYPING_FRAME_INTERVAL_MS) return;
      // A quiet room sends at once: a lone typer's frames then stay exactly as
      // far apart as their pings, with no batching delay to eat the margin.
      clock.clearTimeout(room.timer);
      flush(name, room);
    },
    /** Their message has landed: no later frame may still call them typing. */
    stop(name: string, userId: string) {
      rooms.get(name)?.typers.delete(userId);
    },
    roomCount: () => rooms.size,
  };
}

export const typing = createTypingBatcher(broadcast);
