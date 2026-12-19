import { readSettings } from "../settings";
import {
  getMode,
  setMode,
  isMembraneEnabled,
  setMembraneEnabled,
  getUserAgentOverride,
  setUserAgentOverride,
  type IdentityMode,
} from "./identity";


export function installRiptideDevtools(): void {
  const api = {
    membrane(on?: boolean): boolean {
      const next = on ?? !isMembraneEnabled();
      setMembraneEnabled(next);
      console.log(
        `%c[riptide] membrane ${next ? "ON" : "OFF"}%c — reload the page to apply`,
        `color:${next ? "#22c55e" : "#f43f5e"};font-weight:bold`,
        "color:inherit",
      );
      return next;
    },
    mode(m?: IdentityMode): IdentityMode {
      if (m) setMode(m);
      const cur = getMode();
      console.log(`[riptide] identity mode: ${cur}`);
      return cur;
    },
    ua(next?: string): string {
      if (next !== undefined) setUserAgentOverride(next);
      const cur = getUserAgentOverride();
      console.log(`[riptide] user agent: ${cur || "<browser default>"}`);
      return cur;
    },
    status() {
      const s = {
        identityMode: getMode(),
        membrane: isMembraneEnabled(),
        transport: readSettings().transport,
        userAgent: getUserAgentOverride() || "<browser default>",
      };
      console.table(s);
      return s;
    },
  };
  (window as unknown as { riptide: typeof api }).riptide = api;
}
