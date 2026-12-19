import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

// api-origin.ts reads build-time globals when it is evaluated.
const g = globalThis as Record<string, unknown>;
g.__API_POOL__ = [];
g.location = { protocol: "http:", host: "app.test" };
const realDocument = g.document;
let onVisibility: (() => void) | null = null;
const doc = {
  hidden: false,
  addEventListener: (_type: string, fn: () => void) => {
    onVisibility = fn;
  },
  removeEventListener: () => {
    onVisibility = null;
  },
};
g.document = doc;

class FakeSocket {
  static OPEN = 1;
  static instances: FakeSocket[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  url: string;
  constructor(url: string) {
    this.url = url;
    FakeSocket.instances.push(this);
  }
  open() {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }
  drop(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  close() {
    this.drop(1000);
  }
  send() {}
}

// Timers are captured rather than run so the test can see the delay each
// reconnect asked for and decide when the "10 seconds" have passed.
const timers = new Map<number, { fn: () => void; ms: number }>();
let nextTimer = 1;
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
const realRandom = Math.random;
const RealWebSocket = globalThis.WebSocket;

beforeAll(() => {
  g.WebSocket = FakeSocket;
  globalThis.setTimeout = ((fn: () => void, ms: number) => {
    const id = nextTimer++;
    timers.set(id, { fn, ms });
    return id;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((id: number) => {
    timers.delete(id);
  }) as unknown as typeof clearTimeout;
  // 0.5 makes reconnectDelay's spread factor exactly 1, so delay == base.
  Math.random = () => 0.5;
});

const { openLiveSocket } = await import("./ws");

afterAll(() => {
  globalThis.setTimeout = realSetTimeout;
  globalThis.clearTimeout = realClearTimeout;
  Math.random = realRandom;
  g.WebSocket = RealWebSocket;
  delete g.__API_POOL__;
  delete g.location;
  g.document = realDocument;
});

const last = () => FakeSocket.instances[FakeSocket.instances.length - 1];
const reconnectMs = () => [...timers.values()].map((t) => t.ms).filter((ms) => ms !== 10_000)[0];
/** Runs the pending reconnect and returns the delay it had asked for. */
function reconnect(): number {
  const [id, t] = [...timers.entries()].find(([, t]) => t.ms !== 10_000)!;
  timers.delete(id);
  t.fn();
  return t.ms;
}

beforeEach(() => {
  FakeSocket.instances = [];
  timers.clear();
  doc.hidden = false;
});

describe("openLiveSocket reconnect backoff", () => {
  test("a server that accepts and immediately closes keeps backing off", () => {
    const sock = openLiveSocket("/api/x", { onMessage() {} });
    last().open();
    last().drop(1008);
    expect(reconnectMs()).toBe(1000);
    reconnect();
    last().open();
    last().drop(1008);
    expect(reconnectMs()).toBe(2000);
    reconnect();
    last().open();
    last().drop(1008);
    expect(reconnectMs()).toBe(4000);
    sock.close();
  });

  test("a frame from the server resets the backoff", () => {
    const sock = openLiveSocket("/api/x", { onMessage() {} });
    last().open();
    last().drop();
    reconnect();
    last().open();
    last().drop();
    expect(reconnectMs()).toBe(2000);
    reconnect();
    last().open();
    last().onmessage?.({ data: "{}" });
    last().drop();
    expect(reconnectMs()).toBe(1000);
    sock.close();
  });

  test("staying open for 10 seconds resets the backoff", () => {
    const sock = openLiveSocket("/api/x", { onMessage() {} });
    last().open();
    last().drop();
    reconnect();
    last().open();
    last().drop();
    expect(reconnectMs()).toBe(2000);
    reconnect();
    last().open();
    const [id, stable] = [...timers.entries()].find(([, t]) => t.ms === 10_000)!;
    timers.delete(id);
    stable.fn();
    last().drop();
    expect(reconnectMs()).toBe(1000);
    sock.close();
  });

  test("a close before the 10 seconds are up cancels the pending reset", () => {
    const sock = openLiveSocket("/api/x", { onMessage() {} });
    last().open();
    expect([...timers.values()].some((t) => t.ms === 10_000)).toBe(true);
    last().drop();
    expect([...timers.values()].some((t) => t.ms === 10_000)).toBe(false);
    sock.close();
  });

  test("a socket that never got a frame backs off to a minute", () => {
    const sock = openLiveSocket("/api/x", { onMessage() {} });
    const delays: number[] = [];
    for (let i = 0; i < 8; i++) {
      last().drop();
      delays.push(reconnect());
    }
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16_000, 32_000, 60_000, 60_000]);
    sock.close();
  });

  test("a socket that has worked keeps the 15 second cap", () => {
    const sock = openLiveSocket("/api/x", { onMessage() {} });
    last().open();
    last().onmessage?.({ data: "{}" });
    const delays: number[] = [];
    for (let i = 0; i < 6; i++) {
      last().drop();
      delays.push(reconnect());
    }
    expect(delays).toEqual([1000, 2000, 4000, 8000, 15_000, 15_000]);
    sock.close();
  });
});

describe("openLiveSocket in a hidden tab", () => {
  test("a reconnect that comes due while hidden waits for the tab", () => {
    const sock = openLiveSocket("/api/x", { onMessage() {} });
    last().drop();
    doc.hidden = true;
    reconnect();
    expect(FakeSocket.instances.length).toBe(1);
    expect(timers.size).toBe(0);

    // The event alone is not enough: the tab has to be showing.
    onVisibility?.();
    expect(FakeSocket.instances.length).toBe(1);

    doc.hidden = false;
    onVisibility?.();
    expect(FakeSocket.instances.length).toBe(2);
    // Only one attempt is owed, however often the tab is shown.
    onVisibility?.();
    expect(FakeSocket.instances.length).toBe(2);
    sock.close();
  });

  test("a socket that was working reconnects even while hidden", () => {
    const sock = openLiveSocket("/api/x", { onMessage() {} });
    last().open();
    last().onmessage?.({ data: "{}" });
    doc.hidden = true;
    last().drop();
    reconnect();
    expect(FakeSocket.instances.length).toBe(2);
    sock.close();
  });

  test("the first connect and an open socket are not affected", () => {
    doc.hidden = true;
    const sock = openLiveSocket("/api/x", { onMessage() {} });
    expect(FakeSocket.instances.length).toBe(1);
    last().open();
    expect(sock.isOpen()).toBe(true);
    sock.close();
  });

  test("close() stops listening for the tab", () => {
    const sock = openLiveSocket("/api/x", { onMessage() {} });
    last().drop();
    doc.hidden = true;
    reconnect();
    sock.close();
    expect(onVisibility).toBe(null);
  });
});
