import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Puzzle,
  Upload,
  Trash2,
  Check,
  Plus,
  Loader2,
  Search,
  Star,
} from "lucide-react";
import type {
  Sapphire,
  InstalledExtensionSummary,
} from "@x8r/sapphire";
import { authHeaders, getSessionToken } from "../lib/session";
import { SCHEME } from "../lib/internalPages";
import { BTN_PRIMARY, CARD } from "../lib/ui";
import { NAME } from "../lib/brand";
import { confirmDialog } from "../lib/dialog";
import { recordExtension } from "../lib/achievements";
import { suppressExtensionTabsFor } from "../lib/extensionInstall";

// The look arranges this page differently. The bare global, so each build
// drops the other arrangement.
const ExtensionsLayout = __FERN__ ? lazy(() => import("../v2/ExtensionsLayout")) : null;

interface FeaturedExtension {
  id: string;
  name: string;
  icon: string;
  description: string;
  category: string;
  rating: string | null;
}

interface StoreResult {
  id: string;
  name: string;
  icon: string;
  rating: string | null;
}

interface DisplayItem {
  id: string;
  name: string;
  icon: string;
  subtitle: string;
  rating?: string | null;
}

// The page renders in a detached React root, so it can't get Sapphire as a
// prop — App parks the instance on window once it has loaded (on demand, after
// the proxy scripts), so ask for it and poll.
function useSapphire(): Sapphire | null {
  const [sapphire, setSapphire] = useState<Sapphire | null>(
    () => window.__flameSapphire ?? null,
  );
  useEffect(() => {
    if (sapphire) return;
    window.__flameLoadSapphire?.();
    let tries = 0;
    const timer = window.setInterval(() => {
      const s = window.__flameSapphire ?? null;
      if (s || tries++ > 100) {
        if (s) setSapphire(s);
        window.clearInterval(timer);
      }
    }, 200);
    return () => window.clearInterval(timer);
  }, [sapphire]);
  return sapphire;
}

function Card({
  item,
  installed,
  busy,
  disabled,
  onAdd,
}: {
  item: DisplayItem;
  installed: boolean;
  busy: boolean;
  disabled: boolean;
  onAdd: () => void;
}) {
  const iconIsUrl = item.icon.startsWith("http");
  return (
    <div className="flex items-center gap-3 p-3 border border-(--border-4) rounded-xl bg-(--bg-1) hover:border-(--border-2) transition-colors">
      <div className="w-11 h-11 shrink-0 rounded-lg bg-(--bg-3) flex items-center justify-center overflow-hidden text-2xl">
        {iconIsUrl ? (
          <img
            src={item.icon}
            alt=""
            loading="lazy"
            className="w-full h-full object-cover"
          />
        ) : (
          item.icon
        )}
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <p className="text-sm font-semibold text-(--bright-text) truncate">
            {item.name}
          </p>
          {item.rating && (
            <span className="flex items-center gap-0.5 text-[11px] text-(--text-muted) shrink-0">
              <Star size={11} fill="currentColor" strokeWidth={0} />
              {item.rating}
            </span>
          )}
        </div>
        <p className="text-xs text-(--text) truncate">{item.subtitle}</p>
      </div>
      <button
        onClick={onAdd}
        disabled={disabled || installed}
        className={`shrink-0 h-8 px-3 rounded-lg text-xs font-medium flex items-center gap-1.5 border transition-colors disabled:opacity-60 ${
          installed
            ? "text-emerald-500 border-emerald-500/30 bg-emerald-500/10"
            : "text-(--bright-text) border-(--border-4) hover:border-(--accent)"
        }`}
      >
        {busy ? (
          <Loader2 size={13} className="animate-spin" />
        ) : installed ? (
          <>
            <Check size={13} strokeWidth={2.5} /> Added
          </>
        ) : (
          <>
            <Plus size={13} strokeWidth={2.5} /> Add
          </>
        )}
      </button>
    </div>
  );
}

export default function Extensions() {
  const navigate = useNavigate();
  const sapphire = useSapphire();
  const [extensions, setExtensions] = useState<InstalledExtensionSummary[]>([]);
  const [featured, setFeatured] = useState<FeaturedExtension[]>([]);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<StoreResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [installing, setInstalling] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Only the store needs an account: the server fetches from the Web Store on
  // the visitor's behalf. What is installed, and loading a file, are local, so
  // a signed-out visitor keeps the page and is asked to sign in for the rest.
  const [signedIn, setSignedIn] = useState(() => !!getSessionToken());
  useEffect(() => {
    const sync = () => setSignedIn(!!getSessionToken());
    window.addEventListener("flame:session", sync);
    return () => window.removeEventListener("flame:session", sync);
  }, []);
  const signIn = () => {
    // Fern signs in with a dialog the shell draws; asking the shell for the
    // login address opens it and leaves this tab where it is.
    if (__FERN__ && window.__flameNavigate) window.__flameNavigate(SCHEME + "login");
    else navigate(`/login?next=${encodeURIComponent("/extensions")}`);
  };

  const refresh = () =>
    setExtensions(sapphire?.getInstalledExtensions() ?? []);

  // Populate the installed list when Sapphire becomes available. The read is
  // deferred a microtask so it isn't a synchronous setState in the effect body.
  useEffect(() => {
    queueMicrotask(() =>
      setExtensions(sapphire?.getInstalledExtensions() ?? []),
    );
  }, [sapphire]);

  // Featured picks, once.
  useEffect(() => {
    if (!signedIn) return;
    fetch("/api/extensions/catalog", { headers: authHeaders() })
      .then((r) => {
        if (r.status === 401) {
          setSignedIn(false);
          return Promise.reject(new Error("401"));
        }
        return r.ok ? r.json() : Promise.reject(new Error(String(r.status)));
      })
      .then((body: { extensions: FeaturedExtension[] }) =>
        setFeatured(body.extensions),
      )
      .catch(() => {});
  }, [signedIn]);

  // Debounced live Web Store search. State updates stay inside the timer/promise
  // callbacks, never synchronously in the effect body.
  useEffect(() => {
    const q = query.trim();
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      if (!signedIn || q.length < 2) {
        setResults([]);
        setSearching(false);
        setSearchError(null);
        return;
      }
      setSearching(true);
      setSearchError(null);
      fetch(`/api/extensions/search?q=${encodeURIComponent(q)}`, {
        headers: authHeaders(),
        signal: ctrl.signal,
      })
        .then((r) => {
          if (r.status === 401) {
            setSignedIn(false);
            return Promise.reject(new Error("401"));
          }
          return r.ok ? r.json() : Promise.reject(new Error(String(r.status)));
        })
        .then((body: { results: StoreResult[] }) => setResults(body.results))
        .catch(() => {
          if (!ctrl.signal.aborted) {
            setResults([]);
            setSearchError("Couldn't reach the Web Store.");
          }
        })
        .finally(() => {
          if (!ctrl.signal.aborted) setSearching(false);
        });
    }, 350);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [query, signedIn]);

  const installedIds = new Set(extensions.map((e) => e.id));

  const handleFile = async (file: File) => {
    if (!sapphire) return;
    setError(null);
    setInstalling(file.name);
    try {
      suppressExtensionTabsFor();
      await sapphire.installExtension(await file.arrayBuffer(), file.name);
      window.__flameRefreshExtensionScripts?.();
      recordExtension();
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to install extension");
    }
    setInstalling(null);
  };

  const installById = async (id: string, name: string) => {
    if (!sapphire || installing) return;
    setError(null);
    setInstalling(id);
    try {
      const res = await fetch(`/api/extensions/crx/${id}`, {
        headers: authHeaders(),
      });
      if (res.status === 401) {
        navigate(`/login?next=${encodeURIComponent("/extensions")}`);
        setInstalling(null);
        return;
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as
          | { error?: string }
          | null;
        throw new Error(body?.error ?? `Download failed (${res.status})`);
      }
      suppressExtensionTabsFor();
      await sapphire.installExtension(await res.arrayBuffer(), `${name}.crx`);
      window.__flameRefreshExtensionScripts?.();
      recordExtension();
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : `Failed to install ${name}`);
    }
    setInstalling(null);
  };

  const handleToggle = async (id: string, enabled: boolean) => {
    if (!sapphire) return;
    await sapphire.setExtensionEnabled(id, enabled);
    window.__flameRefreshExtensionScripts?.();
    refresh();
  };

  const handleRemove = async (id: string, name: string) => {
    if (!sapphire) return;
    // One click on a small bin used to take the extension and its settings.
    const sure = await confirmDialog({
      title: `Remove ${name}?`,
      message: "Its settings and saved data go with it.",
      confirmText: "Remove",
      danger: true,
    });
    if (!sure) return;
    await sapphire.uninstallExtension(id);
    window.__flameRefreshExtensionScripts?.();
    refresh();
  };

  const isSearchMode = query.trim().length >= 2;
  const items: DisplayItem[] = isSearchMode
    ? results.map((r) => ({
        id: r.id,
        name: r.name,
        icon: r.icon,
        subtitle: "Chrome Web Store",
        rating: r.rating,
      }))
    : featured.map((f) => ({
        id: f.id,
        name: f.name,
        icon: f.icon,
        subtitle: f.description,
        rating: f.rating,
      }));

  const fileInput = (
    <input
      ref={fileInputRef}
      type="file"
      accept=".crx,.zip"
      className="hidden"
      onChange={(e) => {
        const file = e.target.files?.[0];
        if (file) void handleFile(file);
        e.target.value = "";
      }}
    />
  );

  // A bare `if ... return` on the global, so the look's build drops everything
  // below it and the other keeps nothing of this.
  if (__FERN__)
    return (
      <>
        {fileInput}
        {/* Its own boundary, so the page does not suspend as a whole. */}
        <Suspense fallback={null}>
          {ExtensionsLayout && (
            <ExtensionsLayout
              error={error}
              // With nothing installed, the shell only fetches Sapphire once
              // this page asks for it, so inside the shell a missing instance
              // means it is still downloading.
              waiting={sapphire ? null : window.__flameLoadSapphire ? "loading" : "outside"}
              signedIn={signedIn}
              onSignIn={signIn}
              query={query}
              onQuery={setQuery}
              searching={searching}
              searchMode={isSearchMode}
              searchError={searchError}
              items={items}
              installedIds={installedIds}
              installing={installing}
              onAdd={(item) => void installById(item.id, item.name)}
              installed={extensions.map((ext) => ({
                id: ext.id,
                name: ext.name || "Unknown",
                detail: `v${ext.version ?? "?"} · MV${Number(ext.manifest.manifest_version) || 2}`,
                enabled: ext.enabled,
              }))}
              onToggle={(id, enabled) => void handleToggle(id, enabled)}
              onRemove={(id) =>
                void handleRemove(id, extensions.find((ext) => ext.id === id)?.name || "this extension")
              }
              onLoadFile={() => fileInputRef.current?.click()}
            />
          )}
        </Suspense>
      </>
    );

  return (
    <div className="h-full w-full overflow-y-auto bg-(--bg)">
      <div className="max-w-3xl mx-auto px-6 py-8">
        <div className="flex items-center gap-2.5 mb-1">
          <Puzzle size={22} strokeWidth={2} className="text-(--accent)" />
          <h1 className="text-xl font-bold text-(--bright-text)">Extensions</h1>
          <span className="text-[10px] text-(--text) bg-(--bg-3) px-1.5 py-0.5 rounded self-center">
            sapphire · experimental
          </span>
        </div>
        <p className="text-xs text-(--text) mb-5">
          {`Install Chrome Web Store extensions into ${NAME}. Sapphire supports a subset of the extension APIs, so not everything will run perfectly.`}
        </p>

        {error && <p className="text-xs text-rose-400 mb-3">{error}</p>}
        {!sapphire && (
          <p className="text-xs text-(--text) mb-3">
            {/* With nothing installed, the shell only fetches Sapphire once
                this page asks for it, so inside the shell a missing instance
                means it is still downloading. */}
            {window.__flameLoadSapphire
              ? "Loading extensions…"
              : `Sapphire hasn't initialized yet — open this page inside ${NAME}.`}
          </p>
        )}

        {!signedIn && (
          <div className={`${CARD} mb-8 flex items-center justify-between gap-3`}>
            <div className="min-w-0">
              <p className="text-sm font-medium text-(--bright-text)">
                Sign in to browse the Chrome Web Store
              </p>
              <p className="text-xs text-(--text-muted)">
                Extensions you have installed, and loading one from a file, work without an account.
              </p>
            </div>
            <button onClick={signIn} className={`${BTN_PRIMARY} shrink-0`}>
              Sign in
            </button>
          </div>
        )}
        {signedIn && (<>
        {/* Search */}
        <div className="flex items-center gap-2 h-11 px-4 rounded-xl bg-(--bg-2) border border-(--border-4) mb-6">
          <Search size={15} className="text-(--text-muted) shrink-0" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search the Chrome Web Store"
            className="flex-1 min-w-0 bg-transparent outline-none text-sm text-(--bright-text) placeholder:text-(--text-muted)"
          />
          {searching ? (
            <Loader2 size={15} className="animate-spin text-(--text-muted) shrink-0" />
          ) : query ? (
            <button
              onClick={() => setQuery("")}
              className="text-(--text-muted) hover:text-(--bright-text) shrink-0 text-xs"
            >
              Clear
            </button>
          ) : null}
        </div>

        {/* Discover / results */}
        <div className="mb-8">
          <h2 className="text-[11px] font-semibold text-(--text-muted) uppercase tracking-wide mb-3">
            {isSearchMode ? "Web Store results" : "Featured"}
          </h2>
          {searchError && isSearchMode && (
            <p className="text-sm text-rose-400 py-8 text-center">{searchError}</p>
          )}
          {!searchError &&
            isSearchMode &&
            !searching &&
            results.length === 0 && (
              <p className="text-sm text-(--text) py-8 text-center">
                No extensions found for “{query.trim()}”.
              </p>
            )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {items.map((item) => (
              <Card
                key={item.id}
                item={item}
                installed={installedIds.has(item.id)}
                busy={installing === item.id}
                disabled={!sapphire || installing !== null}
                onAdd={() => installById(item.id, item.name)}
              />
            ))}
          </div>
        </div>

        </>)}

        {/* Installed */}
        <div>
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-[11px] font-semibold text-(--text-muted) uppercase tracking-wide">
              Installed{extensions.length ? ` · ${extensions.length}` : ""}
            </h2>
            {fileInput}
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={!sapphire || installing !== null}
              className="flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-(--text) border border-dashed border-(--border-4) rounded-lg hover:border-(--accent) hover:text-(--bright-text) transition-colors disabled:opacity-50"
            >
              <Upload size={13} strokeWidth={2.2} />
              Load .crx / .zip
            </button>
          </div>

          {extensions.length === 0 ? (
            <p className="text-sm text-(--text) py-8 text-center border border-dashed border-(--border-4) rounded-xl">
              {signedIn
                ? "Nothing installed yet. Add something from Featured or search above."
                : "Nothing installed yet. Sign in to browse the store, or load a .crx or .zip file."}
            </p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {extensions.map((ext) => (
                <div
                  key={ext.id}
                  className="flex items-center gap-3 p-3 border border-(--border-4) rounded-xl bg-(--bg-1)"
                >
                  <div className="w-10 h-10 shrink-0 rounded-lg bg-(--bg-3) flex items-center justify-center">
                    <Puzzle size={16} strokeWidth={2} className="text-(--text-muted)" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-(--bright-text) truncate">
                      {ext.name || "Unknown"}
                    </p>
                    <p className="text-[11px] text-(--text)">
                      v{ext.version ?? "?"} · MV
                      {Number(ext.manifest.manifest_version) || 2}
                    </p>
                  </div>
                  <button
                    onClick={() => handleToggle(ext.id, !ext.enabled)}
                    className={`text-[11px] font-medium px-2.5 py-1.5 rounded-lg border transition-colors ${
                      ext.enabled
                        ? "text-emerald-500 border-emerald-500/30 bg-emerald-500/10"
                        : "text-(--text-muted) border-(--border-4)"
                    }`}
                  >
                    {ext.enabled ? "On" : "Off"}
                  </button>
                  <button
                    onClick={() => handleRemove(ext.id, ext.name)}
                    aria-label={`Remove ${ext.name}`}
                    title={`Remove ${ext.name}`}
                    className="w-8 h-8 flex items-center justify-center text-(--text-muted) hover:text-rose-500 hover:bg-rose-500/10 rounded-lg transition-colors"
                  >
                    <Trash2 size={14} strokeWidth={2.2} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
