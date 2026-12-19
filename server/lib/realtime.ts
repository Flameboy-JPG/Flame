import type { WebSocket } from "ws";


const subscribers = new Map<string, Set<WebSocket>>();

// Every socket that went through attachSocket, with its liveness flag and the
// teardown for each key it was attached under. One record per socket rather
// than one heartbeat timer per socket: at a few thousand connections the
// timers themselves were a measurable share of the event loop, and a timer
// that outlives its socket retains the Socket, IncomingMessage and _Reply
// behind it (the registry looked healthy while the heap held thousands of
// request objects and multiple GB of native buffers).
type Attached = { alive: boolean; cleanups: (() => void)[] };
const attached = new Map<WebSocket, Attached>();

/** Full teardown, falling back to a bare delete for a socket we never attached. */
function retire(ws: WebSocket, subs: Set<WebSocket>) {
  const rec = attached.get(ws);
  if (rec) runCleanups(ws, rec);
  else subs.delete(ws);
}

function runCleanups(ws: WebSocket, rec: Attached) {
  // Delete first: a cleanup can call back into retire() for the same socket.
  attached.delete(ws);
  presenceWatchers.delete(ws);
  for (const fn of rec.cleanups) fn();
}

// A socket whose outbound queue is this deep has not been drained for a long
// time (presence/typing frames are hundreds of bytes) and is effectively dead
// — a backgrounded tab, an asleep laptop, a proxy that stopped forwarding.
// ws.send() never fails on a full buffer; it just buffers in native memory,
// so without this cap one stalled client turns every broadcast into growth
// the JS heap census never sees. Terminate instead of close(): close() waits
// for the backlog to drain, terminate() drops the socket now.
const MAX_BUFFERED_BYTES = 1 * 1024 * 1024;

// Bun's ws shim can throw from terminate() if the peer closes between the
// ready-state check and the call. A missed heartbeat must only retire that
// socket; it must never take down the entire Fastify process.
function terminateSocket(ws: WebSocket) {
  try {
    ws.terminate();
  } catch {
    try {
      ws.close();
    } catch {
      // The peer is already gone.
    }
  }
}

/** Sends one frame to every socket in `subs`, evicting the ones that cannot take it. */
function sendToSet(subs: Set<WebSocket>, frame: string) {
  for (const ws of subs) {
    if (ws.readyState !== ws.OPEN) {
      retire(ws, subs);
      continue;
    }
    if (ws.bufferedAmount > MAX_BUFFERED_BYTES) {
      terminateSocket(ws);
      retire(ws, subs);
      continue;
    }
    try {
      ws.send(frame);
    } catch {
      retire(ws, subs);
    }
  }
}

function broadcastFrame(key: string, frame: string) {
  const subs = subscribers.get(key);
  if (!subs || subs.size === 0) return;
  sendToSet(subs, frame);
  if (subs.size === 0) subscribers.delete(key);
}

export function broadcast(key: string, payload: unknown) {
  broadcastFrame(key, JSON.stringify(payload));
}

/** One frame to every signed-in tab (each notify socket is keyed `user:<id>`). */
export function broadcastToSignedIn(payload: unknown) {
  const frame = JSON.stringify(payload);
  for (const key of [...subscribers.keys()]) if (key.startsWith("user:")) broadcastFrame(key, frame);
}

/** Fan out one payload without serializing it again for every target. */
export function broadcastMany(keys: Iterable<string>, payload: unknown) {
  const frame = JSON.stringify(payload);
  for (const key of keys) broadcastFrame(key, frame);
}

export function addSubscriber(key: string, ws: WebSocket) {
  let set = subscribers.get(key);
  if (!set) {
    set = new Set();
    subscribers.set(key, set);
  }
  set.add(ws);
}

export function removeSubscriber(key: string, ws: WebSocket) {
  const set = subscribers.get(key);
  if (!set) return;
  set.delete(ws);
  if (set.size === 0) subscribers.delete(key);
}


// An open socket is the fast path for presence, but it is not a reliable one:
// a backgrounded mobile tab, a sleeping laptop or a proxy idle-timeout closes
// the socket while the person is still very much using the site. So clients
// also POST /api/presence/heartbeat, and a recent heartbeat counts as online
// even with no socket attached.
const HEARTBEAT_TTL_MS = 45_000;
const lastSeen = new Map<string, number>();

/** Records a heartbeat. Returns true if this brought the user online. */
export function touchPresence(userId: string): boolean {
  const wasOnline = isUserOnline(userId);
  lastSeen.set(userId, Date.now());
  return !wasOnline;
}

/**
 * Stamps a heartbeat without reporting an edge. Used when a notify socket
 * closes: the person is usually still here (a reconnect, a tab switch), so
 * they stay online for the heartbeat TTL rather than flickering off and on.
 */
export function stampSeen(userId: string): void {
  lastSeen.set(userId, Date.now());
}

/** Removes heartbeat-only presence, used when an anonymous visitor signs in. */
export function clearPresence(actorId: string): boolean {
  return lastSeen.delete(actorId);
}

export function onlineUserIds(): string[] {
  const out = new Set<string>();
  for (const [key, set] of subscribers) {
    if (key.startsWith("user:") && set.size > 0) out.add(key.slice(5));
  }
  const cutoff = Date.now() - HEARTBEAT_TTL_MS;
  for (const [userId, at] of lastSeen) {
    if (at >= cutoff) {
      if (!userId.startsWith("anon:")) out.add(userId);
    }
    else lastSeen.delete(userId);
  }
  return [...out];
}

/** Counts signed-in users and anonymous visitors without allocating an id list. */
export function countOnline(): number {
  const cutoff = Date.now() - HEARTBEAT_TTL_MS;
  let total = 0;
  for (const [userId, at] of lastSeen) {
    if (at >= cutoff) total++;
    else lastSeen.delete(userId);
  }
  for (const [key, set] of subscribers) {
    if (!key.startsWith("user:") || set.size === 0) continue;
    if (!lastSeen.has(key.slice(5))) total++;
  }
  return total;
}

export function isUserOnline(userId: string): boolean {
  const set = subscribers.get(`user:${userId}`);
  if (set && set.size > 0) return true;
  const seen = lastSeen.get(userId);
  return seen !== undefined && Date.now() - seen < HEARTBEAT_TTL_MS;
}

// Idle is per socket, not per user: a tab left open on a desk must not turn
// someone idle while they type on their phone. Sockets that never report
// (the chat page's own notify socket, old clients) are skipped rather than
// read as active, or nobody on the chat page could ever go idle.
const socketIdle = new WeakMap<WebSocket, boolean>();

export function setSocketIdle(ws: WebSocket, idle: boolean) {
  socketIdle.set(ws, idle);
}

export function isUserIdle(userId: string): boolean {
  const set = subscribers.get(`user:${userId}`);
  if (!set) return false;
  let reported = false;
  for (const ws of set) {
    const idle = socketIdle.get(ws);
    if (idle === false) return false;
    if (idle) reported = true;
  }
  return reported;
}

export function idleUserIds(online: string[]): string[] {
  return online.filter(isUserIdle);
}


/** Diagnostic counts for /api/system/memory. Cheap: just map sizes. */
export function realtimeStats() {
  let sockets = 0;
  let bufferedKb = 0;
  for (const set of subscribers.values()) {
    sockets += set.size;
    for (const ws of set) bufferedKb += ws.bufferedAmount || 0;
  }
  return {
    keys: subscribers.size,
    sockets,
    // Must stay close to `sockets`. A gap that grows means attached records
    // are outliving their sockets and retaining the request objects behind them.
    liveHeartbeats: attached.size,
    heartbeats: lastSeen.size,
    bufferedKb: Math.round(bufferedKb / 1024),
    presenceWatchers: presenceWatchers.size,
    presenceFlushes,
    presenceFrames,
  };
}

// ---------------------------------------------------------------------------
// Presence deltas
//
// Only the chat page renders who is online, so only sockets that ask for it
// receive deltas: a notify socket sends the text frame {"sub":"presence"} to
// opt in and {"unsub":"presence"} to opt back out (see subscribePresence). Sending every join and leave to every open
// socket made the cost of one person arriving O(online users), and the cost of
// a restart -- everyone reconnecting at once -- O(online users squared).
const presenceWatchers = new Set<WebSocket>();
let announcedOnline = new Set<string>();
let announcedIdle = new Set<string>();
let presenceFlushes = 0;
let presenceFrames = 0;

// Above this many transitions in one flush the delta is bigger than the
// snapshot it is updating; tell watchers to refetch instead.
const PRESENCE_RESYNC_ABOVE = 500;

// For the first stretch after boot the process has no idea who was online
// before it restarted, so every reconnect would be announced as a fresh
// arrival to every watcher. Clients fetch a snapshot when their socket opens,
// which already covers that window.
const BOOT_QUIET_MS = 30_000;
let quietUntil = Date.now() + BOOT_QUIET_MS;

/** Test hook: skip the boot warm-up so deltas flow immediately. */
export function endPresenceWarmup() {
  quietUntil = 0;
}

// Rows for `joined`, so watchers can draw a newcomer without every one of them
// asking /api/members/brief in the same second. Set by the presence routes,
// which keeps this module free of the database and its tests synchronous.
let presenceEnricher: ((ids: string[]) => Promise<unknown[]>) | null = null;
// Each enriched send waits for the one before: a quick "left" must never reach
// clients ahead of the slower "joined" it follows.
let presenceSends: Promise<void> = Promise.resolve();

export function setPresenceEnricher(fn: typeof presenceEnricher) {
  presenceEnricher = fn;
}

export function subscribePresence(ws: WebSocket) {
  if (!attached.has(ws)) return;
  presenceWatchers.add(ws);
}

/**
 * The socket stays open for pings; it just stops being a presence watcher.
 * Deltas sent meanwhile are gone, so whoever subscribes again refetches.
 */
export function unsubscribePresence(ws: WebSocket) {
  presenceWatchers.delete(ws);
}

export function broadcastPresence() {
  const onlineIds = onlineUserIds();
  const online = new Set(onlineIds);
  const idleNow = new Set(idleUserIds(onlineIds));
  if (Date.now() < quietUntil) {
    announcedOnline = online;
    announcedIdle = idleNow;
    return;
  }
  const joined = [...online].filter((id) => !announcedOnline.has(id));
  const left = [...announcedOnline].filter((id) => !online.has(id));
  const idle = [...idleNow].filter((id) => !announcedIdle.has(id));
  const active = [...announcedIdle].filter((id) => !idleNow.has(id));
  announcedOnline = online;
  announcedIdle = idleNow;
  const changes = joined.length + left.length + idle.length + active.length;
  if (changes === 0) return;
  presenceFlushes++;
  if (presenceWatchers.size === 0) return;

  // Clients fetch one full snapshot when their socket opens. Subsequent
  // changes are deltas, keeping presence traffic O(watchers) per flush
  // instead of O(online users) per transition.
  const resync = changes > PRESENCE_RESYNC_ABOVE;
  const send = (users?: unknown[]) => {
    const frame = resync
      ? JSON.stringify({ type: "presence_resync" })
      : JSON.stringify({
          type: "presence_delta",
          joined,
          left,
          ...(idle.length ? { idle } : {}),
          ...(active.length ? { active } : {}),
          // Present (even empty) means the server enriched it: no client fallback.
          ...(users ? { users } : {}),
        });
    presenceFrames += presenceWatchers.size;
    sendToSet(presenceWatchers, frame);
  };
  const enrich = presenceEnricher;
  if (!enrich) return send();
  presenceSends = presenceSends
    .then(async () => {
      let users: unknown[] | undefined;
      if (!resync && joined.length) {
        try {
          users = await enrich(joined);
        } catch {
          // A bare delta; clients fall back to asking for the rows themselves.
        }
      }
      send(users);
    })
    // A rejected link would stall every later send.
    .catch((err) => console.error("[presence] delta send failed", err));
}

/** One frame to every presence watcher; for state the chat sidebar renders. */
export function broadcastToPresenceWatchers(payload: unknown) {
  if (presenceWatchers.size === 0) return;
  sendToSet(presenceWatchers, JSON.stringify(payload));
}

// Joins and leaves arrive in bursts (a tab close drops three sockets, a
// restart reconnects everyone), so callers schedule a flush rather than
// broadcasting inline and the burst collapses into one delta.
const PRESENCE_DEBOUNCE_MS = 2_000;
let presenceTimer: ReturnType<typeof setTimeout> | null = null;

export function schedulePresenceBroadcast() {
  if (presenceTimer) return;
  presenceTimer = setTimeout(() => {
    presenceTimer = null;
    broadcastPresence();
  }, PRESENCE_DEBOUNCE_MS);
  presenceTimer.unref?.();
}

// Heartbeats expire on a timer rather than on an event, so nothing else would
// ever announce that someone dropped off. Sweeping on a fixed interval and
// pushing only on an actual change keeps the "went offline" edge live without
// waiting for a client to poll.
const presenceSweep = setInterval(() => {
  broadcastPresence();
}, 15_000);
presenceSweep.unref?.();

// ---------------------------------------------------------------------------
// Liveness
//
// One sweep for every socket instead of one interval per socket. A socket
// that has not answered the previous ping by the next sweep is gone: a
// backgrounded tab, a proxy that dropped the connection without a FIN.
const PING_INTERVAL_MS = 25_000;

/** One liveness pass over every attached socket. Exported for tests. */
export function sweepHeartbeats() {
  for (const [ws, rec] of attached) {
    if (!rec.alive) {
      terminateSocket(ws);
      runCleanups(ws, rec);
      continue;
    }
    rec.alive = false;
    try {
      ws.ping();
    } catch {
      terminateSocket(ws);
      runCleanups(ws, rec);
    }
  }
}

const heartbeatSweep = setInterval(sweepHeartbeats, PING_INTERVAL_MS);
heartbeatSweep.unref?.();

/**
 * Closes every attached socket with the given code. 1012 ("service restart")
 * tells clients to reconnect with a spread-out delay rather than the
 * immediate retry they use for an unexpected drop.
 */
export function closeAllSockets(code: number, reason: string) {
  for (const [ws, rec] of attached) {
    try {
      ws.close(code, reason);
    } catch {
      terminateSocket(ws);
    }
    runCleanups(ws, rec);
  }
}

export function attachSocket(
  ws: WebSocket,
  key: string,
  opts: { onClose?: () => void } = {},
) {
  if (ws.readyState !== ws.OPEN) {
    
    opts.onClose?.();
    return;
  }
  addSubscriber(key, ws);

  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    removeSubscriber(key, ws);
    opts.onClose?.();
  };

  // A socket can legitimately be attached under more than one key; chain
  // rather than overwrite, so evicting it from one set still tears down
  // everything. Listeners are only registered on the first attach.
  const existing = attached.get(ws);
  if (existing) {
    existing.cleanups.push(cleanup);
    return;
  }
  const rec: Attached = { alive: true, cleanups: [cleanup] };
  attached.set(ws, rec);

  ws.on("pong", () => {
    rec.alive = true;
  });
  const onGone = () => {
    if (attached.get(ws) === rec) runCleanups(ws, rec);
  };
  ws.on("close", onGone);
  ws.on("error", onGone);
}
