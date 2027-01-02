import { useState, useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowRight,
  Search,
  Plus,
  X,
  Trash2,
  Link,
  Globe,
  Grid3x3,
  Users,
} from "lucide-react";
import { LatencyDisplay } from "../components/Latency";
import DotGrid from "../components/DotGrid";
import { motion, AnimatePresence, Reorder } from "motion/react";
import { onSettingsChange, readSettings } from "../lib/settings";
import Testimonials from "../components/Testimonials";
import HomeWidgets from "../components/HomeWidgets";
import WallpaperLayer, { useWallpaperHoisted } from "../components/WallpaperLayer";
import { INTERNAL_PAGES, SCHEME, internalPage, internalRest, isInternalUrl } from "../lib/internalPages";
import { navigateShell } from "../lib/shellNavigate";
import { appUrl, launchQuery } from "../lib/assetUrl";
import {
  PINNED_IDS,
  type Shortcut,
  getFaviconUrl,
  loadShortcuts,
  openShortcut,
  openShortcutInBrowser,
  saveShortcuts,
} from "../lib/shortcuts";
import { confirmDialog } from "../lib/dialog";

const splashes = ["The updated version of the SpyderSammy Proxy"];

const DRAWER_APPS = INTERNAL_PAGES.filter((page) => page.drawer)
  .sort((a, b) => (a.drawer ?? 0) - (b.drawer ?? 0))
  .map((page) => ({
    id: page.id,
    label: page.appLabel ?? page.label,
    url: `${SCHEME}${page.id}`,
    icon: page.icon,
  }));

// The returned ref goes on the backdrop. No client rects means this tab is
// display:none behind another one, and Escape belongs to whatever is on screen.
function useEscapeToClose(onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && ref.current?.getClientRects().length) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return ref;
}

function AppsDrawer({
  onNavigate,
  onClose,
}: {
  onNavigate: (url: string) => void;
  onClose: () => void;
}) {
  const backdropRef = useEscapeToClose(onClose);

  return (
    <>
      <motion.div
        ref={backdropRef}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        className="fixed inset-0 z-50 backdrop-blur-sm bg-black/40"
        onClick={onClose}
      />

      <motion.div
        initial={{ scale: 0.95, opacity: 0, y: 10 }}
        animate={{ scale: 1, opacity: 1, y: 0 }}
        exit={{ scale: 0.95, opacity: 0, y: 10 }}
        transition={{
          type: "spring",
          stiffness: 400,
          damping: 20,
          duration: 0.1,
        }}
        className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-50 w-[360px] max-w-[calc(100%-2rem)] max-h-[480px] bg-(--bg-1) border border-(--border-4) rounded-xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-(--border-4)">
          <div className="flex items-center gap-2">
            <Grid3x3 size={16} className="text-(--text)" />
            <span className="text-sm font-semibold text-(--bright-text)">
              Apps
            </span>
          </div>

          <button
            onClick={onClose}
            className="w-8 h-8 text-(--text) transition-all duration-200 hover:scale-110 rounded-xl bg-(--bg-2) flex items-center justify-center"
          >
            <X size={14} />
          </button>
        </div>

        <div className="p-3 grid grid-cols-2 gap-2 overflow-y-auto max-h-[420px]">
          {DRAWER_APPS.map((app) => {
            const Icon = app.icon;

            return (
              <button
                key={app.id}
                onClick={() => {
                  onNavigate(app.url);
                  onClose();
                }}
                className="transition-all duration-200 hover:scale-105 flex items-center gap-2 px-3 py-2 text-(--text) rounded-xl bg-(--bg-2)"
              >
                {Icon && <Icon size={16} />}
                <span className="text-xs text-(--bright-text) truncate">
                  {app.label}
                </span>
              </button>
            );
          })}
        </div>
      </motion.div>
    </>
  );
}

function AddShortcutModal({
  onAdd,
  onClose,
}: {
  onAdd: (shortcut: Shortcut) => void;
  onClose: () => void;
}) {
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const [favicon, setFavicon] = useState("");
  const [isInternal, setIsInternal] = useState(false);
  const backdropRef = useEscapeToClose(onClose);

  const handleUrlChange = (val: string) => {
    setUrl(val);
    const internal = isInternalUrl(val);
    setIsInternal(internal);

    if (internal) {
      setFavicon("");
    } else if (val.includes(".")) {
      setFavicon(getFaviconUrl(val));
    } else {
      setFavicon("");
    }
  };

  const handleSubmit = () => {
    if (!label.trim() || !url.trim()) return;
    onAdd({
      id: Date.now().toString(),
      label: label.trim(),
      url: url.trim(),
      isInternal,
      favicon: isInternal ? undefined : favicon || getFaviconUrl(url),
    });
    onClose();
  };

  return (
    <>
      <motion.div
        ref={backdropRef}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm"
        onClick={onClose}
      />
      <motion.div
        initial={{ opacity: 0, scale: 0.95, y: 20 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 20 }}
        className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-50 w-96 max-w-[calc(100%-2rem)] bg-(--bg-1) border border-(--border) rounded-xl p-5 shadow-2xl"
      >
        <div className="flex justify-between items-center mb-4">
          <h2 className="text-lg font-semibold text-(--bright-text)">
            Add Shortcut
          </h2>
          <button
            onClick={onClose}
            className="p-1 rounded-xl hover:bg-(--bg-3) transition-colors"
          >
            <X size={18} strokeWidth={2} color="var(--text)" />
          </button>
        </div>

        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            handleSubmit();
          }}
        >
          <div>
            <label className="text-xs font-medium text-(--text) mb-1 block">
              Label
            </label>
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g., YouTube"
              className="w-full h-9 bg-(--bg-2) border border-(--border-4) rounded-xl px-3 text-sm text-(--bright-text) outline-none focus:border-(--border)"
              autoFocus
            />
          </div>

          <div>
            <label className="text-xs font-medium text-(--text) mb-1 block">
              URL or Internal Path
            </label>
            <input
              type="text"
              value={url}
              onChange={(e) => handleUrlChange(e.target.value)}
              placeholder={`https://youtube.com or ${SCHEME}g`}
              className="w-full h-9 bg-(--bg-2) border border-(--border-4) rounded-xl px-3 text-sm text-(--bright-text) outline-none focus:border-(--border)"
            />
          </div>

          <div className="flex gap-2 mt-2">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 h-9 rounded-xl bg-(--bg-2) border border-(--border-4) text-sm font-medium text-(--text) hover:bg-(--bg-3) transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="flex-1 h-9 rounded-xl bg-(--accent) text-sm font-medium text-black hover:opacity-90 transition-opacity"
            >
              Add
            </button>
          </div>
        </form>
      </motion.div>
    </>
  );
}

export default function Home({ showBar = true }: { showBar?: boolean } = {}) {
  const [splash] = useState(
    () => splashes[Math.floor(Math.random() * splashes.length)],
  );
  const [shortcuts, setShortcuts] = useState<Shortcut[]>(loadShortcuts);
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [showShortcuts, setShowShortcuts] = useState(
    () => readSettings().showShortcuts,
  );
  // Only still needed to decide whether the dot grid shows; the wallpaper
  // itself is WallpaperLayer's business now.
  const [background, setBackground] = useState(() => readSettings().background);
  const [online, setOnline] = useState(0);
  useEffect(() => {
    let live = true;
    const api=(location.hostname.endsWith("github.io")?"https://flame-api.sharvesh-vijayanand.workers.dev":""); const load = () => Promise.all([fetch(api+"/api/presence/count").then(r=>r.json()),fetch(api+"/api/online-range").then(r=>r.json()).catch(()=>({min:233,max:233}))]).then(([d,r])=>{ if(live) setOnline(d.count + r.min + Math.floor(Math.random()*((r.max-r.min)+1))); }).catch(()=>{}); const loadOld = () => fetch(api+"/api/presence/count").then(r=>r.json()).then(d=>{ if(live && typeof d.count==="number") setOnline(d.count + (()=>{try{const r=JSON.parse(localStorage.getItem("flame_online_range")||"[233,233]");return r[0]+Math.floor(Math.random()*((r[1]-r[0])+1));}catch{return 233;}})()); }).catch(()=>{});
    load();
    const t = setInterval(load, 30000);
    return () => { live=false; clearInterval(t); };
  }, []);
  const rootRef = useRef<HTMLDivElement>(null);
  const wallpaperHoisted = useWallpaperHoisted();
  const navigate = useNavigate();

  useEffect(
    () =>
      onSettingsChange((s) => {
        setShowShortcuts(s.showShortcuts);
        setBackground(s.background);
      }),
    [],
  );

  useEffect(() => {
    saveShortcuts(shortcuts);
  }, [shortcuts]);

  const addShortcut = (shortcut: Shortcut) => {
    setShortcuts((prev) => [...prev, shortcut]);
  };

  const removeShortcut = (id: string) => {
    if (PINNED_IDS.has(id)) return;
    setShortcuts((prev) => prev.filter((s) => s.id !== id));
  };

  // On Home (no bar) every tile and drawer app opens in the Browser tab, so
  // Home stays put. In Browser itself the click navigates that same tab.
  const handleShortcutClick = (url: string) =>
    openShortcut(url, navigate);

  const getShortcutIcon = (shortcut: Shortcut) => {
    if (!shortcut?.url) {
      return <Globe size={24} color="var(--bright-text)" />;
    }

    const rest = internalRest(shortcut.url);
    if (rest !== null) {
      const IconComponent = internalPage(rest)?.icon;
      if (IconComponent) {
        return <IconComponent size={24} color="var(--bright-text)" />;
      }
    }

    if (shortcut.favicon) {
      return (
        <img
          src={shortcut.favicon}
          className="w-7 h-7 object-contain"
          alt=""
          onError={(e) => {
            e.currentTarget.style.display = "none";
            const parent = e.currentTarget.parentElement;
            if (parent) {
              parent.innerText = shortcut.label?.[0]?.toUpperCase() || "?";
            }
          }}
        />
      );
    }
    return (
      <span className="text-xl font-semibold text-(--bright-text)">
        {shortcut.label?.[0]?.toUpperCase() || "?"}
      </span>
    );
  };

  return (
    <>
      {/* Standalone /h only: inside the browser shell the wallpaper is painted
          once at the App level so it survives tab switches. */}
      {!wallpaperHoisted && <WallpaperLayer />}
      <div ref={rootRef} className="fixed inset-0 z-10 overflow-y-auto">
        <div className="min-h-full flex flex-col items-center justify-center text-center py-8">
          <h1 style={{ fontFamily: "'Bungee', 'Titan One', 'Arial Black', sans-serif", color: "#ff6a00", textShadow: "0 0 18px rgba(255,60,0,0.85), 0 3px 0 rgba(0,0,0,0.6)" }} className="z-10 text-6xl font-black tracking-wide">FLAME</h1>
          {/* Body colour and a halo of the page colour, not the muted label
              colour: this sits straight on the wallpaper, with no surface
              under it, and has to read on any picture in any theme. */}
          <p id="splash" className="home-splash mt-2 text-sm font-medium text-(--text) text-shadow-[0_1px_2px_var(--bg-base),0_0_10px_var(--bg-base)]">
            {splash}
          </p>

          {/* glass-pane on the panels here and below: this page keeps the
              wallpaper sharp behind it, so under glass its tinted surfaces
              have to blur for themselves. Only the still ones: a blur on the
              moving quote cards would be re-sampled every frame. */}
          {showBar && (
          <form
            role="search"
            className="glass-pane mt-8 mx-auto flex w-2xl max-w-[calc(100%-2rem)] items-center gap-1 rounded-[calc(var(--radius-pill,999px)+6px)] bg-(--bg-2)/80 p-2 pl-5 shadow-[0_1px_3px_rgb(0_0_0/0.6)] transition-colors focus-within:bg-(--bg-3)/70"
            onSubmit={(e) => {
              e.preventDefault();
              const query = String(new FormData(e.currentTarget).get("q") ?? "").trim();
              if (!query) return;
              navigateShell(query, () => {
                // Standalone Home has no browser shell to receive __flameNavigate.
                // Hand the query to the app entry point so App can open it as a tab.
                window.location.assign(appUrl(`/?${launchQuery(query)}`));
              });
            }}
          >
            <Search size={16} className="mr-2 shrink-0 text-(--text-muted)" />
            <input
              type="text"
              name="q"
              placeholder="Search for anything!"
              className="h-9 min-w-0 flex-1 bg-transparent outline-none text-sm text-(--bright-text) placeholder:text-(--text-muted)"
            />
            <button
              type="submit"
              aria-label="Search"
              title="Search"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-pill bg-(--accent) text-black hover:brightness-110 transition"
            >
              <ArrowRight size={16} strokeWidth={2.2} />
            </button>
          </form>
          )}

          <div className={`mt-6 ${showShortcuts ? "" : "hidden"}`}>
            <Reorder.Group
              axis="x"
              values={shortcuts}
              onReorder={setShortcuts}
              className="flex flex-wrap justify-center gap-1"
            >
              {shortcuts.map((shortcut) => (
                <Reorder.Item
                  key={shortcut.id}
                  value={shortcut}
                  className="relative group outline-none"
                  onMouseEnter={() => setHoveredId(shortcut.id)}
                  onMouseLeave={() => setHoveredId(null)}
                >
                  <div
                    className="flex flex-col items-center gap-2 w-20 cursor-pointer"
                    onClick={() => handleShortcutClick(shortcut.url)}
                  >
                    <div className="relative w-14 h-14">
                      <div className="glass-pane w-14 h-14 rounded-2xl bg-(--bg-2) border border-(--border-4) flex items-center justify-center transition-all duration-200 group-hover:border-(--border-2) group-hover:bg-(--bg-3) group-hover:-translate-y-0.5 pointer-events-none">
                        {getShortcutIcon(shortcut)}
                      </div>
                      <AnimatePresence>
                        {(hoveredId === shortcut.id || window.matchMedia("(hover: none)").matches) && !PINNED_IDS.has(shortcut.id) && (
                          <motion.button
                            initial={{ scale: 0, opacity: 0 }}
                            animate={{ scale: 1, opacity: 1 }}
                            exit={{ scale: 0, opacity: 0 }}
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              // On touch the button is always there, next to
                              // the tile it removes, so a stray tap asks first.
                              if (!window.matchMedia("(hover: none)").matches) return removeShortcut(shortcut.id);
                              void confirmDialog({ message: `Remove ${shortcut.label} from Home?`, danger: true }).then(
                                (ok) => ok && removeShortcut(shortcut.id),
                              );
                            }}
                            aria-label={`Remove ${shortcut.label}`}
                            title={`Remove ${shortcut.label}`}
                            className="absolute -top-1.5 -right-1.5 w-5 h-5 touch:w-6 touch:h-6 touch:bg-(--bg-3) touch:text-(--text-muted) touch:shadow-none rounded-xl bg-red-500 text-white flex items-center justify-center hover:bg-red-600 transition-colors shadow-lg z-20"
                          >
                            <Trash2 size={10} strokeWidth={2.5} />
                          </motion.button>
                        )}
                      </AnimatePresence>
                    </div>

                    <span className="text-xs text-(--text) group-hover:text-(--bright-text) transition-colors duration-200 w-full text-center truncate">
                      {shortcut.label}
                    </span>
                  </div>
                </Reorder.Item>
              ))}

              <motion.button
                whileHover={{ scale: 1.05 }}
                whileTap={{ scale: 0.95 }}
                onClick={() => setIsAddModalOpen(true)}
                className="flex flex-col items-center gap-2 w-20 cursor-pointer group"
              >
                <div className="w-14 h-14 rounded-2xl border border-dashed border-(--border-2) flex items-center justify-center group-hover:bg-(--bg-2) transition-all duration-200">
                  <Plus size={20} color="var(--text-muted)" />
                </div>
                <span className="text-xs text-(--text) group-hover:text-(--bright-text) transition-colors">
                  Add
                </span>
              </motion.button>

              <motion.button
                whileHover={{ scale: 1.05 }}
                whileTap={{ scale: 0.95 }}
                onClick={() => setIsDrawerOpen(true)}
                className="flex flex-col items-center gap-2 w-20 cursor-pointer group"
              >
                <div className="glass-pane w-14 h-14 rounded-2xl bg-(--bg-2) border border-(--border-4) flex items-center justify-center group-hover:border-(--border-2) group-hover:bg-(--bg-3) transition-all duration-200">
                  <Grid3x3 size={20} color="var(--text-muted)" />
                </div>
                <span className="text-xs text-(--text) group-hover:text-(--bright-text) transition-colors">
                  All Apps
                </span>
              </motion.button>
            </Reorder.Group>
          </div>

          {/* One row of two chips the same height, where there was a line of
              text over a larger button. */}
          <div className="mt-6 flex flex-wrap items-center justify-center gap-2 [@media(max-height:680px)]:mt-3">
            <div
              className="glass-pane inline-flex h-9 items-center gap-2 rounded-pill bg-(--bg-2) border border-(--border-4) px-3 text-xs text-(--text)"
              aria-live="polite"
            >
              <Users size={14} className="text-(--text-muted)" />
              <span>
{`${online} users online`}
              </span>
            </div>
          </div>
          <HomeWidgets />
          <div className="w-full mt-8 mask-x-from-90% mask-x-to-100% [@media(max-height:680px)]:mt-4">
            <Testimonials></Testimonials>
          </div>
        </div>
      </div>

      <LatencyDisplay />
      {background.type !== "image" && (
        <DotGrid
          dotSize={2}
          gap={32}
          baseColor="#ffffff10"
          className="z-0 fixed"
        />
      )}

      <AnimatePresence>
        {isAddModalOpen && (
          <AddShortcutModal
            onAdd={addShortcut}
            onClose={() => setIsAddModalOpen(false)}
          />
        )}
        {isDrawerOpen && (
          <AppsDrawer
            onNavigate={handleShortcutClick}
            onClose={() => setIsDrawerOpen(false)}
          />
        )}
      </AnimatePresence>
    </>
  );
}
