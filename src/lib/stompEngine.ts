// STomp (github.com/Fracital/powerMouse, npm @sysce/stomp, GPL-3.0), the second
// proxy engine: a service worker and controller of its own that rewrite pages
// and send their traffic through the epoxy build it pins (third_party/
// stomp-epoxy, AGPL-3.0), in a worker the controller starts. Both are served
// beside the app by the normal builds (vite.config.ts; stompPaths.ts names the
// folders). It starts the first time a tab on this engine needs it, and every
// step that can fail fails with a coded ProxyFault (proxy/faultCodes.ts, ST01-ST05).
//
// The first engine stays the default: nothing here runs until the Engine
// setting is "stomp", and a start that fails hands the tab back to the first.
import { wispFor } from "./api-origin";
import { popupEvents } from "./popupEvents";
import { FAULTS } from "./proxy/faultCodes";
import { clearFault, recordFault } from "./proxy/faultLog";
import { ProxyFault, classifyError, type FaultContext } from "./proxy/faults";
import { ticketContext } from "./proxy/link";
import { readSettings, onSettingsChange, type ProxyEngine } from "./settings";
import { STOMP_ASSETS, STOMP_DIR, STOMP_EPOXY_DIR, STOMP_ERROR_PAGE } from "./stompPaths";
import { authorizeWispUrl, stripWispToken } from "./wispAuth";

declare const __PORTABLE__: boolean;

/** How long the engine may take to become ready before it is called stuck. */
export const START_TIMEOUT_MS = 45_000;
// A relay ticket lasts 30 minutes and is only asked for at the upgrade. The
// engine keeps one socket for a long time, so the address it would reconnect
// with is renewed on this beat (wispAuth hands back the same one until it is
// close to running out).
const RENEW_EVERY_MS = 5 * 60_000;

/** The engine a new tab opens on. The SVG and loader builds do not carry the second one. */
export function chosenEngine(engine: ProxyEngine = readSettings().engine): ProxyEngine {
  const portable = typeof __PORTABLE__ === "boolean" && __PORTABLE__;
  return engine === "stomp" && !portable ? "stomp" : "default";
}

/** What a page in a tab tells its tab. */
export interface StompTabEvents {
  /** A navigation or a reload was sent. */
  start(): void;
  navigate(info: { url: string | null; title: string | null; icon: string | null }): void;
}

export interface StompTabFrame {
  element: HTMLIFrameElement;
  go(url: string): void;
  back(): void;
  forward(): void;
  reload(): void;
  /** Stops reporting this frame to its tab. */
  dispose(): void;
}

// The parts of the engine's controller this file uses; it is loaded by URL, so
// there is no type to import.
interface Controller {
  wait(): Promise<unknown>;
  setTransport(descriptor: unknown): Promise<void>;
  createFrame(element: HTMLIFrameElement): {
    go(url: string): Promise<unknown>;
    back(): Promise<boolean>;
    forward(): Promise<boolean>;
    reload(): Promise<boolean>;
  };
}

interface StompControllerClass {
  new (init: Record<string, unknown>): Controller;
  register(directory: string, options: Record<string, unknown>): Promise<ServiceWorkerRegistration>;
}

const here = (path: string) => new URL(path, location.origin).href;

let started: Promise<Controller> | null = null;
let currentWisp = "";
const owners = new Map<unknown, StompTabEvents>();

const descriptor = (wisp: string) => ({ module: here(`${STOMP_EPOXY_DIR}index.mjs`), options: [{ wisp }] });

/** The relay address with a ticket on it where it needs one. */
async function relayAddress(): Promise<string> {
  return authorizeWispUrl(await wispFor(readSettings().wisp));
}

const ctx = (): FaultContext => ({ transport: "epoxy", ...ticketContext(currentWisp) });

async function start(): Promise<Controller> {
  const fail = (code: keyof typeof FAULTS, err?: unknown) => {
    const detail = err ? classifyError(err).detail : "";
    return new ProxyFault(code, detail, ctx());
  };
  if (typeof __PORTABLE__ === "boolean" && __PORTABLE__) throw fail("ST01");
  if (!("serviceWorker" in navigator)) throw new ProxyFault("SW01", "", ctx());

  let StompController: StompControllerClass;
  try {
    ({ StompController } = await import(/* @vite-ignore */ here(`${STOMP_DIR}controller.mjs`)));
  } catch (err) {
    throw fail("ST02", err);
  }

  const wisp = await relayAddress();
  currentWisp = wisp;
  let controller: Controller;
  try {
    controller = new StompController({
      // Its promise, unawaited: the controller starts its workers while a first visit's worker installs.
      serviceworker: StompController.register(here(STOMP_DIR), { assets: STOMP_ASSETS }),
      transport: descriptor(wisp),
      directory: here(STOMP_DIR),
      codec: "xor",
      assets: STOMP_ASSETS,
      errorPage: here(`${STOMP_DIR}${STOMP_ERROR_PAGE}`),
      onNavigate: (info: { url: string | null; title: string | null; icon: string | null }, frame: unknown) =>
        owners.get(frame)?.navigate(info),
      onOpen: (url: string) => void popupEvents.emit(url),
      onRequest: noteRequest,
    });
  } catch (err) {
    throw fail("ST03", err);
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      controller.wait(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(fail("ST04")), START_TIMEOUT_MS);
      }),
    ]);
  } catch (err) {
    throw err instanceof ProxyFault ? err : fail("ST03", err);
  } finally {
    clearTimeout(timer);
  }
  renewTicket(controller);
  return controller;
}

// A document the engine could not produce is answered with its error page
// (STOMP_ERROR_PAGE); this is where the failure is counted, so the server's
// log and the console hear of it as they do for the first engine.
interface RequestInfo {
  url: string;
  destination: string;
  status: number;
  error?: string;
  kind?: "transport" | "timeout" | "routing" | "blocked" | "controller";
}
function noteRequest(info: RequestInfo): void {
  if (!info.error || info.kind === "blocked") return;
  if (info.destination !== "document" && info.destination !== "iframe") return;
  let fault: ProxyFault;
  if (info.kind === "timeout") fault = new ProxyFault("TO01", "", ctx());
  else {
    const { code, detail } = classifyError(new Error(info.error), ctx());
    fault = new ProxyFault(code === "IN01" ? "ST05" : code, detail, ctx());
  }
  recordFault(fault, { url: info.url });
}

function renewTicket(controller: Controller): void {
  setInterval(() => {
    if (document.visibilityState === "hidden") return;
    void (async () => {
      try {
        const next = await relayAddress();
        if (next === currentWisp) return;
        currentWisp = next;
        await controller.setTransport(descriptor(next));
      } catch {
        // The next beat tries again; the open socket carries on meanwhile.
      }
    })();
  }, RENEW_EVERY_MS);
  // A new relay in Settings goes into the running engine: open tabs use it from their next request.
  onSettingsChange((s) => {
    void (async () => {
      try {
        const next = await authorizeWispUrl(await wispFor(s.wisp));
        if (stripWispToken(next) === stripWispToken(currentWisp)) return;
        currentWisp = next;
        await controller.setTransport(descriptor(next));
      } catch {
        // Kept as it was.
      }
    })();
  });
}

function ensureStomp(): Promise<Controller> {
  started ??= start().then(
    (controller) => {
      clearFault();
      return controller;
    },
    (err) => {
      started = null; // the next tab tries again
      throw err;
    },
  );
  return started;
}

/** Starts the engine ahead of the first page, so typing the address is not spent waiting. */
export const warmStomp = (): void => void ensureStomp().catch(() => {});

/**
 * Puts the engine's page in `element` and reports it to `events`. The frame is
 * usable at once (the engine may still be starting; what it is asked to do is
 * done when it is ready). When the engine cannot start, `onFail` is called once
 * so the tab can be opened on the first engine instead.
 */
export function openStompTab(
  element: HTMLIFrameElement,
  events: StompTabEvents,
  onFail: (fault: ProxyFault) => void,
): StompTabFrame {
  let live = true;
  const frame = ensureStomp().then((controller) => {
    const f = controller.createFrame(element);
    if (live) owners.set(f, events);
    return f;
  });
  frame.catch((err: unknown) => {
    const fault = err instanceof ProxyFault ? err : new ProxyFault("ST03", classifyError(err).detail, ctx());
    // Said at once, with the code, and the tab opens on the other engine.
    recordFault(fault, { retrying: false });
    if (live) onFail(fault);
  });
  const run = (work: (f: Awaited<typeof frame>) => Promise<unknown>) => void frame.then(work).catch(() => {});
  return {
    element,
    go: (url) => {
      events.start();
      run((f) => f.go(url));
    },
    back: () => run((f) => f.back()),
    forward: () => run((f) => f.forward()),
    reload: () => {
      events.start();
      run((f) => f.reload());
    },
    dispose: () => {
      live = false;
      void frame.then((f) => owners.delete(f)).catch(() => {});
    },
  };
}
