/**
 * Regression tests for websocket teardown.
 *
 * The leak these cover: broadcast() evicted dead sockets with a bare
 * subs.delete(), which dropped the registry entry but left the heartbeat
 * interval scheduled. That interval closes over the socket, so the underlying
 * Socket/IncomingMessage/_Reply stayed reachable forever -- invisible to
 * realtimeStats().sockets (which looked healthy) and to every JS memory metric
 * (Bun reports arrayBuffers as 0), while RSS climbed into the gigabytes.
 *
 * liveHeartbeats is the assertion that matters: it must come back to zero.
 */

import { expect, test, beforeEach } from "bun:test";
import {
  addSubscriber,
  attachSocket,
  broadcast,
  broadcastMany,
  broadcastPresence,
  clearPresence,
  closeAllSockets,
  countOnline,
  endPresenceWarmup,
  idleUserIds,
  isUserIdle,
  isUserOnline,
  onlineUserIds,
  realtimeStats,
  setPresenceEnricher,
  setSocketIdle,
  stampSeen,
  subscribePresence,
  sweepHeartbeats,
  touchPresence,
  unsubscribePresence,
} from "./realtime";

type Handler = (...args: unknown[]) => void;

class FakeSocket {
  OPEN = 1 as const;
  readyState: number = 1;
  bufferedAmount = 0;
  terminated = false;
  sent: string[] = [];
  private handlers = new Map<string, Handler[]>();

  on(event: string, cb: Handler) {
    const list = this.handlers.get(event) ?? [];
    list.push(cb);
    this.handlers.set(event, list);
    return this;
  }
  emit(event: string) {
    for (const cb of this.handlers.get(event) ?? []) cb();
  }
  send(frame: string) {
    this.sent.push(frame);
  }
  pinged = 0;
  closedWith: number | null = null;
  ping() {
    this.pinged++;
  }
  terminate() {
    this.terminated = true;
    this.readyState = 3;
  }
  close(code?: number) {
    this.closedWith = code ?? null;
    this.readyState = 3;
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const asWs = (s: FakeSocket) => s as any;

let n = 0;
const freshKey = () => `test:${n++}`;

beforeEach(() => {
  // Drain anything a previous test left attached.
  expect(realtimeStats().liveHeartbeats).toBe(0);
  setPresenceEnricher(null);
});

test("a normal close tears down the heartbeat", () => {
  const key = freshKey();
  const ws = new FakeSocket();
  attachSocket(asWs(ws), key);

  expect(realtimeStats().liveHeartbeats).toBe(1);
  expect(realtimeStats().sockets).toBe(1);

  ws.emit("close");

  expect(realtimeStats().liveHeartbeats).toBe(0);
  expect(realtimeStats().sockets).toBe(0);
});

test("broadcast evicting a non-OPEN socket clears its heartbeat", () => {
  const key = freshKey();
  const ws = new FakeSocket();
  attachSocket(asWs(ws), key);
  expect(realtimeStats().liveHeartbeats).toBe(1);

  // The socket dies without ever emitting 'close' -- the case terminateSocket
  // swallows, and the one that used to leak the interval.
  ws.readyState = 3;
  broadcast(key, { type: "ping" });

  expect(realtimeStats().sockets).toBe(0);
  expect(realtimeStats().liveHeartbeats).toBe(0);
});

test("broadcast evicting an over-buffered socket clears its heartbeat", () => {
  const key = freshKey();
  const ws = new FakeSocket();
  attachSocket(asWs(ws), key);

  ws.bufferedAmount = 2 * 1024 * 1024; // past MAX_BUFFERED_BYTES
  broadcast(key, { type: "ping" });

  expect(ws.terminated).toBe(true);
  expect(realtimeStats().sockets).toBe(0);
  expect(realtimeStats().liveHeartbeats).toBe(0);
});

test("broadcast evicting on send failure clears its heartbeat", () => {
  const key = freshKey();
  const ws = new FakeSocket();
  ws.send = () => {
    throw new Error("socket gone");
  };
  attachSocket(asWs(ws), key);

  broadcast(key, { type: "ping" });

  expect(realtimeStats().sockets).toBe(0);
  expect(realtimeStats().liveHeartbeats).toBe(0);
});

test("teardown is idempotent across close, error and eviction", () => {
  const key = freshKey();
  const ws = new FakeSocket();
  attachSocket(asWs(ws), key);

  ws.readyState = 3;
  broadcast(key, { type: "ping" });
  ws.emit("close");
  ws.emit("error");

  expect(realtimeStats().liveHeartbeats).toBe(0);
});

test("onClose fires exactly once when eviction beats the close event", () => {
  const key = freshKey();
  const ws = new FakeSocket();
  let closes = 0;
  attachSocket(asWs(ws), key, { onClose: () => closes++ });

  ws.readyState = 3;
  broadcast(key, { type: "ping" });
  ws.emit("close");

  expect(closes).toBe(1);
});

test("a socket never attached is still evicted from the registry", () => {
  const key = freshKey();
  const ws = new FakeSocket();
  addSubscriber(key, asWs(ws)); // registered without attachSocket
  ws.readyState = 3;

  broadcast(key, { type: "ping" });

  expect(realtimeStats().sockets).toBe(0);
});

test("live sockets survive a broadcast that evicts a dead peer", () => {
  const key = freshKey();
  const dead = new FakeSocket();
  const alive = new FakeSocket();
  attachSocket(asWs(dead), key);
  attachSocket(asWs(alive), key);

  dead.readyState = 3;
  broadcast(key, { type: "hello" });

  expect(alive.sent.length).toBe(1);
  expect(realtimeStats().sockets).toBe(1);
  expect(realtimeStats().liveHeartbeats).toBe(1);

  alive.emit("close");
  expect(realtimeStats().liveHeartbeats).toBe(0);
});

test("broadcastMany fans one payload out to each target", () => {
  const firstKey = freshKey();
  const secondKey = freshKey();
  const first = new FakeSocket();
  const second = new FakeSocket();
  attachSocket(asWs(first), firstKey);
  attachSocket(asWs(second), secondKey);

  broadcastMany([firstKey, secondKey], { type: "presence", users: ["1", "2"] });

  expect(first.sent).toEqual(second.sent);
  expect(first.sent).toHaveLength(1);
  first.emit("close");
  second.emit("close");
});

test("presence deltas go only to sockets that subscribed", () => {
  endPresenceWarmup();
  broadcastPresence(); // settle whatever earlier tests left online
  const watcher = new FakeSocket();
  const bystander = new FakeSocket();
  attachSocket(asWs(watcher), "user:presence-first");
  attachSocket(asWs(bystander), "user:presence-second");
  subscribePresence(asWs(watcher));

  broadcastPresence();
  expect(JSON.parse(watcher.sent.at(-1) ?? "{}")).toEqual({
    type: "presence_delta",
    joined: ["presence-first", "presence-second"],
    left: [],
  });
  expect(bystander.sent).toHaveLength(0);

  watcher.sent.length = 0;
  bystander.emit("close");
  broadcastPresence();
  expect(JSON.parse(watcher.sent.at(-1) ?? "{}")).toEqual({
    type: "presence_delta",
    joined: [],
    left: ["presence-second"],
  });

  watcher.emit("close");
  broadcastPresence();
  expect(realtimeStats().presenceWatchers).toBe(0);
});

test("an unsubscribed socket stops getting presence but stays attached", () => {
  endPresenceWarmup();
  broadcastPresence();
  const key = "user:unsub-watcher";
  const watcher = new FakeSocket();
  attachSocket(asWs(watcher), key);
  subscribePresence(asWs(watcher));
  broadcastPresence();
  const before = realtimeStats().presenceWatchers;
  watcher.sent.length = 0;

  unsubscribePresence(asWs(watcher));
  unsubscribePresence(asWs(watcher)); // a repeat is not an error
  expect(realtimeStats().presenceWatchers).toBe(before - 1);
  touchPresence("unsub-arrival");
  broadcastPresence();
  expect(watcher.sent).toHaveLength(0);

  // Still the user's notify socket: pings and wallet events keep arriving.
  broadcast(key, { type: "mention" });
  expect(watcher.sent).toEqual(['{"type":"mention"}']);

  watcher.sent.length = 0;
  subscribePresence(asWs(watcher));
  touchPresence("unsub-arrival-2");
  broadcastPresence();
  expect(JSON.parse(watcher.sent.at(-1) ?? "{}").joined).toEqual(["unsub-arrival-2"]);

  clearPresence("unsub-arrival");
  clearPresence("unsub-arrival-2");
  watcher.emit("close");
  broadcastPresence();
});

test("a burst of transitions collapses into one delta", () => {
  endPresenceWarmup();
  broadcastPresence();
  const watcher = new FakeSocket();
  attachSocket(asWs(watcher), "user:burst-watcher");
  subscribePresence(asWs(watcher));
  broadcastPresence();
  watcher.sent.length = 0;

  const ids: string[] = [];
  for (let i = 0; i < 50; i++) {
    const id = `burst-${i}`;
    ids.push(id);
    touchPresence(id);
  }
  broadcastPresence();

  expect(watcher.sent).toHaveLength(1);
  const frame = JSON.parse(watcher.sent[0]);
  expect(frame.type).toBe("presence_delta");
  expect(frame.joined).toEqual(ids);

  for (const id of ids) clearPresence(id);
  watcher.emit("close");
  broadcastPresence();
});

test("a delta larger than the resync threshold becomes a resync", () => {
  endPresenceWarmup();
  broadcastPresence();
  const watcher = new FakeSocket();
  attachSocket(asWs(watcher), "user:resync-watcher");
  subscribePresence(asWs(watcher));
  broadcastPresence();
  watcher.sent.length = 0;

  const ids: string[] = [];
  for (let i = 0; i < 600; i++) {
    const id = `resync-${i}`;
    ids.push(id);
    touchPresence(id);
  }
  broadcastPresence();
  expect(JSON.parse(watcher.sent.at(-1) ?? "{}")).toEqual({ type: "presence_resync" });

  for (const id of ids) clearPresence(id);
  watcher.emit("close");
  broadcastPresence();
});

test("a user is idle only once every socket that reports says so", () => {
  endPresenceWarmup();
  broadcastPresence();
  const watcher = new FakeSocket();
  const phone = new FakeSocket();
  const desk = new FakeSocket();
  const silent = new FakeSocket();
  const lurker = new FakeSocket();
  attachSocket(asWs(watcher), "user:idle-watcher");
  attachSocket(asWs(phone), "user:idle-me");
  attachSocket(asWs(desk), "user:idle-me");
  attachSocket(asWs(silent), "user:idle-me");
  attachSocket(asWs(lurker), "user:idle-lurker");
  subscribePresence(asWs(watcher));
  broadcastPresence();
  watcher.sent.length = 0;

  setSocketIdle(asWs(desk), true);
  setSocketIdle(asWs(phone), false);
  broadcastPresence();
  expect(watcher.sent).toHaveLength(0);
  expect(isUserIdle("idle-me")).toBe(false);

  setSocketIdle(asWs(phone), true);
  broadcastPresence();
  expect(JSON.parse(watcher.sent.at(-1) ?? "{}")).toEqual({
    type: "presence_delta",
    joined: [],
    left: [],
    idle: ["idle-me"],
  });
  expect(idleUserIds(onlineUserIds())).toEqual(["idle-me"]);

  setSocketIdle(asWs(desk), false);
  broadcastPresence();
  expect(JSON.parse(watcher.sent.at(-1) ?? "{}")).toEqual({
    type: "presence_delta",
    joined: [],
    left: [],
    active: ["idle-me"],
  });
  expect(isUserIdle("idle-lurker")).toBe(false);

  for (const s of [watcher, phone, desk, silent, lurker]) s.emit("close");
  broadcastPresence();
});

test("the heartbeat sweep terminates only the socket that missed a pong", () => {
  const key = freshKey();
  const quiet = new FakeSocket();
  const responsive = new FakeSocket();
  attachSocket(asWs(quiet), key);
  attachSocket(asWs(responsive), key);

  sweepHeartbeats(); // both pinged, both marked unanswered
  expect(quiet.pinged).toBe(1);
  responsive.emit("pong");
  sweepHeartbeats(); // quiet never answered

  expect(quiet.terminated).toBe(true);
  expect(responsive.terminated).toBe(false);
  expect(realtimeStats().liveHeartbeats).toBe(1);
  responsive.emit("close");
  expect(realtimeStats().liveHeartbeats).toBe(0);
});

test("closeAllSockets closes with the given code and tears everything down", () => {
  const a = new FakeSocket();
  const b = new FakeSocket();
  attachSocket(asWs(a), freshKey());
  attachSocket(asWs(b), freshKey());
  let closes = 0;
  attachSocket(asWs(a), freshKey(), { onClose: () => closes++ });

  closeAllSockets(1012, "restart");

  expect(a.closedWith).toBe(1012);
  expect(b.closedWith).toBe(1012);
  expect(closes).toBe(1);
  expect(realtimeStats().sockets).toBe(0);
  expect(realtimeStats().liveHeartbeats).toBe(0);
});

test("online count includes anonymous heartbeats without exposing their ids", () => {
  const anonymous = `anon:${crypto.randomUUID()}`;
  const user = `count-${crypto.randomUUID()}`;
  const before = countOnline();
  touchPresence(anonymous);
  touchPresence(user);

  expect(countOnline()).toBe(before + 2);
  expect(onlineUserIds()).toContain(user);
  expect(onlineUserIds()).not.toContain(anonymous);

  clearPresence(anonymous);
  clearPresence(user);
  expect(countOnline()).toBe(before);
});

test("a closing socket leaves the user online for the heartbeat window", () => {
  const id = `stamp-${crypto.randomUUID()}`;
  const ws = new FakeSocket();
  attachSocket(asWs(ws), `user:${id}`);
  expect(isUserOnline(id)).toBe(true);
  stampSeen(id);
  ws.emit("close");
  expect(realtimeStats().sockets).toBe(0);
  expect(isUserOnline(id)).toBe(true);
  clearPresence(id);
  expect(isUserOnline(id)).toBe(false);
});

test("an enricher puts newcomers' rows on the delta", async () => {
  endPresenceWarmup();
  broadcastPresence();
  const watcher = new FakeSocket();
  attachSocket(asWs(watcher), "user:enrich-watcher");
  subscribePresence(asWs(watcher));
  broadcastPresence();
  watcher.sent.length = 0;
  setPresenceEnricher(async (ids) => ids.map((id) => ({ id })));

  touchPresence("enrich-a");
  broadcastPresence();
  await Bun.sleep(5);
  expect(JSON.parse(watcher.sent.at(-1) ?? "{}")).toEqual({
    type: "presence_delta",
    joined: ["enrich-a"],
    left: [],
    users: [{ id: "enrich-a" }],
  });

  clearPresence("enrich-a");
  watcher.emit("close");
  broadcastPresence();
  await Bun.sleep(5);
});

test("a failing enricher still sends the bare delta", async () => {
  endPresenceWarmup();
  broadcastPresence();
  const watcher = new FakeSocket();
  attachSocket(asWs(watcher), "user:enrich-fail-watcher");
  subscribePresence(asWs(watcher));
  broadcastPresence();
  watcher.sent.length = 0;
  setPresenceEnricher(async () => {
    throw new Error("db down");
  });

  touchPresence("enrich-fail");
  broadcastPresence();
  await Bun.sleep(5);
  expect(JSON.parse(watcher.sent.at(-1) ?? "{}")).toEqual({
    type: "presence_delta",
    joined: ["enrich-fail"],
    left: [],
  });

  clearPresence("enrich-fail");
  watcher.emit("close");
  broadcastPresence();
  await Bun.sleep(5);
});

test("a slow enricher never lets a leave overtake the join before it", async () => {
  endPresenceWarmup();
  broadcastPresence();
  const watcher = new FakeSocket();
  attachSocket(asWs(watcher), "user:enrich-order-watcher");
  subscribePresence(asWs(watcher));
  broadcastPresence();
  watcher.sent.length = 0;
  setPresenceEnricher(async (ids) => {
    await Bun.sleep(20);
    return ids.map((id) => ({ id }));
  });

  touchPresence("enrich-order");
  broadcastPresence();
  clearPresence("enrich-order");
  broadcastPresence();
  await Bun.sleep(40);
  expect(watcher.sent.map((f) => JSON.parse(f))).toEqual([
    { type: "presence_delta", joined: ["enrich-order"], left: [], users: [{ id: "enrich-order" }] },
    { type: "presence_delta", joined: [], left: ["enrich-order"] },
  ]);

  watcher.emit("close");
  broadcastPresence();
  await Bun.sleep(5);
});
