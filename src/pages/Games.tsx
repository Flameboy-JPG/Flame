import { useEffect, useState, useRef, useCallback, useMemo, lazy, Suspense } from "react";
import { motion, AnimatePresence } from "motion/react";
import { Link, useNavigate } from "react-router-dom";
import {
  Star,
  Search,
  Clock,
  Gamepad2,
  Gamepad,
  Joystick,
  Dices,
  Ghost,
  Zap,
  Sword,
  Swords,
  Trophy,
  Target,
  Flag,
  Puzzle,
  Rocket,
  Sparkles,
  Bomb,
  Skull,
  Crown,
  Wand2,
  Bot,
  X,
  ExternalLink,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { playFetch, type PlayMe } from "../lib/play";
import { pullCloudSave, pushCloudSave } from "../lib/cloudSave";
import { assetUrl, mediaUrl } from "../lib/assetUrl";
import { listRoms, saveRom, deleteRom, systemFromFilename } from "../lib/romStorage";
import { authHeaders } from "../lib/session";
import { getFavs, isRemovedLaunch, saveFavs } from "../lib/favorites";
import { readJson, writeJson } from "../lib/storage";
import { navigateShell } from "../lib/shellNavigate";
import { addressForRoute, SCHEME } from "../lib/internalPages";
import { onSettingsChange, patchSettings, readSettings } from "../lib/settings";
import { BTN_ICON, CARD } from "../lib/ui";
import { Pop } from "../v2/Fx";

// Fern arranges this page differently. The bare global, so each build drops
// the other arrangement. The brand and not the look: Cherri wearing the look
// keeps its own games page.
const GamesLayout = __FERN_BRAND__ ? lazy(() => import("../v2/GamesLayout")) : null;

const RECENT_KEY = "cherri_recent";
const MAX_RECENT = 12;

interface Game {
  id: string;
  name: string;
  img: string;
  launch: string;
  store: string;
  featured?: boolean;
  system?: string;
  author?: string;
}

// A page of arcade results mixes systems, so "All" is the default and the
// console tabs just narrow it.
//
// The tabs are derived from the counts the server sends back rather than being
// hardcoded, so a console shows up exactly when the catalog has games for it —
// adding a source server-side grows this list on its own, and a console whose
// source is down disappears instead of rendering an empty tab. This map only
// supplies the display order and a human label per EmulatorJS core.
const ARCADE_SYSTEM_LABELS: Record<string, string> = {
  nes: "NES",
  snes: "SNES",
  n64: "N64",
  gb: "GB / GBC",
  gba: "GBA",
  segaMD: "Genesis",
  segaMS: "Master System",
  coleco: "ColecoVision",
  atari2600: "Atari 2600",
};
const ARCADE_SYSTEM_ORDER = Object.keys(ARCADE_SYSTEM_LABELS);

// Static catalogs mirrored from the cherrigames repo. The JSON lives in
// public/assets/json/*.json; each entry's `img`/`url` is a repo-root
// path. On the server the cherrigames repo is cloned into
// `public/stores/`, so every path is prefixed with `/stores` at load
// time — that keeps the JSON files identical to the upstream repo.
// Game HTML lives under /stores (cherrigames repo mirrored server-side);
// cover artwork lives under /covers on the same host. The JSON files ship
// upstream-style paths like `/img/<catalog>/foo.png` and `/<catalog>/foo.html`,
// so we rewrite `/img/...` → `/covers/...` and prefix the rest with /stores.
const CHERRIGAMES_HTML_BASE = "/stores";
const CHERRIGAMES_COVER_BASE = "/covers";
const CHERRIGAMES_CATALOGS: { id: string; label: string }[] = [
  { id: "ckv", label: "CKV" },
  { id: "seraph", label: "Seraph" },
  { id: "truffled", label: "Truffled" },
  { id: "ugs", label: "UGS" },
  { id: "gn-math", label: "GN Math" },
];
const CHERRIGAMES_IDS = new Set(CHERRIGAMES_CATALOGS.map((c) => c.id));

type CherrigamesId = (typeof CHERRIGAMES_CATALOGS)[number]["id"];
type SourceId = "fruit" | "gmshelf" | "emulator" | "arcade" | CherrigamesId;

// The games library (x8rr/games). Its list ships with the app
// (scripts/build-fruit.ts); the backend serves the files at /fruit/.
const FRUIT_BASE = "/fruit/";

type FilterId = "all" | "favorites" | "recent";

// Fern's layout: the three filters as its sections, in its order and under its
// names, and the sources of Cherri's dropdown as chips (the catalogs follow).
const VIEWS: [FilterId, string][] = [
  ["all", "Browse"],
  ["recent", "Recents"],
  ["favorites", "Favorites"],
];
const SOURCES: { id: SourceId; label: string }[] = [
  { id: "fruit", label: "Library" },
  { id: "emulator", label: "Emulator" },
  { id: "arcade", label: "Arcade" },
];
// The old catalogs, about 6,000 games between them. Off the page unless
// "Display legacy games" is on in Settings.
const LEGACY_SOURCES: { id: SourceId; label: string }[] = [
  { id: "gmshelf", label: "GMShelf" },
  ...CHERRIGAMES_CATALOGS,
];
const LEGACY_IDS = new Set(LEGACY_SOURCES.map((s) => s.id));

export interface RecentGame {
  launch: string;
  name: string;
  img: string;
  system?: string;
}

// Older clients stored `cherri_recent` as a bare array of launch strings; a
// string entry here is migrated in-place to a card with no artwork.
function getRecent(): RecentGame[] {
  const raw = readJson<unknown>(RECENT_KEY, []);
  if (!Array.isArray(raw)) return [];
  return raw
    .map((entry) =>
      typeof entry === "string"
        ? { launch: entry, name: entry, img: "" }
        : entry,
    )
    .filter((r: RecentGame) => !isRemovedLaunch(r.launch));
}

function saveRecent(game: Game) {
  let recent = getRecent().filter((r) => r.launch !== game.launch);
  recent.unshift({
    launch: game.launch,
    name: game.name,
    img: game.img,
    system: game.system,
  });
  if (recent.length > MAX_RECENT) recent = recent.slice(0, MAX_RECENT);
  writeJson(RECENT_KEY, recent);
}

const FALLBACK_ICONS: LucideIcon[] = [
  Gamepad2,
  Gamepad,
  Joystick,
  Dices,
  Ghost,
  Zap,
  Sword,
  Swords,
  Trophy,
  Target,
  Flag,
  Puzzle,
  Rocket,
  Sparkles,
  Bomb,
  Skull,
  Crown,
  Wand2,
  Bot,
];

function gameHref(game: Game): string {
  if (game.launch.startsWith("idb:")) {
    return `/emu?idb=${encodeURIComponent(game.launch.slice(4))}&system=${encodeURIComponent(game.system ?? "")}&name=${encodeURIComponent(game.name)}`;
  }
  if (game.launch.startsWith("emu:")) {
    return `/emu?id=${encodeURIComponent(game.launch.slice(4))}`;
  }
  if (game.launch.startsWith("arcade:")) {
    const parts = game.launch.split(":");
    const arcadeId = parts[1] ?? "";
    const arcadeSys = parts[2] ?? "nes";
    return `/emu?arcade=1&id=${encodeURIComponent(arcadeId)}&system=${arcadeSys}&name=${encodeURIComponent(game.name)}`;
  }
  return `/l?g=${encodeURIComponent(game.launch)}&name=${encodeURIComponent(game.name)}&img=${encodeURIComponent(game.img)}`;
}

// Fern opens a game in a tab of its own and leaves this page where it was.
// False when there is no shell to ask (the page on its own route); the caller
// then moves this page to the game, as Cherri always does.
function openInTab(href: string): boolean {
  const open = window.__cherriOpenTab ?? window.parent?.__cherriOpenTab;
  const url = addressForRoute(href)?.url;
  if (!open || !url) return false;
  open(url);
  return true;
}

function pickFallback(seed: string) {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) | 0;
  const abs = Math.abs(h);
  const Icon = FALLBACK_ICONS[abs % FALLBACK_ICONS.length];
  const hue = abs % 360;
  return {
    Icon,
    bg: `linear-gradient(135deg, hsl(${hue}, 55%, 22%), hsl(${(hue + 40) % 360}, 60%, 14%))`,
  };
}

function GameCoverFallback({ seed }: { seed: string }) {
  const { Icon, bg } = pickFallback(seed);
  return (
    <div
      className="w-full h-full flex items-center justify-center"
      style={{ background: bg }}
    >
      <Icon size={30} className="text-white/70" strokeWidth={1.8} />
    </div>
  );
}

// The star on Fern's card. Its bounce is a motion node, and a catalog is up to
// 1,500 cards that all render again on each keystroke of the search, so the
// node is mounted only once the pointer or the focus has reached this button.
// That is before a click can land, so Pop is there holding the old `on` and
// sees it change.
function FavButton({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  const [armed, setArmed] = useState(false);
  const label = on ? "Remove from favorites" : "Add to favorites";
  const star = <Star size={16} fill={on ? "currentColor" : "none"} />;
  return (
    <button
      type="button"
      onPointerEnter={() => setArmed(true)}
      onFocus={() => setArmed(true)}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onToggle();
      }}
      aria-label={label}
      title={label}
      className={`absolute right-2 top-2 z-10 flex size-8 items-center justify-center rounded-chip bg-black/55 transition-[opacity,background-color,scale] hover:bg-black/75 active:scale-90 ${
        on
          ? "text-(--accent)"
          : "text-white opacity-0 focus-visible:opacity-100 group-hover:opacity-100 touch:opacity-100"
      }`}
    >
      {armed ? <Pop on={on}>{star}</Pop> : star}
    </button>
  );
}

function GameCard({
  game,
  isFav,
  onFavToggle,
  onPlay,
  onDelete,
}: {
  game: Game;
  isFav: boolean;
  onFavToggle: (launch: string) => void;
  onPlay: (game: Game) => void;
  onDelete?: (launch: string) => void;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const href = gameHref(game);
  // The one piece both brands draw alike, each inside a card of its own shape.
  const cover = game.img && !imgFailed ? (
    <img
      // Recents/favorites sync via cloud save, so an entry saved on the
      // same-origin site can still hold a bare /api or /covers path here.
      src={mediaUrl(game.img)}
      alt={game.name}
      loading="lazy"
      onError={() => setImgFailed(true)}
      className="w-full h-full object-cover"
    />
  ) : (
    <GameCoverFallback seed={game.name || game.launch} />
  );
  if (__FERN_BRAND__)
    return (
      <Link
        to={href}
        onClick={(e) => {
          onPlay(game);
          // A modified click is the browser's own "open this somewhere else",
          // and stays the link's.
          if (!e.metaKey && !e.ctrlKey && !e.shiftKey && openInTab(href)) e.preventDefault();
        }}
        title={game.name}
        // content-visibility: a card off screen is not laid out, painted or
        // layered. The grid holds every game (about 2,400), and with all of
        // them live a frame of the sidebar moving took 36ms here.
        // ponytail: one stand-in height (a card at six columns) for a card
        // not drawn yet, so the scrollbar is approximate at other widths
        // until the rows have been seen. Render the list in slices from a
        // sentinel if mounting 2,400 links ever needs to go too.
        className="group block transition-[scale] [contain-intrinsic-size:auto_200px] [content-visibility:auto] active:scale-[0.97]"
      >
        {/* The spotlight is on the cover, not the link: its wash is clipped to
            this radius and aimed from this corner. */}
        <div className="spot spot-over relative aspect-square overflow-hidden rounded-3xl bg-(--bg-2)">
          {cover}
          <FavButton on={isFav} onToggle={() => onFavToggle(game.launch)} />
          {onDelete && (
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onDelete(game.launch);
              }}
              aria-label="Delete ROM"
              title="Delete ROM"
              className="absolute left-2 top-2 z-10 flex size-8 items-center justify-center rounded-chip bg-black/55 text-white opacity-0 transition-[opacity,background-color,color,scale] hover:bg-black/75 hover:text-rose-400 focus-visible:opacity-100 active:scale-90 group-hover:opacity-100 touch:opacity-100"
            >
              <X size={16} />
            </button>
          )}
        </div>
        <p className="mt-2 truncate px-1 text-[13px] text-(--text) transition-colors group-hover:text-(--bright-text)">
          {game.name}
        </p>
      </Link>
    );
  return (
    // Link, not a bare <a>: inside a Cherri tab the page runs under that tab's
    // MemoryRouter, and a native anchor would navigate the top frame and drop
    // the user out of the shell. Link still renders an <a href>, so
    // middle/ctrl-click to open a real browser tab keeps working.
    <Link
      to={href}
      onClick={() => onPlay(game)}
      className="group relative aspect-square rounded-xl overflow-hidden bg-(--bg-2) border border-(--border-4) hover:border-(--border-2) transition-colors block"
      title={game.name}
    >
      {cover}
      <div className="absolute inset-0 opacity-0 group-hover:opacity-100 touch:opacity-100 bg-gradient-to-t from-black/95 via-black/55 to-transparent transition-opacity duration-150" />
      {/* The look rounds this card to 1.5rem, and a name 8px in from the
          corner sat on the curve. */}
      <div className={`absolute ${__FERN__ ? "inset-x-4 bottom-3" : "inset-x-2 bottom-2"} opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0 touch:opacity-100 touch:translate-y-0 transition-all duration-200`}>
        <p className="text-xs font-semibold text-white truncate drop-shadow-sm">
          {game.name}
        </p>
      </div>
      <button
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onFavToggle(game.launch);
        }}
        aria-label={isFav ? "Remove from favorites" : "Add to favorites"}
        title={isFav ? "Remove from favorites" : "Add to favorites"}
        className={`absolute top-1.5 right-1.5 w-6 h-6 touch:w-8 touch:h-8 rounded-xl flex items-center justify-center transition-all ${
          isFav
            ? "bg-black/65 text-(--accent) opacity-100"
            : "bg-black/55 text-white opacity-0 group-hover:opacity-100 touch:opacity-100 hover:bg-black/75"
        }`}
      >
        <Star
          size={11}
          fill={isFav ? "currentColor" : "none"}
          strokeWidth={2.5}
        />
      </button>
      {onDelete && (
        <button
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onDelete(game.launch);
          }}
          title="Delete ROM"
          className="absolute top-1.5 left-1.5 w-6 h-6 touch:w-8 touch:h-8 rounded-xl flex items-center justify-center bg-black/55 text-white opacity-0 group-hover:opacity-100 touch:opacity-100 hover:bg-black/75 hover:text-rose-400 transition-all"
        >
          <X size={12} />
        </button>
      )}
    </Link>
  );
}

function FilterPill({
  active,
  label,
  count,
  icon,
  onClick,
}: {
  active: boolean;
  label: string;
  count?: number;
  icon?: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`relative h-8 px-3 rounded-xl text-xs font-medium transition-colors flex items-center gap-2 shrink-0 ${
        active
          ? "text-(--bright-text)"
          : "text-(--text) hover:text-(--bright-text)"
      }`}
    >
      {active && (
        <motion.div
          layoutId="games-filter-bg"
          className="absolute inset-0 rounded-xl bg-(--bg-3)"
          transition={{ type: "spring", duration: 0.25, bounce: 0.15 }}
        />
      )}
      <span className="relative flex items-center gap-2">
        {icon && (
          <span
            className={
              active ? "text-(--bright-text)" : "text-(--text-muted)"
            }
          >
            {icon}
          </span>
        )}
        {label}
        {count !== undefined && (
          <span className="text-(--text-muted) text-[10px] font-normal tabular-nums">
            {count}
          </span>
        )}
      </span>
    </button>
  );
}

export default function Games() {
  const [playOpen, setPlayOpen] = useState(false);
  useEffect(() => {
    let live = true;
    void playFetch<PlayMe>("/api/play/me")
      .then((me) => live && setPlayOpen(me.open))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  const navigate = useNavigate();
  const [data, setData] = useState<Game[]>([]);
  const [source, setSource] = useState<SourceId>("fruit");
  const [legacy, setLegacy] = useState(() => readSettings().legacyGames);
  const [noticed, setNoticed] = useState(() => readSettings().legacyGamesNoticed);
  useEffect(
    () =>
      onSettingsChange((s) => {
        setLegacy(s.legacyGames);
        setNoticed(s.legacyGamesNoticed);
      }),
    [],
  );
  // Turned off while one of the old catalogs is open: back to the library.
  if (!legacy && LEGACY_IDS.has(source)) setSource("fruit");
  const sources = legacy ? [...SOURCES, ...LEGACY_SOURCES] : SOURCES;
  const [arcadeSystem, setArcadeSystem] = useState<string>("all");
  const [arcadePage, setArcadePage] = useState(1);
  const [arcadePageTotal, setArcadePageTotal] = useState(1);
  const [arcadeTotal, setArcadeTotal] = useState(0);
  const [arcadeCounts, setArcadeCounts] = useState<Record<string, number>>({});
  const [uploading, setUploading] = useState(false);

  // Only offer a console tab once the catalog reports games for it. Counts are
  // computed over the whole catalog (post-search), not just the current page.
  // The selected console always keeps its tab, even when a search drops it to
  // zero, so the user can see the 0 and click away instead of being stranded
  // on a filter whose tab just vanished.
  const arcadeSystems = useMemo(
    () => [
      { id: "all", label: "All" },
      ...ARCADE_SYSTEM_ORDER.filter(
        (id) => (arcadeCounts[id] ?? 0) > 0 || id === arcadeSystem,
      ).map((id) => ({ id, label: ARCADE_SYSTEM_LABELS[id] })),
    ],
    [arcadeCounts, arcadeSystem],
  );
  const romFileInputRef = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  const [favs, setFavs] = useState<string[]>(getFavs());
  const [recent, setRecent] = useState<RecentGame[]>(getRecent());
  const [filter, setFilter] = useState<FilterId>("all");
  const [loading, setLoading] = useState(true);
  // A source reads as loading from its first render. Left to the effects
  // below, one commit drew the new source over the last one's games, and put
  // their count on its chip, before the skeleton came in.
  const [loadingFor, setLoadingFor] = useState(source);
  if (loadingFor !== source) {
    setLoadingFor(source);
    setLoading(true);
  }
  const [error, setError] = useState<string | null>(null);
  // Counted up by the retry pill of Fern's layout: the two effects that load a
  // source list it, so the one for this source runs again.
  const [attempt, setAttempt] = useState(0);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    function onDoc(e: MouseEvent) {
      if (!dropdownRef.current) return;
      if (!dropdownRef.current.contains(e.target as Node)) setDropdownOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setDropdownOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  useEffect(() => {
    pullCloudSave().then(() => {
      setFavs(getFavs());
      setRecent(getRecent());
    });
  }, []);

  const loadEmulatorRoms = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await listRoms();
      setData(
        list.map((r) => ({
          id: r.id,
          name: r.name,
          img: "",
          launch: `idb:${r.id}`,
          store: "emulator",
          system: r.system,
        })),
      );
    } catch (e) {
      setError("Failed to load your ROM library.");
      console.error(e);
    } finally {
      setLoading(false);
    }
  }, []);

  // The server holds the whole Homebrew Hub index, so search, console filter
  // and pagination all happen there and apply across the entire catalog.
  const loadArcadeGames = useCallback(
    async (q: string, page: number, system: string) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          q,
          page: String(page),
          system,
        });
        const res = await fetch(`/api/emulator/arcade/games?${params}`, {
          headers: authHeaders(),
        });
        if (!res.ok) throw new Error(`arcade games ${res.status}`);
        const body = (await res.json()) as {
          games: Array<{
            id: string; name: string; author: string;
            system: string; platform: string; img: string;
          }>;
          page: number;
          pageTotal: number;
          total: number;
          counts: Record<string, number>;
        };
        setArcadePageTotal(body.pageTotal);
        setArcadeCounts(body.counts);
        setArcadeTotal(body.total);
        setData(
          body.games.map((r) => ({
            id: r.id,
            name: r.name,
            img: r.img,
            launch: `arcade:${r.id}:${r.system}`,
            store: "arcade",
            system: r.system,
            author: r.author,
          })),
        );
      } catch (e) {
        setError("Failed to load arcade games.");
        console.error(e);
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  const loadFruit = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(assetUrl("assets/json/fruit.json"));
      if (!res.ok) throw new Error(`fruit ${res.status}`);
      const list = (await res.json()) as Array<{ id: string; name: string; path: string; img?: string }>;
      setData(
        list.map((g) => ({
          id: `fruit:${g.id}`,
          name: g.name,
          // The covers ship with the app; the games are the backend's, so on a
          // CDN build mediaUrl() points them at the API host.
          img: g.img ? assetUrl(g.img) : "",
          launch: mediaUrl(FRUIT_BASE + g.path.split("/").map(encodeURIComponent).join("/")),
          store: "fruit",
        })),
      );
    } catch (e) {
      setError("Failed to load games.");
      console.error(e);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadCherrigames = useCallback(async (catalog: CherrigamesId) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(assetUrl(`assets/json/${catalog}.json`));
      if (!res.ok) throw new Error(`cherrigames ${catalog} ${res.status}`);
      const list = (await res.json()) as Array<{
        name: string;
        img: string;
        url: string;
      }>;
      setData(
        list.map((g, i) => ({
          id: `${catalog}:${i}`,
          name: g.name,
          // mediaUrl(), because /covers and /stores are served by the backend
          // out of its own filesystem — they are not part of this build, so on
          // a CDN deploy they have to point back at the API host rather than
          // at whatever origin the bundle happens to be sitting on.
          img: mediaUrl(
            g.img.startsWith("/img/")
              ? `${CHERRIGAMES_COVER_BASE}${g.img.slice(4)}`
              : g.img,
          ),
          launch: mediaUrl(
            g.url.startsWith("/") ? `${CHERRIGAMES_HTML_BASE}${g.url}` : g.url,
          ),
          store: catalog,
        })),
      );
    } catch (e) {
      setError("Failed to load games catalog.");
      console.error(e);
    } finally {
      setLoading(false);
    }
  }, []);

  // The backend fetches the catalog and serves every file itself: the bucket's
  // domain is blocked on many school networks, ours is not.
  const loadGmshelf = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/gmshelf/catalog");
      if (!res.ok) throw new Error(`gmshelf ${res.status}`);
      const body = (await res.json()) as {
        games: Array<{ id: string; title: string; cover: string | null; path: string }>;
      };
      // mediaUrl() for the same reason as the cherrigames catalogs below: the
      // files come from the API host, not from whatever origin served the bundle.
      setData(
        body.games.map((g) => ({
          id: `gmshelf:${g.id}`,
          name: g.title,
          img: g.cover ? mediaUrl(`/api/gmshelf/files/${g.cover}`) : "",
          launch: mediaUrl(`/api/gmshelf/files/${g.path}`),
          store: "gmshelf",
        })),
      );
    } catch (e) {
      console.error(e);
      setError("The game library is unavailable right now.");
    } finally {
      setLoading(false);
    }
  }, []);

  const handleUploadRom = useCallback(
    async (file: File) => {
      setUploading(true);
      setError(null);
      try {
        const system = systemFromFilename(file.name);
        if (!system) throw new Error(`Unsupported file type: .${file.name.split(".").pop()}`);
        const data = await file.arrayBuffer();
        const id = crypto.randomUUID();
        const name = file.name.replace(/\.[^.]+$/, "");
        await saveRom({ id, name, system, filename: file.name, sizeBytes: file.size, createdAt: new Date().toISOString(), data });
        await loadEmulatorRoms();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to add ROM");
      } finally {
        setUploading(false);
      }
    },
    [loadEmulatorRoms],
  );

  const handleDeleteRom = useCallback(
    async (launch: string) => {
      const id = launch.startsWith("idb:") ? launch.slice(4)
               : launch.startsWith("emu:") ? launch.slice(4)
               : launch;
      await deleteRom(id).catch(() => {});
      await loadEmulatorRoms();
    },
    [loadEmulatorRoms],
  );

  // A new search or console selection starts over from page 1.
  useEffect(() => {
    if (source !== "arcade") return;
    setArcadePage(1);
  }, [search, arcadeSystem, source]);

  useEffect(() => {
    if (source !== "arcade") return;
    const timer = setTimeout(
      () => loadArcadeGames(search, arcadePage, arcadeSystem),
      search ? 400 : 0,
    );
    return () => clearTimeout(timer);
  }, [source, search, arcadePage, arcadeSystem, loadArcadeGames, attempt]);

  useEffect(() => {
    if (source === "emulator") loadEmulatorRoms();
    else if (source === "fruit") loadFruit();
    else if (source === "gmshelf") loadGmshelf();
    else if (CHERRIGAMES_IDS.has(source)) loadCherrigames(source as CherrigamesId);
  }, [source, loadEmulatorRoms, loadFruit, loadCherrigames, loadGmshelf, attempt]);

  const handleFavToggle = useCallback((launch: string) => {
    setFavs((prev) => {
      const next = prev.includes(launch)
        ? prev.filter((u) => u !== launch)
        : [...prev, launch];
      saveFavs(next);
      pushCloudSave();
      return next;
    });
  }, []);

  const handlePlay = useCallback((game: Game) => {
    saveRecent(game);
    setRecent(getRecent());
    pushCloudSave();
  }, []);

  const byUrl = Object.fromEntries(data.map((g) => [g.launch, g]));
  // `favs` holds launch ids from every source but only the loaded catalog can
  // be drawn, so the pill counts what resolves and the rest is reported
  // separately instead of reading "12" over a list of 3.
  const favGames = favs.map((u) => byUrl[u]).filter(Boolean);
  const favsElsewhere = favs.length - favGames.length;

  // Arcade search, console filter and pagination are all applied server-side
  // against the full catalog, so `data` is already exactly this page.
  let baseList: Game[] = data;
  if (source !== "arcade") {
    if (filter === "favorites") {
      baseList = favGames;
    } else if (filter === "recent") {
      // Recent cards carry their own name/img snapshot, so this works across
      // source tabs instead of only the currently loaded catalog.
      baseList = recent.map((r) => ({
        id: r.launch,
        name: r.name,
        img: r.img,
        launch: r.launch,
        store: "",
        system: r.system,
      }));
    }
  }

  const searchVal = search.trim().toLowerCase();
  const list =
    searchVal && source !== "arcade"
      ? baseList.filter((g) => g.name.toLowerCase().includes(searchVal))
      : baseList;

  // Randomly launches a game from whatever the user is looking at right
  // now — respects the current source, search, filter and (for arcade)
  // the paged catalog. Falls back to `data` if the filtered list is
  // empty so the button never no-ops silently.
  const handleRandom = useCallback(() => {
    const pool = (list.length > 0 ? list : data).filter(
      (g) => g && g.launch,
    );
    if (pool.length === 0) return;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    handlePlay(pick);
    if (__FERN_BRAND__ && openInTab(gameHref(pick))) return;
    navigate(gameHref(pick));
  }, [list, data, handlePlay, navigate]);

  const FILTERS: {
    id: FilterId;
    label: string;
    count: number;
    icon: React.ReactNode;
  }[] = [
    {
      id: "all",
      label: "All",
      count: data.length,
      icon: <Gamepad2 size={12} strokeWidth={2.2} />,
    },
    {
      id: "favorites",
      label: "Favorites",
      count: favGames.length,
      icon: <Star size={12} strokeWidth={2.2} />,
    },
    {
      id: "recent",
      label: "Recent",
      count: recent.length,
      icon: <Clock size={12} strokeWidth={2.2} />,
    },
  ];

  // What the two layouts draw alike is built once out here; each places it.
  const findRoms = () => {
    const url = "https://romsfun.com/";
    navigateShell(url, () => window.open(url, "_blank"));
  };
  const romInput = (
    <input
      ref={romFileInputRef}
      type="file"
      accept=".nes,.fds,.smc,.sfc,.gb,.gbc,.gba,.md,.gen,.smd,.gg,.sms,.n64,.z64,.v64,.nds,.psx,.bin,.cue,.pce,.a26,.a78"
      className="hidden"
      onChange={(e) => {
        const file = e.target.files?.[0];
        if (file) handleUploadRom(file);
        e.target.value = "";
      }}
    />
  );
  const emptyText = searchVal
    ? `No games matching "${searchVal}".`
    : source === "arcade"
      ? "No games on this page for that system."
      : filter === "favorites"
        ? favsElsewhere > 0
          ? "No favorites in this source."
          : "No favorites yet — star a game to save it here."
        : filter === "recent"
          ? "Nothing recent yet."
          : "Nothing here.";
  // Once, until dismissed, for everyone who has not turned the old catalogs
  // back on: they were the page's default, and they are gone from it.
  const notice =
    !legacy && !noticed ? (
      <div className={`${CARD} flex items-start gap-3`}>
        <div className="min-w-0 flex-1">
          <p className={`${__FERN__ ? "text-[13px]" : "text-sm"} font-semibold text-(--bright-text)`}>
            The 6,000 legacy games have been removed
          </p>
          <p className="mt-0.5 text-xs text-(--text-muted)">
            Games now has a smaller library that we look after ourselves, plus the emulator and the arcade. To see the old games again, turn on Display legacy games in{" "}
            <button
              type="button"
              onClick={() => navigateShell(`${SCHEME}settings?s=proxy`, () => {})}
              className="font-medium text-(--accent) hover:underline"
            >
              Settings → Proxy
            </button>
            .
          </p>
        </div>
        <button
          type="button"
          onClick={() => patchSettings({ legacyGamesNoticed: true })}
          aria-label="Dismiss"
          title="Dismiss"
          className={BTN_ICON}
        >
          <X size={16} />
        </button>
      </div>
    ) : null;

  // A function, so the cards are built only where a grid is being drawn.
  const cards = () =>
    list.map((g) => (
      <GameCard
        key={g.launch}
        game={g}
        isFav={favs.includes(g.launch)}
        onFavToggle={handleFavToggle}
        onPlay={handlePlay}
        onDelete={source === "emulator" ? handleDeleteRom : undefined}
      />
    ));

  // A bare `if ... return`, no block and nothing declared for it out here:
  // that is the shape a bundler reads as the end of the function, so Fern's
  // build drops everything below it and Cherri's keeps nothing of this.
  if (__FERN_BRAND__)
    return (
      // Its own boundary: without one the page would suspend as a whole and
      // only start loading the catalog once the layout's chunk was in.
      <Suspense fallback={null}>
        {GamesLayout && (
          <GamesLayout
            playOpen={playOpen}
            search={search}
            onSearch={setSearch}
            onRandom={list.length > 0 ? handleRandom : null}
            notice={notice}
            // Cherri swaps its All / Favorites / Recent row for the consoles
            // under Arcade and ignores the filter there. This row stays where
            // it is, so there it reads Browse and the other two are off.
            views={VIEWS.map(([id, label]) => ({
              id,
              label,
              // Browse's count is on its source's chip. No figure for an
              // empty section: a pill reading "Recents 0" says less than one
              // reading "Recents".
              count:
                (id === "recent"
                  ? recent.length
                  : id === "favorites"
                    ? favGames.length
                    : 0) || undefined,
              on: source === "arcade" ? id === "all" : filter === id,
              off: source === "arcade" && id !== "all",
              pick: () => setFilter(id),
            }))}
            // Only the loaded source knows how many games it has.
            sources={sources.map((s) => ({
              ...s,
              count:
                source !== s.id || loading || error
                  ? undefined
                  : source === "arcade"
                    ? arcadeTotal
                    : data.length,
              on: source === s.id,
              pick: () => setSource(s.id),
            }))}
            systems={
              source === "arcade"
                ? arcadeSystems.map((s) => ({
                    ...s,
                    count: arcadeCounts[s.id] ?? 0,
                    on: arcadeSystem === s.id,
                    pick: () => setArcadeSystem(s.id),
                  }))
                : null
            }
            rom={
              source === "emulator"
                ? {
                    input: romInput,
                    busy: uploading,
                    pick: () => romFileInputRef.current?.click(),
                    find: findRoms,
                  }
                : null
            }
            note={
              source !== "arcade" &&
              filter === "favorites" &&
              !loading &&
              favsElsewhere > 0
                ? `${favsElsewhere} more in other sources`
                : null
            }
            loading={loading}
            error={error}
            onRetry={() => setAttempt((n) => n + 1)}
            cards={!loading && !error && list.length > 0 ? cards() : null}
            empty={emptyText}
            paging={
              source === "arcade" && !error && arcadePageTotal > 1
                ? {
                    page: arcadePage,
                    total: arcadePageTotal,
                    busy: loading,
                    go: setArcadePage,
                  }
                : null
            }
          />
        )}
      </Suspense>
    );

  return (
    <div className="min-h-full bg-(--bg) text-(--bright-text)">
      <div className="max-w-7xl mx-auto px-5 sm:px-6 pt-6 pb-16">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 mb-5">
          <div className="flex items-center gap-1 shrink-0">
            <h1 className="text-base font-semibold tracking-tight shrink-0">
              Games
            </h1>
            {playOpen && (
              <Link to="/p" aria-label="Playables" title="Playables" className={BTN_ICON}>
                <Dices size={16} />
              </Link>
            )}
            <Link to="/leaderboard" aria-label="Leaderboards" title="Leaderboards" className={BTN_ICON}>
              <Trophy size={16} />
            </Link>
          </div>
          <div className="flex-1 min-w-0 flex items-center max-sm:flex-wrap max-sm:gap-2">
            <div
              className="flex-1 min-w-0 flex items-center gap-2 h-9 px-3 rounded-xl bg-(--bg-1) border border-(--border-4) focus-within:border-(--border-2) transition-colors"
              style={{ maxWidth: "calc(100% - 90px)" }}
            >
            <Search size={13} className="text-(--text-muted) shrink-0" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search games"
              className="flex-1 min-w-0 bg-transparent outline-none text-sm text-(--bright-text) placeholder:text-(--text-muted)"
            />
            {search && (
              <button
                onClick={() => setSearch("")}
                className="text-(--text-muted) hover:text-(--bright-text) shrink-0"
              >
                <X size={13} />
              </button>
            )}
          </div>
          <div ref={dropdownRef} className="ml-2 max-sm:ml-0 flex-shrink-0 relative">
            <button
              onClick={() => setDropdownOpen((s) => !s)}
              className="h-9 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-sm text-(--bright-text) flex items-center gap-2 shadow-sm"
            >
              <span className="text-xs">
                {sources.find((s) => s.id === source)?.label ?? source}
              </span>
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" className="text-(--text-muted)">
                <path d="M6 9l6 6 6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            <AnimatePresence>
              {dropdownOpen && (
                <motion.div
                  initial={{ opacity: 0, y: -6, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -6, scale: 0.98 }}
                  transition={{ duration: 0.14 }}
                  className="absolute right-0 mt-2 w-36 rounded-xl bg-(--bg-1) border border-(--border-4) shadow-lg overflow-hidden z-30"
                >
                  {sources.map((c) => (
                    <button
                      key={c.id}
                      onClick={() => {
                        setSource(c.id);
                        setDropdownOpen(false);
                      }}
                      className={`w-full text-left px-3 py-2 text-sm ${source === c.id ? "text-(--bright-text) bg-(--bg-3)" : "text-(--text) hover:bg-(--bg-2)"}`}
                    >
                      {c.label}
                    </button>
                  ))}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
          <button
            onClick={handleRandom}
            disabled={list.length === 0}
            title="Play a random game from the current view"
            className="ml-2 max-sm:ml-0 flex-shrink-0 h-9 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-sm text-(--text) hover:text-(--bright-text) flex items-center gap-1.5 shadow-sm disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            <Dices size={13} />
            <span className="text-xs">Random</span>
          </button>
          {source === "emulator" && (
            <div className="ml-2 max-sm:ml-0 flex-shrink-0 flex items-center gap-2">
              <button
                onClick={findRoms}
                className="h-9 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-sm text-(--text) hover:text-(--bright-text) flex items-center gap-1.5 shadow-sm"
              >
                Looking for ROMs?
                <ExternalLink size={13} />
              </button>
              {romInput}
              <button
                onClick={() => romFileInputRef.current?.click()}
                disabled={uploading}
                className="h-9 px-3 rounded-xl bg-(--accent) text-black text-sm font-medium shadow-sm disabled:opacity-60"
              >
                {uploading ? "Uploading…" : "Upload ROM"}
              </button>
            </div>
          )}
          </div>
          {!loading && (
            <span className="text-xs text-(--text-muted) shrink-0 tabular-nums">
              {source === "arcade"
                ? `${list.length} of ${arcadeTotal}`
                : `${list.length} of ${data.length}`}
            </span>
          )}
        </div>

        {notice && <div className="mb-5">{notice}</div>}

        {source === "arcade" ? (
          <div className="flex items-center gap-0.5 mb-6 overflow-x-auto scrollbar-none -mx-1 px-1 pb-1">
            {arcadeSystems.map((sys) => (
              <FilterPill
                key={sys.id}
                active={arcadeSystem === sys.id}
                label={sys.label}
                count={arcadeCounts[sys.id] ?? 0}
                onClick={() => setArcadeSystem(sys.id)}
              />
            ))}
          </div>
        ) : (
          <div className="flex items-center gap-0.5 mb-6 overflow-x-auto scrollbar-none -mx-1 px-1 pb-1">
            {FILTERS.map((f) => (
              <FilterPill
                key={f.id}
                active={filter === f.id}
                label={f.label}
                count={f.count}
                icon={f.icon}
                onClick={() => setFilter(f.id)}
              />
            ))}
          </div>
        )}

        {source !== "arcade" &&
          filter === "favorites" &&
          !loading &&
          favsElsewhere > 0 && (
            <p className="mb-4 text-[11px] text-(--text-muted)">
              {favsElsewhere} more in other sources
            </p>
          )}

        {loading && (
          <div className="grid grid-cols-3 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-7 xl:grid-cols-8 gap-3">
            {Array.from({ length: 32 }).map((_, i) => (
              <div
                key={i}
                className="aspect-square rounded-xl bg-(--bg-1) border border-(--border-4) animate-pulse"
              />
            ))}
          </div>
        )}

        {error && (
          <p className="text-rose-400 text-center py-12 text-sm">{error}</p>
        )}

        {!loading && !error && list.length === 0 && (
          <div className="text-center py-20 text-(--text-muted) text-sm">
            {emptyText}
          </div>
        )}

        {!loading && !error && list.length > 0 && (
          <div className="grid grid-cols-3 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-7 xl:grid-cols-8 gap-3">
            {cards()}
          </div>
        )}

        {source === "arcade" && !error && arcadePageTotal > 1 && (
          <div className="flex items-center justify-center gap-2 mt-8">
            <button
              onClick={() => setArcadePage((p) => Math.max(1, p - 1))}
              disabled={arcadePage <= 1 || loading}
              className="h-8 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-xs text-(--text) hover:text-(--bright-text) disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              Previous
            </button>
            <span className="text-xs text-(--text-muted) tabular-nums px-2">
              Page {arcadePage} of {arcadePageTotal}
            </span>
            <button
              onClick={() =>
                setArcadePage((p) => Math.min(arcadePageTotal, p + 1))
              }
              disabled={arcadePage >= arcadePageTotal || loading}
              className="h-8 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-xs text-(--text) hover:text-(--bright-text) disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              Next
            </button>
          </div>
        )}
      </div>
      </div>
  );
}
