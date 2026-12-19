// Obtains and caches short-lived Ahki Wisp handshake tickets from
// POST /api/check/wisp-token and injects them into managed Wisp URLs as a
// trailing-slash path segment (`.../s/<token>/`), which both epoxy-transport
// and libcurl-transport (requiring endsWith("/")) accept natively.
import { isManagedWispUrl } from "./api-origin";
import type { TicketFailure } from "./proxy/faults";
import { WISP_WIRE_TYPE, decodeWispRes, encodeWispReq } from "./wispWire";

const SESSION_KEY = "cherri_wt";
const REFRESH_BUFFER_MS = 2 * 60_000;
const OFF_BACKOFF_MS = 5 * 60_000;
// A ticket that could not be had is not asked for again at once: a socket that
// keeps failing rebuilds the client on every request, and each ask can run the
// browser check for up to eight seconds.
const FAIL_BACKOFF_MS = 20_000;
const TOKEN_SEG_RE = /\/s\/[A-Za-z0-9_-]{16,180}\.[A-Za-z0-9_-]{40,46}\/?$/;

interface CachedTicket {
  t: string;
  e: number;
}

let cached: CachedTicket | null = null;
let offUntil = 0;
let failedUntil = 0;
let inflight: Promise<string | null> | null = null;

/** How the last ask for a ticket ended, for the proxy's error codes (lib/proxy/faults.ts). */
export type TicketOutcome =
  | { state: "unknown" | "off" | "ok" }
  | { state: "failed"; why: TicketFailure };
let outcome: TicketOutcome = { state: "unknown" };
export const ticketOutcome = (): TicketOutcome => outcome;

// The wisp check runs out of sight, so while a ticket waits on one a proxied
// page only looked slow to load. WispVerifyNotice says what the wait is.
let verifying = false;
const verifyListeners = new Set<() => void>();
function setVerifying(on: boolean): void {
  if (verifying === on) return;
  verifying = on;
  for (const fn of verifyListeners) fn();
}
export const isWispVerifying = (): boolean => verifying;
export function subscribeWispVerifying(fn: () => void): () => void {
  verifyListeners.add(fn);
  return () => {
    verifyListeners.delete(fn);
  };
}

/** Removes any previously appended `/s/<token>/` segment from a Wisp URL. */
export function stripWispToken(url: string): string {
  const cleaned = url.replace(TOKEN_SEG_RE, "/");
  return cleaned.endsWith("/") ? cleaned : `${cleaned}/`;
}

/** Appends `s/<token>/` to a Wisp URL while keeping the required trailing slash. */
export function attachWispToken(baseUrl: string, token: string): string {
  const clean = stripWispToken(baseUrl);
  return `${clean}s/${token}/`;
}

function readCached(now = Date.now()): CachedTicket | null {
  if (cached && cached.e - now > REFRESH_BUFFER_MS) return cached;
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedTicket>;
    if (typeof parsed.t === "string" && typeof parsed.e === "number" && parsed.e - now > REFRESH_BUFFER_MS) {
      cached = { t: parsed.t, e: parsed.e };
      return cached;
    }
  } catch {
    // storage unavailable
  }
  return null;
}

function writeCached(ticket: CachedTicket | null): void {
  cached = ticket;
  try {
    if (ticket) sessionStorage.setItem(SESSION_KEY, JSON.stringify(ticket));
    else sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // storage unavailable
  }
}

async function requestTicket(payload: { pass?: string; d?: string }): Promise<
  | { kind: "ok"; token: string; exp: number }
  | { kind: "off" }
  | { kind: "check" }
  | { kind: "none"; why: TicketFailure }
> {
  try {
    // Relative /api path: src/main.tsx rewrites it onto apiOrigin() for
    // portable/SVG builds. Default credentials ("same-origin") automatically
    // includes _cv on main sites without breaking cross-origin CORS on mirrors.
    const body = encodeWispReq(payload);
    const res = await fetch("/api/t/w", {
      method: "POST",
      headers: { "Content-Type": WISP_WIRE_TYPE, Accept: WISP_WIRE_TYPE },
      body: body as BodyInit,
    });
    const ct = (res.headers.get("content-type") || "").toLowerCase();
    if (ct.includes("protobuf") || ct.includes("octet-stream")) {
      if (!res.ok) return { kind: "none", why: "network" };
      const parsed = decodeWispRes(new Uint8Array(await res.arrayBuffer()));
      if (!parsed) return { kind: "none", why: "garbled" };
      if (parsed.status === "ok") return { kind: "ok", token: parsed.token, exp: parsed.exp };
      if (parsed.status === "off") return { kind: "off" };
      if (parsed.status === "check") return { kind: "check" };
      return { kind: "none", why: "denied" };
    }
    const data = (await res.json().catch(() => null)) as {
      status?: unknown;
      token?: unknown;
      exp?: unknown;
      check?: unknown;
    } | null;
    if (res.ok && data?.status === "off") return { kind: "off" };
    if (res.ok && data?.status === "ok" && typeof data.token === "string" && typeof data.exp === "number") {
      return { kind: "ok", token: data.token, exp: data.exp };
    }
    if (res.status === 401 && data?.check === "wisp") return { kind: "check" };
    // A 403 is the server saying no; any other status is something in the way.
    if (res.status === 403) return { kind: "none", why: "denied" };
    return { kind: "none", why: res.ok || data ? "garbled" : "network" };
  } catch {
    return { kind: "none", why: "network" };
  }
}

async function fetchTicketOnce(): Promise<string | null> {
  const fail = (why: TicketFailure): null => {
    outcome = { state: "failed", why };
    failedUntil = Date.now() + FAIL_BACKOFF_MS;
    return null;
  };
  const first = await requestTicket({});
  if (first.kind === "ok") {
    writeCached({ t: first.token, e: first.exp });
    outcome = { state: "ok" };
    return first.token;
  }
  if (first.kind === "off") {
    offUntil = Date.now() + OFF_BACKOFF_MS;
    outcome = { state: "off" };
    return null;
  }
  if (first.kind !== "check") return fail(first.why);

  // Only from here: a ticket the server hands over at once would flash the notice.
  setVerifying(true);
  try {
    const [{ deviceFields }, { runCheck }] = await Promise.all([
      import("./fingerprint"),
      import("./check"),
    ]);
    const { d } = await deviceFields(undefined, 1500);
    const pass = await runCheck("wisp", { d, quiet: true });
    if (!pass) return fail("incomplete");

    const second = await requestTicket({ pass, d });
    if (second.kind === "ok") {
      writeCached({ t: second.token, e: second.exp });
      outcome = { state: "ok" };
      return second.token;
    }
    if (second.kind === "off") {
      offUntil = Date.now() + OFF_BACKOFF_MS;
      outcome = { state: "off" };
      return null;
    }
    return fail(second.kind === "check" ? "incomplete" : second.why);
  } catch {
    // The check's own code did not load or run: no ticket, the same as one not given.
    return fail("incomplete");
  } finally {
    setVerifying(false);
  }
}

/** Fetches a fresh or cached Wisp handshake ticket, coalescing parallel calls. */
export async function getWispToken(forceRefresh = false): Promise<string | null> {
  const now = Date.now();
  if (!forceRefresh) {
    const hit = readCached(now);
    if (hit) return hit.t;
    if (offUntil > now || failedUntil > now) return null;
  } else {
    writeCached(null);
    offUntil = 0;
    failedUntil = 0;
  }
  if (!inflight) {
    inflight = fetchTicketOnce().finally(() => {
      inflight = null;
    });
  }
  return inflight;
}

/** Returns `baseUrl` with an Ahki ticket segment when it is one of our managed
 * Wisp endpoints and the backend has Wisp tickets enabled; leaves custom
 * third-party Wisp URLs untouched. */
export async function authorizeWispUrl(
  baseUrl: string,
  opts: { forceRefresh?: boolean; managed?: boolean } = {},
): Promise<string> {
  const clean = stripWispToken(baseUrl);
  if (!(opts.managed ?? isManagedWispUrl(clean))) return baseUrl;
  const token = await getWispToken(opts.forceRefresh);
  return token ? attachWispToken(clean, token) : clean;
}

/** Test hook to reset in-memory state between cases. */
export function _resetWispAuthCache(): void {
  cached = null;
  offUntil = 0;
  failedUntil = 0;
  outcome = { state: "unknown" };
  inflight = null;
  setVerifying(false);
}
