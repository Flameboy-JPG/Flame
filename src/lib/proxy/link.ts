// Builds the transport the proxy sends its traffic through: picks which one by
// the Transport setting, falls back to the other when the chosen one cannot
// even start, keeps its relay ticket fresh, and wraps it so a failure comes out
// with a code (guard.ts). boot.ts and riptide/coherentTransport.ts both come
// here, so the two cannot drift apart again.
//
// "link", not the obvious word: chunk names come from file names, and a filter
// that reads names blocks on that one (build/flag-guard.mjs, NAME_RULES).
import type { ProxyTransport } from "@mercuryworkshop/proxy-transports";
import { isManagedWispUrl } from "../api-origin";
import type { TransportKind } from "../settings";
import { authorizeWispUrl, stripWispToken, ticketOutcome } from "../wispAuth";
import { guardTransport, probeRelay } from "./guard";
import { ProxyFault, TICKET_FAULT, faultFrom, type FaultContext, type ReportExtra, type TicketState } from "./faults";

/**
 * The transports to try, the chosen one first. The other is a fallback for a
 * chosen one that fails to start (its wasm blocked, a browser without a feature
 * it needs), never for a request that fails: a site that is down is down on both.
 */
export function linkOrder(kind: TransportKind): TransportKind[] {
  return kind === "libcurl" ? ["libcurl", "epoxy"] : ["epoxy", "libcurl"];
}

/** ws:// or wss://, and the trailing slash both transports insist on. */
export function validRelayUrl(url: string): boolean {
  return /^wss?:\/\/[^\s/?#]+(?:\/[^\s?#]*)?\/$/i.test(url);
}

export function relayKind(wisp: string): "own" | "pool" | "custom" {
  if (!isManagedWispUrl(wisp)) return "custom";
  try {
    return typeof location !== "undefined" && new URL(wisp).host === location.host ? "own" : "pool";
  } catch {
    return "custom";
  }
}

/** What the relay address carries, as the error codes want it. */
export function ticketContext(wisp: string): Pick<FaultContext, "ticket" | "ticketFault"> {
  if (!isManagedWispUrl(stripWispToken(wisp))) return { ticket: "none" };
  const state = ticketOutcome();
  if (state.state === "failed") return { ticket: "missing", ticketFault: TICKET_FAULT[state.why] };
  const attached = stripWispToken(wisp) !== wisp;
  const t: TicketState = attached ? "attached" : "off";
  return { ticket: t };
}

export interface Link {
  transport: ProxyTransport;
  kind: TransportKind;
}

const label = (kind: TransportKind): FaultContext["transport"] => (kind === "libcurl" ? "openssl" : "epoxy");

async function build(kind: TransportKind, wisp: string): Promise<ProxyTransport & { wisp: string }> {
  if (kind === "epoxy") {
    const Epoxy = (await import("./epoxy")).default;
    const t = new Epoxy({ wisp, resolveWisp: (force) => authorizeWispUrl(wisp, { forceRefresh: force }) });
    await t.init();
    return t;
  }
  const Curl = (await import("@mercuryworkshop/libcurl-transport")).default;
  // libcurl.js reconnects its relay socket to the address it was given, so a
  // ticket that ran out (30 minutes) failed every request until a reload. This
  // takes a fresh one and starts the session again.
  class RefreshingCurl extends Curl {
    private rebuilding: Promise<boolean> | null = null;
    async request(...args: Parameters<ProxyTransport["request"]>) {
      try {
        return await super.request(...args);
      } catch (err) {
        if (args[4]?.aborted || args[2] instanceof ReadableStream || !/error code 7\b/.test(String(err))) throw err;
        if (!(await this.renew())) throw err;
        return super.request(...args);
      }
    }
    // True when the address changed and the session was started again.
    private renew(): Promise<boolean> {
      this.rebuilding ??= (async () => {
        let next = await authorizeWispUrl(wisp);
        // Still the same ticket and the relay will not open: it may have been
        // rejected before it ran out, so ask for another outright.
        if (next === this.wisp && (await probeRelay(this.wisp)) === "failed") {
          next = await authorizeWispUrl(wisp, { forceRefresh: true });
        }
        if (next === this.wisp) return false;
        this.wisp = next;
        await this.init();
        return true;
      })().finally(() => (this.rebuilding = null));
      return this.rebuilding;
    }
  }
  const t = new RefreshingCurl({ wisp: await authorizeWispUrl(wisp) });
  await t.init();
  return t;
}

/**
 * Opens the transport for `kind` (or its fallback). Throws a ProxyFault: CF01
 * for an address the transports would refuse, otherwise the first transport's
 * failure when none could start.
 */
export async function openLink(
  kind: TransportKind,
  wisp: string,
  extra: () => ReportExtra = () => ({}),
): Promise<Link> {
  if (!validRelayUrl(wisp)) throw new ProxyFault("CF01", "", { transport: label(kind) });

  let first: ProxyFault | null = null;
  for (const candidate of linkOrder(kind)) {
    try {
      const inner = await build(candidate, wisp);
      const guarded = guardTransport(inner, {
        context: () => ({ transport: label(candidate), ...ticketContext(inner.wisp) }),
        extra: () => ({ relay: relayKind(wisp), ...extra() }),
      });
      if (candidate !== kind) console.warn("[proxy] the chosen connection type could not start; using the other");
      return { transport: guarded, kind: candidate };
    } catch (err) {
      const fault = faultFrom(err, { stage: "engine", transport: label(candidate) });
      // A bad address is the same for both: no point trying the other.
      if (fault.code === "CF01") throw fault;
      first ??= fault;
    }
  }
  throw first ?? new ProxyFault("RT02");
}
