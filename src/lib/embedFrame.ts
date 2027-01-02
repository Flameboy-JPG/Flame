// External-site iframe embedding with the selected global gateway.
// A gateway may optionally report in-frame navigations/popups to the host with
// postMessage. Ordinary cross-origin iframe navigation cannot be inspected by
// the parent page because of the browser same-origin policy.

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
  onPopup?: (url: string) => void;
}

/** Remove a known gateway wrapper before saving or re-opening a destination. */
export function unwrapGatewayUrl(input: string): string {
  try {
    const parsed = new URL(input);
    if (parsed.hostname === "routex-web-gateway.apkscope.workers.dev") {
      const target = parsed.searchParams.get("url");
      if (target) return target;
    }
    if (parsed.hostname === "self-build-opal.vercel.app") {
      const path = decodeURIComponent(parsed.pathname);
      const match = path.match(/^\/https?:\/(.*)$/i);
      if (match?.[1]) return `https://${match[1].replace(/^\/+/, "")}`;
    }
  } catch {
    // Keep an address that is not a recognised gateway URL unchanged.
  }
  return input;
}

/** Normalize an address to an HTTP(S) URL. */
export function normalizeEmbedUrl(input: string): string | null {
  const trimmed = unwrapGatewayUrl(input).trim();
  if (!trimmed) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (
      url.protocol === "http:" &&
      typeof location !== "undefined" &&
      location.protocol === "https:"
    ) {
      url.protocol = "https:";
    }
    return url.toString();
  } catch {
    return null;
  }
}

export function routeThroughGateway(
  url: string,
  route: "migrate" | "routex" = "migrate",
): string {
  const target = normalizeEmbedUrl(url);
  if (!target) return url;
  if (route === "routex") {
    const gateway = new URL("https://routex-web-gateway.apkscope.workers.dev/proxy");
    gateway.searchParams.set("url", target);
    return gateway.toString();
  }
  return `https://self-build-opal.vercel.app/https:/${target.replace(/^https?:\/\//i, "")}`;
}

export function mountEmbedFrame(
  container: HTMLElement,
  rawUrl: string,
  callbacks: EmbedFrameCallbacks = {},
): EmbedFrameHandle {
  const iframe = document.createElement("iframe");
  iframe.className = "w-full h-full border-none bg-white";
  iframe.allowFullscreen = true;
  iframe.allow =
    "autoplay; fullscreen; picture-in-picture; encrypted-media; clipboard-write";
  iframe.referrerPolicy = "strict-origin-when-cross-origin";
  iframe.style.cssText = "width:100%;height:100%;border:0;display:block";
  container.appendChild(iframe);

  let currentUrl = "";
  let generation = 0;
  let disposed = false;

  const onGatewayMessage = (event: MessageEvent) => {
    if (event.source !== iframe.contentWindow || !event.data || typeof event.data !== "object") return;
    const data = event.data as { type?: unknown; url?: unknown };
    if (typeof data.url !== "string") return;
    const target = normalizeEmbedUrl(data.url);
    if (!target) return;
    if (data.type === "flame:navigate") {
      currentUrl = target;
      callbacks.onLoaded?.(target);
    } else if (data.type === "flame:popup") {
      callbacks.onPopup?.(target);
    }
  };
  window.addEventListener("message", onGatewayMessage);

  const go = (raw: string) => {
    const url = normalizeEmbedUrl(raw);
    if (!url || disposed) return;
    currentUrl = url;
    const gen = ++generation;
    callbacks.onLoading?.();

    iframe.onload = () => {
      if (disposed || gen !== generation) return;
      callbacks.onLoaded?.(currentUrl);
    };

    void import("./serverRouting")
      .then(({ getServerRoute }) => getServerRoute())
      .then((route) => {
        if (!disposed && gen === generation) iframe.src = routeThroughGateway(url, route);
      })
      .catch(() => {
        if (!disposed && gen === generation) iframe.src = routeThroughGateway(url, "migrate");
      });
  };

  go(rawUrl);

  return {
    element: iframe,
    go,
    reload: () => go(currentUrl),
    back: () => {
      try { iframe.contentWindow?.history.back(); } catch { /* Cross-origin history is best-effort. */ }
    },
    forward: () => {
      try { iframe.contentWindow?.history.forward(); } catch { /* Cross-origin history is best-effort. */ }
    },
    dispose: () => {
      disposed = true;
      generation++;
      window.removeEventListener("message", onGatewayMessage);
      iframe.remove();
    },
  };
}
