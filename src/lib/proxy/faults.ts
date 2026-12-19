// Turns whatever the transports throw into one of the codes in faultCodes.ts,
// and builds what a person sees: an error page for a navigation, a short
// message for everything else, and a text report to paste.
//
// The transports' own errors are the only thing to go on, and they say little:
// epoxy reports a refused relay (HTTP 403, 200 without an upgrade) as "websocket
// did not open", and the OpenSSL one reports a refused relay, a refused site and
// a closed stream alike as "error code 7". The rules below are the wordings seen
// in real failures (see faults.test.ts); the ticket state in the context is what
// tells a ticket the relay rejected from a relay that is just down.
import { FAULTS, faultLabel, type FaultCode } from "./faultCodes";

export type TicketState =
  | "off" // the server does not ask for tickets
  | "attached" // the relay address carries one
  | "missing" // the relay is ours and wants one, and none could be had
  | "none"; // a relay of the person's own: no ticket involved

export interface FaultContext {
  /** Which transport carried the request: "epoxy" or "openssl". */
  transport?: "epoxy" | "openssl";
  ticket?: TicketState;
  /** The ticket fault recorded when the ticket could not be had, so a relay refusal is reported as that. */
  ticketFault?: FaultCode;
  /** Where a bare error came from, when the text alone would not say. */
  stage?: "worker" | "runtime" | "ticket" | "engine";
}

const MAX_DETAIL = 200;

/** The error's own words, with the transports' wrapping and anything address-like taken out. */
export function detailOf(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  return raw
    .replace(/^Internal Service Worker Error:\s*/i, "")
    .replace(/^(Type)?Error:\s*/i, "")
    .replace(/Hyper client:\s*hyper_util::client::legacy::Error/g, "hyper")
    .replace(/\b(?:https?|wss?):\/\/\S+/gi, "<url>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_DETAIL);
}

type Rule = [test: RegExp, code: FaultCode];

// Most specific first: the first rule that matches wins.
export const RULES: Rule[] = [
  [/must end with a trailing|must use the ws|InvalidUrlScheme|NoUrlHost|NoUrlPort/i, "CF01"],
  // STomp's relay transport says this for a relay that took the connection and closed it, or never opened one.
  [/closed before the relay spoke/i, "RL01"],
  [/MuxTaskEnded|MuxKilled|Multiplexor task ended|WsImplSocketClosed|websocket closed|Wisp transport already closed|WispTransportClosed/i, "RL03"],
  [/WebSocketConnectFailed|websocket did not open|Wisp WebSocket failed/i, "RL01"],
  [/Maximum stream count|MaxStreamCountReached|Throttled/i, "RL04"],
  [/Incompatible protocol|IncompatibleProtocolVersion|Authentication required|Invalid username\/password|ExtensionsNotSupported|Password protocol|Certificate authentication/i, "RL05"],
  [/Destination address is blocked|ServerStreamBlockedAddress/i, "BL01"],
  [/ExpiredContext|CertExpired|certificate has expired|NotValidYet/i, "TL02"],
  [/NotValidForName|\berror code 51\b|certificate name/i, "TL03"],
  [/InvalidCertificate|UnknownIssuer|BadSignature|CertRevoked|\berror code (?:58|59|60|77|82|83|90|91)\b|SSL peer certificate/i, "TL01"],
  [/HandshakeFailure|ProtocolVersion|AlertReceived|NoCipherSuites/i, "TL04"],
  [/tls handshake eof|\berror code 35\b|SSL connect error/i, "NT04"],
  [/invalid information|ServerStreamInvalidInfo|InvalidDnsName|invalid dns name|\berror code 6\b|could not resolve|getaddrinfo|ENOTFOUND|NXDOMAIN|name or service not known/i, "DN01"],
  [/unreachable|ServerStreamUnreachable|ENETUNREACH|EHOSTUNREACH/i, "NT01"],
  [/not responding|ServerStreamConnectionTimedOut|ServerStreamTimedOut|TCP timed out|timed? ?out|\berror code 28\b|ETIMEDOUT/i, "NT03"],
  [/refusing connection|ServerStreamConnectionRefused|ConnectionRefused|connection refused|ECONNREFUSED|\berror code 7\b|could not connect to server/i, "NT02"],
  [/IncompleteMessage|closed before message completed|\berror code (?:52|55|56)\b|empty reply|ConnectionReset|connection reset|BrokenPipe|connection aborted/i, "NT05"],
];

export interface Classified {
  code: FaultCode;
  detail: string;
}

export function classifyError(err: unknown, ctx: FaultContext = {}): Classified {
  const detail = detailOf(err);
  const text = err instanceof Error ? `${err.name} ${err.message}` : String(err ?? "");

  if (ctx.stage === "worker") {
    if (/no service worker support/i.test(text)) return { code: "SW01", detail };
    if (/failed to register|blocked by a browser extension/i.test(text)) return { code: "SW02", detail };
    return { code: "SW03", detail };
  }
  if (ctx.stage === "runtime") return { code: "RT01", detail };
  if (ctx.stage === "engine") {
    // A relay or address problem found while the engine starts is still that problem.
    const hit = RULES.find(([re]) => re.test(text));
    const code = hit?.[1];
    return { code: code === "CF01" || code?.startsWith("RL") ? code : "RT02", detail };
  }

  const hit = RULES.find(([re]) => re.test(text));
  let code: FaultCode = hit ? hit[1] : "IN01";

  // The relay never opened: whether that was the ticket depends on what the address carried.
  if (code === "RL01") {
    if (ctx.ticket === "missing") code = ctx.ticketFault ?? "TK01";
    else if (ctx.ticket === "attached") code = "RL02";
  }
  return { code, detail };
}

/** The failure of a ticket request, by what the server or the network did. */
export type TicketFailure = "network" | "denied" | "garbled" | "incomplete";
export const TICKET_FAULT: Record<TicketFailure, FaultCode> = {
  network: "TK01",
  denied: "TK02",
  incomplete: "TK03",
  garbled: "TK04",
};

function makeRef(): string {
  const bytes = new Uint8Array(3);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * A failure with a code. `message` leads with the label so the plain-text 500
 * the worker answers with (and the banner, and the console) carry it too.
 * `ref` is a six-digit reference the server's log line repeats, so a pasted
 * code can be found there.
 */
export class ProxyFault extends Error {
  readonly code: FaultCode;
  readonly detail: string;
  readonly ctx: FaultContext;
  readonly ref: string;
  readonly at: number;

  constructor(code: FaultCode, detail = "", ctx: FaultContext = {}) {
    super(`[${faultLabel(code)}] ${FAULTS[code].title}.${detail ? ` (${detail})` : ""}`);
    this.name = "ProxyFault";
    this.code = code;
    this.detail = detail;
    this.ctx = ctx;
    this.ref = makeRef();
    this.at = Date.now();
  }
}

/** Gives `err` a code (keeps it if it has one already). */
export function faultFrom(err: unknown, ctx: FaultContext = {}): ProxyFault {
  if (err instanceof ProxyFault) return err;
  const { code, detail } = classifyError(err, ctx);
  return new ProxyFault(code, detail, ctx);
}

/** A code and its reference, as pasted: "CH-RL02-a1b2c3". */
export const faultTag = (f: Pick<ProxyFault, "code" | "ref">): string => `${faultLabel(f.code)}-${f.ref}`;

export interface ReportExtra {
  /** The address that was being opened. Only its host goes in. */
  url?: string;
  build?: string;
  relay?: "own" | "pool" | "custom";
}

function hostOf(url: string | undefined): string {
  if (!url) return "";
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** The text a person copies. No full address, no relay host, no stack. */
export function buildReport(f: ProxyFault, extra: ReportExtra = {}): string {
  const def = FAULTS[f.code];
  const rows: [string, string | undefined][] = [
    ["code", faultTag(f)],
    ["stage", def.stage],
    ["what", def.title],
    ["time", new Date(f.at).toISOString()],
    ["connection", f.ctx.transport],
    ["ticket", f.ctx.ticket],
    ["relay", extra.relay],
    ["site", hostOf(extra.url) || undefined],
    ["detail", f.detail || undefined],
    ["build", extra.build],
  ];
  return rows
    .filter((r): r is [string, string] => Boolean(r[1]))
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]);

/**
 * The page a navigation gets when the transport failed: the same answer the
 * browser would show for a dead site, but with the reason and a code to quote.
 * Self-contained (no files to fetch through the very thing that is failing),
 * and its one script only copies text and reloads.
 */
export function renderFaultPage(f: ProxyFault, extra: ReportExtra = {}): string {
  const def = FAULTS[f.code];
  const report = buildReport(f, extra);
  const host = hostOf(extra.url);
  const tag = faultTag(f);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(def.title)}</title>
<style>
:root{color-scheme:light dark;--bg:#fff8f7;--card:#ffe9e8;--fg:#3a1d20;--mute:#85525a;--pri:#9c4054;--onpri:#fff}
@media(prefers-color-scheme:dark){:root{--bg:#1a1112;--card:#271d1e;--fg:#f0dee0;--mute:#c9b3b5;--pri:#ffb2bd;--onpri:#5f1129}}
*{box-sizing:border-box}html,body{height:100%;margin:0}
body{display:grid;place-items:center;padding:24px;background:var(--bg);color:var(--fg);font:15px/1.55 system-ui,sans-serif}
main{width:min(460px,100%);text-align:center}
.tag{display:inline-block;margin-bottom:14px;padding:4px 12px;border-radius:999px;background:var(--card);color:var(--pri);font:600 12px/1.4 ui-monospace,monospace;letter-spacing:.04em}
h1{margin:0 0 8px;font:600 22px/1.3 system-ui,sans-serif}
p{margin:0 auto 22px;max-width:40ch;color:var(--mute)}
.host{display:block;color:var(--fg);font-weight:600;word-break:break-all}
.row{display:flex;gap:8px;justify-content:center;flex-wrap:wrap}
button{font:500 14px/1 system-ui,sans-serif;border:0;border-radius:999px;padding:12px 22px;cursor:pointer}
.go{background:var(--pri);color:var(--onpri)}.alt{background:var(--card);color:var(--fg)}
details{margin-top:26px;text-align:left;color:var(--mute);font-size:13px}
summary{cursor:pointer;text-align:center}
textarea{width:100%;height:150px;margin-top:10px;padding:12px;border:0;border-radius:14px;background:var(--card);color:var(--fg);font:12px/1.5 ui-monospace,monospace;resize:none}
</style></head><body><main>
<div class="tag">${esc(tag)}</div>
<h1>${esc(def.title)}</h1>
<p>${host ? `<span class="host">${esc(host)}</span>` : ""}${esc(def.hint)}</p>
<div class="row"><button class="go" id="r" type="button">Try again</button><button class="alt" id="c" type="button">Copy diagnostic</button></div>
<details><summary>Details</summary><textarea id="t" readonly spellcheck="false">${esc(report)}</textarea></details>
</main>
<script>
(function(){
var t=document.getElementById("t"),c=document.getElementById("c");
document.getElementById("r").onclick=function(){location.reload()};
c.onclick=function(){
var done=function(){c.textContent="Copied";setTimeout(function(){c.textContent="Copy diagnostic"},1800)};
var fallback=function(){t.parentNode.open=true;t.focus();t.select();try{if(document.execCommand("copy"))done();else c.textContent="Select and copy below"}catch(e){c.textContent="Select and copy below"}};
try{navigator.clipboard.writeText(t.value).then(done,fallback)}catch(e){fallback()}
};
})();
</script></body></html>`;
}

/**
 * A request for a page (the one a tab or a frame is opening), as opposed to a
 * script or an image. A failed page gets an error page; a failed script gets
 * an error, and the page that wanted it decides what to do.
 */
export function isNavigationRequest(method: string, headers: readonly (readonly [string, string])[]): boolean {
  if (method.toUpperCase() !== "GET") return false;
  let accept = "";
  for (const [k, v] of headers) {
    const key = k.toLowerCase();
    if (key === "sec-fetch-dest") return /^(document|iframe|frame)$/i.test(v);
    if (key === "accept") accept = v;
  }
  return /^text\/html/i.test(accept);
}
