

export type Tier =
  | "trivial" 
  | "spa" 
  | "auth" 
  | "fingerprint" 
  | "antibot" 
  | "media"; 

export type Signal =
  
  | "navigates"
  
  | "renders"
  
  | "no-js-errors"
  
  | "xhr-ok"
  
  | "session-persists"
  
  | "challenge-passes"
  
  | "identity-consistent"
  
  | "media-plays";

export interface CompatSite {
  id: string;
  url: string;
  tier: Tier;
  
  signals: Signal[];
  
  scramjet?: "pass" | "partial" | "fail" | "unknown";
  notes?: string;
}

export const COMPAT_SITES: CompatSite[] = [
  
  {
    id: "example",
    url: "https://example.com/",
    tier: "trivial",
    signals: ["navigates", "renders"],
    scramjet: "pass",
  },
  {
    id: "wikipedia",
    url: "https://en.wikipedia.org/wiki/Main_Page",
    tier: "trivial",
    signals: ["navigates", "renders", "no-js-errors"],
    scramjet: "pass",
  },

  
  {
    id: "reddit",
    url: "https://www.reddit.com/",
    tier: "spa",
    signals: ["navigates", "renders", "xhr-ok", "no-js-errors"],
    scramjet: "unknown",
    notes: "heavy SPA, lots of dynamic property access — good membrane stress test",
  },
  {
    id: "youtube",
    url: "https://www.youtube.com/",
    tier: "media",
    signals: ["navigates", "renders", "xhr-ok", "media-plays"],
    scramjet: "unknown",
    notes: "MSE/range requests + blob URLs; exercises media path",
  },
  {
    id: "discord",
    url: "https://discord.com/app",
    tier: "spa",
    signals: ["navigates", "renders", "xhr-ok"],
    scramjet: "unknown",
    notes: "service-worker-heavy, websockets",
  },

  
  {
    id: "github",
    url: "https://github.com/login",
    tier: "auth",
    signals: ["navigates", "renders", "session-persists"],
    scramjet: "unknown",
    notes: "per-origin cookie jar correctness",
  },

  
  {
    id: "creepjs",
    url: "https://abrahamjuliot.github.io/creepjs/",
    tier: "fingerprint",
    signals: ["navigates", "renders", "identity-consistent"],
    scramjet: "unknown",
    notes: "the reference fingerprint auditor; surfaces UA/TLS/navigator drift",
  },
  {
    id: "browserleaks-js",
    url: "https://browserleaks.com/javascript",
    tier: "fingerprint",
    signals: ["navigates", "renders", "identity-consistent"],
    scramjet: "unknown",
  },
  {
    id: "httpbin-headers",
    url: "https://httpbin.org/headers",
    tier: "fingerprint",
    signals: ["navigates", "renders"],
    scramjet: "pass",
    notes:
      "wire-coherence probe: the JSON shows the User-Agent/Sec-Ch-Ua the server actually received. In disguise mode these should now match the spoofed profile, not the real browser.",
  },
  {
    id: "tls-fingerprint",
    url: "https://tls.peet.ws/api/all",
    tier: "fingerprint",
    signals: ["navigates", "renders"],
    scramjet: "unknown",
    notes:
      "TLS probe: JSON shows the JA3/JA4 the SERVER saw. FINDING (2026-06-28): neither transport is Chrome — epoxy = slim rustls handshake (~10 ciphers, cleaner); libcurl = vanilla OpenSSL (~109 ciphers + ffdhe, MORE bot-like). No curl-impersonate available; epoxy is the better stealth choice.",
  },

  
  {
    id: "cloudflare-challenge",
    url: "https://nopecha.com/demo/cloudflare",
    tier: "antibot",
    signals: ["navigates", "challenge-passes"],
    scramjet: "unknown",
    notes: "Cloudflare managed-challenge demo; the headline anti-block metric",
  },
];


export const TIER_WEIGHT: Record<Tier, number> = {
  trivial: 1,
  spa: 3,
  auth: 3,
  media: 4,
  fingerprint: 4,
  antibot: 5,
};

export interface CompatResult {
  id: string;
  engine: string; 
  passed: Signal[];
  failed: Signal[];
  durationMs?: number; 
  error?: string;
}


export function siteScore(site: CompatSite, result: CompatResult): number {
  if (site.signals.length === 0) return 1;
  const passed = result.passed.filter((s) => site.signals.includes(s)).length;
  return passed / site.signals.length;
}


export function aggregateScore(results: CompatResult[]): number {
  const byId = new Map(COMPAT_SITES.map((s) => [s.id, s]));
  let num = 0;
  let den = 0;
  for (const r of results) {
    const site = byId.get(r.id);
    if (!site) continue;
    const w = TIER_WEIGHT[site.tier];
    num += w * siteScore(site, r);
    den += w;
  }
  return den === 0 ? 0 : num / den;
}
