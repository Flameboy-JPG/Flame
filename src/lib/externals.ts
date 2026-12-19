// Third-party loads that are not part of the bundle.
//
// Analytics is loaded only from here, in every build: index.html carries no tag
// so the document names no third-party host, and the fetch waits for the window
// load event and an idle moment so it never competes with first paint.
//
// The ad tags load the same way and for the same reason (below).
//
// The Assistant's markdown/highlight/KaTeX libraries are loaded on demand by
// loadAssistantLibs(). They used to be tags in index.html: five render- and
// parser-blocking loads from four third-party origins on every page, for one
// page's use.

import { assetUrl } from "./assetUrl";
import { isStaff } from "./me";
import { guardLeaving, showRewardedOnLoad } from "./shellNavigate";
import { BUILD_ID } from "./version";

// Each site reports to its own property. `typeof` because bun tests have no
// `define`: they run as Cherri.
const GA_ID = typeof __FERN_BRAND__ !== "undefined" && __FERN_BRAND__ ? "G-KNFSWJTJ9C" : "G-N7TLL7J3HN";
const GTM = `https://www.googletagmanager.com/gtag/js?id=${GA_ID}`;

const HLJS = "https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/highlight.min.js";
const MARKDOWN_IT = "https://unpkg.com/markdown-it@14.1.0/dist/markdown-it.min.js";
const KATEX = "https://cdnjs.cloudflare.com/ajax/libs/KaTeX/0.16.9/katex.min.js";
const KATEX_AUTO_RENDER =
  "https://cdnjs.cloudflare.com/ajax/libs/KaTeX/0.16.9/contrib/auto-render.min.js";

// The code and math themes decide how a finished message looks, so they are
// waited for with the scripts.
const ASSISTANT_STYLES = [
  "https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/styles/atom-one-dark.min.css",
  "https://cdnjs.cloudflare.com/ajax/libs/KaTeX/0.16.9/katex.min.css",
  "https://cdn.jsdelivr.net/npm/markdown-it-texmath/css/texmath.css",
];
// Cosmetic (font-display: swap), so a slow or blocked host must not hold the
// markdown render up.
const ROBOTO_MONO = "https://fonts.googleapis.com/css2?family=Roboto+Mono&display=swap";

// document.head is outside the app's shadow root, so querySelector sees it.
const has = (attr: "src" | "href", url: string) =>
  Boolean(document.head.querySelector(`[${attr}="${url}"]`));

// Resolves on error as well: the Assistant falls back to plain text when a
// library is missing, so a blocked host must not leave it waiting forever.
function loadScript(src: string): Promise<void> {
  if (has("src", src)) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const s = document.createElement("script");
    s.src = src;
    s.onload = s.onerror = () => resolve();
    document.head.appendChild(s);
  });
}

export function loadStyle(href: string): Promise<void> {
  if (has("href", href)) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    link.onload = link.onerror = () => resolve();
    document.head.appendChild(link);
  });
}

let assistantLibs: Promise<void> | null = null;

/** Idempotent: every caller gets the same promise. */
export function loadAssistantLibs(): Promise<void> {
  if (!assistantLibs) {
    void loadStyle(ROBOTO_MONO);
    assistantLibs = Promise.all([
      ...ASSISTANT_STYLES.map(loadStyle),
      loadScript(HLJS),
      loadScript(MARKDOWN_IT),
      // auto-render extends katex, so it cannot start before it.
      loadScript(KATEX).then(() => loadScript(KATEX_AUTO_RENDER)),
    ]).then(() => undefined);
  }
  return assistantLibs;
}

// The stub below queues into dataLayer right away, so events fired before the
// tag arrives are replayed by it.
const w = window as unknown as { dataLayer?: unknown[]; gtag?: (...args: unknown[]) => void };
if (!w.gtag) {
  w.dataLayer = w.dataLayer || [];
  w.gtag = function () {
    // eslint-disable-next-line prefer-rest-params
    w.dataLayer!.push(arguments);
  };
  w.gtag("js", new Date());
  w.gtag("config", GA_ID);
}

// Ads, in every build people open. Not on a dev host, where a tag would count
// local runs and put its own layers into every screenshot.
const ADS = import.meta.env.PROD && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
// The pop is Fern's, and this file's job on the site only: a portable build's
// document already carries build/ad-boot.js when its profile has a zone, and a
// second loader would pop twice.
// (The build-time half first, so a portable bundle drops runPop() and its
// library address altogether instead of carrying them unused.)
const POP =
  !import.meta.env.VITE_SVG_BUILD && typeof __FERN_BRAND__ !== "undefined" && __FERN_BRAND__ && ADS;
// rev.iq's tag, on both sites. It draws what it shows itself, on the document.
// Our own copy in public/, because their host went down and they asked for it
// to be self-hosted: every build then carries it beside its other files (a
// loader copy fetches it like any of them). Replace the file when they send a
// new one, and read its avConfig first: what a slot waits for has changed
// between files (see showRewardedOnLoad()).
const REVIQ = "rq.js";
// Its geo.js was on the same dead host. The script skips that call when
// window.__GEO__ ({ country, state }) is already set, so the server says where
// the visitor is instead. Capped, so a slow API cannot hold the ads up; no
// country just means the default label and price rules.
async function setGeo() {
  try {
    const res = await fetch("/api/geo", { signal: AbortSignal.timeout(2000) });
    const geo = (await res.json()) as { country?: string | null; state?: string };
    if (geo.country) (window as unknown as { __GEO__?: unknown }).__GEO__ = { country: geo.country, state: geo.state ?? "" };
  } catch {
    // An old server (no route), a timeout or a blocked API: the script carries on without it.
  }
}
// Adcash, as the first Fern ran it: the zone and the library copy that the
// "fern" profile in backends.json gives the portable builds.
const POP_ZONE = "10602038";
const POP_LIB = "https://photon.girlspreples.org/v1/m.js";

// AnyClip's video player, on both sites in every build people open. Its loader
// finds itself through document.currentScript and draws the player beside its
// tag, and a script in a shadow tree has none, so the box goes on the document.
// Fixed in a corner because the shell fills the viewport: in the flow it would
// push the whole app down. The box lets taps through and only the player takes
// them, so a box nothing filled (no fill, a blocker) cannot swallow the chat
// send button under it. On a phone it sits above the bottom bar.
const CLIP_BOX = "reviq-anyclip-aio-widget";
const CLIP_SRC = "https://player.anyclip.com/anyclip-widget/lre-widget/prod/v1/src/lre.js";

function loadClip() {
  const css = document.createElement("style");
  css.textContent =
    `#${CLIP_BOX}{position:fixed;right:16px;bottom:16px;z-index:40;width:400px;max-width:calc(100vw - 32px);aspect-ratio:16/9;pointer-events:none}` +
    `#${CLIP_BOX}>*{pointer-events:auto}@media (max-width:639px){#${CLIP_BOX}{bottom:56px}}` +
    `#${CLIP_BOX}>button:first-child{position:absolute;top:-10px;right:-10px;z-index:2147483647;display:flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border-radius:9999px;border:0;background:rgb(0 0 0/.7);color:#fff;cursor:pointer}`;
  const box = document.createElement("div");
  box.id = CLIP_BOX;
  // Close snoozes it for five minutes. Hidden, not removed: the loader runs once
  // per page, so a removed player could not come back.
  const close = document.createElement("button");
  close.type = "button";
  close.title = "Close video";
  close.setAttribute("aria-label", "Close video");
  close.innerHTML =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>';
  close.onclick = () => {
    box.style.display = "none";
    box.querySelectorAll("video").forEach((v) => v.pause());
    setTimeout(() => (box.style.display = ""), 5 * 60 * 1000);
  };
  const s = document.createElement("script");
  s.src = CLIP_SRC;
  s.setAttribute("pubname", "2731");
  s.setAttribute("widgetname", "001Te000004ZYO7IAO_M13894");
  s.onerror = () => {
    box.remove();
    css.remove();
  };
  box.append(close, s);
  document.head.appendChild(css);
  document.body.appendChild(box);
}

// The library reads document.currentScript as it starts, so it has to run as
// a script element. Its bytes are fetched and handed over as a blob, so no tag
// on the page names where they came from.
async function runPop() {
  try {
    const res = await fetch(POP_LIB);
    if (!res.ok) return;
    const url = URL.createObjectURL(new Blob([await res.arrayBuffer()], { type: "text/javascript" }));
    const s = document.createElement("script");
    s.src = url;
    s.onload = () => {
      s.remove();
      URL.revokeObjectURL(url);
      (window as unknown as { aclib?: { runPop(o: { zoneId: string }): void } }).aclib?.runPop({ zoneId: POP_ZONE });
    };
    document.head.appendChild(s);
  } catch {
    // A blocked or unreachable library means no ads, and nothing to report.
  }
}

// Staff get no ads. The shell asks the same question for its Mod link, so this
// is the answer it already has, not a second request. Capped like setGeo(), so
// a slow API cannot hold everyone else's ads up; it waits beside the geo call,
// not after it.
// ponytail: decided once per page load. Staff who sign in after the tags
// loaded keep them until the next reload; unloading rev.iq's layers is the
// upgrade if that matters.
const STAFF_WAIT_MS = 5000;
const staffInTime = () =>
  Promise.race([isStaff(), new Promise<boolean>((done) => setTimeout(done, STAFF_WAIT_MS, false))]);

const loadTags = async () => {
  void loadScript(GTM);
  if (!ADS) return;
  const [staff] = await Promise.all([staffInTime(), setGeo()]);
  if (staff) return;
  guardLeaving();
  showRewardedOnLoad();
  // The file has no hash in its name, so the build id rides along: Cloudflare
  // keeps every GET on Fern's zone for four hours (browsers too), and went on
  // serving the old file after it was swapped on 2026-11-19.
  void loadScript(`${assetUrl(REVIQ)}?v=${BUILD_ID}`);
  if (POP) void runPop();
  loadClip();
};
const whenIdle = () => {
  if ("requestIdleCallback" in window) requestIdleCallback(loadTags, { timeout: 5000 });
  else setTimeout(loadTags, 1);
};
if (document.readyState === "complete") whenIdle();
else window.addEventListener("load", whenIdle, { once: true });
