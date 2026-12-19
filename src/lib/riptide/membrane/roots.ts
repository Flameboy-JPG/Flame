

import type { IdentityProfile } from "../identity";

export function navigatorRoot(p: IdentityProfile): Record<string, () => unknown> {
  const frozenLangs = Object.freeze([...p.languages]);
  return {
    userAgent: () => p.ua,
    appVersion: () => p.ua.replace("Mozilla/", ""),
    platform: () => p.platform,
    vendor: () => p.vendor,
    language: () => p.language,
    languages: () => frozenLangs,
    hardwareConcurrency: () => p.hardwareConcurrency,
    deviceMemory: () => p.deviceMemory,
  };
}

export function screenRoot(p: IdentityProfile): Record<string, () => unknown> {
  return {
    width: () => p.screen.width,
    height: () => p.screen.height,
    availWidth: () => p.screen.availWidth,
    availHeight: () => p.screen.availHeight,
    colorDepth: () => p.screen.colorDepth,
    pixelDepth: () => p.screen.pixelDepth,
  };
}


export interface FrameNavigation {
  
  getHref(): string;
  
  go(url: string): void;
}


export function locationRoot(nav: FrameNavigation): Location {
  const parsed = () => new URL(nav.getHref());
  const virtualLocation = {
    get href() {
      return nav.getHref();
    },
    set href(v: string) {
      nav.go(v);
    },
    assign(url: string) {
      nav.go(url);
    },
    replace(url: string) {
      nav.go(url);
    },
    reload() {
      nav.go(nav.getHref());
    },
    toString() {
      return nav.getHref();
    },
    get origin() {
      return parsed().origin;
    },
    get protocol() {
      return parsed().protocol;
    },
    set protocol(v: string) {
      const u = parsed();
      u.protocol = v;
      nav.go(u.href);
    },
    get host() {
      return parsed().host;
    },
    set host(v: string) {
      const u = parsed();
      u.host = v;
      nav.go(u.href);
    },
    get hostname() {
      return parsed().hostname;
    },
    set hostname(v: string) {
      const u = parsed();
      u.hostname = v;
      nav.go(u.href);
    },
    get port() {
      return parsed().port;
    },
    set port(v: string) {
      const u = parsed();
      u.port = v;
      nav.go(u.href);
    },
    get pathname() {
      return parsed().pathname;
    },
    set pathname(v: string) {
      const u = parsed();
      u.pathname = v;
      nav.go(u.href);
    },
    get search() {
      return parsed().search;
    },
    set search(v: string) {
      const u = parsed();
      u.search = v;
      nav.go(u.href);
    },
    get hash() {
      return parsed().hash;
    },
    set hash(v: string) {
      const u = parsed();
      u.hash = v;
      nav.go(u.href);
    },
  };
  return virtualLocation as unknown as Location;
}


export interface HistoryNavigation {
  
  onNavigate(url: string): void;
}


export function historyRoot(
  real: Pick<History, "pushState" | "replaceState">,
  nav: HistoryNavigation,
): Pick<History, "pushState" | "replaceState"> {
  const origPush = real.pushState.bind(real);
  const origReplace = real.replaceState.bind(real);
  return {
    pushState(state: unknown, title: string, url?: string | URL | null) {
      origPush(state, title, url ?? null);
      if (url != null) nav.onNavigate(String(url));
    },
    replaceState(state: unknown, title: string, url?: string | URL | null) {
      origReplace(state, title, url ?? null);
      if (url != null) nav.onNavigate(String(url));
    },
  };
}
