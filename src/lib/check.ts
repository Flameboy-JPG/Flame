// The browser check: a page from the ahki package, served by our backend at
// /api/check/page and opened here in a frame. It fingerprints the browser,
// scans for extensions and, when the server asks, shows a captcha; what it
// hands back is a pass for the sign-up or sign-in that needed one. All of the
// check's own code stays in that page, so none of it is in this bundle.
import { apiOrigin } from "./api-origin";
import { appRoot } from "./app-root";
import { deviceFields } from "./fingerprint";
import { CHECK_VERSION as VERSION, INTERVAL_MS, checkPlan } from "./checkPlan";
import { authHeaders, sessionUserId } from "./session";

export type CheckPurpose = "signup" | "login" | "sync" | "daily" | "wisp";

// Inline, not classes: the frame holds another document with a look of its
// own, and the backdrop has to be that page's colour before it has painted.
const SHOWN = "position:fixed;inset:0;width:100%;height:100%;border:0;z-index:2147483647;background:#0d0d0e;color-scheme:dark";
const HIDDEN = "position:fixed;left:0;top:0;width:1px;height:1px;border:0;opacity:0;pointer-events:none";

// A page that never says it is ready is a server without the check (or a
// filter eating the frame): nothing was shown, so nothing is lost by moving on.
const READY_MS = 8_000;
// Someone is solving a puzzle; the challenge itself lapses after five minutes.
const GATE_MS = 10 * 60_000;
// The deep check scans the whole list gently, out of sight: on a Chromebook
// it took up to 85 s flat out, and a run cut off is retried an hour later.
const SYNC_MS = 5 * 60_000;
// The check after an update is shown, but never holds the app for longer than
// this: past it the frame goes out of sight and finishes there.
const SYNC_SHOW_MS = 20_000;

/**
 * Runs one check and resolves with its pass, "" when it could not be made
 * (no such page, offline, timed out), or null when the person closed the
 * puzzle. Never rejects. While they are failing it the page stays up with its
 * own "try again", so this does not resolve; `quiet` runs it out of sight
 * unless the server asks for a captcha.
 */
export function runCheck(purpose: CheckPurpose, opts: { d?: string; quiet?: boolean } = {}): Promise<string | null> {
  return new Promise((resolve) => {
    const src = `${apiOrigin()}/api/t/p${opts.quiet ? "#s" : ""}`;
    const origin = new URL(src, location.href).origin;
    // createElementNS: the SVG build is an XML document, where createElement
    // does not make an HTML frame.
    const frame = document.createElementNS("http://www.w3.org/1999/xhtml", "iframe") as HTMLIFrameElement;
    frame.title = "Browser check";
    frame.style.cssText = HIDDEN;
    let shown = false;
    let captcha = false;
    let peek: ReturnType<typeof setTimeout> | undefined;
    let timer = setTimeout(() => finish(""), READY_MS);
    const show = () => {
      shown = true;
      frame.style.cssText = SHOWN;
    };
    const finish = (pass: string | null) => {
      clearTimeout(timer);
      clearTimeout(peek);
      window.removeEventListener("message", onMessage);
      frame.remove();
      resolve(pass);
    };
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frame.contentWindow || e.origin !== origin) return;
      const msg = e.data as { ahki?: unknown; pass?: unknown; status?: unknown } | null;
      if (msg?.ahki === "ready") {
        clearTimeout(timer);
        timer = setTimeout(() => finish(""), purpose === "sync" ? SYNC_MS : GATE_MS);
        if (!opts.quiet) {
          show();
          if (purpose === "sync")
            peek = setTimeout(() => {
              if (!captcha) frame.style.cssText = HIDDEN;
            }, SYNC_SHOW_MS);
        }
        // The session goes to our own backend's page and nowhere else: the
        // target origin is the one the frame was opened on.
        frame.contentWindow?.postMessage(
          {
            ahki: "go",
            purpose,
            d: opts.d,
            ref: document.referrer.slice(0, 500),
            path: location.pathname.slice(0, 200),
            headers: purpose === "sync" || purpose === "daily" ? authHeaders() : {},
          },
          origin,
        );
      } else if (msg?.ahki === "show") {
        captcha = true;
        clearTimeout(timer);
        timer = setTimeout(() => finish(""), GATE_MS);
        show();
      } else if (msg?.ahki === "fail") {
        // Out of sight there is no "try again" to press. In view, a page-load
        // check that failed (a refused network, an unsolved puzzle) stays up:
        // letting it time out would let the visitor in after all.
        if (!shown) finish("");
        else if (purpose === "sync") {
          clearTimeout(timer);
          clearTimeout(peek);
        }
      } else if (msg?.ahki === "done") {
        finish(msg.status === "cancel" ? null : typeof msg.pass === "string" ? msg.pass : "");
      }
    };
    window.addEventListener("message", onMessage);
    frame.src = src;
    appRoot().appendChild(frame);
  });
}

/**
 * fetch() for a feature behind the day's puzzle (the assistant, AI
 * playlists). The JSON body has to carry `chk: ""`, which is how the server
 * knows this build can show one. When it answers that the puzzle is due, the
 * check runs in view and the request is sent again, once; a check that could
 * not run hands back the refusal as it came.
 */
export async function gatedFetch(url: string, init: RequestInit): Promise<Response> {
  const res = await fetch(url, init);
  if (res.status !== 403) return res;
  const data = (await res.clone().json().catch(() => null)) as { check?: unknown } | null;
  if (data?.check !== "daily" || !(await runCheck("daily"))) return res;
  return fetch(url, init);
}

// A device key, so cloud save leaves it alone.
const STAMP_KEY = "cherri_dev_chk";
const RETRY_MS = 60 * 60_000;
// Off the boot path, as the device report is.
const DELAY_MS = 15_000;

declare const __PORTABLE__: boolean;
// The copies served off a CDN (the SVG and loader builds). The sites
// themselves check every visitor in view once a day; a copy checks only
// signed-in browsers, in view once and out of sight after that.
const PORTABLE = (typeof __PORTABLE__ === "boolean" && __PORTABLE__) || Boolean(import.meta.env?.VITE_HASH_ROUTER);

// "<version>:<account id, empty when signed out>:<when>"
const stamp = (who: string, at: number) => `${VERSION}:${who}:${at}`;

/** Notes that this browser was just checked for whoever is signed in, so the
 * shell does not check it again on the page a sign-in lands on. */
export function markChecked(at = Date.now()): void {
  try {
    localStorage.setItem(STAMP_KEY, stamp(sessionUserId() ?? "", at));
  } catch {
    // No storage: the shell checks quietly on each load instead.
  }
}

let pending = false;

/**
 * The daily deep check, run by the shell after load. The sites are behind the
 * gate (Caddy asks /api/check/gate before serving the app), whose check is the
 * light one shown while the site loads; this one runs out of sight for every
 * browser that got through, scans the whole extension list with the timing
 * probes, and ties the browser to the account when someone is signed in. A
 * CDN copy has no gate: there only accounts are checked, shown the first time
 * after an update and quiet after that. It never signs
 * anyone out and nothing waits on it: a check that cannot run leaves the page
 * as it was. `fromTimer` is the re-run in a tab left open, which must not
 * come up over whatever the person is in the middle of.
 */
export async function syncCheck(fromTimer = false): Promise<void> {
  if (pending) return;
  const who = sessionUserId() ?? "";
  let last = "";
  let storage = true;
  try {
    last = localStorage.getItem(STAMP_KEY) ?? "";
  } catch {
    storage = false;
  }
  const plan = checkPlan(last, who, Date.now(), { portable: PORTABLE, storage, fromTimer });
  if (plan === "skip") return;
  pending = true;
  try {
    const quiet = plan === "quiet";
    if (quiet) {
      await new Promise((resolve) => setTimeout(resolve, DELAY_MS));
      if (document.visibilityState !== "visible")
        await new Promise((resolve) => document.addEventListener("visibilitychange", resolve, { once: true }));
    }
    const { d } = await deviceFields(undefined, quiet ? 30_000 : 1_500);
    if ((sessionUserId() ?? "") !== who) return;
    const pass = await runCheck("sync", { d, quiet });
    // One that could not run is tried again in an hour, out of sight.
    if ((sessionUserId() ?? "") === who) markChecked(pass ? Date.now() : Date.now() - INTERVAL_MS + RETRY_MS);
    // A tab left open for days reports each day too, not only when it loads.
    setTimeout(() => void syncCheck(true), (pass ? INTERVAL_MS : RETRY_MS) + 1_000);
  } finally {
    pending = false;
  }
}
