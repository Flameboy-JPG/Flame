import type { ProxyTransport, RawHeaders } from "@mercuryworkshop/proxy-transports";
import { recordFault } from "./faultLog";
import { FAULTS } from "./faultCodes";
import {
  ProxyFault,
  classifyError,
  faultFrom,
  isNavigationRequest,
  renderFaultPage,
  type FaultContext,
  type ReportExtra,
} from "./faults";

/** How long a page may take to start answering. Nothing in a transport times out by itself. */
export const NAV_TIMEOUT_MS = 45_000;
const PROBE_MS = 4_000;
const PROBE_KEEP_MS = 10_000;

export type RelayVerdict = "open" | "failed";

let lastProbe: { url: string; at: number; verdict: RelayVerdict } | null = null;

/**
 * Asks the relay whether it takes a connection at all, which is the one thing
 * the OpenSSL transport's "error code 7" does not say: it reports a relay that
 * would not open and a site that refused the relay's connection in the same words.
 */
export async function probeRelay(url: string, timeoutMs = PROBE_MS): Promise<RelayVerdict> {
  const now = Date.now();
  if (lastProbe && lastProbe.url === url && now - lastProbe.at < PROBE_KEEP_MS) return lastProbe.verdict;
  const verdict = await new Promise<RelayVerdict>((resolve) => {
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      return resolve("failed");
    }
    const done = (v: RelayVerdict) => {
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        // already closed
      }
      resolve(v);
    };
    const timer = setTimeout(() => done("failed"), timeoutMs);
    ws.onopen = () => done("open");
    ws.onerror = () => done("failed");
    ws.onclose = () => done("failed");
  });
  lastProbe = { url, at: Date.now(), verdict };
  return verdict;
}

export interface GuardOptions {
  /** Read when a request fails, so it reflects the ticket as it is then. */
  context: () => FaultContext;
  extra?: () => ReportExtra;
  navTimeoutMs?: number;
  probe?: (url: string) => Promise<RelayVerdict>;
}

function withTimeout<T>(work: Promise<T>, ms: number, onTimeout: () => Error): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(onTimeout()), ms);
    work.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

const PAGE_HEADERS: RawHeaders = [
  ["content-type", "text/html; charset=utf-8"],
  ["cache-control", "no-store"],
];

/**
 * Wraps a transport so a failed request carries a code instead of the wasm
 * library's wording. A page that failed to load is answered with an error page
 * that names the cause; any other request throws the coded error, which the
 * service worker passes on in its plain-text 500.
 */
export function guardTransport<T extends ProxyTransport>(inner: T, opts: GuardOptions): T {
  const probe = opts.probe ?? probeRelay;
  const navMs = opts.navTimeoutMs ?? NAV_TIMEOUT_MS;

  async function failure(err: unknown, remote: URL): Promise<ProxyFault> {
    const ctx = opts.context();
    let fault = faultFrom(err, ctx);
    // "error code 7" alone: the relay's refusal looks like the site's.
    const relay = (inner as { wisp?: string }).wisp;
    if (fault.code === "NT02" && ctx.transport === "openssl" && relay && /error code 7\b/.test(String(err))) {
      if ((await probe(relay)) === "failed") {
        const code = classifyError(new Error("websocket did not open"), ctx).code;
        fault = new ProxyFault(code, fault.detail, ctx);
      }
    }
    recordFault(fault, { ...opts.extra?.(), url: remote.href });
    return fault;
  }

  return new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop === "request") {
        return async (
          remote: URL,
          method: string,
          body: BodyInit | null,
          headers: RawHeaders,
          signal: AbortSignal | undefined,
        ) => {
          const nav = isNavigationRequest(method, headers);
          try {
            const work = target.request(remote, method, body, headers, signal);
            const res = nav
              ? await withTimeout(work, navMs, () => new ProxyFault("TO01", "", opts.context()))
              : await work;
            if (nav && res.status >= 500 && res.status < 600) {
              recordFault(new ProxyFault("UP01", String(res.status), opts.context()), {
                ...opts.extra?.(),
                url: remote.href,
              });
            }
            return res;
          } catch (err) {
            // The page was closed or navigated away: not a failure of the proxy.
            if (signal?.aborted) throw err;
            const fault = await failure(err, remote);
            if (!nav) throw fault;
            return {
              body: renderFaultPage(fault, { ...opts.extra?.(), url: remote.href }),
              headers: PAGE_HEADERS,
              status: 502,
              statusText: "Bad Gateway",
            };
          }
        };
      }
      if (prop === "connect") {
        return (
          url: URL,
          protocols: string[],
          requestHeaders: RawHeaders,
          onopen: Parameters<ProxyTransport["connect"]>[3],
          onmessage: Parameters<ProxyTransport["connect"]>[4],
          onclose: Parameters<ProxyTransport["connect"]>[5],
          onerror: Parameters<ProxyTransport["connect"]>[6],
        ) =>
          target.connect(url, protocols, requestHeaders, onopen, onmessage, onclose, (error) => {
            // A socket a page opened failing is the page's business, unless the
            // relay is what failed.
            const fault = faultFrom(error, opts.context());
            if (FAULTS[fault.code].scope === "system") recordFault(fault, opts.extra?.());
            onerror(error);
          });
      }
      const val = Reflect.get(target, prop, receiver);
      return typeof val === "function" ? val.bind(target) : val;
    },
  });
}
