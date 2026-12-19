import { defaultConfig } from "@mercuryworkshop/scramjet";
import { readSettings } from "./settings";



type SiteFlags = (typeof defaultConfig.siteFlags)[string];


export const SITE_FLAGS: Record<string, SiteFlags> = {
  
  
  
  
  
  "discord\\.com": {
    allowInvalidJs: true,
    allowFailedIntercepts: true,
  },
  
  
  "youtube\\.com": {
    encapsulateWorkers: true,
  },
};


export const SCRAMJET_DEV_FLAGS: { key: string; label: string; sub: string }[] = [
  { key: "rewriterLogs", label: "Rewriter logs", sub: "verbose console logging from the rewriter" },
  { key: "captureErrors", label: "Capture errors", sub: "trap page errors instead of letting them throw" },
  { key: "scramitize", label: "Scramitize", sub: "extra runtime sanitization of values" },
  {
    key: "disableComputedWrap",
    label: "Disable computed wrap",
    sub: "skip wrapping computed property access (faster, less safe)",
  },
];


export function scramjetFlagDefault(key: string): boolean {
  return Boolean(
    (defaultConfig.flags as Record<string, boolean>)[key],
  );
}



const userFlags = readSettings().rewriterFlags;

export const scramjetConfig = {
  ...defaultConfig,
  flags: { ...defaultConfig.flags, ...userFlags },
  siteFlags: { ...defaultConfig.siteFlags, ...SITE_FLAGS },
};
