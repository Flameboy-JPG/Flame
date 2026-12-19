import { describe, expect, test } from "bun:test";
import TrustedEpoxyTransport, { isDeadMux, isRelayRefused } from "./epoxy";

const DEAD = new Error(
  "Hyper client: hyper_util::client::legacy::Error(Connect, Wisp(MuxTaskEnded)) (client error (Wisp: MuxTaskEnded (Multiplexor task ended)))",
);

function fakeClient(fail: boolean) {
  const client = {
    calls: 0,
    fetch: async () => {
      client.calls++;
      if (fail) throw DEAD;
      return { body: null, rawHeaders: {}, status: 200, statusText: "OK" };
    },
  };
  return client;
}

/** A transport whose init() swaps in a working fake client instead of loading the wasm. */
function transport(first: ReturnType<typeof fakeClient>) {
  const t = new TrustedEpoxyTransport({ wisp: "wss://example.invalid/" });
  const fresh = fakeClient(false);
  let inits = 0;
  t.client = first as never;
  t.init = async () => {
    inits++;
    t.client = fresh as never;
  };
  return { t, fresh, inits: () => inits };
}

const req = (t: TrustedEpoxyTransport) =>
  t.request(new URL("https://example.com/"), "GET", null, [], undefined);

describe("isDeadMux", () => {
  test("matches both of epoxy's wordings", () => {
    expect(isDeadMux(DEAD)).toBe(true);
    expect(isDeadMux("hyper::client::util wisp task ended (WispMuxKilled)")).toBe(true);
    expect(isDeadMux(new Error("InvalidCertificate(UnknownIssuer)"))).toBe(false);
  });
});

describe("TrustedEpoxyTransport", () => {
  test("rebuilds the client and retries once when the mux has died", async () => {
    const dead = fakeClient(true);
    const { t, fresh, inits } = transport(dead);
    const res = await req(t);
    expect(res.status).toBe(200);
    expect(dead.calls).toBe(1);
    expect(fresh.calls).toBe(1);
    expect(inits()).toBe(1);
  });

  test("requests failing together share one rebuild", async () => {
    const { t, fresh, inits } = transport(fakeClient(true));
    await Promise.all([req(t), req(t), req(t)]);
    expect(inits()).toBe(1);
    expect(fresh.calls).toBe(3);
  });

  test("other errors are thrown without a rebuild", async () => {
    const { t, inits } = transport({
      calls: 0,
      fetch: async () => {
        throw new Error("InvalidCertificate(UnknownIssuer)");
      },
    });
    await expect(req(t)).rejects.toThrow("UnknownIssuer");
    expect(inits()).toBe(0);
  });
});

describe("a relay that refused the connection", () => {
  const REFUSED = new Error(
    'Hyper client: hyper_util::client::legacy::Error(Connect, WebSocketConnectFailed("websocket did not open"))',
  );

  test("is told apart from a dead mux", () => {
    expect(isRelayRefused(REFUSED)).toBe(true);
    expect(isRelayRefused(DEAD)).toBe(false);
    expect(isRelayRefused(new Error("InvalidCertificate(UnknownIssuer)"))).toBe(false);
  });

  test("asks for a new ticket, then the request is tried again", async () => {
    const t = new TrustedEpoxyTransport({ wisp: "wss://example.invalid/" });
    const fresh = fakeClient(false);
    const forced: boolean[] = [];
    t.client = {
      fetch: async () => {
        throw REFUSED;
      },
    } as never;
    t.init = async () => {
      const self = t as unknown as { forceNextRefresh: boolean };
      forced.push(self.forceNextRefresh);
      self.forceNextRefresh = false;
      t.client = fresh as never;
    };
    const res = await req(t);
    expect(res.status).toBe(200);
    expect(forced).toEqual([true]);
  });

  test("does not ask again within the window when the relay stays down", async () => {
    const t = new TrustedEpoxyTransport({ wisp: "wss://example.invalid/" });
    const forced: boolean[] = [];
    const down = {
      fetch: async () => {
        throw REFUSED;
      },
    };
    t.client = down as never;
    t.init = async () => {
      const self = t as unknown as { forceNextRefresh: boolean };
      forced.push(self.forceNextRefresh);
      self.forceNextRefresh = false;
      t.client = down as never;
    };
    await expect(req(t)).rejects.toThrow("did not open");
    await expect(req(t)).rejects.toThrow("did not open");
    expect(forced).toEqual([true, false]);
  });
});
