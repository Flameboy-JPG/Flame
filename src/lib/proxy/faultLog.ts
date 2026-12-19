// Where proxy faults are noted: a short list for the console, a window event the
// app's notice listens for, and a small report to the server so a failure that
// strikes many people shows in its log.
//
// A window event and not a store the notice imports: the notice lives in the
// entry bundle, this file in the proxy's own chunk, and a module both import
// becomes a chunk of its own with its own copy of the string decoder.
import { FAULTS, type FaultCode } from "./faultCodes";
import { buildReport, faultTag, type ProxyFault, type ReportExtra } from "./faults";

export const FAULT_EVENT = "cherri:proxy-fault";

/** The event's `detail`: null once the proxy is working again. */
export interface FaultNotice {
  code: FaultCode;
  tag: string;
  report: string;
  /** The boot loop will try again by itself. */
  retrying: boolean;
}

const KEEP = 20;
const recent: { code: FaultCode; ref: string; at: number }[] = [];

/** The last faults of this page, newest last. For the console: `__cherriFaults()`. */
export const recentFaults = (): readonly { code: FaultCode; ref: string; at: number }[] => recent;

// Two failures in a row with one cause (every request of a page hitting the
// same dead relay) are one notice.
const SAME_MS = 5_000;
let lastCode: FaultCode | null = null;
let lastAt = 0;

// One report per code a minute and a few per page: a dead relay fails every
// request, and the server only needs to hear it once.
const REPORT_EVERY_MS = 60_000;
const REPORT_MAX = 8;
const reported = new Map<FaultCode, number>();
let reportedTotal = 0;

function report(fault: ProxyFault): void {
  const now = Date.now();
  if (reportedTotal >= REPORT_MAX) return;
  if (now - (reported.get(fault.code) ?? 0) < REPORT_EVERY_MS) return;
  reported.set(fault.code, now);
  reportedTotal++;
  try {
    // Relative path: src/main.tsx rewrites it onto the API origin. No address,
    // no relay host, no detail text: the code, the reference and two words.
    void fetch("/api/diag/net", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: fault.code,
        ref: fault.ref,
        transport: fault.ctx.transport ?? "",
        ticket: fault.ctx.ticket ?? "",
      }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // no fetch, nothing to tell
  }
}

export function recordFault(fault: ProxyFault, extra: ReportExtra & { retrying?: boolean } = {}): void {
  recent.push({ code: fault.code, ref: fault.ref, at: fault.at });
  if (recent.length > KEEP) recent.shift();

  const now = Date.now();
  const repeat = fault.code === lastCode && now - lastAt < SAME_MS;
  lastCode = fault.code;
  lastAt = now;
  if (repeat) return;

  console.warn(`[proxy] ${faultTag(fault)} ${FAULTS[fault.code].title}${fault.detail ? `: ${fault.detail}` : ""}`);
  report(fault);

  // A failure of one site's page is shown in that page. Only a failure of the
  // proxy itself is worth the app's notice.
  if (FAULTS[fault.code].scope !== "system" || typeof window === "undefined") return;
  const detail: FaultNotice = {
    code: fault.code,
    tag: faultTag(fault),
    report: buildReport(fault, extra),
    retrying: Boolean(extra.retrying),
  };
  window.dispatchEvent(new CustomEvent<FaultNotice | null>(FAULT_EVENT, { detail }));
}

/** The proxy started: whatever the notice said is over. */
export function clearFault(): void {
  lastCode = null;
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent<FaultNotice | null>(FAULT_EVENT, { detail: null }));
}

if (typeof window !== "undefined") {
  (window as unknown as { __cherriFaults?: () => unknown }).__cherriFaults = () => recent.slice();
}
