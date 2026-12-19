import { ManagedPlugin } from "@mercuryworkshop/scramjet-controller";
import type { Frame } from "@mercuryworkshop/scramjet-controller";
import { ScramjetHeaders, type FetchHooks, type ProxyCtx } from "@mercuryworkshop/scramjet";
import { NAME } from "../brand";

// Last-resort landing page for a popup that physically opened before we could
// stop it. Served inline so there's no real file to fetch (and no redirect,
// which browsers refuse for non-network schemes).
const SELF_CLOSING_DOCUMENT =
  `<!doctype html><meta charset="utf-8"><title>${NAME}</title>` +
  `<body style="background:#0a0a0a"><script>window.close()</script>`;

type InterceptContext = FetchHooks["intercept"]["context"];
type InterceptProps = FetchHooks["intercept"]["props"];

function fakeWindow(url: string) {
  // window.open() is answered with a stub instead of null: the navigation did
  // happen (in a Cherri tab), so a site that pokes at the handle shouldn't get
  // a TypeError or decide popups are blocked.
  const noop = () => {};
  const stub: Record<string, unknown> = {
    closed: false,
    name: "",
    opener: null,
    focus: noop,
    blur: noop,
    print: noop,
    postMessage: noop,
    close() {
      stub.closed = true;
    },
    location: {
      href: url,
      assign: noop,
      replace: noop,
      reload: noop,
      toString: () => url,
    },
  };
  stub.window = stub;
  stub.self = stub;

  return stub as unknown as Window;
}

/**
 * Routes anything that would escape into a real browser tab -- window.open(),
 * target="_blank" links, middle/ctrl clicks -- into a Cherri tab instead.
 *
 * Everything is caught inside the page, so no popup opens in the first place.
 * The fetch-level intercept is only a net for what slips past that (a blank
 * popup navigated later, a form with target="_blank"); it answers the popup
 * with a document that closes itself.
 */
export class PopupPlugin extends ManagedPlugin {
  private onPopup: (url: string) => void;

  constructor(onPopup: (url: string) => void) {
    super("cherri-popups", []);
    this.onPopup = onPopup;
  }

  install(frame: Frame): void {
    this.tap(frame.hooks.init.post, (ctx) => {
      const win = ctx?.window;
      const client = ctx?.client;
      if (!win || !client) return;

      const toRealUrl = (raw: string): string | null => {
        try {
          const abs = new URL(raw, client.url.href).href;
          // Anything the page lifted out of the DOM may already be rewritten;
          // the new tab wants the site's own url, not the proxy's.
          const real = abs.startsWith(location.origin)
            ? client.unrewriteUrl(abs)
            : abs;

          return /^https?:/i.test(real) ? real : null;
        } catch {
          return null;
        }
      };

      client.Proxy("window.open", {
        apply: (proxyCtx: ProxyCtx<"window.open">) => {
          const raw = proxyCtx.args[0];
          const href =
            typeof raw === "string"
              ? raw
              : raw instanceof URL
                ? raw.href
                : null;
          // open() with no url gets a blank popup the page navigates later, and
          // we can't know where ahead of time. Let it through; the intercept
          // below catches the navigation.
          if (!href || href === "about:blank") return;

          const url = toRealUrl(href);
          if (!url) return;

          this.onPopup(url);
          proxyCtx.return(fakeWindow(url));
        },
      });

      const onClick = (e: MouseEvent) => {
        // Runs in the bubble phase, so a page that handles its own links (and
        // calls preventDefault) keeps winning.
        if (e.defaultPrevented) return;
        if (e.type === "click" ? e.button !== 0 : e.button !== 1) return;

        const target = e.target as Element | null;
        const anchor = target?.closest?.("a") as HTMLAnchorElement | null;
        if (!anchor || !anchor.href || anchor.hasAttribute("download")) return;

        const wantsNewTab =
          e.button === 1 ||
          e.ctrlKey ||
          e.metaKey ||
          ["_blank", "_new"].includes((anchor.target || "").toLowerCase());
        if (!wantsNewTab) return;

        const url = toRealUrl(anchor.href);
        if (!url) return;

        e.preventDefault();
        e.stopPropagation();
        this.onPopup(url);
      };

      win.document.addEventListener("click", onClick);
      win.document.addEventListener("auxclick", onClick);
    });

    this.tap(
      frame.hooks.fetch.intercept,
      (ctx: InterceptContext, props: InterceptProps) => {
        // Only a top-level browsing context asks for "document" -- the frame's
        // own navigations are "iframe" -- so this is always an escape.
        if (ctx.parsed.destination !== "document") return;

        this.onPopup(String(ctx.parsed.url));
        props.response = {
          body: SELF_CLOSING_DOCUMENT,
          status: 200,
          statusText: "OK",
          headers: ScramjetHeaders.fromRawHeaders([
            ["content-type", "text/html; charset=utf-8"],
            ["cache-control", "no-store"],
          ]),
        };
      },
      { after: ["scramjet-http-cache"] },
    );
  }
}
