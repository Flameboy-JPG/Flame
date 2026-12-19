import { useCallback, useMemo, useRef, useState } from "react";
import { Controller } from "@mercuryworkshop/scramjet-controller";
import { bootControllerWithRetry } from "../lib/proxy/boot";
import { writeJson } from "../lib/storage";
import { SCHEME } from "../lib/internalPages";
import { UrlWatcherPlugin } from "@mercuryworkshop/scramjet-utils";
import {
  HistoryUrlPlugin,
  IdentityPlugin,
  probeIdentity,
  getActiveProfile,
  getMode,
  setMode,
  type IdentityFieldReport,
} from "../lib/riptide";
import {
  COMPAT_SITES,
  TIER_WEIGHT,
  aggregateScore,
  siteScore,
  type CompatResult,
  type CompatSite,
  type Signal,
} from "../compat/sites";



const ENGINE = "scramjet"; 
const STORAGE_KEY = "cherri_compat_results";


const AUTO_SIGNALS: Signal[] = ["navigates", "renders", "xhr-ok"];


const SIGNAL_HELP: Record<Signal, string> = {
  navigates: "auto: the frame reached the target's own origin",
  renders: "auto: the proxied document has visible content (not blank/error)",
  "no-js-errors":
    "judge: open devtools console while it loads — any uncaught red errors?",
  "xhr-ok":
    "auto: the page's fetch/XHR calls completed successfully (read from its performance timeline)",
  "session-persists":
    "judge: log in, reload the frame — are you still logged in?",
  "challenge-passes":
    "judge: did it get past the Cloudflare/Turnstile wall to the real page, or hit a block/CAPTCHA?",
  "identity-consistent":
    "judge: on the fingerprint report, does anything flag a proxy / mismatched UA / lying navigator?",
  "media-plays": "judge: does the video/audio actually start playing?",
};

type SignalState = "pending" | "pass" | "fail";
type SiteState = {
  signals: Record<string, SignalState>;
  durationMs?: number;
  error?: string;
  running: boolean;
};

function initSiteState(site: CompatSite): SiteState {
  const signals: Record<string, SignalState> = {};
  for (const s of site.signals) signals[s] = "pending";
  return { signals, running: false };
}

function toResult(site: CompatSite, st: SiteState): CompatResult {
  const passed = site.signals.filter((s) => st.signals[s] === "pass");
  const failed = site.signals.filter((s) => st.signals[s] === "fail");
  return {
    id: site.id,
    engine: ENGINE,
    passed,
    failed,
    durationMs: st.durationMs,
    error: st.error,
  };
}


let controllerPromise: Promise<Controller> | null = null;
function getController(): Promise<Controller> {
  if (controllerPromise) return controllerPromise;
  controllerPromise = bootControllerWithRetry();
  return controllerPromise;
}

const LOAD_TIMEOUT_MS = 25_000;

const SETTLE_AFTER_LOAD_MS = 2_500;

export default function Compat() {
  const [states, setStates] = useState<Record<string, SiteState>>(() =>
    Object.fromEntries(COMPAT_SITES.map((s) => [s.id, initSiteState(s)])),
  );
  const [activeId, setActiveId] = useState<string | null>(null);
  const [runningAll, setRunningAll] = useState(false);
  const [idReport, setIdReport] = useState<IdentityFieldReport[] | null>(null);
  const [mode, setModeState] = useState(getMode());
  const frameHostRef = useRef<HTMLDivElement>(null);

  const toggleMode = useCallback(() => {
    const next = getMode() === "mirror" ? "disguise" : "mirror";
    setMode(next);
    setModeState(next);
    setIdReport(null);
  }, []);

  
  
  const probe = useCallback(() => {
    const iframe = frameHostRef.current?.querySelector("iframe");
    const win = iframe?.contentWindow;
    if (!win) {
      setIdReport([
        { field: "(no frame)", expected: "load a site first", actual: "—", ok: false },
      ]);
      return;
    }
    try {
      setIdReport(probeIdentity(win, getActiveProfile()));
    } catch (e) {
      setIdReport([
        {
          field: "(probe failed)",
          expected: "readable frame",
          actual: e instanceof Error ? e.message : "?",
          ok: false,
        },
      ]);
    }
  }, []);

  const patch = useCallback((id: string, p: Partial<SiteState>) => {
    setStates((prev) => ({ ...prev, [id]: { ...prev[id], ...p } }));
  }, []);

  const setSignal = useCallback(
    (id: string, sig: Signal, val: SignalState) => {
      setStates((prev) => ({
        ...prev,
        [id]: { ...prev[id], signals: { ...prev[id].signals, [sig]: val } },
      }));
    },
    [],
  );

  
  const runSite = useCallback(
    async (site: CompatSite) => {
      setActiveId(site.id);
      patch(site.id, { running: true, error: undefined, durationMs: undefined });
      
      setStates((prev) => {
        const signals = { ...prev[site.id].signals };
        for (const s of site.signals)
          if (AUTO_SIGNALS.includes(s)) signals[s] = "pending";
        return { ...prev, [site.id]: { ...prev[site.id], signals } };
      });

      const host = frameHostRef.current;
      if (!host) return;
      host.innerHTML = "";
      const iframe = document.createElement("iframe");
      iframe.className = "w-full h-full border-0 bg-white";
      host.appendChild(iframe);

      let settled = false;
      const start = performance.now();
      try {
        const scramjet = await getController();

        const navigated = { ok: false };
        const watcher = new UrlWatcherPlugin((u: string) => {
          try {
            navigated.ok =
              new URL(u).hostname === new URL(site.url).hostname ||
              new URL(u).origin === new URL(site.url).origin;
          } catch {
            
          }
        });

        const frame = scramjet.createFrame(iframe, {
          plugins: [new HistoryUrlPlugin(), watcher, new IdentityPlugin()],
        });

        
        
        
        
        
        let firstLoadAt: number | null = null;
        let loadCount = 0;
        await new Promise<void>((resolve) => {
          const done = () => {
            if (settled) return;
            settled = true;
            resolve();
          };
          frame.element.addEventListener("load", () => {
            loadCount++;
            if (firstLoadAt == null) {
              firstLoadAt = performance.now();
              
              
              setTimeout(done, SETTLE_AFTER_LOAD_MS);
            }
          });
          setTimeout(done, LOAD_TIMEOUT_MS);
          
          frame.go(site.url);
        });

        
        const durationMs =
          firstLoadAt != null ? Math.round(firstLoadAt - start) : undefined;

        
        
        const reloadLoop = loadCount > 2;

        
        
        let rendered = false;
        try {
          const doc = iframe.contentDocument;
          const text = doc?.body?.innerText?.trim() ?? "";
          rendered =
            !reloadLoop &&
            (doc?.body?.childElementCount ?? 0) > 0 &&
            text.length > 0;
        } catch {
          rendered = false; 
        }

        
        
        let xhrOk: boolean | null = null;
        try {
          const win = iframe.contentWindow;
          const entries = (win?.performance?.getEntriesByType("resource") ??
            []) as PerformanceResourceTiming[];
          const api = entries.filter(
            (e) =>
              e.initiatorType === "fetch" ||
              e.initiatorType === "xmlhttprequest",
          );
          if (api.length === 0) {
            xhrOk = false; 
          } else {
            
            const statuses = api
              .map((e) => (e as { responseStatus?: number }).responseStatus)
              .filter((s): s is number => typeof s === "number" && s > 0);
            xhrOk =
              statuses.length > 0
                ? statuses.some((s) => s >= 200 && s < 400)
                : api.some((e) => e.duration > 0); 
          }
        } catch {
          xhrOk = null; 
        }

        if (site.signals.includes("navigates"))
          setSignal(site.id, "navigates", navigated.ok ? "pass" : "fail");
        if (site.signals.includes("renders"))
          setSignal(site.id, "renders", rendered ? "pass" : "fail");
        if (site.signals.includes("xhr-ok") && xhrOk !== null)
          setSignal(site.id, "xhr-ok", xhrOk ? "pass" : "fail");
        patch(site.id, {
          durationMs,
          running: false,
          error: reloadLoop ? `reload loop (${loadCount} loads)` : undefined,
        });
      } catch (e) {
        patch(site.id, {
          running: false,
          error: e instanceof Error ? e.message : "load failed",
        });
        if (site.signals.includes("navigates"))
          setSignal(site.id, "navigates", "fail");
      }
    },
    [patch, setSignal],
  );

  const runAll = useCallback(async () => {
    setRunningAll(true);
    for (const site of COMPAT_SITES) {
      await runSite(site);
    }
    setRunningAll(false);
  }, [runSite]);

  const cycleManual = useCallback(
    (id: string, sig: Signal) => {
      const cur = states[id].signals[sig];
      const next: SignalState =
        cur === "pending" ? "pass" : cur === "pass" ? "fail" : "pending";
      setSignal(id, sig, next);
    },
    [states, setSignal],
  );

  const results = useMemo(
    () => COMPAT_SITES.map((s) => toResult(s, states[s.id])),
    [states],
  );
  const aggregate = useMemo(() => aggregateScore(results), [results]);

  const saveRun = useCallback(() => {
    const payload = {
      engine: ENGINE,
      at: new Date().toISOString(),
      aggregate,
      results,
    };
    const prev = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    writeJson(STORAGE_KEY, [payload, ...prev].slice(0, 20));
  }, [aggregate, results]);

  return (
    <div className="flex h-full w-full bg-(--bg,#0b0b0d) text-(--text,#e7e7ea)">
      {/* left: scorecard */}
      <div className="flex w-[560px] shrink-0 flex-col border-r border-white/10">
        <div className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-3">
          <div>
            <div className="font-mono text-sm">{SCHEME}compat</div>
            <div className="text-xs text-(--text-muted,#8a8a92)">
              engine: {ENGINE} +riptide-identity · {COMPAT_SITES.length} targets
            </div>
          </div>
          <div className="flex gap-2">
            <button
              onClick={toggleMode}
              title="mirror = real identity (coherent with wire). disguise = fake profile (JS only; wire still leaks real — incomplete until Phase 2)"
              className={`rounded-md px-3 py-1.5 text-xs ${
                mode === "disguise"
                  ? "bg-amber-500/25 text-amber-200 hover:bg-amber-500/35"
                  : "bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30"
              }`}
            >
              {mode === "disguise" ? "disguise ⚠" : "mirror ✓"}
            </button>
            <button
              onClick={runAll}
              disabled={runningAll}
              className="rounded-md bg-white/10 px-3 py-1.5 text-xs hover:bg-white/15 disabled:opacity-50"
            >
              {runningAll ? "running…" : "Run all"}
            </button>
            <button
              onClick={probe}
              title="read back what the loaded frame actually reports vs the injected profile"
              className="rounded-md bg-fuchsia-500/20 px-3 py-1.5 text-xs text-fuchsia-200 hover:bg-fuchsia-500/30"
            >
              Probe identity
            </button>
            <button
              onClick={saveRun}
              className="rounded-md bg-white/10 px-3 py-1.5 text-xs hover:bg-white/15"
            >
              Save run
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-auto">
          {COMPAT_SITES.map((site) => {
            const st = states[site.id];
            const score = siteScore(site, toResult(site, st));
            return (
              <div
                key={site.id}
                className={`border-b border-white/5 px-4 py-2.5 ${
                  activeId === site.id ? "bg-white/5" : ""
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <button
                    onClick={() => runSite(site)}
                    className="text-left hover:underline"
                    title={site.url}
                  >
                    <span className="text-sm">{site.id}</span>{" "}
                    <span className="text-[10px] text-(--text-muted,#8a8a92)">
                      {site.tier} ·w{TIER_WEIGHT[site.tier]}
                    </span>
                  </button>
                  <div className="flex items-center gap-2 text-xs">
                    {st.durationMs != null && (
                      <span className="text-(--text-muted,#8a8a92)">
                        {st.durationMs}ms
                      </span>
                    )}
                    {st.running ? (
                      <span className="text-amber-400">…running</span>
                    ) : (
                      <span
                        className={
                          score === 1
                            ? "text-emerald-400"
                            : score === 0
                              ? "text-rose-400"
                              : "text-amber-400"
                        }
                      >
                        {Math.round(score * 100)}%
                      </span>
                    )}
                  </div>
                </div>

                <div className="mt-1.5 flex flex-wrap gap-1">
                  {site.signals.map((sig) => {
                    const state = st.signals[sig];
                    const auto = AUTO_SIGNALS.includes(sig);
                    const color =
                      state === "pass"
                        ? "bg-emerald-500/20 text-emerald-300"
                        : state === "fail"
                          ? "bg-rose-500/20 text-rose-300"
                          : "bg-white/5 text-(--text-muted,#8a8a92)";
                    return (
                      <button
                        key={sig}
                        onClick={() => cycleManual(site.id, sig)}
                        title={SIGNAL_HELP[sig]}
                        className={`cursor-pointer rounded px-1.5 py-0.5 text-[10px] ${color}`}
                      >
                        {state === "pass" ? "✓" : state === "fail" ? "✗" : "·"}{" "}
                        {sig}
                        {auto ? "" : " ✎"}
                      </button>
                    );
                  })}
                </div>
                {st.error && (
                  <div className="mt-1 text-[10px] text-rose-400">
                    {st.error}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="border-t border-white/10 px-4 py-3 text-sm">
          aggregate ({ENGINE}):{" "}
          <span className="font-mono text-emerald-400">
            {aggregate.toFixed(3)}
          </span>
          <span className="ml-2 text-xs text-(--text-muted,#8a8a92)">
            tier-weighted · ✎ = tester-judged
          </span>
        </div>
      </div>

      {/* right: live frame + identity readout */}
      <div className="relative flex-1 bg-black">
        <div ref={frameHostRef} className="absolute inset-0" />
        {idReport && (
          <div className="absolute right-0 top-0 z-10 max-h-full w-[440px] overflow-auto border-l border-white/10 bg-black/90 p-3 text-xs backdrop-blur">
            <div className="mb-2 flex items-center justify-between">
              <span className="font-mono text-fuchsia-200">
                identity probe · {getActiveProfile().label}
              </span>
              <button
                onClick={() => setIdReport(null)}
                className="rounded bg-white/10 px-2 py-0.5 hover:bg-white/20"
              >
                close
              </button>
            </div>
            <table className="w-full border-collapse">
              <tbody>
                {idReport.map((r) => (
                  <tr key={r.field} className="border-b border-white/5 align-top">
                    <td className="py-1 pr-2 font-mono text-(--text-muted,#8a8a92)">
                      {r.ok ? "✓" : "✗"} {r.field}
                    </td>
                    <td
                      className={`py-1 break-all ${r.ok ? "text-emerald-300" : "text-rose-300"}`}
                    >
                      {String(JSON.stringify(r.actual)).slice(0, 80)}
                      {!r.ok && (
                        <div className="text-(--text-muted,#8a8a92)">
                          want: {String(JSON.stringify(r.expected)).slice(0, 60)}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
