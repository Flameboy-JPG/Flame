// Every way the proxy can fail, one code each. The code is what a person pastes
// into a report ("CH-RL02"), so it has to name the stage that broke and read
// the same on the error page, in the notice, in the server log and in a test.
// The server imports this file too (server/routes/netdiag.ts) to refuse codes
// it does not know, so keep it free of DOM and app imports.
//
// Plain words in the texts on purpose: they are drawn into a proxied page, a
// toast and a clipboard, where a filter-bait word would be read by anyone.

export type FaultStage =
  | "worker" // the service worker that carries proxied requests
  | "runtime" // the proxy's own files and the engine start
  | "engine" // the second engine (STomp)
  | "config" // the relay address
  | "ticket" // the verification ticket the relay asks for
  | "relay" // the socket to the relay (wisp)
  | "network" // the relay reaching the site
  | "tls" // the encrypted connection to the site
  | "site" // the site's own answer
  | "internal";

/** What the person can do about it, in the order the page offers it. */
export type FaultAction = "retry" | "reload" | "settings" | "none";

export interface FaultDef {
  stage: FaultStage;
  /** "system": the proxy itself is down, tell the person in the app. "site": one page failed, say so in that page. */
  scope: "system" | "site";
  title: string;
  hint: string;
  action: FaultAction;
}

export const FAULTS = {
  // Service worker
  SW01: {
    stage: "worker",
    scope: "system",
    title: "This browser can't run the proxy",
    hint: "It has no service worker support. A private window, an embedded browser or a locked-down school profile can do this. Try a normal Chrome, Edge or Firefox window.",
    action: "none",
  },
  SW02: {
    stage: "worker",
    scope: "system",
    title: "The proxy worker could not start",
    hint: "The browser refused to register it, or its file could not be fetched. A browser extension or a network filter may be blocking it. Turn extensions off for this site, then reload.",
    action: "reload",
  },
  SW03: {
    stage: "worker",
    scope: "system",
    title: "The proxy worker is not in control of this page",
    hint: "It installed but never took over, which a reload usually fixes. If it keeps happening, clear this site's data in the browser and open it again.",
    action: "reload",
  },
  // Runtime files and engine start
  RT01: {
    stage: "runtime",
    scope: "system",
    title: "The proxy's files did not load",
    hint: "Part of the proxy could not be downloaded. A flaky connection or a filter blocking one file does this. Reload, and check your connection.",
    action: "reload",
  },
  RT02: {
    stage: "runtime",
    scope: "system",
    title: "The proxy engine failed to start",
    hint: "It started and then stopped on an error. Reload; if it comes back, copy the diagnostic and send it along.",
    action: "reload",
  },
  // The second engine (STomp)
  ST01: {
    stage: "engine",
    scope: "system",
    title: "STomp is not in this copy of the site",
    hint: "This build does not carry the second engine. Switch back to Default under Engine in Settings.",
    action: "settings",
  },
  ST02: {
    stage: "engine",
    scope: "system",
    title: "STomp's files did not load",
    hint: "The second engine is a large download and one of its files did not arrive. Check your connection and try again, or switch back to Default under Engine in Settings.",
    action: "retry",
  },
  ST03: {
    stage: "engine",
    scope: "system",
    title: "STomp could not start",
    hint: "Its worker did not register, which an extension or a filter blocking the browser's workers can cause. Reload; if it stays, switch back to Default under Engine in Settings.",
    action: "reload",
  },
  ST04: {
    stage: "engine",
    scope: "system",
    title: "STomp took too long to start",
    hint: "It did not become ready in 45 seconds. A slow connection does this on the first run. Try again, or switch back to Default under Engine in Settings.",
    action: "retry",
  },
  ST05: {
    stage: "engine",
    scope: "site",
    title: "STomp failed on this page",
    hint: "The engine hit an error of its own while loading the page. Try again; if it repeats, try this site on the Default engine.",
    action: "retry",
  },
  // Relay address
  CF01: {
    stage: "config",
    scope: "system",
    title: "The relay address is not valid",
    hint: "The address in Settings must start with ws:// or wss:// and end with a slash. Clear it to use the default.",
    action: "settings",
  },
  // Ticket (the check that lets a relay take the connection)
  TK01: {
    stage: "ticket",
    scope: "system",
    title: "Could not reach the verification service",
    hint: "The site's own server did not answer the request for a relay ticket. You may be offline, or the site is restarting. Try again in a moment.",
    action: "retry",
  },
  TK02: {
    stage: "ticket",
    scope: "system",
    title: "The verification service said no",
    hint: "It refused to give this browser a relay ticket, which happens on networks it does not accept. Try another network, or turn a VPN off.",
    action: "none",
  },
  TK03: {
    stage: "ticket",
    scope: "system",
    title: "Verification was not completed",
    hint: "The browser check did not finish. Close anything that blocks frames or scripts, then try again.",
    action: "retry",
  },
  TK04: {
    stage: "ticket",
    scope: "system",
    title: "The verification service sent an answer the browser could not read",
    hint: "Something between you and the site changed the reply. A filter or a caching proxy can do this. Try again, or try another network.",
    action: "retry",
  },
  // Relay socket
  RL01: {
    stage: "relay",
    scope: "system",
    title: "The relay did not answer",
    hint: "The connection to the relay never opened. It may be down, or a network filter may be blocking it. Try again; if you changed the relay address in Settings, check it.",
    action: "retry",
  },
  RL02: {
    stage: "relay",
    scope: "system",
    title: "The relay turned the connection away",
    hint: "It refused a connection that carried a verification ticket, so the ticket may have expired. A reload gets a new one.",
    action: "reload",
  },
  RL03: {
    stage: "relay",
    scope: "system",
    title: "The relay connection dropped",
    hint: "It was open and then closed, which a network change or a restart on the relay does. The next page rebuilds it; try again.",
    action: "retry",
  },
  RL04: {
    stage: "relay",
    scope: "system",
    title: "The relay is busy",
    hint: "It has too many connections open for you, or is slowing you down on purpose. Wait a few seconds, or close a tab, then try again.",
    action: "retry",
  },
  RL05: {
    stage: "relay",
    scope: "system",
    title: "The relay does not accept this browser",
    hint: "It wants a login or speaks a different version of the protocol. If you set a relay address yourself, try the default instead.",
    action: "settings",
  },
  // The relay reaching the site
  DN01: {
    stage: "network",
    scope: "site",
    title: "That address does not exist",
    hint: "The relay could not find a server by that name. Check the spelling of the address.",
    action: "none",
  },
  NT01: {
    stage: "network",
    scope: "site",
    title: "The site can't be reached",
    hint: "The relay has no route to it. The site may be down, or it may not take connections from the relay's network.",
    action: "retry",
  },
  NT02: {
    stage: "network",
    scope: "site",
    title: "The site refused the connection",
    hint: "Nothing is listening where the address points, or the site turns the relay's network away. Check the address and the port.",
    action: "retry",
  },
  NT03: {
    stage: "network",
    scope: "site",
    title: "The site took too long to answer",
    hint: "It did not accept the connection in time. It may be slow or down right now. Give it a moment and try again.",
    action: "retry",
  },
  NT04: {
    stage: "network",
    scope: "site",
    title: "The connection closed before the page could start",
    hint: "The relay hung up while setting up the secure connection. The name may not exist, or the site refuses the relay. Check the address, then try again.",
    action: "retry",
  },
  NT05: {
    stage: "network",
    scope: "site",
    title: "The connection closed in the middle of the answer",
    hint: "The site, or something on the way, cut the connection off. This is often a plain http:// address for a site that only speaks https://. Try again, or try https://.",
    action: "retry",
  },
  BL01: {
    stage: "network",
    scope: "site",
    title: "The relay does not allow that destination",
    hint: "Relays refuse some addresses on purpose (private networks, abuse lists). This one is not reachable through it.",
    action: "none",
  },
  // Secure connection to the site
  TL01: {
    stage: "tls",
    scope: "site",
    title: "The site's certificate is not trusted",
    hint: "It was issued by someone this browser does not know, or it is self-signed. That is unsafe to ignore on a real site.",
    action: "none",
  },
  TL02: {
    stage: "tls",
    scope: "site",
    title: "The site's certificate has expired",
    hint: "Its owner has not renewed it. There is nothing to fix on your side; try again later.",
    action: "none",
  },
  TL03: {
    stage: "tls",
    scope: "site",
    title: "The site's certificate is for another name",
    hint: "It was issued for a different address than the one you opened. Check the spelling, or try the address without www.",
    action: "none",
  },
  TL04: {
    stage: "tls",
    scope: "site",
    title: "The secure connection could not be set up",
    hint: "The site and the proxy could not agree on how to encrypt it. If it keeps happening, try the other connection type in Settings.",
    action: "settings",
  },
  // The site's own answer
  TO01: {
    stage: "site",
    scope: "site",
    title: "No answer came back in time",
    hint: "The connection opened, but the site said nothing for 45 seconds. It may be overloaded. Try again in a moment.",
    action: "retry",
  },
  UP01: {
    stage: "site",
    scope: "site",
    title: "The site answered with a server error",
    hint: "The site itself failed (a 5xx status). It is not a proxy problem; try again later.",
    action: "retry",
  },
  // Anything else
  IN01: {
    stage: "internal",
    scope: "site",
    title: "Something went wrong on the way to the site",
    hint: "The proxy hit an error it has no name for. Try again; if it repeats, copy the diagnostic and send it along.",
    action: "retry",
  },
} as const satisfies Record<string, FaultDef>;

export type FaultCode = keyof typeof FAULTS;

export const FAULT_CODES = Object.keys(FAULTS) as FaultCode[];

export function isFaultCode(value: unknown): value is FaultCode {
  return typeof value === "string" && Object.hasOwn(FAULTS, value);
}

/** "RL02" -> "CH-RL02": the form a person sees and quotes. */
export const faultLabel = (code: FaultCode): string => `CH-${code}`;
