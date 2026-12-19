import { wispFor } from "../api-origin";
import { Controller, ManagedPlugin, type Frame } from "@mercuryworkshop/scramjet-controller";
import { defaultConfig, defaultConfigDev } from "@mercuryworkshop/scramjet";
import { controlledServiceWorker } from "../serviceWorker";
import { readSettings } from "../settings";
import { shieldParentHistory } from "../history-shield";
import { urlCodec } from "./urlCodec";
import type { FaultCode } from "./faultCodes";
import { clearFault, recordFault } from "./faultLog";
import { faultFrom, type FaultContext } from "./faults";
import { openLink } from "./link";
import { isolateFrame, viewAs } from "../viewAs";
import {
  assetUrl,
  injectAssetPath,
  proxyPrefixForScope,
  scramjetAssetPath,
  wasmAssetPath,
} from "./config";


// In a view-as window every proxied page reads that person's data, not the
// owner's (see isolateFrame). init.pre is the last point before scramjet
// wraps the page's storage and IndexedDB.
class ViewAsPlugin extends ManagedPlugin {
  constructor() {
    super("view-as", []);
  }

  install(frame: Frame): void {
    this.tap(frame.hooks.init.pre, (ctx) => {
      if (ctx?.window) isolateFrame(ctx.window as Window & typeof globalThis);
    });
  }
}

let bootPromise: Promise<Controller> | null = null;

// Gives a failure at one step the code of that step. The transports' own errors
// are coded where they are caught (guard.ts, link.ts).
async function atStage<T>(stage: FaultContext["stage"], work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    throw faultFrom(err, { stage });
  }
}

async function createController(): Promise<Controller> {
  const { worker: serviceworker, registration } = await atStage("worker", controlledServiceWorker);
  // Follows the Transport setting like Riptide does. libcurl.js ships a frozen
  // CA bundle and cannot take extra roots (curl error 60 on newer Let's
  // Encrypt chains); Epoxy gets the missing root added in ./epoxy. When the
  // chosen one cannot start, openLink falls back to the other.
  const { wisp: wispSetting, transport: kind } = readSettings();
  const wisp = await wispFor(wispSetting);
  const { transport } = await openLink(kind, wisp, () => ({
    build: typeof __BUILD_ID__ === "string" ? __BUILD_ID__ : undefined,
  }));
  const scopePath = new URL(registration.scope).pathname;

  const scramjet = await atStage("engine", async () => {
    const controller = new Controller({
      serviceworker,
      transport,
      scramjetConfig: import.meta.env.DEV ? defaultConfigDev : defaultConfig,
      config: {
        prefix: proxyPrefixForScope(scopePath),
        codec: urlCodec,
        scramjetPath: assetUrl(scopePath, scramjetAssetPath()),
        injectPath: assetUrl(scopePath, injectAssetPath()),
        wasmPath: assetUrl(scopePath, wasmAssetPath()),
      },
    });
    await controller.wait();
    return controller;
  });
  shieldParentHistory();
  // Here and not at each createFrame call: there are four of them.
  if (viewAs) {
    const create = scramjet.createFrame.bind(scramjet);
    scramjet.createFrame = (element, options) =>
      create(element, { ...options, plugins: [...(options?.plugins ?? []), new ViewAsPlugin()] });
  }
  return scramjet;
}

export function bootController(): Promise<Controller> {
  if (!bootPromise) {
    bootPromise = createController().catch((error) => {
      bootPromise = null;
      throw error;
    });
  }
  return bootPromise;
}

const MAX_BOOT_ATTEMPTS = 30;

/** A start that cannot work however often it is tried: a browser without workers, an address both transports refuse. */
function hopeless(code: FaultCode): boolean {
  return code === "SW01" || code === "CF01";
}

export function bootControllerWithRetry(): Promise<Controller> {
  let attempts = 0;
  const tryBoot = (): Promise<Controller> =>
    bootController().then(
      (controller) => {
        clearFault();
        return controller;
      },
      (err) => {
        attempts += 1;
        const fault = faultFrom(err, { stage: "engine" });
        const giveUp = attempts >= MAX_BOOT_ATTEMPTS || hopeless(fault.code);
        // Said at the first failure, not after the last of thirty: until now a
        // proxy that could not start just sat there for minutes.
        recordFault(fault, { retrying: !giveUp });
        if (giveUp) throw fault;
        return new Promise((resolve, reject) => {
          window.setTimeout(() => {
            tryBoot().then(resolve, reject);
          }, Math.min(1000 * attempts, 5000));
        });
      },
    );
  return tryBoot();
}
