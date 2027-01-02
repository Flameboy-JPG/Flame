// External-site iframe embedding with the selected global gateway.
// No blocked-site detection or "can't be shown" overlay is used here.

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

/** Normalize an address to an HTTP(S) URL. */
export function normalizeEmbedUrl(input: string): string | null {
  const trimmed = input.trim();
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
  if (route === "routex") {
    const gateway = new URL("https://routex-web-gateway.apkscope.workers.dev/proxy");
    gateway.searchParams.set("url", url);
    return gateway.toString();
  }
  const target = normalizeEmbedUrl(url);
  if (!target) return url;
  return `https://self-build-opal.vercel.app/https:/${target.replace(/^https?:\\/\\//i, "")}`;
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

    // Do not replace the page with a Flame warning screen when a site refuses
    // framing. Leave the browser surface alone and let the selected gateway
    // determine what can be displayed.
    void import("./serverRouting")
      .then(({ getServerRoute }) => getServerRoute())
      .then((route) => {
        if (!disposed && gen === generation) {
          iframe.src = routeThroughGateway(url, route);
        }
      })
      .catch(() => {
        if (!disposed && gen === generation) {
          iframe.src = routeThroughGateway(url, "migrate");
        }
      });
  };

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
      iframe.remove();
    },
  };
}
