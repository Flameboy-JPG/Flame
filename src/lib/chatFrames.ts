// What the chat stream does to the loaded message list, kept apart from the
// page so one frame arriving live and a run of frames held back while the
// page was off screen go through the very same steps.

// Caps how many messages stay mounted in the DOM during a long-lived session.
// Trimming drops the oldest end only — if the user scrolls back up past the
// trim point, the scroll-triggered loadOlder() pagination re-fetches that
// history from the server, so nothing is permanently lost, just re-fetched.
export const MAX_MESSAGES_IN_MEMORY = 400;

// How many frames a page that is off screen holds before applying them where
// it stands. A first page of history is this many rows, so coming back never
// mounts more in one commit than opening a channel does (several hundred at
// once is what a Chromebook chokes on), and the buffer cannot grow all day.
export const HELD_FRAMES_MAX = 50;

/** The fields of a message row the stream can touch; the page's type is wider. */
export interface FrameMessage {
  id: number;
  content: string;
  editedAt?: string | null;
  linkCheckJson?: string | null;
  casinoJson?: string | null;
  playJson?: string | null;
  reactions?: unknown;
}

export function appendMessage<M extends { id: number }>(prev: M[], msg: M): M[] {
  if (prev.some((m) => m.id === msg.id)) return prev;
  const next = [...prev, msg];
  return next.length > MAX_MESSAGES_IN_MEMORY
    ? next.slice(next.length - MAX_MESSAGES_IN_MEMORY)
    : next;
}

/**
 * The list after one stream frame: a new row, or a reaction, edit or delete
 * of a loaded one. Safe to run over the same frame twice.
 *
 * A frame about a message outside the loaded window must hand back `prev`
 * itself: map/filter always build a new array, and a new array re-renders the
 * whole chat for a change nobody can see.
 */
export function applyStreamFrame<M extends FrameMessage>(prev: M[], frame: object): M[] {
  const f = frame as Partial<M> & { type?: string; messageId?: number };
  if (f.type === "reaction")
    return !prev.some((m) => m.id === f.messageId)
      ? prev
      : prev.map((m) => (m.id === f.messageId ? { ...m, reactions: f.reactions } : m));
  if (f.type === "edit")
    return !prev.some((m) => m.id === f.messageId)
      ? prev
      : prev.map((m) =>
          m.id === f.messageId
            ? {
                ...m,
                content: f.content ?? m.content,
                editedAt: f.editedAt ?? new Date().toISOString(),
                // A /check card resolving from loading to result rides
                // the same edit event.
                linkCheckJson: f.linkCheckJson ?? m.linkCheckJson,
              }
            : m,
        );
  // Not an edit: editedAt stays put or every card reads "(edited)". Frames
  // repeat (crash sends one a second), so an unchanged view keeps the same
  // array and nothing re-renders.
  if (f.type === "casino") {
    if (typeof f.casinoJson !== "string") return prev;
    const i = prev.findIndex((m) => m.id === f.messageId);
    if (i === -1 || prev[i].casinoJson === f.casinoJson) return prev;
    const next = prev.slice();
    next[i] = { ...prev[i], casinoJson: f.casinoJson };
    return next;
  }
  // The same for a Playables card: a live match rewrites it, and it was never edited.
  if (f.type === "play") {
    if (typeof f.playJson !== "string") return prev;
    const i = prev.findIndex((m) => m.id === f.messageId);
    if (i === -1 || prev[i].playJson === f.playJson) return prev;
    const next = prev.slice();
    next[i] = { ...prev[i], playJson: f.playJson };
    return next;
  }
  if (f.type === "delete")
    return prev.some((m) => m.id === f.messageId) ? prev.filter((m) => m.id !== f.messageId) : prev;
  // Every message row has a numeric id. A frame type this client does not
  // know yet used to fall through to here and be appended as a message with
  // no id or text.
  if (typeof f.id !== "number") return prev;
  return appendMessage(prev, frame as M);
}

/**
 * What a stream frame is for: "list" changes the message list (see
 * applyStreamFrame), "poll" nudges a poll card, null is neither. Heartbeats
 * and frame types this client does not know are null, so they cost no state
 * update and take no place among the held frames.
 */
export function frameKind(frame: object): "list" | "poll" | null {
  const { type, id, pollId } = frame as { type?: unknown; id?: unknown; pollId?: unknown };
  if (type === "reaction" || type === "edit" || type === "delete" || type === "casino" || type === "play") return "list";
  if (type === "poll_update" && pollId) return "poll";
  return typeof id === "number" ? "list" : null;
}

/**
 * Holds stream frames back while the page is off screen and hands them to
 * `apply` as one run, in the order they came, when it is shown again.
 * Shown, each frame is applied as it arrives.
 *
 * Every frame goes through the same queue, shown or not, so a frame arriving
 * as the page comes back can never land ahead of older ones still waiting.
 */
export function createFrameHold(apply: (frames: object[]) => void) {
  let shown = true;
  let held: object[] = [];
  const flush = () => {
    if (!held.length) return;
    const frames = held;
    held = [];
    apply(frames);
  };
  return {
    take(frame: object) {
      if (!frameKind(frame)) return;
      held.push(frame);
      // ponytail: a full buffer is applied where it stands, hidden or not,
      // rather than trimmed: no rule is needed for which frames are safe to
      // drop, at the price of one hidden render per HELD_FRAMES_MAX frames.
      if (shown || held.length >= HELD_FRAMES_MAX) flush();
    },
    /** Applies what is held now, hidden or not. */
    flush,
    /** Forgets what is held: it belonged to a room that has been left. */
    clear() {
      held = [];
    },
    setShown(next: boolean) {
      shown = next;
      if (next) flush();
    },
  };
}

/** How many rows are newer than `lastId`: what a batch adds to "missed". */
export function countNewerThan(list: { id: number }[], lastId: number): number {
  let n = 0;
  for (const m of list) if (m.id > lastId) n++;
  return n;
}
