// First, before anything reads localStorage or IndexedDB (see the file).
import { viewAs } from "./lib/viewAs";
import { StrictMode, Suspense, lazy, useEffect, useRef, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, HashRouter, Routes, Route } from "react-router-dom";

import { guardHashRoutes } from "./lib/hashGuard";

const Router = import.meta.env.VITE_HASH_ROUTER ? HashRouter : BrowserRouter;
if (import.meta.env.VITE_HASH_ROUTER) guardHashRoutes();

import { hasApiBase, apiOrigin, resolveApiBase } from "./lib/api-origin";

// Rewrites same-origin /api/... calls onto the baked backend (VITE_API_BASE),
// refined live once the pool probe in lib/api-origin picks a reachable host.
if (hasApiBase()) {
  const origFetch = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const base = apiOrigin();
    if (typeof input === "string" && input.startsWith("/api/")) {
      return origFetch(base + input, init);
    }
    if (input instanceof URL && input.origin === location.origin && input.pathname.startsWith("/api/")) {
      return origFetch(base + input.pathname + input.search + input.hash, init);
    }
    if (input instanceof Request && new URL(input.url, location.href).pathname.startsWith("/api/") && new URL(input.url, location.href).origin === location.origin) {
      const u = new URL(input.url, location.href);
      const rewritten = new Request(base + u.pathname + u.search + u.hash, input);
      return origFetch(rewritten, init);
    }
    return origFetch(input as RequestInfo, init);
  }) as typeof window.fetch;
}

import "./lib/history-shield";
import "./lib/externals";
import "./index.css";
import App, { PageView } from "./App.tsx";
import { ROUTED_PAGES } from "./lib/internalPages";
import { applySettings, openInAboutBlank, openInBlob, readSettings } from "./lib/settings";
import { DialogHost } from "./lib/dialog";
import { appEntryUrl } from "./lib/assetUrl";
import ErrorBoundary, { BoomTrigger } from "./components/ErrorBoundary";
import ActivityReporter from "./components/ActivityReporter";
import WalletToasts from "./components/WalletToasts";
import WispVerifyNotice from "./components/WispVerifyNotice";
import ProxyFaultNotice from "./components/ProxyFaultNotice";
import PlayInvites from "./components/play/PlayInvites";
import Onboarding from "./components/Onboarding";
import TermsPrompt from "./components/TermsPrompt";
import CheckoutReturn from "./components/CheckoutReturn";
import { setAppRoot } from "./lib/app-root";
import { attachPerfStyle } from "./lib/perfMode";
import { useCloaking, usePanicKeyInRoot } from "./hooks/use-cloaking";
import { startUpdateCheck } from "./lib/updateCheck";
import { startCharMask } from "./lib/charMask";
import { startDevice } from "./lib/deviceId";
import { pullCloudSave } from "./lib/cloudSave";
import ViewAsBar from "./components/ViewAsBar";

const NotFound = lazy(() => import("./pages/NotFound"));

applySettings();
startUpdateCheck();
// window.riptide is console-only and nothing reads it, so its chunk is fetched
// by the first call made on it rather than on every visit. Installing replaces
// this stand-in with the real object, so only a call made before that returns
// a promise of its result instead of the result.
type RiptideConsole = Record<string | symbol, (...args: unknown[]) => unknown>;
const riptideHost = window as unknown as { riptide: RiptideConsole };
riptideHost.riptide = new Proxy({} as RiptideConsole, {
  // Not for `then` or symbols: anything that awaits or prints the stand-in
  // probes those, and answering would fetch the chunk for a call nobody made.
  get: (_, method) =>
    typeof method === "symbol" || method === "then"
      ? undefined
      : (...args: unknown[]) =>
          import("./lib/riptide/devtools").then((m) => {
            m.installRiptideDevtools();
            return riptideHost.riptide[method](...args);
          }),
});

// A tab left open across a deploy names chunks the new build removed. The browser
// and React.lazy both cache the failed import, so only a real reload recovers. The
// 30 s guard keeps a chunk that is really gone from looping: the error screen shows.
window.addEventListener("vite:preloadError", () => {
  try {
    const last = Number(sessionStorage.getItem("__chunk_reload"));
    if (Date.now() - last < 30_000) return;
    sessionStorage.setItem("__chunk_reload", String(Date.now()));
    location.reload();
  } catch {
    // no storage means no loop guard, so no reload
  }
});

function CloakingShell({ children }: { children: ReactNode }) {
  useCloaking();
  usePanicKeyInRoot();
  return <>{children}</>;
}

function RouteFallback() {
  return (
    <div className="flex h-screen w-screen items-center justify-center bg-(--bg)">
      <div className="h-6 w-6 animate-spin rounded-full border-2 border-(--border-2) border-t-(--accent)" />
    </div>
  );
}

function CloakLauncher({ mode }: { mode: "ab" | "blob" }) {
  const launched = useRef(false);
  useEffect(() => {
    if (launched.current) return;
    launched.current = true;
    const s = readSettings();
    const opener = mode === "ab" ? openInAboutBlank : openInBlob;
    opener(appEntryUrl(), s.panicUrl || "https://google.com");
  }, [mode]);
  return (
    <div className="flex h-screen w-screen items-center justify-center bg-black text-white text-sm">
      Redirecting…
    </div>
  );
}

function AppRoutes() {
  return (
    <Suspense fallback={<RouteFallback />}>
      <Routes>
        <Route path="/ab" element={<CloakLauncher mode="ab" />} />
        <Route path="/blob" element={<CloakLauncher mode="blob" />} />
        <Route path="/" element={<App />} />
        {/* The direct-URL entry points: every registry page at its own path,
            rendering the same lazy component as the shell's tab, so none of
            them is in the entry chunk (bar Home, the default tab). */}
        {ROUTED_PAGES.map((page) => (
          <Route
            key={page.id}
            path={page.path}
            element={<PageView id={page.id} />}
          />
        ))}
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Suspense>
  );
}

function mount() {
  const host = document.getElementById("root")!;
  let container: ShadowRoot | HTMLElement = host;
  try {
    container = host.attachShadow({ mode: "closed" });
  } catch {}
  setAppRoot(container);
  attachPerfStyle(container);

  if (__FERN__) {
    // Fern's pills and large-radius cards are these four values and no page
    // edits: every rounded-md/lg/xl/2xl compiles to var(--radius-*). Set here,
    // inline on the host, because Tailwind pins its defaults on `:host`: a
    // value on <html> (where the theme tokens go) is inherited, and loses to
    // that rule before it reaches anything in the shadow tree.
    // Cherri wears the look a notch squarer than Fern does. Its two largest
    // steps are set as well, because the look's own layouts ask for them by
    // name (rounded-3xl cards, rounded-4xl dialogs) and would stay Fern's size.
    // --radius-pill and --radius-chip are what `rounded-pill` and
    // `rounded-chip` controls read: unset on Fern, so full pills there, and
    // here the old rounded-xl and rounded-lg sizes.
    host.style.cssText += __FERN_BRAND__
      ? ";--radius-md:.875rem;--radius-lg:1.125rem;--radius-xl:1.5rem;--radius-2xl:2rem"
      : ";--radius-md:.375rem;--radius-lg:.5rem;--radius-xl:.75rem;--radius-2xl:1.125rem;--radius-3xl:1rem;--radius-4xl:1.25rem;--radius-pill:.75rem;--radius-chip:.5rem";
    const selection = document.createElement("style");
    selection.textContent = "::selection{background:var(--accent);color:#000}";
    // Without a shadow root the container is the host element, and React
    // empties an element container on its first render (a shadow root it
    // leaves alone, which is how the mirrored sheets below survive).
    (container instanceof ShadowRoot ? container : document.head).append(selection);
    // A theme or accent change cross-fades instead of snapping: a custom
    // property only interpolates once it is registered as a colour. This one
    // always goes on the document, because @property in a shadow tree's sheet
    // is ignored. `html` and not `:root`: the tokens are declared on the
    // element applyTheme() writes to, and in the SVG build that <html> sits
    // inside a foreignObject while `:root` is the <svg>. Every value the app
    // gives these three is a colour (theme blocks, customThemeVars(), the
    // colour inputs in Settings); anything else would now fall back.
    const fade = document.createElement("style");
    fade.textContent =
      '@property --accent{syntax:"<color>";inherits:true;initial-value:#c2ffe0}' +
      '@property --accent-2{syntax:"<color>";inherits:true;initial-value:#7fd9ab}' +
      '@property --accent-glow{syntax:"<color>";inherits:true;initial-value:#c2ffe0bd}' +
      "html{transition:--accent .2s cubic-bezier(.2,0,0,1),--accent-2 .2s cubic-bezier(.2,0,0,1),--accent-glow .2s cubic-bezier(.2,0,0,1)}";
    document.head.append(fade);
  }

  if (container instanceof ShadowRoot) {
    const mirrored = new Set<Node>();
    const mirror = () => {
      for (const node of document.querySelectorAll('link[rel="stylesheet"], style')) {
        if (mirrored.has(node)) continue;
        mirrored.add(node);
        container.append(node.cloneNode(true));
      }
    };
    mirror();
    new MutationObserver(mirror).observe(document.head, { childList: true });
  }

  createRoot(container).render(
    <StrictMode>
      <ErrorBoundary>
        <BoomTrigger />
        <Router>
          <CloakingShell>
            <ActivityReporter />
            <AppRoutes />
            <Onboarding />
            <TermsPrompt />
            <CheckoutReturn />
            <WalletToasts />
            <WispVerifyNotice />
            <ProxyFaultNotice />
            <PlayInvites />
            <DialogHost />
            <ViewAsBar />
          </CloakingShell>
        </Router>
      </ErrorBoundary>
    </StrictMode>,
  );

  void resolveApiBase();
  startCharMask();
  // Its id lives in Cache Storage, which this window shares with the owner's.
  if (!viewAs) startDevice();
}

// index.html paints a static splash inside the host, and attaching the shadow
// root hides it. On a fast link the scripts land with the stylesheet and the
// app mounted before the browser drew a single frame, so the splash never
// showed; one frame first makes it the first paint. A hidden tab runs no
// animation frames and has nothing to paint, so it mounts straight away.
function start() {
  if (document.visibilityState === "hidden") mount();
  else requestAnimationFrame(() => setTimeout(mount));
}
// A view-as window opens on that person's save, not on this tab's defaults.
if (viewAs) void pullCloudSave().then(() => applySettings()).finally(start);
else start();
