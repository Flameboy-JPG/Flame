import type {
  ProxyTransport,
  RawHeaders,
} from "@mercuryworkshop/proxy-transports";
import { readSettings } from "../settings";
import { openLink } from "../proxy/link";
import {
  getActiveProfile,
  getMode,
  hasUserAgentOverride,
  type IdentityProfile,
} from "./identity";



function buildAcceptLanguage(langs: string[]): string {
  return langs
    .map((l, i) => (i === 0 ? l : `${l};q=${Math.max(0.1, 1 - i * 0.1).toFixed(1)}`))
    .join(",");
}


function overridesFor(p: IdentityProfile): Map<string, string> {
  const m = new Map<string, string>();
  m.set("user-agent", p.ua);
  if (p.uaBrands.length) {
    m.set(
      "sec-ch-ua",
      p.uaBrands.map((b) => `"${b.brand}";v="${b.version}"`).join(", "),
    );
    m.set("sec-ch-ua-mobile", p.mobile ? "?1" : "?0");
    m.set("sec-ch-ua-platform", `"${p.uaPlatform}"`);
  }
  if (p.languages.length) m.set("accept-language", buildAcceptLanguage(p.languages));
  return m;
}

function rewriteHeaders(headers: RawHeaders, p: IdentityProfile): RawHeaders {
  const ov = overridesFor(p);
  const seen = new Set<string>();
  const out: RawHeaders = [];
  for (const [k, v] of headers) {
    const lk = k.toLowerCase();
    // A non-Chromium profile (Safari, a TV browser, a bot) sends no client
    // hints at all — leaving the real browser's would contradict the UA.
    if (!p.uaBrands.length && lk.startsWith("sec-ch-ua")) continue;
    if (ov.has(lk)) {
      out.push([k, ov.get(lk)!]);
      seen.add(lk);
    } else {
      out.push([k, v]);
    }
  }
  
  for (const [lk, v] of ov) if (!seen.has(lk)) out.push([lk, v]);
  return out;
}



export async function createCoherentTransport(
  wisp: string,
): Promise<ProxyTransport> {
  const { transport } = await openLink(readSettings().transport, wisp);
  return wrapTransportForIdentity(transport);
}

export function wrapTransportForIdentity(inner: ProxyTransport): ProxyTransport {
  return new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop === "request") {
        return (
          remote: URL,
          method: string,
          body: BodyInit | null,
          headers: RawHeaders,
          signal: AbortSignal | undefined,
        ) => {
          // Mirror mode normally passes headers straight through, but a custom
          // user agent has to reach the wire in either mode.
          const h =
            getMode() === "disguise" || hasUserAgentOverride()
              ? rewriteHeaders(headers, getActiveProfile())
              : headers;
          return target.request(remote, method, body, h, signal);
        };
      }
      const val = Reflect.get(target, prop, receiver);
      return typeof val === "function" ? val.bind(target) : val;
    },
  });
}
