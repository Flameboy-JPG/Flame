import { ManagedPlugin } from "@mercuryworkshop/scramjet-controller";
import type { Frame } from "@mercuryworkshop/scramjet-controller";
import { fillHistoryUrl } from "../proxy/historyUrl";

/**
 * Stops url-less pushState/replaceState from sending the frame to "/undefined"
 * (see fillHistoryUrl). Tapped at init.post so it wraps Scramjet's own history
 * proxy rather than being replaced by it.
 */
export class HistoryUrlPlugin extends ManagedPlugin {
  constructor() {
    super("cherri-history-url", []);
  }

  install(frame: Frame): void {
    this.tap(frame.hooks.init.post, (ctx) => {
      const win = ctx?.window;
      if (!win) return;
      const proto = win.History.prototype;
      for (const method of ["pushState", "replaceState"] as const) {
        const original = proto[method];
        proto[method] = function (this: History, ...args: unknown[]) {
          return original.apply(this, fillHistoryUrl(args, win.location.href));
        };
      }
    });
  }
}
