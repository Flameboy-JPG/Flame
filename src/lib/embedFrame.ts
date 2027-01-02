// Plain iframe embedding for external sites. No proxy/relay is involved:
// the site loads directly in an iframe, so sites that send
// X-Frame-Options / CSP frame-ancestors refuse to render. Browsers give
// no reliable cross-origin signal for that refusal (the load event fires
// for the browser's error page too, and contentDocument is null either
// way), so detection is best-effort: a known-blocked host list, a load
// that lands on a readable about:blank, an implausibly fast cross-origin
// load with no subframes, or no load at all within the timeout.

export interface EmbedFrameHandle {
  element: HTMLIFrameElement;
  go: (url: string) => void;
  reload: () => void;
  back: () => void;
  forward: () => void;
  dispose: () => void;
}

export interface EmbedFrameCallbacks {
  onLoading?: () => void;
  onLoaded?: (url: string) => void;
  onBlocked?: (url: string) => void;
}

/** Add a scheme when missing; only http(s) may be embedded. */
export function normalizeEmbedUrl(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    // An http iframe on an https page is mixed content and never loads;
    // most sites answer on https too.
    if (
      url.protocol === "http:" &&
      typeof location !== "undefined" &&
      location.protocol === "https:"
    )
      url.protocol = "https:";
    return url.toString();
  } catch {
    return null;
  }
}

// Hosts that reliably refuse framing (X-Frame-Options / frame-ancestors).
// Suffix-matched, so subdomains count too.
const KNOWN_FRAME_BLOCKED = [
  "google.com",
  "youtube.com",
  "facebook.com",
  "instagram.com",
  "twitter.com",
  "x.com",
  "github.com",
  "reddit.com",
  "netflix.com",
  "amazon.com",
  "apple.com",
  "microsoft.com",
  "live.com",
  "bing.com",
  "duckduckgo.com",
  "search.brave.com",
  "startpage.com",
  "ecosia.org",
  "tiktok.com",
  "twitch.tv",
  "discord.com",
  "spotify.com",
  "paypal.com",
  "bankofamerica.com",
  "chase.com",
  "wellsfargo.com",
];

export function isKnownFrameBlocked(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return KNOWN_FRAME_BLOCKED.some(
      (blocked) => host === blocked || host.endsWith(`.${blocked}`),
    );
  } catch {
    return false;
  }
}

export function routeThroughGateway(url: string, route: "migrate" | "routex" = "migrate"): string {
  if (route === "routex") {
    const gateway = new URL("https://routex-web-gateway.apkscope.workers.dev/proxy");
    gateway.searchParams.set("url", url);
    return gateway.toString();
  }
  const target = normalizeEmbedUrl(url);
  if (!target) return url;
  return `https://self-build-opal.vercel.app/https:/${target.replace(/^https?:\\/\\//i, "")}`;
}

const LOAD_TIMEOUT_MS = 10_000;
// A real cross-origin page needs a network round trip; the browser's
// refusal page is local and lands almost instantly.
const SUSPICIOUSLY_FAST_MS = 120;

export function mountEmbedFrame(
  container: HTMLElement,
  rawUrl: string,
  callbacks: EmbedFrameCallbacks = {},
): EmbedFrameHandle {
  const wrapper = document.createElement("div");
  wrapper.style.cssText = "position:relative;width:100%;height:100%";

  const iframe = document.createElement("iframe");
  iframe.className = "w-full h-full border-none bg-white";
  iframe.allowFullscreen = true;
  iframe.allow =
    "autoplay; fullscreen; picture-in-picture; encrypted-media; clipboard-write";
  iframe.referrerPolicy = "strict-origin-when-cross-origin";

  const overlay = document.createElement("div");
  overlay.style.cssText =
    "position:absolute;inset:0;display:none;flex-direction:column;" +
    "align-items:center;justify-content:center;gap:12px;padding:24px;" +
    "text-align:center;background:var(--bg,#14100e);color:var(--text,#f5ede8);z-index:5";
  const heading = document.createElement("div");
  heading.textContent = "This page can't be shown in Flame yet";
  heading.style.cssText = "font-size:20px;font-weight:700";
  const body = document.createElement("div");
  body.textContent =
    "The site refused to connect inside Flame, which usually means it " +
    "blocks being embedded or isn't supported here yet. Full browsing " +
    "is coming soon to Flame — sorry for the inconvenience.";
  body.style.cssText =
    "max-width:440px;font-size:14px;line-height:1.5;color:var(--text-muted,#b8a89e)";
  const row = document.createElement("div");
  row.style.cssText = "display:flex;gap:10px;flex-wrap:wrap;justify-content:center";
  const buttonCss =
    "padding:8px 16px;border-radius:999px;border:1px solid var(--border-4,#4a3a33);" +
    "background:var(--bg-2,#241b17);color:var(--bright-text,#fff);font-size:13px;" +
    "font-weight:600;cursor:pointer";
  const openButton = document.createElement("button");
  openButton.type = "button";
  openButton.textContent = "Open in new tab";
  openButton.style.cssText = buttonCss;
  const retryButton = document.createElement("button");
  retryButton.type = "button";
  retryButton.textContent = "Try again";
  retryButton.style.cssText = buttonCss;
  row.append(openButton, retryButton);
  overlay.append(heading, body, row);
  wrapper.append(iframe, overlay);
  container.appendChild(wrapper);

  let currentUrl = "";
  let generation = 0;
  let timeout: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const clearTimer = () => {
    if (timeout !== null) clearTimeout(timeout);
    timeout = null;
  };

  const showBlocked = (gen: number) => {
    if (disposed || gen !== generation) return;
    clearTimer();
    overlay.style.display = "flex";
    callbacks.onBlocked?.(currentUrl);
  };

  const showLoaded = (gen: number) => {
    if (disposed || gen !== generation) return;
    clearTimer();
    overlay.style.display = "none";
    callbacks.onLoaded?.(currentUrl);
  };

  const go = (raw: string) => {
    const url = normalizeEmbedUrl(raw);
    if (!url) return;
    currentUrl = url;
    const gen = ++generation;
    overlay.style.display = "none";
    callbacks.onLoading?.();
    const startedAt = performance.now();
    let settled = false;

    iframe.onload = () => {
      if (settled || gen !== generation) return;
      let readableHref: string | null = null;
      try {
        readableHref = iframe.contentWindow?.location.href ?? null;
      } catch {
        readableHref = null; // cross-origin: loaded, or the refusal page
      }
      if (readableHref !== null) {
        // Same-origin readable: about:blank means nothing rendered.
        if (readableHref === "about:blank") {
          settled = true;
          showBlocked(gen);
        } else {
          settled = true;
          showLoaded(gen);
        }
        return;
      }
      const elapsed = performance.now() - startedAt;
      let subframes = -1;
      try {
        subframes = iframe.contentWindow?.length ?? -1;
      } catch {
        subframes = -1;
      }
      if ((elapsed < SUSPICIOUSLY_FAST_MS && subframes === 0)) {
        settled = true;
        showBlocked(gen);
        return;
      }
      settled = true;
      showLoaded(gen);
    };
    iframe.onerror = () => {
      if (settled) return;
      settled = true;
      showBlocked(gen);
    };

    clearTimer();
    timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        showBlocked(gen);
      }
    }, LOAD_TIMEOUT_MS);

    void import("./serverRouting").then(({ getServerRoute }) => getServerRoute()).then((route) => {
      if (disposed || gen !== generation) return;
      iframe.src = routeThroughGateway(url, route);
    }).catch(() => {
      if (!disposed && gen === generation) iframe.src = routeThroughGateway(url, "migrate");
    });
  };

  openButton.addEventListener("click", () => {
    if (!currentUrl) return;
    const target = currentUrl;
    void import("./serverRouting").then(({ getServerRoute }) => getServerRoute()).then((route) => {
      window.open(routeThroughGateway(target, route), "_blank", "noopener");
    }).catch(() => window.open(routeThroughGateway(target, "migrate"), "_blank", "noopener"));
  });
  retryButton.addEventListener("click", () => go(currentUrl));

  go(rawUrl);

  return {
    element: iframe,
    go,
    reload: () => go(currentUrl),
    back: () => {
      try {
        iframe.contentWindow?.history.back();
      } catch {
        // Cross-origin history is best-effort.
      }
    },
    forward: () => {
      try {
        iframe.contentWindow?.history.forward();
      } catch {
        // Cross-origin history is best-effort.
      }
    },
    dispose: () => {
      disposed = true;
      generation++;
      clearTimer();
      wrapper.remove();
    },
  };
}
