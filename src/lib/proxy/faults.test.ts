import { describe, expect, test } from "bun:test";
import { FAULTS, FAULT_CODES, faultLabel, isFaultCode } from "./faultCodes";
import {
  ProxyFault,
  buildReport,
  classifyError,
  faultFrom,
  faultTag,
  isNavigationRequest,
  renderFaultPage,
} from "./faults";

// Each message below was captured from a real failure through the dev proxy.
const hyper = (inner: string) => new Error(`Hyper client: hyper_util::client::legacy::Error(${inner}) (client error)`);
const curl = (n: number, text: string) => new TypeError(`Request failed with error code ${n}: ${text}`);

describe("the code table", () => {
  test("every code has a title and a hint, a known stage and a known scope", () => {
    for (const code of FAULT_CODES) {
      const def = FAULTS[code];
      expect(def.title.length).toBeGreaterThan(8);
      expect(def.hint.length).toBeGreaterThan(20);
      expect(["system", "site"]).toContain(def.scope);
    }
  });

  test("codes read the same everywhere", () => {
    for (const code of FAULT_CODES) expect(code).toMatch(/^[A-Z]{2}\d{2}$/);
    expect(faultLabel("RL02")).toBe("CH-RL02");
    expect(isFaultCode("RL02")).toBe(true);
    expect(isFaultCode("rl02")).toBe(false);
    expect(isFaultCode("toString")).toBe(false);
  });

  test("no text names the engines or the transports", () => {
    const all = JSON.stringify(FAULTS).toLowerCase();
    for (const word of ["scramjet", "libcurl", "luminsdk", "rev.iq"]) expect(all).not.toContain(word);
  });
});

describe("classifyError: the relay", () => {
  test("a socket that was open and ended", () => {
    expect(classifyError(hyper("Connect, Wisp(MuxTaskEnded)")).code).toBe("RL03");
    expect(classifyError(hyper("Connect, Wisp(WsImplSocketClosed)")).code).toBe("RL03");
  });

  test("a socket that never opened is the ticket's fault only when the address carried one", () => {
    const err = hyper('Connect, WebSocketConnectFailed("websocket did not open")');
    expect(classifyError(err).code).toBe("RL01");
    expect(classifyError(err, { ticket: "none" }).code).toBe("RL01");
    expect(classifyError(err, { ticket: "off" }).code).toBe("RL01");
    expect(classifyError(err, { ticket: "attached" }).code).toBe("RL02");
  });

  test("a relay that wants a ticket nobody could get is reported as the ticket", () => {
    const err = hyper('Connect, WebSocketConnectFailed("websocket did not open")');
    expect(classifyError(err, { ticket: "missing", ticketFault: "TK03" }).code).toBe("TK03");
    expect(classifyError(err, { ticket: "missing" }).code).toBe("TK01");
  });

  test("the second engine's wording for a relay that never spoke", () => {
    const err = hyper('Connect, WispTransport("Error: the wisp WebSocket closed before the relay spoke")');
    expect(classifyError(err).code).toBe("RL01");
    expect(classifyError(err, { ticket: "attached" }).code).toBe("RL02");
  });

  test("busy, wrong protocol, bad address", () => {
    expect(classifyError(new Error("Maximum stream count reached")).code).toBe("RL04");
    expect(classifyError(new Error("Authentication required")).code).toBe("RL05");
    expect(classifyError(new TypeError("The Websocket URL must end with a trailing forward slash.")).code).toBe("CF01");
  });
});

describe("classifyError: the site", () => {
  test("DNS: the relay's stream-creation failure", () => {
    expect(classifyError(new Error("Stream creation failed due to invalid information")).code).toBe("DN01");
    expect(classifyError(curl(6, "Could not resolve hostname")).code).toBe("DN01");
  });

  test("a name that does not exist can look like a closed handshake: say so", () => {
    expect(classifyError(hyper('Connect, Io(Custom { kind: UnexpectedEof, error: "tls handshake eof" })')).code).toBe("NT04");
    expect(classifyError(curl(35, "SSL connect error")).code).toBe("NT04");
  });

  test("refused, unreachable, timed out, cut off", () => {
    expect(classifyError(new Error("Stream creation failed due to destination refusing connection")).code).toBe("NT02");
    expect(classifyError(curl(7, "Could not connect to server")).code).toBe("NT02");
    expect(classifyError(new Error("Stream creation failed due to an unreachable destination")).code).toBe("NT01");
    expect(classifyError(new Error("Stream creation failed due to destination not responding")).code).toBe("NT03");
    expect(classifyError(curl(28, "Timeout was reached")).code).toBe("NT03");
    expect(classifyError(hyper("SendRequest, hyper::Error(IncompleteMessage)")).code).toBe("NT05");
    expect(classifyError(curl(52, "Server returned nothing (no headers, no data)")).code).toBe("NT05");
    expect(classifyError(new Error("Destination address is blocked")).code).toBe("BL01");
  });

  test("certificates", () => {
    expect(classifyError(hyper("Connect, Io(Custom { kind: InvalidData, error: InvalidCertificate(UnknownIssuer) })")).code).toBe("TL01");
    expect(classifyError(curl(60, "SSL peer certificate or SSH remote key was not OK")).code).toBe("TL01");
    expect(classifyError(hyper("Connect, Io(Custom { kind: InvalidData, error: InvalidCertificate(ExpiredContext { time: 1 }) })")).code).toBe("TL02");
    expect(classifyError(hyper("Connect, Io(Custom { error: InvalidCertificate(NotValidForNameContext { expected: x }) })")).code).toBe("TL03");
    expect(classifyError(new Error("AlertReceived(HandshakeFailure)")).code).toBe("TL04");
  });

  test("anything unknown still gets a code", () => {
    expect(classifyError(new Error("something nobody has seen")).code).toBe("IN01");
    expect(classifyError(undefined).code).toBe("IN01");
    expect(classifyError("a bare string").code).toBe("IN01");
  });
});

describe("classifyError: the steps before a request", () => {
  test("the worker", () => {
    const w = { stage: "worker" } as const;
    expect(classifyError(new Error("This browser has no service worker support."), w).code).toBe("SW01");
    expect(classifyError(new Error("The proxy service worker failed to register. It may have been blocked"), w).code).toBe("SW02");
    expect(classifyError(new Error("Service worker registration has no active worker."), w).code).toBe("SW03");
  });

  test("the engine start keeps a relay problem and names the rest", () => {
    const e = { stage: "engine" } as const;
    expect(classifyError(new Error("whatever the engine said"), e).code).toBe("RT02");
    expect(classifyError(new TypeError("The Websocket URL must use the ws:// or wss:// protocols."), e).code).toBe("CF01");
  });
});

describe("ProxyFault", () => {
  test("leads its message with the label so a plain-text 500 carries it", () => {
    const f = new ProxyFault("RL02", "websocket did not open");
    expect(f.message).toBe("[CH-RL02] The relay turned the connection away. (websocket did not open)");
    expect(f.code).toBe("RL02");
    expect(f.ref).toMatch(/^[0-9a-f]{6}$/);
    expect(faultTag(f)).toBe(`CH-RL02-${f.ref}`);
  });

  test("a fault that has a code keeps it", () => {
    const f = new ProxyFault("TK02");
    expect(faultFrom(f, { ticket: "attached" })).toBe(f);
  });

  test("the detail has no address in it", () => {
    const f = faultFrom(new Error("failed to fetch https://example.com/a?token=secret via wss://relay.example/s/abc/"));
    expect(f.detail).not.toContain("example.com");
    expect(f.detail).not.toContain("secret");
  });
});

describe("the report and the page", () => {
  const f = new ProxyFault("NT04", "tls handshake eof", { transport: "epoxy", ticket: "attached" });
  const extra = { url: "https://www.example.com/private/path?q=1", relay: "own" as const, build: "abc123" };

  test("the report names the site by host only, and the relay by kind", () => {
    const r = buildReport(f, extra);
    expect(r).toContain(`code: CH-NT04-${f.ref}`);
    expect(r).toContain("stage: network");
    expect(r).toContain("site: example.com");
    expect(r).toContain("relay: own");
    expect(r).toContain("connection: epoxy");
    expect(r).toContain("ticket: attached");
    expect(r).not.toContain("/private/path");
    expect(r).not.toContain("q=1");
  });

  test("the page shows the code, the cause and the way to copy it", () => {
    const html = renderFaultPage(f, extra);
    expect(html).toContain(faultTag(f));
    expect(html).toContain(FAULTS.NT04.title);
    expect(html).toContain("Copy diagnostic");
    expect(html).toContain("Try again");
    expect(html).toContain("example.com");
  });

  test("nothing the page is given can break out of it", () => {
    const evil = new ProxyFault("IN01", '</textarea><script>alert(1)</script>"');
    const html = renderFaultPage(evil, { url: 'https://"><img src=x onerror=alert(1)>.example/' });
    expect(html).not.toContain("<script>alert(1)");
    expect(html).not.toContain("<img src=x");
  });
});

describe("isNavigationRequest", () => {
  const nav: [string, string][] = [["accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"]];
  test("a page", () => {
    expect(isNavigationRequest("GET", nav)).toBe(true);
    expect(isNavigationRequest("GET", [["Sec-Fetch-Dest", "iframe"]])).toBe(true);
  });
  test("a script, an image, a form post, a fetch", () => {
    expect(isNavigationRequest("GET", [["accept", "*/*"]])).toBe(false);
    expect(isNavigationRequest("GET", [["accept", "image/avif,image/webp,*/*"]])).toBe(false);
    expect(isNavigationRequest("GET", [["sec-fetch-dest", "script"], ["accept", "text/html"]])).toBe(false);
    expect(isNavigationRequest("POST", nav)).toBe(false);
    expect(isNavigationRequest("GET", [])).toBe(false);
  });
});
