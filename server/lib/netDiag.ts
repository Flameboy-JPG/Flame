// What the client's proxy error codes (src/lib/proxy/faultCodes.ts) look like on
// the server: a report is checked against the known codes, counted, and written
// to the log as one short line. Nothing in a report is free text: a code from
// the list, a six-digit reference, and two words from fixed lists. No address,
// no relay host, no stack and no message, so there is nothing to leak and
// nothing for a visitor to inject into the log.
import { FAULTS, faultLabel, isFaultCode, type FaultCode } from "../../src/lib/proxy/faultCodes";

const TRANSPORTS = new Set(["epoxy", "openssl", ""]);
const TICKETS = new Set(["off", "attached", "missing", "none", ""]);
const REF = /^[0-9a-f]{6}$/;

export interface NetReport {
  code: FaultCode;
  ref: string;
  transport: string;
  ticket: string;
}

/** The report in a request body, or null when it is not one of ours. */
export function parseNetReport(body: unknown): NetReport | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const code = b.code;
  const ref = typeof b.ref === "string" ? b.ref : "";
  const transport = typeof b.transport === "string" ? b.transport : "";
  const ticket = typeof b.ticket === "string" ? b.ticket : "";
  if (!isFaultCode(code) || !REF.test(ref) || !TRANSPORTS.has(transport) || !TICKETS.has(ticket)) return null;
  return { code, ref, transport, ticket };
}

// A relay that goes down turns into one report from every open tab at once.
// The count keeps all of them; the log keeps one line per code per interval.
const LOG_EVERY_MS = 10_000;
const counts = new Map<FaultCode, number>();
const lastLogged = new Map<FaultCode, number>();
const RECENT_MAX = 50;
const recent: (NetReport & { at: number })[] = [];
const since = Date.now();

export function recordNetReport(report: NetReport, now = Date.now(), log: (line: string) => void = console.warn): void {
  counts.set(report.code, (counts.get(report.code) ?? 0) + 1);
  recent.push({ ...report, at: now });
  if (recent.length > RECENT_MAX) recent.shift();
  if (now - (lastLogged.get(report.code) ?? 0) < LOG_EVERY_MS) return;
  lastLogged.set(report.code, now);
  const parts = [`[net-diag] ${faultLabel(report.code)} ref=${report.ref}`, `stage=${FAULTS[report.code].stage}`];
  if (report.transport) parts.push(`transport=${report.transport}`);
  if (report.ticket) parts.push(`ticket=${report.ticket}`);
  log(parts.join(" "));
}

/** What this process has heard since it started. */
export function netDiagSummary() {
  return {
    since: new Date(since).toISOString(),
    total: [...counts.values()].reduce((a, b) => a + b, 0),
    counts: Object.fromEntries([...counts.entries()].sort((a, b) => b[1] - a[1]).map(([c, n]) => [faultLabel(c), n])),
    recent: recent.map((r) => ({ code: faultLabel(r.code), ref: r.ref, at: new Date(r.at).toISOString() })),
  };
}

/** Test hook. */
export function _resetNetDiag(): void {
  counts.clear();
  lastLogged.clear();
  recent.length = 0;
}
