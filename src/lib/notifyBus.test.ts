import { beforeAll, beforeEach, expect, test } from "bun:test";
import type { createNotifyBus as CreateNotifyBus, NotifySubscriber } from "./notifyBus";

// ws.ts (imported for the default bus) pulls in api-origin.ts, which reads a
// build-time global when it is evaluated.
(globalThis as Record<string, unknown>).__API_POOL__ = [];

type Handlers = { onOpen?: () => void; onMessage: (data: unknown) => void };

class FakeSock {
  sent: string[] = [];
  up = false;
  closed = false;
  path: string;
  handlers: Handlers;
  constructor(path: string, handlers: Handlers) {
    this.path = path;
    this.handlers = handlers;
  }
  open() {
    this.up = true;
    this.handlers.onOpen?.();
  }
  /** The wrapper reconnects by itself: to the bus that is a second onOpen. */
  reopen() {
    this.up = false;
    this.open();
  }
  frame(data: unknown) {
    this.handlers.onMessage(data);
  }
}

let createNotifyBus: typeof CreateNotifyBus;
let socks: FakeSock[] = [];
let subscribe: ReturnType<typeof CreateNotifyBus>;

beforeAll(async () => {
  ({ createNotifyBus } = await import("./notifyBus"));
});

beforeEach(() => {
  socks = [];
  subscribe = createNotifyBus((path, handlers) => {
    const s = new FakeSock(path, handlers);
    socks.push(s);
    return {
      // As the real wrapper: a send on a socket that is not open is dropped.
      send: (data) => {
        if (s.up) s.sent.push(data);
      },
      isOpen: () => s.up,
      close: () => {
        s.up = false;
        s.closed = true;
      },
    };
  });
});

const SUB = '{"sub":"presence"}';
const UNSUB = '{"unsub":"presence"}';
const microtasks = () => Promise.resolve();

function listener(extra: NotifySubscriber = {}) {
  const seen = { opens: 0, frames: [] as unknown[] };
  const sub: NotifySubscriber = {
    onOpen: () => void seen.opens++,
    onFrame: (f) => void seen.frames.push(f),
    ...extra,
  };
  return { seen, sub };
}

test("two subscribers share one socket, and a frame reaches both", () => {
  const a = listener();
  const b = listener();
  subscribe("tok", a.sub);
  subscribe("tok", b.sub);
  expect(socks).toHaveLength(1);
  expect(socks[0].path).toBe("/api/notify/stream?token=tok");

  socks[0].open();
  socks[0].frame({ type: "mention", room: "general" });
  expect(a.seen).toEqual({ opens: 1, frames: [{ type: "mention", room: "general" }] });
  expect(b.seen).toEqual(a.seen);
});

test("a subscriber that throws does not cost the next one the frame", () => {
  subscribe("tok", {
    onFrame: () => {
      throw new Error("boom");
    },
  });
  const b = listener();
  subscribe("tok", b.sub);
  socks[0].frame({ type: "wallet_delta" });
  expect(b.seen.frames).toEqual([{ type: "wallet_delta" }]);
});

test("another account gets a socket of its own", () => {
  const a = listener();
  const b = listener();
  subscribe("one", a.sub);
  subscribe("two", b.sub);
  expect(socks.map((s) => s.path)).toEqual([
    "/api/notify/stream?token=one",
    "/api/notify/stream?token=two",
  ]);
  socks[1].frame({ type: "kicked" });
  expect(a.seen.frames).toEqual([]);
  expect(b.seen.frames).toEqual([{ type: "kicked" }]);
});

test("presence is asked for on open and again on every reopen", () => {
  const order: string[] = [];
  const reporter = listener();
  const chat = listener({ presence: true, onOpen: () => void order.push(`open after ${socks[0].sent.length} sent`) });
  subscribe("tok", reporter.sub);
  subscribe("tok", chat.sub);
  expect(socks[0].sent).toEqual([]);

  socks[0].open();
  expect(socks[0].sent).toEqual([SUB]);
  socks[0].reopen();
  expect(socks[0].sent).toEqual([SUB, SUB]);
  expect(reporter.seen.opens).toBe(2);
  // The sub frame goes first, so the snapshot a handler fetches is not older
  // than the first delta.
  expect(order).toEqual(["open after 1 sent", "open after 2 sent"]);
});

test("nobody wanting presence means it is never asked for", () => {
  subscribe("tok", listener().sub);
  socks[0].open();
  socks[0].reopen();
  expect(socks[0].sent).toEqual([]);
});

test("joining a socket that is already open subscribes and reports the open once", async () => {
  const reporter = listener();
  subscribe("tok", reporter.sub);
  socks[0].open();

  const chat = listener({ presence: true });
  const link = subscribe("tok", chat.sub);
  expect(socks).toHaveLength(1);
  expect(socks[0].sent).toEqual([SUB]);
  // Not during subscribe(): the caller does not hold the link yet.
  expect(chat.seen.opens).toBe(0);
  await microtasks();
  expect(chat.seen.opens).toBe(1);
  expect(reporter.seen.opens).toBe(1);
  expect(link.isOpen()).toBe(true);

  // A second chat tab is already covered by the first one's subscription.
  subscribe("tok", listener({ presence: true }).sub);
  expect(socks[0].sent).toEqual([SUB]);
});

test("leaving before the deferred open arrives cancels it", async () => {
  subscribe("tok", listener().sub);
  socks[0].open();
  const late = listener();
  subscribe("tok", late.sub).close();
  await microtasks();
  expect(late.seen.opens).toBe(0);
});

test("the last presence subscriber to leave unsubscribes a socket others still hold", () => {
  const reporter = listener();
  const first = listener({ presence: true });
  const second = listener({ presence: true });
  subscribe("tok", reporter.sub);
  const a = subscribe("tok", first.sub);
  const b = subscribe("tok", second.sub);
  socks[0].open();

  a.close();
  expect(socks[0].sent).toEqual([SUB]);
  b.close();
  expect(socks[0].sent).toEqual([SUB, UNSUB]);
  expect(socks[0].closed).toBe(false);

  socks[0].frame({ type: "gift_received" });
  expect(reporter.seen.frames).toEqual([{ type: "gift_received" }]);
  expect(first.seen.frames).toEqual([]);
  // And a reconnect no longer asks for it.
  socks[0].reopen();
  expect(socks[0].sent).toEqual([SUB, UNSUB]);
});

test("the socket closes with its last subscriber and a new one opens afresh", () => {
  const a = subscribe("tok", listener().sub);
  const b = subscribe("tok", listener({ presence: true }).sub);
  socks[0].open();

  a.close();
  expect(socks[0].closed).toBe(false);
  b.close();
  expect(socks[0].closed).toBe(true);
  expect(b.isOpen()).toBe(false);
  // Twice is the same as once (an effect cleanup after a manual close).
  b.close();

  const again = listener();
  subscribe("tok", again.sub);
  expect(socks).toHaveLength(2);
  socks[1].open();
  expect(again.seen.opens).toBe(1);
});

test("send goes out on the shared socket", () => {
  const link = subscribe("tok", listener().sub);
  link.send('{"idle":true}');
  expect(socks[0].sent).toEqual([]);
  socks[0].open();
  link.send('{"idle":true}');
  expect(socks[0].sent).toEqual(['{"idle":true}']);
});
