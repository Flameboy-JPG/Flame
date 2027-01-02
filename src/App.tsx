import {
  useEffect,
  useRef,
  useState,
  useCallback,
  useMemo,
  lazy,
  Suspense,
  useSyncExternalStore,
  type ComponentProps,
  type ComponentType,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { motion, AnimatePresence } from "motion/react";
import {
  ArrowLeft,
  ArrowRight,
  RotateCw,
  ExternalLink,
  Maximize2,
  Search,
  Plus,
  X,
  Lock,
  Star,
  Music,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Columns2,
  Puzzle,
} from "lucide-react";
import {
  useSearchParams,
  MemoryRouter,
  Routes,
  Route,
  useLocation,
  useNavigationType,
  useNavigate as useTabNavigate,
  type NavigateFunction,
} from "react-router-dom";
import "./App.css";
import Suggest from "./components/Suggestions";
import EmailNag from "./components/EmailNag";
import ExtensionToolbar from "./components/ExtensionToolbar";
import SpectrumBars from "./components/SpectrumBars";
import ErrorBoundary from "./components/ErrorBoundary";
import WallpaperLayer, { WallpaperProvider } from "./components/WallpaperLayer";
import SnowLayer from "./components/SnowLayer";
import { recordBrowsingVisit } from "./lib/browsingHistory";
import { shouldSuppressExtensionTabs } from "./lib/extensionInstall";
import { AdminOverlays } from "./components/AdminOverlays";
import { getAdminMe } from "./lib/admin";
import { AchievementPopup } from "./components/Achievements";
import { initAchievements, recordSong, recordWebsite, recordSection } from "./lib/achievements";

// Lazy-loaded so each internal tab only pulls its own code (and heavy deps
// like livekit it drags in) into the bundle when that tab
// is actually opened, instead of all tabs shipping in the initial chunk.
// Except Home: it is the default tab, so lazy only put its fetch behind the
// shell's first render, one more round trip before anything paints.
import HomePage from "./pages/Home";
const GamesPage = lazy(() => import("./pages/Games"));
const MusicPage = lazy(() => import("./pages/Music"));
const MoviesPage = lazy(() => import("./pages/Movies"));
const MangaPage = lazy(() => import("./pages/Manga"));
const BooksPage = lazy(() => import("./pages/Books"));
const ChatPage = lazy(() => import("./pages/ChatRouter"));
const AssistantPage = lazy(() => import("./pages/Assistant"));
const ProfilePage = lazy(() => import("./pages/Profile"));
const MembersPage = lazy(() => import("./pages/Members"));
const ChangelogPage = lazy(() => import("./pages/Changelog"));
const EmbedPage = lazy(() => ensureProxyScripts().then(() => import("./pages/Embed")));
const LauncherPage = lazy(() => import("./pages/Launcher"));
const LoginPage = lazy(() => import("./pages/Login"));
const ResetPage = lazy(() => import("./pages/Reset"));
const VerifyEmailPage = lazy(() => import("./pages/VerifyEmail"));
const LegalPage = lazy(() => import("./pages/LegalPage"));
const CompatPage = lazy(() => ensureProxyScripts().then(() => import("./pages/Compat")));
const EmulatorPage = lazy(() => import("./pages/Emulator"));
const ExtensionsPage = lazy(() => import("./pages/Extensions"));
const ToolsPage = lazy(() => import("./pages/Tools"));
const ViewProfilePage = lazy(() => import("./pages/ViewProfile"));
const ShopPage = lazy(() => import("./pages/Shop"));
const AchievementsPage = lazy(() => import("./pages/Achievements"));
const LeaderboardPage = lazy(() => import("./pages/Leaderboard"));
const PlayPage = lazy(() => import("./pages/Play"));
const ModPage = lazy(() => import("./pages/Mod"));
const ActivityPage = lazy(() => import("./pages/Activity"));
const HistoryPage = lazy(() => import("./pages/History"));
const AdminPanelPage = lazy(() => import("./pages/AdminPanel"));
// Opened from a button, so it stays out of the entry chunk until first use.
// The only error boundary is around the whole shell, so a chunk that fails to
// load (offline, or a tab left open across a deploy) must not throw here.
type SettingsModalProps = ComponentProps<typeof import("./components/Settings").default>;
const SettingsModal = lazy<ComponentType<SettingsModalProps>>(() =>
  ensureProxyScripts()
    .then(() => import("./components/Settings"))
    .catch(() => ({ default: () => null })),
);
// Fern's chrome. Tested on the global here, not on brand.ts, so Flame's
// bundle drops the import. It has no Suspense of its own: App suspends to the
// route boundary in main.tsx until the chunk is in, so the tab containers
// mount in App's first commit as they do in Flame. Behind a boundary here App
// would open its first tab before they existed, and nothing re-runs the effect
// that mounts the page into them.
// Flame's own chrome wearing Fern's look: the frame's colour with no rules
// between the bars, rounder corners than the 10px there were, and the accent
// on what is selected. Build-time, like the flags it is made of. Not pills:
// Flame wears the look squarer (--radius-pill in main.tsx is the same 12px).
const LOOKED = __FERN__ && !__FERN_SHELL__;
const CHROME_RADIUS = LOOKED ? "12px" : "10px";
// The player widget's three buttons sit inside that, so they take the
// smaller corner (--radius-chip).
const WIDGET_BUTTON_RADIUS = LOOKED ? "8px" : "4px";
const FernShell = __FERN_SHELL__ ? lazy(() => import("./v2/Shell")) : null;
const CommandPalette = lazy(() => import("./components/CommandPalette"));
// Type only: the module extends scramjet-controller's ManagedPlugin at load,
// which needs the proxy globals, so it is imported on demand (ensureSapphire).
import type { Sapphire } from "@x8r/sapphire/src/sapphire";
import {
  type MusicDjState,
  type MusicHostState,
  type MusicProgressMessage,
  type MusicStateMessage,
  type MusicTrack,
  type MusicCommand,
  type PartyCommand,
  type PartyRoster,
  type PartySyncEvent,
  SYNCED_PARTY_COMMANDS,
  FlameHostContext,
  type ProgressStore,
  initialMusicState,
  createProgressStore,
  MUSIC_VOLUME_KEY,
  MUSIC_SIGN_IN_MESSAGE,
  playUrlFor,
  artworkUrl,
  queueKey,
  shuffleAfter,
  unshuffleAfter,
} from "./lib/music";
import { openLiveSocket } from "./lib/ws";
import { setPositionState, useMediaSession } from "./lib/mediaSession";
import { useEqualizer } from "./hooks/useEqualizer";
import type { Controller, Frame } from "@mercuryworkshop/scramjet-controller";
import { popupEvents } from "./lib/popupEvents";
import { confirmDialog } from "./lib/dialog";
import { searchUrl } from "./lib/searchEngines";
import { CLOUD_SAVE_RESTORED, pullCloudSave, pushCloudSave } from "./lib/cloudSave";
import { hasInstalledExtensions } from "./lib/installedExtensions";
import { type Activity, reportActivity } from "./lib/activity";
import {
  QUEUE_HISTORY_KEEP,
  apiRadioFetchers,
  fetchRadio,
  nextRadioBatch,
  radioSeeds,
  tasteFilters,
} from "./lib/radio";
import {
  artistKey,
  artistKeys,
  flushListens,
  getTaste,
  importTasteOnce,
  listenOf,
  recordListen,
  sendFeedback,
  trackKey,
  wasSkipped,
} from "./lib/taste";
import { newDjRun, nextDjSet, type DjRun } from "./lib/dj";
import { onSettingsChange, readSettings } from "./lib/settings";
import { mountEmbedFrame, normalizeEmbedUrl, routeThroughGateway, unwrapGatewayUrl } from "./lib/embedFrame";
import { appRoot, deepActiveElement } from "./lib/app-root";
import { appUrl, clearLaunch, launchQuery, mediaUrl, readLaunch } from "./lib/assetUrl";
import { ensureProxyScripts } from "./lib/proxy/scripts";
import { ME_REFRESHED, getMe, getModAccess, refreshMe } from "./lib/me";
import { getSessionToken } from "./lib/session";
import { showRewardedAgain } from "./lib/shellNavigate";
import { syncDevice } from "./lib/deviceSync";
import { syncCheck } from "./lib/check";
import { readJson, writeJson } from "./lib/storage";
import {
  ROUTED_PAGES,
  SCHEME,
  addressForRoute,
  internalPage,
  internalRest,
  isInternalUrl,
  routeForAddress,
  sidebarGroups,
  type InternalPage,
  type RoutedPageId,
} from "./lib/internalPages";
import { canGo, followEntry, type EntryTrail } from "./lib/tabHistory";
import { FERN, NAME } from "./lib/brand";
import { BTN_PRIMARY, BTN_SECONDARY, FIELD_LABEL, INPUT, MODAL_BACKDROP, MODAL_PANEL } from "./lib/ui";
import type { Shell } from "./v2/Shell";

declare global {
  interface Window {
    __flameNavigate?: (url: string) => void;
    // Opens a new shell tab, for pages that link somewhere without leaving
    // themselves (a profile opening flame://activity).
    __flameOpenTab?: (url: string) => void;
    // Opens a target in the Browser tab (creating it when none is open),
    // for Home's tiles, which must not navigate the Home tab away.
    __flameOpenInBrowser?: (url: string) => void;
    __flameHost?: boolean;
    // The live Sapphire instance. Internal pages (flame://extensions) render
    // in a detached React root and can't receive it as a prop, so App parks it
    // here for them — same pattern as __flameNavigate.
    __flameSapphire?: Sapphire | null;
    // Loads Sapphire if it hasn't been yet, for the same detached pages.
    __flameLoadSapphire?: () => void;
    __flameRefreshExtensionScripts?: () => void;
  }
}

export interface Tab {
  id: number;
  title: string;
  favicon: string;
  url: string;
  isInternal: boolean;
  internalPath?: string;
  // Reported by an internal tab's own router: whether its history has
  // anywhere to go.
  canBack?: boolean;
  canForward?: boolean;

  extNewTab?: { extId: string; page: string };
}

export interface BookmarkEntry {
  url: string;
  name: string;
}

interface ContextMenu {
  x: number;
  y: number;
  tabId: number;
}

const BOOKMARKS_KEY = "flame_bookmarks";
let tabIdCounter = 1;
// Fern only: the tab whose own redirect to the login route opened the sign-in
// dialog, and the page it was on. A sign-in goes back to it; closing the
// dialog any other way forgets it. A module variable like the counter, not a
// ref: the closure that sets it is made in a useState initializer, and the
// compiler's lint takes a ref captured there and written anywhere else for a
// change to state.
let signInReturn: { tabId: number; url: string } | null = null;
// Fern only: what the shell does when a tab's own router lands on the login
// route. Out here for the same reason: the report that calls it is that
// closure, made before closeTab and the rest of what it needs exist.
let onLoginRoute:
  | ((tabId: number, url: string, canBack: boolean) => void)
  | null = null;

const PARTY_POSITION_INTERVAL_MS = 4000;
const POSITION_DRIFT_TOLERANCE_S = 1.5;
// A cold song is downloaded on the server before its stream answers, which
// takes seconds; past this it is not coming, and is loaded once more.
const STREAM_START_TIMEOUT_MS = 25_000;
// Waiting for data in the middle of a song for this long: reloaded where it was.
const STREAM_STALL_TIMEOUT_MS = 20_000;
// How long a song that could not be played shows its error before the next.
const STREAM_ERROR_SHOWN_MS = 3000;
// After this many failed songs in a row the player stops moving on by itself:
// the server is down, and skipping through the whole queue says nothing more.
const STREAM_MAX_FAILED_SONGS = 3;

function PageFallback() {
  return (
    <div className="flex h-full w-full items-center justify-center">
      <div className="h-6 w-6 animate-spin rounded-full border-2 border-(--border-2) border-t-(--accent)" />
    </div>
  );
}

// One component per routed page in the registry (src/lib/internalPages.ts).
// The Record type makes a page added there without one a compile error.
const PAGE_COMPONENTS: Record<RoutedPageId, ComponentType> = {
  // Fern's new-tab page goes with Fern's shell. Flame keeps its own under
  // the look: its wordmark in the app's face, and the shortcuts.
  home: __FERN_SHELL__ ? lazy(() => import("./v2/NewTab")) : () => <HomePage showBar />,
  // Browser is the homepage with the address/search bar on top; Home is the
  // same page without it.
  browser: () => <HomePage showBar />,
  g: GamesPage,
  music: MusicPage,
  movies: MoviesPage,
  manga: MangaPage,
  books: BooksPage,
  chat: ChatPage,
  assistant: AssistantPage,
  shop: ShopPage,
  // Routed on Fern only. Flame's Settings is the modal, so nothing there ever
  // renders this slot: Home fills it because the id is in the type both sites
  // share, and it is the page an address with no route gets anyway.
  settings: __FERN__
    ? lazy(() =>
        ensureProxyScripts()
          .then(() => import("./components/Settings"))
          .then((m) => ({ default: m.SettingsPage })),
      )
    : HomePage,
  members: MembersPage,
  profile: ProfilePage,
  changelog: ChangelogPage,
  mod: ModPage,
  activity: ActivityPage,
  history: HistoryPage,
  adminpanel: AdminPanelPage,
  extensions: ExtensionsPage,
  tools: ToolsPage,
  login: LoginPage,
  embed: EmbedPage,
  launcher: LauncherPage,
  compat: CompatPage,
  achievements: AchievementsPage,
  leaderboard: LeaderboardPage,
  play: PlayPage,
  reset: ResetPage,
  "verify-email": VerifyEmailPage,
  legal: LegalPage,
  emu: EmulatorPage,
  "profile/view": ViewProfilePage,
};

// Exported for main.tsx, which serves every page at the same path outside the
// shell too: that is what a split pane and a popped-out window load.
export function PageView({ id }: { id: RoutedPageId }) {
  const Page = PAGE_COMPONENTS[id];
  return <Page />;
}

function InternalRoutes() {
  return (
    <Suspense fallback={<PageFallback />}>
      <Routes>
        {ROUTED_PAGES.map((page) => (
          <Route
            key={page.id}
            path={page.path}
            // Fern never shows the login page in a tab (see the route report
            // in App). The route still matches, so the redirect is reported,
            // but it draws nothing for the moment before the tab moves on.
            element={__FERN_SHELL__ && page.id === "login" ? null : <PageView id={page.id} />}
          />
        ))}
      </Routes>
    </Suspense>
  );
}

// How an internal tab, a React root of its own, reaches back to the shell.
type ShellLink = {
  report: (
    tabId: number,
    at: { route: string; canBack: boolean; canForward: boolean },
  ) => void;
  /** null when the tab's router unmounts. */
  navigator: (tabId: number, navigate: NavigateFunction | null) => void;
};

type InternalTabProps = {
  tabId: number;
  target: string;
  /** Bumped by the shell for each navigation it asks for. */
  nav: number;
  shell: ShellLink;
};

function InternalTabSync({ tabId, target, nav, shell }: InternalTabProps) {
  const navigate = useTabNavigate();
  const location = useLocation();
  const navigationType = useNavigationType();
  const route = location.pathname + location.search;

  // Shell to tab. Keyed on nav and not on target: once the page has moved
  // itself (Members to a profile), the shell asking for the same address as
  // last time is still a navigation. Nothing here reacts to the route this tab
  // reports below, which is what keeps the two directions from looping.
  const seenNav = useRef(nav);
  useEffect(() => {
    if (nav === seenNav.current) return;
    seenNav.current = nav;
    if (target !== route) navigate(target);
  }, [nav, target, route, navigate]);

  // Tab to shell: where this tab is now, and whether its own history has
  // anywhere to go.
  const trail = useRef<EntryTrail>({ keys: [location.key], at: 0 });
  useEffect(() => {
    trail.current = followEntry(trail.current, location.key, navigationType);
    shell.report(tabId, { route, ...canGo(trail.current) });
  }, [location.key, navigationType, route, tabId, shell]);

  useEffect(() => {
    shell.navigator(tabId, navigate);
    return () => shell.navigator(tabId, null);
  }, [tabId, navigate, shell]);

  return null;
}

function InternalTabApp(props: InternalTabProps) {
  // Each internal tab is its own React root, so main.tsx's boundary never sees its errors.
  return (
    <ErrorBoundary>
      <FlameHostContext.Provider value={true}>
        <MemoryRouter initialEntries={[props.target]}>
          <InternalTabSync {...props} />
          <InternalRoutes />
        </MemoryRouter>
      </FlameHostContext.Provider>
    </ErrorBoundary>
  );
}

const navItems = (pages: InternalPage[]) =>
  pages.map((page) => {
    const Icon = page.navIcon ?? page.icon;
    return {
      path: page.id,
      icon: Icon && <Icon size={16} strokeWidth={2} />,
      label: page.navLabel ?? page.label,
      gate: page.gate,
    };
  });

// The signed-in user's picture on the sidebar's Profile button. A picture that
// will not load gives the button its icon back.
function SidebarAvatar({ src, fallback }: { src: string; fallback: React.ReactNode }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (failed === src) return <>{fallback}</>;
  return (
    <img
      src={mediaUrl(src)}
      alt=""
      onError={() => setFailed(src)}
      className="h-5 w-5 rounded-full object-cover"
    />
  );
}

function SidebarNavButton({
  label,
  active,
  onClick,
  children,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="group relative w-full flex justify-center max-sm:w-auto max-sm:shrink-0">
      {active && !LOOKED && (
        <div className="absolute left-0 top-1/2 -translate-y-1/2 w-0.5 h-5 bg-(--accent) max-sm:left-1/2 max-sm:top-0 max-sm:-translate-x-1/2 max-sm:translate-y-0 max-sm:h-0.5 max-sm:w-5" />
      )}
      <button
        aria-label={label}
        onClick={onClick}
        className={`w-8 h-8 flex items-center justify-center transition-colors max-sm:w-10 max-sm:h-10 ${
          active
            ? LOOKED ? "bg-(--accent)/15 text-(--accent)" : "text-(--bright-text)"
            : "text-(--text-muted) hover:text-(--text)"
        }`}
        style={{ borderRadius: CHROME_RADIUS }}
      >
        {children}
      </button>
      {/* Hidden wherever the bar scrolls: a scroll container clips it anyway,
          and an invisible box past the edge would let the bar pan sideways. */}
      <span className="pointer-events-none absolute left-full top-1/2 z-50 ml-2 -translate-y-1/2 whitespace-nowrap rounded-lg border border-(--border-4) bg-(--bg-2) px-2 py-1 text-xs font-medium text-(--bright-text) opacity-0 shadow-lg transition-opacity duration-150 group-hover:opacity-100 max-sm:hidden [@media(max-height:500px)]:hidden">
        {label}
      </span>
    </div>
  );
}

function resolveUrl(input: string): string {
  // Old bookmarks can contain a gateway address rather than the destination.
  const trimmed = unwrapGatewayUrl(input).trim();
  if (!trimmed) return "";
  // Either site's scheme is accepted and comes out as this site's, which is
  // why the flame:// addresses the app itself passes around need no edit.
  const rest = internalRest(trimmed);
  if (rest !== null) return SCHEME + rest;
  const page = internalPage(trimmed);
  if (page?.path && !page.hidden) return `${SCHEME}${trimmed}`;
  if (!trimmed.includes(".")) return searchUrl(trimmed);
  if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://"))
    return `https://${trimmed}`;
  return trimmed;
}

function isInternal(url: string) {
  return isInternalUrl(url);
}

function getInternalPath(url: string) {
  const rest = internalRest(url) ?? "";
  const q = rest.indexOf("?");
  return q >= 0 ? rest.slice(0, q) : rest;
}

// Query string preserved separately so we can hand it to the memory router
// for internal tabs (e.g. flame://music?playlist=<id>). Bare flame://foo
// URLs return "".
function getInternalQuery(url: string) {
  const rest = internalRest(url) ?? "";
  const q = rest.indexOf("?");
  return q >= 0 ? rest.slice(q) : "";
}

// Fern signs in with a dialog its shell draws, so there the login address is
// not a page. ?register=1 is how Onboarding asks for the signup form.
function signInMode(url: string): "login" | "register" {
  return new URLSearchParams(getInternalQuery(url)).get("register") === "1"
    ? "register"
    : "login";
}

function safeHostname(url: string): string {
  try {
    return new URL(url).hostname || url;
  } catch {
    return url || "New Tab";
  }
}

function getFavicon(url: string): string {
  try {
    const { hostname } = new URL(
      url.startsWith("http") ? url : `https://${url}`,
    );
    const faviconUrl = `https://www.google.com/s2/favicons?domain=${hostname}&sz=128`;
    return routeThroughGateway(faviconUrl);
  } catch {
    return "";
  }
}

function getBookmarkLabel(bm: BookmarkEntry): string {
  if (bm.name) return bm.name;
  try {
    return new URL(
      bm.url.startsWith("http") ? bm.url : `https://${bm.url}`,
    ).hostname.replace(/^www\./, "");
  } catch {
    return bm.url;
  }
}

function loadBookmarks(): BookmarkEntry[] {
  return readJson<BookmarkEntry[]>(BOOKMARKS_KEY, []);
}

function saveBookmarks(bms: BookmarkEntry[]) {
  writeJson(BOOKMARKS_KEY, bms);
}

function TabContextMenu({
  menu,
  tabs,
  splits,
  onClose,
  onCloseTab,
  onDuplicateTab,
  onSplitTab,
  onNewTab,
  onCloseOthers,
}: {
  menu: ContextMenu;
  tabs: Tab[];
  splits: Record<number, number>;
  onClose: () => void;
  onCloseTab: (id: number) => void;
  onDuplicateTab: (id: number) => void;
  onSplitTab: (id: number) => void;
  onNewTab: () => void;
  onCloseOthers: (id: number) => void;
}) {
  const tab = tabs.find((t) => t.id === menu.tabId);
  const hasSplit = splits[menu.tabId] !== undefined;

  useEffect(() => {
    // On the app root, not window: the closed shadow root retargets e.target
    // to the host for outside listeners, so the test below never matched and
    // the menu closed on the press, before a slow click reached its item.
    const root = appRoot();
    const handler = (e: Event) => {
      const target = e.target as HTMLElement;
      if (!target.closest("[data-context-menu]")) onClose();
    };
    const keyHandler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    // Cleared below: onClose is new on every App render, and a timer that
    // outlived its effect added listeners nothing ever removed.
    const timer = setTimeout(() => {
      root.addEventListener("pointerdown", handler);
      root.addEventListener("wheel", handler, { passive: true });
      window.addEventListener("keydown", keyHandler);
      window.addEventListener("blur", onClose);
    }, 0);
    return () => {
      clearTimeout(timer);
      root.removeEventListener("pointerdown", handler);
      root.removeEventListener("wheel", handler);
      window.removeEventListener("keydown", keyHandler);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  type MenuItem =
    | { label: string; shortcut?: string; action: () => void; danger?: boolean }
    | "divider";

  const items: MenuItem[] = [
    {
      label: "New tab",
      shortcut: "Ctrl T",
      action: () => {
        onNewTab();
        onClose();
      },
    },
    {
      label: "Duplicate tab",
      action: () => {
        onDuplicateTab(menu.tabId);
        onClose();
      },
    },
    {
      label: hasSplit ? "Remove split" : "Split tab",
      action: () => {
        onSplitTab(menu.tabId);
        onClose();
      },
    },
    "divider",
    {
      label: "Close tab",
      shortcut: "Ctrl W",
      action: () => {
        onCloseTab(menu.tabId);
        onClose();
      },
      danger: true,
    },
    {
      label: "Close other tabs",
      action: () => {
        onCloseOthers(menu.tabId);
        onClose();
      },
      danger: true,
    },
  ];

  return (
    <motion.div
      data-context-menu
      initial={{ opacity: 0, scale: 0.96, y: -4 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.96, y: -4 }}
      transition={{ duration: 0.1 }}
      // Fern's side of each pair below is the skin of its context menu
      // (src/components/ContextMenu.tsx), string for string.
      className={
        FERN
          ? "fixed z-200 w-52 origin-top-left overflow-y-auto rounded-3xl border border-(--border-4) bg-(--bg-base)/80 p-1.5 shadow-[0_14px_32px_rgb(0_0_0/0.4)] backdrop-blur-xl outline-none"
          : "fixed z-200 w-52 bg-(--bg-1) border border-(--border) shadow-xl overflow-hidden"
      }
      style={{
        left: Math.min(menu.x, window.innerWidth - 210),
        top: menu.y,
        borderRadius: FERN ? undefined : "7px",
      }}
    >
      {tab && (
        <div className={FERN ? "px-2.5 py-1.5 text-[13px]" : "px-3 py-2 border-b border-(--border-4)"}>
          <p className="text-[11px] text-(--text-muted) truncate">
            {tab.url}
          </p>
        </div>
      )}
      <div className={FERN ? undefined : "py-1"}>
        {items.map((item, i) =>
          item === "divider" ? (
            <div key={i} className={FERN ? "mx-2 my-1 h-px bg-(--border-4)" : "my-1 border-t border-(--border-4)"} />
          ) : (
            <button
              key={i}
              onClick={item.action}
              className={
                FERN
                  ? `flex w-full cursor-pointer items-center gap-2.5 rounded-chip px-2.5 py-1.5 text-left text-[13px] outline-none transition-colors active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none touch:py-2.5 justify-between ${
                      item.danger
                        ? "text-rose-400 hover:bg-rose-500/15"
                        : "text-(--text) hover:bg-(--bright-text)/10 hover:text-(--bright-text)"
                    }`
                  : `w-full flex items-center justify-between px-3 py-1.5 text-[13px] hover:bg-(--bg-3) transition-colors ${
                      item.danger
                        ? "text-red-400 hover:text-red-300"
                        : "text-(--bright-text)"
                    }`
              }
            >
              <span>{item.label}</span>
              {item.shortcut && (
                <span className="text-[11px] text-(--text-muted) ml-4">
                  {item.shortcut}
                </span>
              )}
            </button>
          ),
        )}
      </div>
    </motion.div>
  );
}

// The one place in the shell that draws the playback position, so it is the
// only thing that re-renders on a tick.
function MusicWidgetBar({
  progress,
  duration,
}: {
  progress: ProgressStore;
  duration: number;
}) {
  const position = useSyncExternalStore(progress.subscribe, progress.get);
  const pct = duration ? (position / duration) * 100 : 0;
  return (
    <div
      className="absolute bottom-0 left-0 h-0.5 bg-(--accent) transition-[width] duration-300"
      style={{ width: `${pct}%` }}
    />
  );
}

function MusicWidget({
  state,
  progress,
  onToggle,
  onNext,
  onPrev,
  onOpenMusic,
}: {
  state: MusicHostState;
  progress: ProgressStore;
  onToggle: () => void;
  onNext: () => void;
  onPrev: () => void;
  onOpenMusic: () => void;
}) {
  const hasTrack = Boolean(state.current);

  return (
    <div
      // Below sm this is the shell's only playback control, so a loaded track
      // keeps the art and play/pause; with nothing loaded it stays hidden.
      className={`hidden sm:flex relative border border-(--border-4) items-center gap-2 bg-(--bg-2) h-8 px-2 min-w-48 max-w-60 overflow-hidden${
        hasTrack ? " max-sm:flex max-sm:min-w-0 max-sm:shrink-0" : ""
        // Its own stacking context, so the bars sit over the widget's fill and
        // under everything in it.
      }${__FERN__ ? " isolate" : ""}`}
      style={{ borderRadius: CHROME_RADIUS }}
    >
      {__FERN__ && hasTrack && <SpectrumBars playing={state.playing} />}
      {hasTrack && (
        <MusicWidgetBar progress={progress} duration={state.duration} />
      )}
      <button
        type="button"
        onClick={onOpenMusic}
        disabled={!state.current?.artwork && !hasTrack}
        aria-label="Open music"
        title="Open music"
        className="shrink-0 flex cursor-pointer items-center justify-center disabled:cursor-default"
      >
        {state.current?.artwork ? (
          <img
            src={artworkUrl(state.current.artwork)}
            alt=""
            className="w-4 h-4 object-cover"
            style={{ borderRadius: "3px" }}
          />
        ) : (
          <Music size={12} strokeWidth={2.2} className="text-(--text-muted)" />
        )}
      </button>

      <button
        type="button"
        onClick={onOpenMusic}
        className="flex-1 min-w-0 text-left max-sm:hidden"
      >
        {hasTrack && state.current && state.playing ? (
          <>
            <p className="text-[11px] font-medium text-(--bright-text) truncate leading-none">
              {state.current.title}
            </p>
            <p className="text-[10px] text-(--text-muted) truncate leading-none mt-0.5">
              {state.current.artist}
            </p>
          </>
        ) : (
          <p className="text-[11px] text-(--text-muted) truncate">
            Nothing playing
          </p>
        )}
      </button>

      <div className="flex items-center gap-0.5 shrink-0">
        <button
          type="button"
          onClick={onPrev}
          disabled={!hasTrack}
          aria-label="Previous track"
          title="Previous track"
          className="flex h-5 w-5 items-center justify-center text-(--text) hover:bg-(--bg-4) hover:text-(--bright-text) disabled:opacity-30 disabled:pointer-events-none transition-colors duration-150 max-sm:hidden"
          style={{ borderRadius: WIDGET_BUTTON_RADIUS }}
        >
          <SkipBack size={10} strokeWidth={2.5} />
        </button>
        <button
          type="button"
          onClick={onToggle}
          disabled={!hasTrack}
          aria-label={state.playing ? "Pause" : "Play"}
          title={state.playing ? "Pause" : "Play"}
          className="flex h-5 w-5 items-center justify-center bg-(--bg-4) text-(--bright-text) hover:bg-(--bg-3) disabled:opacity-30 disabled:pointer-events-none transition-colors duration-150 max-sm:h-6 max-sm:w-6"
          style={{ borderRadius: WIDGET_BUTTON_RADIUS }}
        >
          {state.playing ? (
            <Pause size={10} strokeWidth={2.5} />
          ) : (
            <Play size={10} strokeWidth={2.5} className="translate-x-px" />
          )}
        </button>
        <button
          type="button"
          onClick={onNext}
          disabled={!hasTrack}
          aria-label="Next track"
          title="Next track"
          className="flex h-5 w-5 items-center justify-center text-(--text) hover:bg-(--bg-4) hover:text-(--bright-text) disabled:opacity-30 disabled:pointer-events-none transition-colors duration-150 max-sm:hidden"
          style={{ borderRadius: WIDGET_BUTTON_RADIUS }}
        >
          <SkipForward size={10} strokeWidth={2.5} />
        </button>
      </div>
    </div>
  );
}

function BookmarkModal({
  initial,
  onSave,
  onClose,
}: {
  initial: { url: string; name: string };
  onSave: (bm: BookmarkEntry) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(initial.name);
  const [url, setUrl] = useState(initial.url);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    nameRef.current?.focus();
    nameRef.current?.select();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const handleSave = () => {
    if (!url.trim()) return;
    onSave({ url: url.trim(), name: name.trim() });
  };

  // Fern's card, from the recipes in src/lib/ui.ts. Tested on the global so
  // that Flame's bundle drops it; the markup below is Flame's, untouched.
  if (__FERN__)
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Add bookmark"
        className={`${MODAL_PANEL} flex flex-col gap-4 p-6`}
      >
        <h2 className="text-base font-semibold tracking-tight text-(--bright-text)">
          Add bookmark
        </h2>
        <label className="block">
          <span className={FIELD_LABEL}>Name</span>
          <input
            ref={nameRef}
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleSave()}
            placeholder="Bookmark name"
            className={INPUT}
          />
        </label>
        <label className="block">
          <span className={FIELD_LABEL}>URL</span>
          <input
            type="text"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleSave()}
            placeholder="https://..."
            className={INPUT}
          />
        </label>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={BTN_SECONDARY}>
            Cancel
          </button>
          <button type="button" onClick={handleSave} className={BTN_PRIMARY}>
            Save
          </button>
        </div>
      </div>
    );

  return (
    <div
      className="relative w-84 bg-(--bg-1) border border-(--border-3) shadow-2xl flex flex-col gap-4 p-5"
      style={{ borderRadius: "15px" }}
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Star size={13} strokeWidth={2.2} className="text-(--accent)" />
          <span className="text-sm font-semibold text-(--bright-text)">
            Add bookmark
          </span>
        </div>
        <button
          onClick={onClose}
          aria-label="Close"
          title="Close"
          className="w-6 h-6 flex items-center justify-center text-(--text) hover:bg-white/8 hover:text-(--bright-text) transition-colors"
          style={{ borderRadius: "10px" }}
        >
          <X size={12} strokeWidth={2.5} />
        </button>
      </div>
      <div className="flex flex-col gap-2.5">
        <div className="flex flex-col gap-1.5">
          <label className="text-xs font-medium text-(--text)">Name</label>
          <input
            ref={nameRef}
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleSave()}
            placeholder="Bookmark name"
            className="h-8 bg-(--bg-2) border border-(--border-4) px-3 text-sm text-(--bright-text) placeholder:text-(--text) outline-none focus:border-(--border) focus:bg-(--bg-3) transition-colors"
            style={{ borderRadius: "10px" }}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label className="text-xs font-medium text-(--text)">URL</label>
          <input
            type="text"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleSave()}
            placeholder="https://..."
            className="h-8 bg-(--bg-2) border border-(--border-4) px-3 text-sm text-(--bright-text) placeholder:text-(--text) outline-none focus:border-(--border) focus:bg-(--bg-3) transition-colors"
            style={{ borderRadius: "10px" }}
          />
        </div>
      </div>
      <div className="flex items-center gap-2">
        <button
          onClick={onClose}
          className="flex-1 h-8 bg-(--bg-2) border border-(--border-4) text-sm font-medium text-(--text) hover:bg-(--bg-3) hover:text-(--bright-text) transition-colors"
          style={{ borderRadius: "10px" }}
        >
          Cancel
        </button>
        <button
          onClick={handleSave}
          className="flex-1 h-8 bg-(--accent) text-sm font-medium text-black hover:opacity-90 transition-opacity"
          style={{ borderRadius: "10px" }}
        >
          Save
        </button>
      </div>
    </div>
  );
}

function fadeFrameInOnLoad(el: HTMLIFrameElement) {
  el.addEventListener(
    "load",
    () => {
      el.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: 200,
        easing: "ease-out",
      });
    },
    { once: true },
  );
}

export default function App() {
  // Synchronous, not in an effect: a Music tab mounting in the same commit
  // checks this flag to decide shell-vs-standalone playback; set in an
  // effect it was still false, so Music played locally and the toolbar
  // widget (shell state) stayed on "Nothing playing".
  if (typeof window !== "undefined")
    (window as unknown as Record<string, unknown>)["__flameHost"] = true;
  useEffect(() => { initAchievements(); }, []);
  // Set when proxy init fails outright (service worker blocked, /sw.js
  // unreachable, transport refused). Surfaced as a banner because the failure
  // is otherwise completely silent — see the init effect's catch.
  const [proxyError, setProxyError] = useState<string | null>(null);
  const scramjetRef = useRef<Controller | null>(null);
  const proxyBootRef = useRef<Promise<Controller> | null>(null);
  const startProxyRef = useRef<() => void>(() => {});
  const ensureSapphireRef = useRef<() => Promise<Sapphire>>(() =>
    Promise.reject(new Error("Sapphire is not ready")),
  );
  const urlWatcherRef = useRef<
    typeof import("@mercuryworkshop/scramjet-utils").UrlWatcherPlugin | null
  >(null);
  const historyUrlPluginRef = useRef<
    typeof import("./lib/riptide/HistoryUrlPlugin").HistoryUrlPlugin | null
  >(null);
  /** Frames requested before the Scramjet controller existed. See
   * setupEmbedFrame and the init effect's flush. */
  const pendingFrames = useRef<{ id: number; url: string }[]>([]);
  /** Per-tab retry counts while waiting for a frame container to mount. */
  const frameRetries = useRef<Record<number, number>>({});
  const sjFrameRefs = useRef<Record<number, Frame>>({});
  const splitSjFrameRefs = useRef<Record<number, Frame>>({});
  const iframeRefs = useRef<Record<number, HTMLIFrameElement>>({});
  const frameContainerRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const splitFrameContainerRefs = useRef<Record<number, HTMLDivElement | null>>(
    {},
  );
  const internalRootRefs = useRef<Record<number, Root>>({});
  const internalReloadKeys = useRef<Record<number, number>>({});
  const internalNavSeq = useRef(0);
  const tabNavigators = useRef<Record<number, NavigateFunction>>({});
  const urlInputRef = useRef<HTMLInputElement>(null);
  const tabStripRef = useRef<HTMLDivElement>(null);
  const [draggingTabId, setDraggingTabId] = useState<number | null>(null);

  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeId, setActiveId] = useState<number>(-1);
  // Navigation inside an internal tab (Members to a profile, Games to the
  // launcher, a login redirect) moves that tab's own router. Its report is
  // what keeps the tab's title and address true, so Reload, Duplicate and
  // Bookmark act on the page that is showing.
  const [shellLink] = useState<ShellLink>(() => ({
    report: (tabId, { route, canBack, canForward }) => {
      const seen = addressForRoute(route);
      // Fern has no login page in a tab: the shell answers this route itself
      // (onLoginRoute, set further down) and the tab's row never names it.
      if (__FERN_SHELL__ && seen?.id === "login") {
        onLoginRoute?.(tabId, seen.url, canBack);
        return;
      }
      setTabs((prev) => {
        const tab = prev.find((t) => t.id === tabId);
        // The tab may have left for a proxied site in the meantime.
        if (!tab?.isInternal) return prev;
        const next = {
          ...tab,
          canBack,
          canForward,
          ...(seen && { url: seen.url, internalPath: seen.id, title: seen.label }),
        };
        if (
          next.url === tab.url &&
          next.internalPath === tab.internalPath &&
          next.title === tab.title &&
          canBack === !!tab.canBack &&
          canForward === !!tab.canForward
        )
          return prev;
        return prev.map((t) => (t === tab ? next : t));
      });
    },
    navigator: (tabId, navigate) => {
      if (navigate) tabNavigators.current[tabId] = navigate;
      else delete tabNavigators.current[tabId];
    },
  }));
  const [splits, setSplits] = useState<Record<number, number>>({});

  const rawSplitId = splits[activeId] ?? null;
  const splitId =
    rawSplitId !== null && tabs.some((t) => t.id === rawSplitId)
      ? rawSplitId
      : null;
  const [splitPct, setSplitPct] = useState(50);
  const [splitPicking, setSplitPicking] = useState(false);
  const dividerDragging = useRef(false);
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const [inputVal, setInputVal] = useState("");
  const [inputFocused, setInputFocused] = useState(false);
  const [loading, setLoading] = useState(false);
  const [bookmarks, setBookmarks] = useState<BookmarkEntry[]>(loadBookmarks);
  const [bookmarkModal, setBookmarkModal] = useState<{
    url: string;
    name: string;
  } | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenu | null>(null);
  // `loads` goes up on every "load and play this", and the element loads on
  // that, not on the song's id: playing the song already loaded (a list or mix
  // that starts with it, picking its queue entry) used to leave the element
  // alone, so nothing played and the spinner never went away.
  // `refused` goes up when a song was not loaded because nobody is signed in.
  const [musicState, setMusicState] =
    useState<MusicHostState & { loads: number; refused: number }>(() => ({ ...initialMusicState(), loads: 0, refused: 0 }));
  // The live playback position. musicState.progress is only ever reset to 0 on
  // a track change; a tick in React state re-rendered the whole shell ~4x/s.
  const [progressStore] = useState(createProgressStore);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const musicStateRef = useRef(musicState);
  useEffect(() => {
    musicStateRef.current = musicState;
  }, [musicState]);

  const [partyRoster, setPartyRoster] = useState<PartyRoster | null>(null);
  const partyRosterRef = useRef<PartyRoster | null>(null);
  useEffect(() => {
    partyRosterRef.current = partyRoster;
  }, [partyRoster]);
  const partySocketRef = useRef<{ close: () => void } | null>(null);
  const [sessionToken, setSessionToken] = useState(() =>
    getSessionToken(),
  );
  const meIdRef = useRef<string | null>(null);
  const [mePfp, setMePfp] = useState<string | null>(null);
  const [modPanel, setModPanel] = useState(false);
  const [activityPanel, setActivityPanel] = useState(false);
  const [adminPanel, setAdminPanel] = useState(false);
  // The person's sidebar order. Read back rather than taken from the event (an
  // import hands over a partial object). Every settings write parses a new
  // array, so the old one is kept unless the order itself changed: otherwise a
  // write of any setting would redraw the shell. A cloud-save pull sets the
  // key directly and fires no settings event, hence the second listener.
  const [sidebarOrder, setSidebarOrder] = useState(() => readSettings().sidebarOrder);
  useEffect(() => {
    const refresh = () => {
      const next = readSettings().sidebarOrder;
      setSidebarOrder((prev) => (prev.join() === next.join() ? prev : next));
    };
    const off = onSettingsChange(refresh);
    window.addEventListener(CLOUD_SAVE_RESTORED, refresh);
    return () => {
      off();
      window.removeEventListener(CLOUD_SAVE_RESTORED, refresh);
    };
  }, []);
  const [navTop, navBottom] = useMemo(
    () => sidebarGroups(false, sidebarOrder).map(navItems),
    [sidebarOrder],
  );
  // sessionToken is only the trigger: both getters read the stored token
  // themselves and answer null without one, which is what clears the staff
  // entries on sign-out.
  useEffect(() => {
    let stale = false;
    const load = () => {
      getMe()
        .then((me) => {
          if (stale) return;
          meIdRef.current = me?.id ?? null;
          setMePfp(me?.pfp || null);
        })
        .catch(() => {});
      getModAccess()
        .then((access) => {
          if (stale) return;
          setModPanel(false); void access;
          setActivityPanel(false);
          void getAdminMe().then((m) => { if (!stale) setAdminPanel(!!m?.can.panel); });
        })
        .catch(() => {});
    };
    load();
    window.addEventListener(ME_REFRESHED, load);
    return () => {
      stale = true;
      window.removeEventListener(ME_REFRESHED, load);
    };
  }, [sessionToken]);

  useEffect(() => {
    if (!sessionToken) return;
    pullCloudSave();
    // Not while hidden: onHide below pushed as the page went away, and a
    // background tab re-uploading the same blob every two minutes is waste.
    const interval = setInterval(
      () => {
        if (document.visibilityState === "visible") pushCloudSave();
      },
      2 * 60 * 1000,
    );
    const onHide = () => {
      if (document.visibilityState === "hidden") pushCloudSave();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("beforeunload", pushCloudSave);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("beforeunload", pushCloudSave);
      pushCloudSave();
    };
  }, [sessionToken]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // Mounted on first use and kept, so its closing animation can play.
  const [palette, setPalette] = useState<"unused" | "open" | "closed">("unused");
  const [settingsMounted, setSettingsMounted] = useState(false);
  if (settingsOpen && !settingsMounted) setSettingsMounted(true);
  // Fern only, and its shell draws the dialog. Set by navigating to the login
  // address (openTab, navigateTab); always null in Flame.
  const [signIn, setSignIn] = useState<null | "login" | "register">(null);
  // Closing the dialog without signing in forgets where it was asked from.
  useEffect(() => {
    if (__FERN_SHELL__ && !signIn) signInReturn = null;
  }, [signIn]);
  const [searchParams, setSearchParams] = useSearchParams();
  const launchUrl = readLaunch(searchParams) || "flame://home";

  const activeTab = tabs.find((t) => t.id === activeId) ?? null;

  // The rewarded ad shows on load by itself; a page change asks for it again.
  // Keyed on what the front tab shows, so switching to a tab on another page
  // counts and a re-render does not.
  const shownUrl = activeTab?.url;
  useEffect(() => {
    showRewardedAgain();
  }, [shownUrl]);

  const getContainer = useCallback(
    (id: number) =>
      frameContainerRefs.current[id] ?? splitFrameContainerRefs.current[id],
    [],
  );

  useEffect(() => {
    (window as unknown as Record<string, unknown>)["__flameHost"] = true;
    return () => {
      (window as unknown as Record<string, unknown>)["__flameHost"] = false;
    };
  }, []);

  const currentActivity = useMemo<Activity | null>(() => {
    const now = Date.now();
    const m = musicState.current;
    if (m && musicState.playing) {
      return {
        kind: "music",
        title: m.title,
        subtitle: m.artist,
        artwork: m.artwork,
        url: "/music",
        since: now,
        // Lets anyone seeing this presence play the same track.
        track: {
          id: m.id,
          title: m.title,
          artist: m.artist,
          artwork: m.artwork,
          duration: m.duration,
          isrc: m.isrc,
          source: m.source,
          isDash: m.isDash,
        },
      };
    }
    if (!activeTab) return null;
    if (activeTab.isInternal) {
      const path = activeTab.internalPath ?? "";
      const base = path;
      // internalPath is the bare page id; the query is on the address.
      const params = new URLSearchParams(getInternalQuery(activeTab.url));
      if (base === "emu") {
        const name = params.get("name")?.trim();
        const system = params.get("system")?.trim();
        if (name) {
          return {
            kind: "game",
            title: name,
            subtitle: system || undefined,
            url: `/${path}`,
            since: now,
          };
        }
        return {
          kind: "game",
          title: "In the emulator",
          url: `/${path}`,
          since: now,
        };
      }
      if (base === "g")
        return {
          kind: "game",
          title: "Browsing games",
          url: `/${path}`,
          since: now,
        };
      if (base === "chat")
        return { kind: "page", title: "In chat", url: `/${path}`, since: now };
      if (base === "music")
        return {
          kind: "music",
          title: "Browsing music",
          url: `/${path}`,
          since: now,
        };
      if (base === "members")
        return {
          kind: "page",
          title: "Browsing members",
          url: `/${path}`,
          since: now,
        };
      if (base === "profile" || base === "profile/view")
        return {
          kind: "page",
          title: "On a profile",
          url: `/${path}`,
          since: now,
        };
      if (base === "h" || base === "home")
        return {
          kind: "page",
          title: `On ${NAME}`,
          url: `/${path}`,
          since: now,
        };
      return { kind: "page", title: `On ${NAME}`, url: `/${path}`, since: now };
    }
    if (activeTab.url) {
      let host = activeTab.url;
      try {
        host = new URL(activeTab.url).hostname;
      } catch {
        /* keep raw */
      }
      return {
        kind: "page",
        title: host || "Browsing the web",
        url: activeTab.url,
        since: now,
      };
    }
    return null;
  }, [musicState, activeTab]);

  const lastReportedRef = useRef<string>("");
  const currentActivityRef = useRef(currentActivity);
  useEffect(() => {
    currentActivityRef.current = currentActivity;
  }, [currentActivity]);
  // Keyed on the reported fields, not the object: currentActivity gets a new
  // identity on any musicState or tab change, and each one used to run this
  // effect's cleanup, clearing the pending 800 ms report before it fired. The
  // key then matched lastReportedRef, so nothing rescheduled it.
  const activityKey = currentActivity
    ? `${currentActivity.kind}|${currentActivity.title}|${currentActivity.subtitle ?? ""}|${currentActivity.artwork ?? ""}|${currentActivity.url ?? ""}`
    : "";
  useEffect(() => {
    if (!sessionToken) return;
    if (activityKey === lastReportedRef.current) return;
    lastReportedRef.current = activityKey;
    const timeout = setTimeout(() => {
      void reportActivity(sessionToken, currentActivityRef.current);
    }, 800);
    return () => clearTimeout(timeout);
  }, [activityKey, sessionToken]);

  useEffect(() => {
    if (!splitPicking) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSplitPicking(false);
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [splitPicking]);

  const onDividerMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    dividerDragging.current = true;

    const overlay = document.createElement("div");
    overlay.style.cssText =
      "position:fixed;inset:0;z-index:9999;cursor:col-resize;";
    document.body.appendChild(overlay);

    const onMove = (ev: MouseEvent) => {
      // A ref, not getElementById: the document cannot see into the closed
      // shadow root, so the lookup found nothing and the divider never moved.
      const container = splitContainerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      setSplitPct(
        Math.min(
          80,
          Math.max(20, ((ev.clientX - rect.left) / rect.width) * 100),
        ),
      );
    };

    const onUp = () => {
      dividerDragging.current = false;
      document.body.removeChild(overlay);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }, []);

  useEffect(() => {
    const a = new Audio();
    // CORS mode, set before any src: the equalizer pipes this element through
    // createMediaElementSource, and Web Audio outputs pure silence for
    // cross-origin media fetched without CORS. On the CDN build the stream is
    // always cross-origin (API host), so without this the track "plays" —
    // progress moves — with no sound.
    a.crossOrigin = "anonymous";
    a.preload = "metadata";
    a.volume = musicStateRef.current.muted ? 0 : musicStateRef.current.volume;
    // iOS ignores a script-set volume, so there mute only works as the flag.
    a.muted = musicStateRef.current.muted;
    audioRef.current = a;

    // In the document rather than a bare `new Audio()`. A detached element
    // does play, and the OS media controls do work either way — this is the
    // conventional shape, and it keeps the player visible to anything that
    // enumerates the document's media elements (devtools, extensions, the
    // media-session probes we debug with).
    a.hidden = true;
    a.setAttribute("aria-hidden", "true");
    a.style.display = "none";
    document.body.appendChild(a);

    (window as unknown as Record<string, unknown>)["__flameAudio"] = a;

    const onTime = () => progressStore.set(a.currentTime);
    const onMeta = () => {
      setMusicState((s) => ({ ...s, duration: a.duration || s.duration }));
      // The OS scrubber sits at 0:00 until it's told the real duration.
      setPositionState(a);
    };
    let lastCountedSrc = "";
    const onPlay = () => {
      if (a.src && a.src !== lastCountedSrc) { lastCountedSrc = a.src; recordSong(); }
      setMusicState((s) => ({ ...s, playing: true }));
    };
    const onPause = () => setMusicState((s) => ({ ...s, playing: false }));
    // Also on playing: an element playing is not loading, so no flag left
    // behind can put a spinner over the music. Both fire again after every
    // pause and stall, hence the same state back when nothing changed.
    const onReady = () =>
      setMusicState((s) =>
        s.loading || s.streamError ? { ...s, loading: false, streamError: null } : s,
      );

    a.addEventListener("timeupdate", onTime);
    a.addEventListener("loadedmetadata", onMeta);
    a.addEventListener("play", onPlay);
    a.addEventListener("pause", onPause);
    a.addEventListener("canplay", onReady);
    a.addEventListener("playing", onReady);

    return () => {
      a.pause();
      a.removeEventListener("timeupdate", onTime);
      a.removeEventListener("loadedmetadata", onMeta);
      a.removeEventListener("play", onPlay);
      a.removeEventListener("pause", onPause);
      a.removeEventListener("canplay", onReady);
      a.removeEventListener("playing", onReady);
      a.remove();
    };
  }, [progressStore]);

  const loadAndPlay = useCallback(
    (track: MusicTrack, index: number, queue?: MusicTrack[]) => {
      progressStore.set(0);
      setMusicState((s) => ({
        ...s,
        current: track,
        queue: queue ?? s.queue,
        index,
        loading: true,
        progress: 0,
        duration: track.duration,
        streamError: null,
        loads: s.loads + 1,
      }));
    },
    [progressStore],
  );

  // The song the element holds, whether it reached its end, and the songs
  // skipped this session (trackKeys), which autoplay does not build on.
  const loadedRef = useRef<MusicTrack | null>(null);
  const endedRef = useRef(false);
  const skippedRef = useRef(new Set<string>());
  // Consecutive autoplayed songs skipped under 30s: at 2, drop the rest of the
  // stale auto batch and re-seed so autoplay reacts quickly to a mood miss.
  const autoSkipStreak = useRef(0);
  // Stream recovery (the effect after playNext): its one pending timer, whether
  // the loaded song has had its one reload, and songs failed in a row.
  const recoveryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const retriedRef = useRef(false);
  const failStreak = useRef(0);
  // The listener (or a party's host) paused this song. The element's own
  // `paused` cannot say: load() sets it, so a failed stream reloaded for a
  // retry reads as paused, and recovery then never moved on.
  const heldRef = useRef(false);

  useEffect(() => {
    const a = audioRef.current;
    console.log("[flame host] playback effect", {
      hasAudio: !!a,
      track: musicStateRef.current.current?.title,
    });
    const track = musicStateRef.current.current;
    if (!a || !track) return;
    let cancelled = false;
    // Whatever the last song's recovery was about to do (a reload, a skip) is
    // not for this one.
    clearTimeout(recoveryTimer.current);
    recoveryTimer.current = undefined;
    retriedRef.current = false;
    heldRef.current = false;

    a.pause();

    // Read before the new source resets the element's played ranges. A stream
    // that failed was never heard, which says nothing about the song.
    const outgoing = loadedRef.current;
    if (outgoing && !a.error) {
      const listen = listenOf(a, outgoing, endedRef.current);
      recordListen(listen);
      if (wasSkipped(listen)) {
        const skipped = skippedRef.current;
        skipped.add(trackKey(outgoing));
        // A Set iterates oldest first.
        if (skipped.size > 200) skipped.delete(skipped.values().next().value as string);
        autoSkipStreak.current = outgoing.auto ? autoSkipStreak.current + 1 : 0;
      } else {
        autoSkipStreak.current = 0;
      }
    }
    loadedRef.current = track;
    endedRef.current = false;

    // A plain <audio> source. Tracks used to go through shaka and a
    // /api/music/manifest round trip first, but nothing streams DASH any more
    // and the manifest route only echoes the stream result as JSON: that was a
    // multi-MB player rebuilding a MediaSource per track and every track
    // resolved twice on the server. A failed stream surfaces through the
    // element's error event.
    //
    // Every way a song starts (a click, the queue, a radio, the DJ, a party,
    // the media keys) ends here, so this is where playing asks for a sign-in:
    // the URL carries a play ticket, and with nobody signed in there is none.
    void playUrlFor(track).then((url) => {
      if (cancelled) return;
      if (!url) {
        // Nothing is left showing as the song, or a Play button would sit
        // there with nothing behind it; the old source goes too, so the media
        // keys cannot bring the last song back under no title. `refused` has
        // the queue cleared and the sign-in asked for (the effect after
        // applyMusicCommandRef).
        loadedRef.current = null;
        a.removeAttribute("src");
        a.load();
        setMusicState((s) => ({
          ...s,
          current: null,
          playing: false,
          loading: false,
          refused: s.refused + 1,
        }));
        return;
      }
      a.src = url;
      a.load();
      void a.play().catch((e) => {
        if (cancelled) return;
        console.warn("[flame host] play() blocked:", e?.name, e?.message);
        // Blocked by the browser until the listener presses play: nothing is
        // loading for them, so the button is play, not a spinner.
        setMusicState((s) => ({
          ...s,
          playing: false,
          loading: e?.name === "NotAllowedError" ? false : s.loading,
        }));
      });
    });

    return () => {
      cancelled = true;
    };
  }, [musicState.loads]);

  // The list's own order while shuffle has it reordered, to put it back.
  const unshuffledRef = useRef<Map<string, number> | null>(null);

  /** Returns true when shuffle reordered the list, which the party then has
   * to be sent (the caller relays it as a reorder). */
  const playTrack = useCallback(
    (track: MusicTrack, queue: MusicTrack[]): boolean => {
      const i = queue.findIndex((t) => t.id === track.id);
      const at = i >= 0 ? i : 0;
      // With shuffle on, the picked song plays and the rest of the list
      // follows in one random order. A party member takes the host's order
      // instead of drawing its own.
      const party = partyRosterRef.current;
      if (musicStateRef.current.shuffle && queue.length > 2 && (!party || party.hostId === meIdRef.current)) {
        unshuffledRef.current = new Map(queue.map((t, j) => [queueKey(t), j]));
        const picked = queue[at];
        loadAndPlay(picked, 0, shuffleAfter([picked, ...queue.filter((_, j) => j !== at)], 0));
        return true;
      }
      unshuffledRef.current = null;
      loadAndPlay(track, at, queue);
      return false;
    },
    [loadAndPlay],
  );

  const togglePlay = useCallback(() => {
    const a = audioRef.current;
    if (!a || !musicStateRef.current.current) return;
    heldRef.current = !a.paused;
    if (a.paused) void a.play().catch(() => {});
    else a.pause();
  }, []);

  // Autoplay and the DJ put songs on the end of the queue before it runs out:
  // a batch is fetched when the second-last song starts (the DJ: its set's
  // last), so the next one is already queued when the last ends. One fetch at
  // a time. Bumped whenever the queue is replaced (a play, a clear, the DJ,
  // a radio), which drops a batch fetched for the old one; a batch for a
  // queue that only moved on or grew is still added.
  const queueGen = useRef(0);
  const autoJob = useRef<{ gen: number } | null>(null);
  // The song that ended with nothing after it, which the batch in flight
  // should follow straight away (the end-of-queue path, when no batch was
  // ready in time).
  const playAfter = useRef<number | null>(null);
  // "Start radio" keeps autoplay going even with the setting off, until the
  // queue is replaced.
  const radioForced = useRef(false);
  const djRef = useRef<DjRun | null>(null);
  // Set by the host's own queue edits, for the party relay further down; the
  // current song's id before the edit says whether it also changed the song.
  const relayRef = useRef<{ from: number | undefined } | null>(null);

  // The same state back when nothing changed: every play command ends a DJ
  // that is usually not running.
  const setDj = useCallback((patch: Partial<MusicDjState>) => {
    setMusicState((s) => {
      const dj = { ...s.dj, ...patch };
      return dj.on === s.dj.on && dj.loading === s.dj.loading && dj.line === s.dj.line
        ? s
        : { ...s, dj };
    });
  }, []);

  // Also clears a "sign in first" line left from a refused start.
  const endDj = useCallback(() => {
    if (djRef.current) {
      djRef.current = null;
      // Its set may still be loading, and would hold the one autoplay slot
      // for this queue while adding nothing: Next after Stop played nothing.
      autoJob.current = null;
    }
    setDj({ on: false, loading: false, line: null });
  }, [setDj]);

  // In a party only the host's player extends the queue, and the members get
  // its picks through the relay: each picking its own would split the party.
  const autoplaysHere = useCallback(() => {
    const party = partyRosterRef.current;
    return !party || party.hostId === meIdRef.current;
  }, []);

  /** Adds a batch (marked auto) after the queue, unless the queue was replaced
   * since `gen`, leaving out songs already in it. Returns the first song
   * added, or null. */
  const appendAuto = useCallback(
    (batch: MusicTrack[], gen: number): MusicTrack | null => {
      if (gen !== queueGen.current) return null;
      const s = musicStateRef.current;
      const seen = new Set(s.queue.map(trackKey));
      const add: MusicTrack[] = [];
      for (const t of batch) {
        const k = trackKey(t);
        if (seen.has(k)) continue;
        seen.add(k);
        add.push({ ...t, auto: true });
      }
      if (add.length === 0) return null;
      const playFor = playAfter.current;
      playAfter.current = null;
      relayRef.current = { from: s.current?.id };
      // Worked out again from the latest state rather than from the ref,
      // which lags behind an edit that has not rendered yet.
      setMusicState((prev) => {
        const keys = new Set(prev.queue.map(trackKey));
        const fresh = add.filter((t) => !keys.has(trackKey(t)));
        if (fresh.length === 0) return prev;
        const drop = Math.max(0, prev.index - QUEUE_HISTORY_KEEP);
        const queue = [...prev.queue.slice(drop), ...fresh];
        const index = prev.index - drop;
        const next = queue[index + 1];
        if (playFor !== null && prev.current?.id === playFor && next)
          return {
            ...prev,
            queue,
            index: index + 1,
            current: next,
            loading: true,
            progress: 0,
            duration: next.duration,
            streamError: null,
            loads: prev.loads + 1,
          };
        return { ...prev, queue, index };
      });
      return add[0];
    },
    [],
  );

  /** Fetches the next batch (the DJ's next set while it runs) in the
   * background. `base` is the queue to seed from when it has not rendered yet
   * (Start radio). */
  const runAutoJob = useCallback(
    (gen: number, base?: { queue: MusicTrack[]; index: number }) => {
      // One per queue: a batch still loading for a replaced queue does not
      // hold up the new one's.
      if (autoJob.current?.gen === gen || !autoplaysHere()) return;
      const job = { gen };
      autoJob.current = job;
      void (async () => {
        const run = djRef.current;
        if (run) {
          setDj({ loading: true });
          const set = await nextDjSet(run).catch(() => null);
          if (djRef.current !== run) return;
          setDj({ loading: false });
          // ponytail: a DJ with nothing left to play stops adding; the radio
          // could take over if sessions turn out to run that long.
          if (!set) return;
          const first = appendAuto(set.tracks, gen);
          if (first) run.lines.set(first.id, set.line);
          return;
        }
        const s = base ?? musicStateRef.current;
        appendAuto(
          await nextRadioBatch(s.queue, radioSeeds(s.queue, s.index, skippedRef.current)),
          gen,
        );
      })()
        .catch(() => {})
        .finally(() => {
          if (autoJob.current !== job) return;
          autoJob.current = null;
          playAfter.current = null;
        });
    },
    [appendAuto, autoplaysHere, setDj],
  );

  /** `play`: the queue has run out, so the batch plays as soon as it lands. */
  const extendQueue = useCallback(
    (play: boolean) => {
      if (!autoplaysHere()) return;
      if (play) playAfter.current = musicStateRef.current.current?.id ?? null;
      runAutoJob(queueGen.current);
    },
    [autoplaysHere, runAutoJob],
  );

  // A song starting: a DJ set's line shows as the caption with its first song,
  // and the next batch is fetched while there are still songs to play. On
  // every load, so a set that starts with the song already loaded gets its line.
  useEffect(() => {
    const s = musicStateRef.current;
    const cur = s.current;
    if (!cur) return;
    const dj = djRef.current;
    if (dj) {
      dj.played.add(trackKey(cur));
      const line = dj.lines.get(cur.id);
      if (line !== undefined) {
        dj.lines.delete(cur.id);
        setDj({ line });
      }
      if (s.index >= s.queue.length - 1) extendQueue(false);
      return;
    }
    if (
      !s.repeat &&
      autoSkipStreak.current >= 2 &&
      (radioForced.current || readSettings().musicRadio)
    ) {
      autoSkipStreak.current = 0;
      const trimmed = s.queue.filter((t, i) => i <= s.index || !t.auto);
      if (trimmed.length < s.queue.length) {
        const gen = ++queueGen.current;
        setMusicState((prev) => ({
          ...prev,
          queue: prev.queue.filter((t, i) => i <= prev.index || !t.auto),
        }));
        runAutoJob(gen, { queue: trimmed, index: s.index });
        return;
      }
    }
    if (
      s.index >= s.queue.length - 2 &&
      !s.repeat &&
      (radioForced.current || readSettings().musicRadio)
    )
      extendQueue(false);
  }, [musicState.loads, extendQueue, runAutoJob, setDj]);

  const playNext = useCallback(() => {
    const s = musicStateRef.current;
    if (s.queue.length === 0) return;
    // Straight on, shuffled or not: shuffle already put the queue in its
    // random order (toggleShuffle, playTrack).
    let nextIdx = s.index + 1;
    if (nextIdx >= s.queue.length) {
      if (!s.repeat) {
        // The prefetch normally got here first; this covers one that failed
        // or is still in flight.
        if (djRef.current || radioForced.current || readSettings().musicRadio)
          extendQueue(true);
        return;
      }
      nextIdx = 0;
    }
    const track = s.queue[nextIdx];
    if (track) loadAndPlay(track, nextIdx);
  }, [loadAndPlay, extendQueue]);

  const playPrev = useCallback(() => {
    const s = musicStateRef.current;
    if (s.queue.length === 0) return;
    if (progressStore.get() > 3) {
      const a = audioRef.current;
      if (a) a.currentTime = 0;
      return;
    }
    let prevIdx = s.index - 1;
    if (prevIdx < 0) {
      if (!s.repeat) return;
      prevIdx = s.queue.length - 1;
    }
    const track = s.queue[prevIdx];
    if (track) loadAndPlay(track, prevIdx);
  }, [loadAndPlay, progressStore]);

  const seek = useCallback((seconds: number) => {
    const a = audioRef.current;
    if (!a) return;
    a.currentTime = seconds;
    setPositionState(a);
  }, []);

  // Same reasoning as the media session below: this tab owns the <audio>
  // element, so this is the only place the equalizer's filter graph can
  // usefully be attached. The Music page has the sliders, but while it runs in
  // the shell iframe its own <audio> never plays a note — building the graph
  // there left the equalizer connected to a silent element, so moving a slider
  // did nothing. This copy has no UI; it follows the stored settings and picks
  // up the iframe's changes through the `storage` event.
  useEqualizer(audioRef, false);

  // Feed the OS media controls. This tab owns the <audio> element even when
  // the Music page is running in the shell iframe, so it's the only place
  // that should be registering handlers.
  useMediaSession({
    audio: () => audioRef.current,
    track: musicState.current
      ? {
          title: musicState.current.title,
          artist: musicState.current.artist,
          album: musicState.current.album,
          // Through the caching proxy: Chrome fetches this itself for the OS
          // media controls, and the providers 429 it like any other cover.
          artwork: artworkUrl(musicState.current.artwork),
          duration: musicState.current.duration,
        }
      : null,
    playing: musicState.playing,
    handlers: {
      play: () => {
        heldRef.current = false;
        void audioRef.current?.play().catch(() => {});
      },
      pause: () => {
        heldRef.current = true;
        audioRef.current?.pause();
      },
      next: playNext,
      prev: playPrev,
      seekTo: seek,
    },
  });

  const setMusicVolume = useCallback((v: number) => {
    setMusicState((s) => ({ ...s, volume: v, muted: false }));
    const a = audioRef.current;
    if (a) {
      a.volume = v;
      a.muted = false;
    }
    localStorage.setItem(MUSIC_VOLUME_KEY, String(v));
  }, []);

  const toggleMute = useCallback(() => {
    setMusicState((s) => {
      const muted = !s.muted;
      const a = audioRef.current;
      if (a) {
        a.volume = muted ? 0 : s.volume;
        a.muted = muted;
      }
      return { ...s, muted };
    });
  }, []);

  const toggleShuffle = useCallback(() => {
    // A party member only flips its button: the queue order is the host's.
    const party = partyRosterRef.current;
    const reorder = !party || party.hostId === meIdRef.current;
    const s = musicStateRef.current;
    if (reorder) relayRef.current = { from: s.current?.id };
    let order = unshuffledRef.current;
    if (reorder && !s.shuffle) order = new Map(s.queue.map((t, i) => [queueKey(t), i]));
    unshuffledRef.current = s.shuffle ? null : order;
    setMusicState((prev) => {
      const shuffle = !prev.shuffle;
      if (!reorder) return { ...prev, shuffle };
      const queue = shuffle
        ? shuffleAfter(prev.queue, prev.index)
        : order
          ? unshuffleAfter(prev.queue, prev.index, order)
          : prev.queue;
      return { ...prev, shuffle, queue };
    });
  }, []);

  const toggleRepeat = useCallback(() => {
    setMusicState((s) => ({ ...s, repeat: !s.repeat }));
  }, []);

  const selectIndex = useCallback(
    (i: number) => {
      const s = musicStateRef.current;
      const track = s.queue[i];
      if (track) loadAndPlay(track, i);
    },
    [loadAndPlay],
  );

  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    const onEnd = () => {
      endedRef.current = true;
      playNext();
    };
    a.addEventListener("ended", onEnd);
    return () => a.removeEventListener("ended", onEnd);
  }, [playNext]);

  // A song that never starts (a cold one the server is still downloading, a
  // stream that fails or hangs) or stops for good mid-way used to sit there
  // until a refresh. It is loaded once more, from where it was, and when that
  // fails too the player moves on. One timer and refs: nothing ticks state.
  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    const disarm = () => {
      clearTimeout(recoveryTimer.current);
      recoveryTimer.current = undefined;
    };
    const stuck = () => !a.paused && a.readyState < a.HAVE_FUTURE_DATA;
    const recover = () => {
      const track = loadedRef.current;
      // Already given up on, with the skip to the next song on the timer.
      if (!track) return;
      disarm();
      // A listener's pause stays a pause: reloaded, but not played.
      const resume = !heldRef.current;
      if (!retriedRef.current) {
        retriedRef.current = true;
        const at = a.currentTime;
        // A URL of its own, so the browser does not hand back the response
        // that just failed; #t= (a media fragment, never sent) starts it
        // where it stopped.
        void playUrlFor(track).then((url) => {
          // Moved on, or given up on, while the ticket was fetched.
          if (loadedRef.current !== track) return;
          // Signed out since it started: given up on like a second failure,
          // and the next song's load is what asks for the sign-in.
          if (!url) return recover();
          a.src = `${url}&retry=1${at > 0 ? `#t=${at.toFixed(1)}` : ""}`;
          a.load();
          if (resume) {
            setMusicState((s) => (s.loading ? s : { ...s, loading: true }));
            void a.play().catch(() => {});
          }
        });
        return;
      }
      // Never heard, so not recorded as a listen, or as a skip.
      loadedRef.current = null;
      failStreak.current++;
      // `playing` is left to the element's events: until the skip it still
      // counts as playing, so Pause is what the listener sees, and pausing
      // calls the skip off.
      setMusicState((s) => ({ ...s, loading: false, streamError: "Stream unavailable" }));
      // In a party only the host moves on; the others follow its next song.
      if (!resume || failStreak.current >= STREAM_MAX_FAILED_SONGS || !autoplaysHere()) {
        a.pause();
        return;
      }
      recoveryTimer.current = setTimeout(() => {
        recoveryTimer.current = undefined;
        relayRef.current = { from: musicStateRef.current.current?.id };
        playNext();
      }, STREAM_ERROR_SHOWN_MS);
    };
    // Meant to be playing and short of data. The clock runs from the first
    // sign; the ones after it do not restart it.
    const arm = () => {
      if (recoveryTimer.current !== undefined || !stuck()) return;
      recoveryTimer.current = setTimeout(
        () => {
          recoveryTimer.current = undefined;
          if (stuck()) recover();
        },
        a.currentTime > 0 ? STREAM_STALL_TIMEOUT_MS : STREAM_START_TIMEOUT_MS,
      );
    };
    const onPlaying = () => {
      disarm();
      failStreak.current = 0;
    };
    // Only the listener's pause calls recovery off: the element also pauses
    // itself (load() for a retry, a new song's load), and that must not cancel
    // the move to the next song.
    const onPause = () => {
      if (heldRef.current) disarm();
    };
    const arming = ["play", "waiting", "stalled"] as const;
    for (const e of arming) a.addEventListener(e, arm);
    a.addEventListener("canplay", disarm);
    a.addEventListener("playing", onPlaying);
    a.addEventListener("pause", onPause);
    a.addEventListener("error", recover);
    return () => {
      disarm();
      for (const e of arming) a.removeEventListener(e, arm);
      a.removeEventListener("canplay", disarm);
      a.removeEventListener("playing", onPlaying);
      a.removeEventListener("pause", onPause);
      a.removeEventListener("error", recover);
    };
  }, [playNext, autoplaysHere]);

  // The song playing when the page goes away is recorded here, since no
  // source change will. Once: back from the back-forward cache, the rest of
  // it goes unrecorded rather than counted as a second play.
  useEffect(() => {
    const onHide = () => {
      const a = audioRef.current;
      const track = loadedRef.current;
      if (!a || !track) return;
      loadedRef.current = null;
      if (!a.error) recordListen(listenOf(a, track, endedRef.current));
      void flushListens();
    };
    window.addEventListener("pagehide", onHide);
    return () => window.removeEventListener("pagehide", onHide);
  }, []);

  // Signing in seeds the server's taste from this browser's likes (once per
  // account); signing out drops the cached copy.
  useEffect(() => {
    if (sessionToken) void importTasteOnce();
    else void getTaste();
  }, [sessionToken]);

  // A split pane is the only place an app page runs in a frame of its own, and
  // it hears the shell only through this. The panes are reached by ref because
  // document.querySelectorAll finds nothing inside the closed shadow root. A
  // pane showing a proxied site is skipped, so no third-party page gets these.
  const postToSplitPages = useCallback((msg: unknown) => {
    for (const [id, pane] of Object.entries(splitFrameContainerRefs.current)) {
      if (splitSjFrameRefs.current[Number(id)]) continue;
      pane?.querySelector("iframe")?.contentWindow?.postMessage(msg, "*");
    }
  }, []);

  const postToMusic = useCallback(
    (msg: MusicStateMessage | MusicProgressMessage | { type: typeof MUSIC_SIGN_IN_MESSAGE }) => {
      window.postMessage(msg, "*");
      // Every pane, not only one opened on /music: the route is in the hash on
      // the SVG build, and a pane can route itself to the player later.
      postToSplitPages(msg);
    },
    [postToSplitPages],
  );

  // The position is stamped on here because musicState.progress is not kept
  // live; a full state goes out only when something other than the position
  // changed (or a page asks for it).
  const broadcastState = useCallback(
    (state: MusicHostState) => {
      postToMusic({
        type: "flame:music:state",
        state: { ...state, progress: progressStore.get() },
      });
    },
    [postToMusic, progressStore],
  );

  useEffect(() => {
    broadcastState(musicState);
  }, [musicState, broadcastState]);

  // A tick sends the bare position rather than cloning the whole state, queue
  // included, four times a second.
  useEffect(
    () =>
      progressStore.subscribe(() =>
        postToMusic({
          type: "flame:music:progress",
          progress: progressStore.get(),
        }),
      ),
    [progressStore, postToMusic],
  );

  const broadcastPartyRoster = useCallback(
    (roster: PartyRoster | null) => {
      window.postMessage({ type: "flame:party:state", roster }, "*");
      postToSplitPages({ type: "flame:party:state", roster });
    },
    [postToSplitPages],
  );

  useEffect(() => {
    broadcastPartyRoster(partyRoster);
  }, [partyRoster, broadcastPartyRoster]);

  const partyAuthHeaders = useCallback((): Record<string, string> => {
    return sessionToken
      ? {
          Authorization: `Bearer ${sessionToken}`,
          "Content-Type": "application/json",
        }
      : { "Content-Type": "application/json" };
  }, [sessionToken]);

  // The party server sends a synced command back to every member, the sender
  // included, and a sender that applied it a second time skipped two songs
  // for one "next" and queued every added song twice. Its own come back
  // carrying this.
  const [partyOrigin] = useState(() => Math.random().toString(36).slice(2));

  const relayToParty = useCallback(
    (cmd: MusicCommand) => {
      const party = partyRosterRef.current;
      if (!party) return;
      void fetch(`/api/party/${party.id}/control`, {
        method: "POST",
        headers: partyAuthHeaders(),
        body: JSON.stringify({ ...cmd, origin: partyOrigin }),
      }).catch(() => {});
    },
    [partyAuthHeaders, partyOrigin],
  );

  const leaveParty = useCallback(() => {
    const roster = partyRosterRef.current;
    partySocketRef.current?.close();
    partySocketRef.current = null;
    setPartyRoster(null);
    if (!roster) return;
    void fetch(`/api/party/${roster.id}/leave`, {
      method: "POST",
      headers: partyAuthHeaders(),
      body: "{}",
    }).catch(() => {});
  }, [partyAuthHeaders]);

  const connectPartySocket = useCallback(
    (partyId: string) => {
      partySocketRef.current?.close();
      partySocketRef.current = openLiveSocket(
        `/api/party/${partyId}/stream?token=${encodeURIComponent(sessionToken ?? "")}`,
        {
          onMessage: (raw) => {
            const data = raw as PartySyncEvent;
            if (!data?.type) return;
            if (data.type === "roster") {
              setPartyRoster({
                id: data.id,
                hostId: data.hostId,
                openControl: data.openControl,
                members: data.members,
              });
            } else if (data.type === "sync") {
              if ((data.command as { origin?: string } | undefined)?.origin === partyOrigin)
                return;
              applyMusicCommandRef.current?.(data.command);
            } else if (data.type === "position") {
              const a = audioRef.current;
              if (!a) return;
              const drift = Math.abs(a.currentTime - data.seconds);
              if (drift > POSITION_DRIFT_TOLERANCE_S)
                a.currentTime = data.seconds;
              heldRef.current = !data.playing;
              if (data.playing && a.paused) void a.play().catch(() => {});
              else if (!data.playing && !a.paused) a.pause();
            } else if (data.type === "ended") {
              partySocketRef.current?.close();
              partySocketRef.current = null;
              setPartyRoster(null);
            }
          },
        },
      );
    },
    [sessionToken, partyOrigin],
  );

  useEffect(() => {
    if (!partyRoster || partyRoster.hostId !== meIdRef.current) return;
    const interval = setInterval(() => {
      const a = audioRef.current;
      if (!a) return;
      void fetch(`/api/party/${partyRoster.id}/position`, {
        method: "POST",
        headers: partyAuthHeaders(),
        body: JSON.stringify({ seconds: a.currentTime, playing: !a.paused }),
      }).catch(() => {});
    }, PARTY_POSITION_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [partyRoster, partyAuthHeaders]);

  const createParty = useCallback(async () => {
    const s = musicStateRef.current;
    try {
      const res = await fetch("/api/party/create", {
        method: "POST",
        headers: partyAuthHeaders(),
        body: JSON.stringify({
          music: {
            current: s.current,
            queue: s.queue,
            index: s.index,
            playing: s.playing,
            progress: progressStore.get(),
            duration: s.duration,
          },
        }),
      });
      if (!res.ok) return;
      const roster: PartyRoster = await res.json();
      // The DJ is one listener's: its sets and lines do not reach a party.
      endDj();
      setPartyRoster(roster);
      connectPartySocket(roster.id);
    } catch {}
  }, [partyAuthHeaders, connectPartySocket, progressStore, endDj]);

  const joinParty = useCallback(
    async (partyId: string) => {
      try {
        const res = await fetch(`/api/party/${partyId}/join`, {
          method: "POST",
          headers: partyAuthHeaders(),
          body: "{}",
        });
        if (!res.ok) return;
        const data: PartyRoster & { music?: MusicHostState } = await res.json();
        endDj();
        setPartyRoster({
          id: data.id,
          hostId: data.hostId,
          openControl: data.openControl,
          members: data.members,
        });
        connectPartySocket(partyId);
        if (data.music?.current) {
          applyMusicCommandRef.current?.({
            type: "flame:music:play",
            track: data.music.current,
            queue: data.music.queue,
          });
        }
      } catch {}
    },
    [partyAuthHeaders, connectPartySocket, endDj],
  );

  const setPartyOpenControl = useCallback(
    (openControl: boolean) => {
      const roster = partyRosterRef.current;
      if (!roster) return;
      void fetch(`/api/party/${roster.id}/open-control`, {
        method: "POST",
        headers: partyAuthHeaders(),
        body: JSON.stringify({ openControl }),
      }).catch(() => {});
    },
    [partyAuthHeaders],
  );

  const isPartyControlAuthorized = useCallback(() => {
    const roster = partyRosterRef.current;
    if (!roster) return false;
    const myId = meIdRef.current;
    return myId != null && (roster.hostId === myId || roster.openControl);
  }, []);

  // What this player changed on its own (autoplay's and the DJ's batches,
  // Start radio, Not interested) reaches the party the way the Music page's
  // edits do: a new song as a play, anything else as the whole queue. A
  // reorder is idempotent, so a member that has already stepped to the next
  // song on its own lands in the same place.
  useEffect(() => {
    const r = relayRef.current;
    if (!r) return;
    relayRef.current = null;
    if (!partyRosterRef.current || !isPartyControlAuthorized()) return;
    // The ref: its own effect, declared first, has already caught it up.
    const { current, queue } = musicStateRef.current;
    relayToParty(
      current && current.id !== r.from
        ? { type: "flame:music:play", track: current, queue }
        : { type: "flame:music:queue-reorder", queue },
    );
  }, [musicState.queue, musicState.current?.id, relayToParty, isPartyControlAuthorized]);

  // Start radio: the song alone with songs like it after, or an artist's
  // radio. Asked for, so it runs with the autoplay setting off too.
  const startRadio = useCallback(
    async (track?: MusicTrack, artistId?: number, artist?: string) => {
      if (partyRosterRef.current && !isPartyControlAuthorized()) return;
      endDj();
      const gen = ++queueGen.current;
      if (track) {
        radioForced.current = true;
        const t = { ...track, auto: undefined };
        relayRef.current = { from: musicStateRef.current.current?.id };
        if (musicStateRef.current.current?.id === t.id)
          setMusicState((prev) => ({ ...prev, queue: [prev.current ?? t], index: 0 }));
        else loadAndPlay(t, 0, [t]);
        // Now rather than when it starts: it is already the whole queue, and
        // a song that is already playing does not start again.
        runAutoJob(gen, { queue: [t], index: 0 });
        return;
      }
      const id =
        artistId ??
        (artist ? await apiRadioFetchers.artistIdByName(artist).catch(() => null) : null);
      if (id == null || gen !== queueGen.current) return;
      const served = await fetchRadio({ seeds: [], artistId: id, limit: 25, ...tasteFilters() });
      // An older server: the artist's top songs.
      const tracks = served?.length
        ? served
        : await apiRadioFetchers.topTracks(id).catch(() => []);
      if (tracks.length === 0 || gen !== queueGen.current) return;
      const queue = tracks.map((t) => ({ ...t, auto: true }));
      // Not before the lookups: a failed one leaves the old queue playing,
      // and that must not start autoplaying with the setting off.
      radioForced.current = true;
      relayRef.current = { from: musicStateRef.current.current?.id };
      loadAndPlay(queue[0], 0, queue);
    },
    [isPartyControlAuthorized, endDj, loadAndPlay, runAutoJob],
  );

  // The DJ needs an account (its sets come from the listener's taste) and
  // stays out of parties. Its first set replaces the queue, and its line is
  // shown as the first song starts.
  const startDj = useCallback(async () => {
    if (!getSessionToken()) {
      setDj({ on: false, loading: false, line: "Sign in to have the DJ play for you." });
      return;
    }
    if (partyRosterRef.current) {
      setDj({ on: false, loading: false, line: "The DJ is off during a listening party." });
      return;
    }
    endDj();
    const run = newDjRun(musicStateRef.current.current);
    djRef.current = run;
    queueGen.current++;
    radioForced.current = false;
    setDj({ on: true, loading: true, line: null });
    const set = await nextDjSet(run).catch(() => null);
    // Stopped, or something else played, while it worked.
    if (djRef.current !== run) return;
    if (!set) {
      djRef.current = null;
      setDj({
        on: false,
        loading: false,
        line: "Play a few songs first, and I'll have a set for you.",
      });
      return;
    }
    run.lines.set(set.tracks[0].id, set.line);
    setDj({ loading: false });
    loadAndPlay(set.tracks[0], 0, set.tracks);
  }, [endDj, setDj, loadAndPlay]);

  // Not interested (-1) takes the song, or every song by the artist, out of
  // what is coming up, and skips it if it is playing. A like or an undo only
  // goes to the server.
  const giveFeedback = useCallback(
    (data: Extract<MusicCommand, { type: "flame:music:feedback" }>) => {
      void sendFeedback({ track: data.track, artist: data.artist }, data.value);
      if (data.value !== -1) return;
      // A member's edit would only split their queue from the party's.
      if (partyRosterRef.current && !isPartyControlAuthorized()) return;
      const tk = data.track ? trackKey(data.track) : null;
      const ak = data.artist ? artistKey(data.artist.name) : null;
      const hit = (t: MusicTrack) =>
        trackKey(t) === tk || (ak !== null && artistKeys(t.artist).includes(ak));
      const s = musicStateRef.current;
      const skip = !!s.current && hit(s.current);
      if (!skip && !s.queue.some((t, i) => i > s.index && hit(t))) return;
      relayRef.current = { from: s.current?.id };
      setMusicState((prev) => {
        const queue = prev.queue.filter((t, i) => i <= prev.index || !hit(t));
        const next = queue[prev.index + 1];
        if (!prev.current || !hit(prev.current) || !next) return { ...prev, queue };
        return {
          ...prev,
          queue,
          index: prev.index + 1,
          current: next,
          loading: true,
          progress: 0,
          duration: next.duration,
          streamError: null,
          loads: prev.loads + 1,
        };
      });
      // Nothing after it: it stops here, and autoplay (if on) brings the next.
      if (skip && !s.queue.some((t, i) => i > s.index && !hit(t))) {
        audioRef.current?.pause();
        if (djRef.current || radioForced.current || readSettings().musicRadio)
          extendQueue(true);
      }
    },
    [isPartyControlAuthorized, extendQueue],
  );

  const applyMusicCommand = useCallback(
    (data: MusicCommand) => {
      switch (data.type) {
        case "flame:music:play":
          console.log("[flame host] music cmd: play", data.track?.title);
          // The listener's own queue: the DJ and a started radio end, and a
          // batch fetched for the old queue is dropped.
          endDj();
          queueGen.current++;
          radioForced.current = false;
          // Its own song keeps playing for the members: only the order goes.
          if (playTrack(data.track, data.queue)) relayRef.current = { from: data.track.id };
          break;
        case "flame:music:toggle":
          togglePlay();
          break;
        case "flame:music:pause":
          heldRef.current = true;
          audioRef.current?.pause();
          break;
        case "flame:music:resume":
          heldRef.current = false;
          void audioRef.current?.play().catch(() => {});
          break;
        case "flame:music:next":
          playNext();
          break;
        case "flame:music:prev":
          playPrev();
          break;
        case "flame:music:seek":
          seek(data.seconds);
          break;
        case "flame:music:set-volume":
          setMusicVolume(data.volume);
          break;
        case "flame:music:toggle-mute":
          toggleMute();
          break;
        case "flame:music:toggle-shuffle":
          toggleShuffle();
          break;
        case "flame:music:toggle-repeat":
          toggleRepeat();
          break;
        case "flame:music:select-index":
          selectIndex(data.index);
          break;
        case "flame:music:request-state":
          broadcastState(musicStateRef.current);
          break;
        case "flame:music:queue-add":
          setMusicState((prev) => {
            // In front of autoplay's picks: what the listener chose plays
            // first, under "Next in queue". Not in a party: each member would
            // place it by its own index (and an older client appends), so
            // there it goes on the end, where everyone agrees.
            const at = partyRosterRef.current
              ? -1
              : prev.queue.findIndex((t, i) => i > prev.index && t.auto);
            const queue = [...prev.queue];
            queue.splice(at === -1 ? queue.length : at, 0, {
              ...data.track,
              auto: undefined,
            });
            return { ...prev, queue };
          });
          break;
        case "flame:music:queue-next":
          setMusicState((prev) => {
            const track = { ...data.track, auto: undefined };
            if (prev.queue.length === 0)
              return { ...prev, queue: [track], index: 0 };
            const newQueue = [...prev.queue];
            newQueue.splice(prev.index + 1, 0, track);
            return { ...prev, queue: newQueue };
          });
          break;
        case "flame:music:queue-remove":
          setMusicState((prev) => {
            const newQueue = prev.queue.filter((_, i) => i !== data.index);
            let index = prev.index;
            if (data.index < prev.index) index -= 1;
            else if (data.index === prev.index)
              index = Math.min(index, newQueue.length - 1);
            return { ...prev, queue: newQueue, index: Math.max(0, index) };
          });
          break;
        case "flame:music:queue-clear":
          endDj();
          queueGen.current++;
          radioForced.current = false;
          setMusicState((prev) => ({ ...prev, queue: [], index: 0 }));
          break;
        case "flame:music:queue-reorder":
          setMusicState((prev) => {
            const currentTrack = prev.queue[prev.index];
            const newIndex = currentTrack
              ? data.queue.findIndex((t) => t.id === currentTrack.id)
              : prev.index;
            return {
              ...prev,
              queue: data.queue,
              index: newIndex >= 0 ? newIndex : prev.index,
            };
          });
          break;
        case "flame:music:radio-start":
          void startRadio(data.track, data.artistId, data.artist);
          break;
        case "flame:music:dj-start":
          void startDj();
          break;
        case "flame:music:dj-stop":
          endDj();
          break;
        case "flame:music:feedback":
          giveFeedback(data);
          break;
      }
    },
    [
      endDj,
      startRadio,
      startDj,
      giveFeedback,
      playTrack,
      togglePlay,
      playNext,
      playPrev,
      seek,
      setMusicVolume,
      toggleMute,
      toggleShuffle,
      toggleRepeat,
      selectIndex,
      broadcastState,
    ],
  );

  const applyMusicCommandRef = useRef(applyMusicCommand);
  useEffect(() => {
    applyMusicCommandRef.current = applyMusicCommand;
  }, [applyMusicCommand]);

  // A song the playback effect would not load because nobody is signed in.
  // The queue goes the way Clear queue does it, which also ends the DJ, a
  // radio and the batch either had coming, and the Music page that is showing
  // asks for the sign-in with its own prompt.
  // ponytail: only that page asks. A play refused with none showing (Listen
  // along from a profile, the next song after a sign-out) stops and says
  // nothing; open the prompt from here if that turns out to matter.
  useEffect(() => {
    if (!musicState.refused) return;
    applyMusicCommandRef.current({ type: "flame:music:queue-clear" });
    postToMusic({ type: MUSIC_SIGN_IN_MESSAGE });
  }, [musicState.refused, postToMusic]);

  useEffect(() => {
    const handler = (e: MessageEvent) => {
      const data = e.data as (MusicCommand | PartyCommand) | undefined;
      if (!data || typeof data.type !== "string") return;

      if (data.type.startsWith("flame:party:")) {
        switch (data.type) {
          case "flame:party:create":
            void createParty();
            break;
          case "flame:party:join":
            void joinParty(data.partyId);
            break;
          case "flame:party:leave":
            leaveParty();
            break;
          case "flame:party:set-open-control":
            setPartyOpenControl(data.openControl);
            break;
          case "flame:party:request-state":
            broadcastPartyRoster(partyRosterRef.current);
            break;
          case "flame:party:open-chat": {
            const chatTab = tabs.find((t) => t.internalPath === "chat");
            if (chatTab) {
              setActiveId(chatTab.id);
              setInputVal("flame://chat");
            } else {
              openTabRef.current("flame://chat");
            }
            break;
          }
          case "flame:party:open-music": {
            const musicTab = tabs.find((t) => t.internalPath === "music");
            if (musicTab) {
              setActiveId(musicTab.id);
              setInputVal("flame://music");
            } else {
              openTabRef.current("flame://music");
            }
            break;
          }
        }
        return;
      }

      if (!data.type.startsWith("flame:music:")) return;
      const cmd = data as MusicCommand;

      const party = partyRosterRef.current;
      const gated = !!party && SYNCED_PARTY_COMMANDS.has(cmd.type);
      if (gated && !isPartyControlAuthorized()) return;

      applyMusicCommand(cmd);

      if (gated && party) {
        relayToParty(cmd);
      }
    };
    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  }, [
    applyMusicCommand,
    createParty,
    joinParty,
    leaveParty,
    setPartyOpenControl,
    broadcastPartyRoster,
    isPartyControlAuthorized,
    relayToParty,
    tabs,
  ]);

  const musicTabId = useMemo(
    () => tabs.find((t) => t.internalPath === "music")?.id,
    [tabs],
  );

  const releaseFrame = useCallback((frame?: Frame) => {
    if (!frame) return;
    // A tab on the second engine has no controller entry to take it out of.
    (frame as unknown as { dispose?: () => void }).dispose?.();
    frame.element.remove();
    const frames = scramjetRef.current?.frames;
    const index = frames?.indexOf(frame) ?? -1;
    if (index !== -1) frames?.splice(index, 1);
  }, []);

  const releaseTabFrames = useCallback(
    (id: number) => {
      releaseFrame(sjFrameRefs.current[id]);
      releaseFrame(splitSjFrameRefs.current[id]);
      delete sjFrameRefs.current[id];
      delete splitSjFrameRefs.current[id];
      delete iframeRefs.current[id];
      delete frameRetries.current[id];
      pendingFrames.current = pendingFrames.current.filter(
        (frame) => frame.id !== id,
      );
    },
    [releaseFrame],
  );

  const navigateInternalTab = useCallback(
    (id: number, path: string, url: string) => {
      releaseTabFrames(id);
      const target = routeForAddress(url);
      const meta = addressForRoute(target);
      setTabs((prev) =>
        prev.map((t) =>
          t.id === id
            ? {
                ...t,
                url: meta?.url ?? url,
                isInternal: true,
                internalPath: meta?.id ?? path,
                title: meta?.label ?? path,
                favicon: "",
              }
            : t,
        ),
      );
      const container = getContainer(id);
      if (!container) return;
      let root = internalRootRefs.current[id];
      if (!root) {
        container.innerHTML = "";
        root = createRoot(container);
        internalRootRefs.current[id] = root;
      }
      const rk = internalReloadKeys.current[id] ?? 0;
      internalNavSeq.current += 1;
      root.render(
        <InternalTabApp
          key={rk}
          tabId={id}
          target={target}
          nav={internalNavSeq.current}
          shell={shellLink}
        />,
      );
    },
    [getContainer, releaseTabFrames, shellLink],
  );

  const reloadInternalTab = useCallback(
    (id: number) => {
      const tab = tabs.find((t) => t.id === id);
      if (!tab || !tab.isInternal || !tab.internalPath) return false;
      // The address follows the tab's own router, so this is the page that is
      // showing and not the one the tab was opened on.
      const target = routeForAddress(tab.url);
      const container = getContainer(id);
      if (!container) return false;
      const nextKey = (internalReloadKeys.current[id] ?? 0) + 1;
      internalReloadKeys.current[id] = nextKey;
      let root = internalRootRefs.current[id];
      if (!root) {
        container.innerHTML = "";
        root = createRoot(container);
        internalRootRefs.current[id] = root;
      }
      root.render(
        <InternalTabApp
          key={nextKey}
          tabId={id}
          target={target}
          nav={internalNavSeq.current}
          shell={shellLink}
        />,
      );
      return true;
    },
    [tabs, getContainer, shellLink],
  );

  // External sites open as a plain iframe embed for now. Sites that
  // refuse framing get the embed's full-cover "coming soon" overlay.
  const setupEmbedFrame = useCallback(
    (id: number, url: string) => {
      const container = getContainer(id);
      if (!container) {
        // The container ref is assigned when the tab's div mounts, which can
        // land a frame or two after the tab is added to state. Returning here
        // dropped the navigation outright: the tab opened blank and only
        // recovered if you retyped the URL. Retry briefly instead.
        const attempts = (frameRetries.current[id] ?? 0) + 1;
        if (attempts > 60) {
          delete frameRetries.current[id];
          return;
        }
        frameRetries.current[id] = attempts;
        requestAnimationFrame(() => setupEmbedFrame(id, url));
        return;
      }
      delete frameRetries.current[id];

      releaseFrame(sjFrameRefs.current[id]);
      // Wiping the container orphans the internal page's React root, so going
      // back to a flame:// page rendered into a dead root and left the tab blank.
      internalRootRefs.current[id]?.unmount();
      delete internalRootRefs.current[id];
      container.innerHTML = "";

      const extensionHost = sapphireRef.current;
      const controller = scramjetRef.current;
      const UrlWatcher = urlWatcherRef.current;
      const HistoryPlugin = historyUrlPluginRef.current;
      const hasEnabledExtensions = !!extensionHost?.registry.list().some((extension) => extension.enabled);

      // Existing extensions may restore before Scramjet finishes booting. Queue
      // their first website navigation instead of silently falling back to the
      // gateway and losing extension APIs for that tab.
      if (hasEnabledExtensions && !controller) {
        pendingFrames.current = pendingFrames.current.filter((frame) => frame.id !== id);
        pendingFrames.current.push({ id, url });
        setLoading(true);
        startProxyRef.current();
        return;
      }

      // Sapphire's native content-script runtime is a Scramjet plugin. When
      // an extension is enabled, use the engine that provides isolated
      // extension contexts, background frames, chrome.* APIs, and request hooks.
      // A reverse-proxy iframe cannot provide those browser privileges.
      if (hasEnabledExtensions && controller && extensionHost && UrlWatcher && HistoryPlugin) {
        setLoading(true);
        extensionHost.notifyTabUpdated(id, { status: "loading", url });
        const iframe = document.createElement("iframe");
        iframe.className = "w-full h-full border-none bg-white";
        iframe.allowFullscreen = true;
        iframe.allow = "autoplay; fullscreen; picture-in-picture; encrypted-media; clipboard-write";
        iframe.referrerPolicy = "strict-origin-when-cross-origin";
        iframe.style.cssText = "width:100%;height:100%;border:0;display:block";
        container.appendChild(iframe);

        const updateUrl = (nextUrl: string) => {
          const loadedUrl = normalizeEmbedUrl(nextUrl);
          if (!loadedUrl) return;
          recordBrowsingVisit(loadedUrl);
          setTabs((prev) => prev.map((tab) =>
            tab.id !== id ? tab : {
              ...tab,
              url: loadedUrl,
              favicon: getFavicon(loadedUrl),
              title: safeHostname(loadedUrl),
              isInternal: false,
            },
          ));
          if (activeIdRef.current === id) setInputVal(loadedUrl);
          extensionHost.notifyTabUpdated(id, { status: "complete", url: loadedUrl });
        };

        const frame = controller.createFrame(iframe, {
          plugins: [
            new UrlWatcher((nextUrl: string) => updateUrl(nextUrl)),
            new HistoryPlugin(),
            extensionHost.createPlugin(id),
          ],
        });
        iframe.addEventListener("load", () => setLoading(false), { once: true });
        fadeFrameInOnLoad(iframe);
        frame.go(url);
        sjFrameRefs.current[id] = frame;
        iframeRefs.current[id] = iframe;
        return;
      }

      // Keep the selected gateway for ordinary browsing when no extensions
      // are enabled. It is a lightweight reverse proxy, not an extension runtime.
      const handle = mountEmbedFrame(container, url, {
        onLoading: () => setLoading(true),
        onLoaded: (loadedUrl) => {
          recordBrowsingVisit(loadedUrl);
          setTabs((prev) =>
            prev.map((t) =>
              t.id !== id
                ? t
                : {
                    ...t,
                    url: loadedUrl,
                    favicon: getFavicon(loadedUrl),
                    title: safeHostname(loadedUrl),
                    isInternal: false,
                  },
            ),
          );
          setLoading(false);
          if (activeId === id) setInputVal(loadedUrl);
          sapphireRef.current?.notifyTabUpdated(id, {
            status: "complete",
            url: loadedUrl,
          });
        },
        onBlocked: () => setLoading(false),
        onPopup: (popupUrl) => popupEvents.emit(popupUrl),
      });
      fadeFrameInOnLoad(handle.element);
      sjFrameRefs.current[id] = handle as unknown as Frame;
      iframeRefs.current[id] = handle.element;
    },
    [getContainer, activeId, releaseFrame],
  );

  const startProxy = useCallback(() => {
    if (scramjetRef.current || proxyBootRef.current) return;
    proxyBootRef.current = ensureProxyScripts()
      .then(() =>
        Promise.all([
          import("./lib/proxy/boot"),
          import("@mercuryworkshop/scramjet-utils"),
          import("./lib/riptide/HistoryUrlPlugin"),
        ]),
      )
      .then(async ([proxy, utils, historyUrl]) => {
        urlWatcherRef.current = utils.UrlWatcherPlugin;
        historyUrlPluginRef.current = historyUrl.HistoryUrlPlugin;
        // With no extension installed this is the first thing to ask for
        // Sapphire, so it downloads alongside the boot rather than after it.
        const [scramjet, extensionHost] = await Promise.all([
          proxy.bootControllerWithRetry(),
          ensureSapphireRef.current(),
        ]);
        // Frames are queued until here, so Sapphire is always loaded before the
        // first one asks it for a plugin. Setting the ref is what stops the
        // queueing, so it waits for Sapphire too.
        scramjetRef.current = scramjet;
        extensionHost.attachController(scramjet);
        const queued = pendingFrames.current;
        pendingFrames.current = [];
        for (const frame of queued) setupEmbedFrame(frame.id, frame.url);
        return scramjet;
      })
      .catch((err) => {
        proxyBootRef.current = null;
        console.error("[flame] proxy init failed:", err);
        setProxyError(
          err instanceof Error ? err.message : "The proxy failed to start.",
        );
        throw err;
      });
    void proxyBootRef.current.catch(() => {});
  }, [setupEmbedFrame]);
  startProxyRef.current = startProxy;

  const setupExtensionNewTabFrame = useCallback(
    (id: number, extId: string, page: string) => {
      if (!sapphireRef.current) return;
      const container = getContainer(id);
      if (!container) {
        // The container ref is assigned when the tab's div mounts, which can
        // land a frame or two after the tab is added to state. Returning here
        // dropped the navigation outright: the tab opened blank and only
        // recovered if you retyped the URL. Retry briefly instead.
        const attempts = (frameRetries.current[id] ?? 0) + 1;
        if (attempts > 60) {
          delete frameRetries.current[id];
          return;
        }
        frameRetries.current[id] = attempts;
        requestAnimationFrame(() => setupExtensionNewTabFrame(id, extId, page));
        return;
      }
      delete frameRetries.current[id];

      internalRootRefs.current[id]?.unmount();
      delete internalRootRefs.current[id];
      container.innerHTML = "";

      const iframe = document.createElement("iframe");
      iframe.className = "w-full h-full border-none bg-white";
      fadeFrameInOnLoad(iframe);
      container.appendChild(iframe);
      iframeRefs.current[id] = iframe;

      void sapphireRef.current.mountNewTabPage(iframe, extId, page, id);
    },
    [getContainer],
  );

  useEffect(() => {
    // Keep page-requested popups in the current Flame tab rather than
    // creating another tab, including modifier-key popup requests.
    return popupEvents.subscribe((url) => {
      navigateTabRef.current(url, activeIdRef.current);
    });
  }, []);

  const openTabRef = useRef<(url?: string) => void>(() => {});

  const openTab = useCallback(
    (url?: string) => {
      // No address is a new tab (+, Ctrl+T, the tab menu): Browser in
      // Flame, so it opens with the address bar showing. Home stays the
      // launch page and its sidebar entry. Fern's new-tab page is Home.
      const isNewTab = url === undefined;
      let resolved = resolveUrl(
        url ?? `${SCHEME}home`,
      );
      // flame://settings is the modal, not a page. As the launch URL
      // (/?w=flame://settings) it still needs a tab underneath it. Fern's is
      // a page with a route and opens like any other.
      if (!__FERN__ && isInternal(resolved) && getInternalPath(resolved) === "settings") {
        setSettingsOpen(true);
        if (tabsRef.current.length > 0) return;
        resolved = `${SCHEME}home`;
      }
      // Fern's sign-in dialog gets the same treatment as the settings modal.
      if (
        __FERN_SHELL__ &&
        isInternal(resolved) &&
        getInternalPath(resolved) === "login"
      ) {
        setSignIn(signInMode(resolved));
        if (tabsRef.current.length > 0) return;
        resolved = `${SCHEME}home`;
      }
      const internal = isInternal(resolved);
      const path = internal ? getInternalPath(resolved) : "";
      const meta = internal ? addressForRoute(routeForAddress(resolved)) : null;

      // An extension's new-tab override still wins on a new tab, even
      // though Flame's own new tab is Browser now; picking Browser in the
      // sidebar by name is not a new tab and is never overridden.
      const newTabOverride =
        path === "home" || isNewTab
          ? sapphireRef.current?.getNewTabOverride()
          : null;

      const id = tabIdCounter++;
      const newTab: Tab = {
        id,
        title: newTabOverride
          ? "New Tab"
          : internal
            ? (meta?.label ?? path)
            : resolved
              ? safeHostname(resolved)
              : "New Tab",
        favicon: internal ? "" : resolved ? getFavicon(resolved) : "",
        url: resolved,
        isInternal: internal && !newTabOverride,
        internalPath: internal && !newTabOverride ? path : undefined,
        extNewTab: newTabOverride ?? undefined,
      };

      setTabs((prev) => [...prev, newTab]);
      setActiveId(id);
      setInputVal(resolved);
      sapphireRef.current?.notifyTabCreated(id);

      if (newTabOverride) {
        requestAnimationFrame(() => {
          setupExtensionNewTabFrame(
            id,
            newTabOverride.extId,
            newTabOverride.page,
          );
        });
      } else if (!internal) {
        requestAnimationFrame(() => {
          setupEmbedFrame(id, resolved);
        });
      }
    },
    [setupEmbedFrame, setupExtensionNewTabFrame],
  );

  openTabRef.current = openTab;

  const navigateTab = useCallback(
    (raw: string, tabId?: number) => {
      const id = tabId ?? activeId;
      const url = resolveUrl(raw);
      if (!url) return;

      if (isInternal(url)) {
        const path = getInternalPath(url);
        if (!__FERN__ && path === "settings") {
          setSettingsOpen(true);
          return;
        }
        if (__FERN_SHELL__ && path === "login") {
          setSignIn(signInMode(url));
          return;
        }
        if (path === "music" || path === "games") recordSection(path);
        navigateInternalTab(id, path, url);
        if (id === activeId) setInputVal(url);
        return;
      }

      recordWebsite(url);
      setInputVal(url);
      setLoading(true);
      setTabs((prev) =>
        prev.map((t) =>
          t.id === id
            ? {
                ...t,
                url,
                isInternal: false,
                // Sidebar and chat/music lookups match tabs by internalPath alone,
                // so a stale one made them refocus this external page.
                internalPath: undefined,
                favicon: getFavicon(url),
                title: safeHostname(url),
              }
            : t,
        ),
      );
      sapphireRef.current?.notifyTabUpdated(id, { status: "loading", url });

      const existing = sjFrameRefs.current[id];
      if (existing) {
        existing.go(url);
      } else {
        requestAnimationFrame(() => {
          setupEmbedFrame(id, url);
        });
      }
    },
    [activeId, navigateInternalTab, setupEmbedFrame],
  );

  const initialized = useRef(false);

  const tabsRef = useRef<Tab[]>(tabs);
  tabsRef.current = tabs;
  const activeIdRef = useRef<number>(activeId);
  activeIdRef.current = activeId;
  const closeTabRef = useRef<(id: number) => void>(() => {});
  const navigateTabRef = useRef<(url: string, tabId?: number) => void>(
    () => {},
  );
  navigateTabRef.current = navigateTab;

  const sapphireRef = useRef<Sapphire | null>(null);
  const [sapphire, setSapphire] = useState<Sapphire | null>(null);
  const buildSapphire = (SapphireCtor: typeof Sapphire) => {
    return new SapphireCtor({
      host: {
        getTabId: (win) => {
          for (const [idStr, iframe] of Object.entries(iframeRefs.current)) {
            if (iframe.contentWindow === win) return Number(idStr);
          }
          return null;
        },
        getTab: (tabId) => {
          const t = tabsRef.current.find((tab) => tab.id === tabId);
          if (!t) return null;
          return {
            id: t.id,
            windowId: 1,
            url: t.url,
            title: t.title,
            active: t.id === activeIdRef.current,
          };
        },
        // Internal pages (flame://home) stay listed, as chrome://newtab does in
        // Chrome. Hiding them left tabs.query({active:true}) empty on the home
        // page, which hung popups (Tampermonkey's never got past its spinner).
        getAllTabs: () =>
          tabsRef.current.map((t) => ({
            id: t.id,
            windowId: 1,
            url: t.url,
            title: t.title,
            active: t.id === activeIdRef.current,
          })),
        getActiveTabId: () => activeIdRef.current,
        getTabWindow: (tabId) =>
          iframeRefs.current[tabId]?.contentWindow ?? null,
        navigateTab: (tabId, url) => {
          if (tabId === null) openTabRef.current(url);
          else navigateTabRef.current(url, tabId);
        },
        // The proxy boots lazily in Flame; extension backgrounds and popups need
        // it, so start it as soon as Sapphire asks (installed extension, popup).
        ensureController: () => startProxyRef.current(),
        // tabs.create needs the new tab's id back, not just a navigation.
        createTab: (url) => {
          const next = tabIdCounter;
          openTabRef.current(url);
          // flame://settings opens the modal instead of a tab.
          return tabIdCounter > next ? next : activeIdRef.current;
        },
        closeTab: (tabId) => closeTabRef.current(tabId),
        reloadTab: (tabId) => sjFrameRefs.current[tabId]?.reload(),
        activateTab: (tabId) => setActiveId(tabId),
        goBack: (tabId) => sjFrameRefs.current[tabId]?.back(),
        goForward: (tabId) => sjFrameRefs.current[tabId]?.forward(),
        requestPermissions: (extId, permissions, origins) => {
          const name =
            sapphireRef.current?.registry.get(extId)?.manifest.name ??
            "An extension";
          return confirmDialog({
            title: "Extension permissions",
            message: `${name} wants: ${[...permissions, ...origins].join(", ")}`,
            confirmText: "Allow",
          });
        },
        openExtensionTab: (extId, page, tabId) => {
          if (shouldSuppressExtensionTabs()) return;
          if (tabId !== null) {
            setTabs((prev) =>
              prev.map((t) =>
                t.id === tabId
                  ? {
                      ...t,
                      isInternal: false,
                      internalPath: undefined,
                      extNewTab: { extId, page },
                    }
                  : t,
              ),
            );
            requestAnimationFrame(() =>
              setupExtensionNewTabFrame(tabId, extId, page),
            );
            return;
          }
          const id = tabIdCounter++;
          const newTab: Tab = {
            id,
            title: "Extension",
            favicon: "",
            url: "",
            isInternal: false,
            extNewTab: { extId, page },
          };
          setTabs((prev) => [...prev, newTab]);
          setActiveId(id);
          sapphireRef.current?.notifyTabCreated(id);
          requestAnimationFrame(() =>
            setupExtensionNewTabFrame(id, extId, page),
          );
        },
        showNotification: (title, message) => {
          console.log(`[sapphire] ${title}: ${message}`);
        },
      },
    });
  };
  const sapphireLoadRef = useRef<Promise<Sapphire> | null>(null);
  ensureSapphireRef.current = () => {
    sapphireLoadRef.current ??= ensureProxyScripts()
      .then(() => import("@x8r/sapphire/src/sapphire"))
      .then(({ Sapphire: SapphireCtor }) => {
        const instance = buildSapphire(SapphireCtor);
        sapphireRef.current = instance;
        window.__flameSapphire = instance;
        setSapphire(instance);
        // Started here, not by the idle check below: with nothing installed
        // that check never loads Sapphire, and the Extensions page and the
        // proxy boot would be handed an instance that was never started.
        void instance
          .init()
          .catch((err) => console.error("[flame] sapphire init failed:", err));
        return instance;
      })
      .catch((err) => {
        sapphireLoadRef.current = null;
        throw err;
      });
    return sapphireLoadRef.current;
  };

  useEffect(() => {
    if (activeId === -1) return;
    sapphireRef.current?.notifyTabActivated(activeId);
  }, [activeId]);

  // A selection left in a tab that is now hidden is paid for on every later
  // frame: the engine re-anchors it at each style update by walking on from
  // it to the next node that is drawn, which is the rest of the hidden page
  // (three quarters of the main thread with the games grid behind, measured).
  // A click on plain text leaves one. It goes on a tab switch, unless the
  // caret is in a field: a new tab puts it in the address bar.
  useEffect(() => {
    const at = deepActiveElement();
    if (at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement) return;
    if (at instanceof HTMLElement && at.isContentEditable) return;
    window.getSelection()?.removeAllRanges();
  }, [activeId]);

  // Sapphire and the proxy scripts it needs are several hundred KB, fetched on
  // every visit when this loaded it unconditionally. With nothing installed it
  // now waits for something to ask: the Extensions page, or the proxy boot.
  const startExtensions = useCallback(
    () =>
      void hasInstalledExtensions()
        .then((installed) => (installed ? ensureSapphireRef.current() : null))
        .catch((err) => console.error("[flame] sapphire load failed:", err)),
    [],
  );

  // A pull lands after the idle check and can restore extension rows the check
  // did not see, so ask again. Nothing happens if Sapphire has loaded by then.
  useEffect(() => {
    window.addEventListener(CLOUD_SAVE_RESTORED, startExtensions);
    return () =>
      window.removeEventListener(CLOUD_SAVE_RESTORED, startExtensions);
  }, [startExtensions]);

  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;

    // Opened before the await, not after it. The service worker can take ten
    // seconds or more to start (it competes with the app bundle for the main
    // thread), and this used to be the last statement in the chain — so the
    // whole shell sat blank for that entire time. Nothing here needs the proxy:
    // the default launch URL is internal (flame://home) and renders as a React
    // route, and an external one queues its frame via setupEmbedFrame until
    // the controller shows up.
    openTab(launchUrl);
    // The launch address has done its job. Left where it is, the address bar
    // spells out the page being proxied for as long as the tab stays open.
    if (readLaunch(searchParams) !== null) {
      setSearchParams(clearLaunch, { replace: true });
    }

    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(startExtensions, { timeout: 3000 });
    } else {
      setTimeout(startExtensions, 500);
    }
  }, [launchUrl, openTab, startExtensions, searchParams, setSearchParams]);

  useEffect(() => {
    tabs.forEach((tab) => {
      if (!tab.isInternal || !tab.internalPath) return;
      if (internalRootRefs.current[tab.id]) return;
      const container = getContainer(tab.id);
      if (!container) return;
      navigateInternalTab(tab.id, tab.internalPath, tab.url);
    });
  }, [tabs, navigateInternalTab, getContainer]);

  const reorderTab = useCallback((fromId: number, toId: number) => {
    if (fromId === toId) return;
    setTabs((prev) => {
      const fromIdx = prev.findIndex((t) => t.id === fromId);
      const toIdx = prev.findIndex((t) => t.id === toId);
      if (fromIdx === -1 || toIdx === -1) return prev;
      const next = prev.slice();
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      return next;
    });
  }, []);

  const closeTab = useCallback(
    (id: number, e?: React.MouseEvent) => {
      e?.stopPropagation();
      if (tabs.length <= 1 || !tabs.some((tab) => tab.id === id)) return;
      sapphireRef.current?.notifyTabRemoved(id);
      releaseTabFrames(id);
      internalRootRefs.current[id]?.unmount();
      delete internalRootRefs.current[id];
      setSplits((prev) => {
        const next = { ...prev };
        delete next[id];
        Object.keys(next).forEach((k) => {
          if (next[Number(k)] === id) delete next[Number(k)];
        });
        return next;
      });
      setTabs((prev) => {
        const idx = prev.findIndex((t) => t.id === id);
        const next = prev.filter((t) => t.id !== id);
        delete frameContainerRefs.current[id];
        delete splitFrameContainerRefs.current[id];
        delete internalReloadKeys.current[id];
        setActiveId((cur) => {
          if (cur !== id) return cur;
          return next[Math.max(0, idx - 1)]?.id ?? next[0]?.id ?? -1;
        });
        return next;
      });
    },
    [tabs, releaseTabFrames],
  );
  closeTabRef.current = closeTab;

  // Fern has no login page in a tab. A page that sends its own router there
  // (Chat, Profile, Reset) never passes openTab or navigateTab, so its route
  // report ends up here: the dialog opens, and the tab is closed or sent on to
  // the new-tab page. Either way it reports no login route again, so nothing
  // loops.
  useEffect(() => {
    if (!__FERN_SHELL__) return;
    onLoginRoute = (tabId, url, canBack) =>
      // After the pass of effects that reported, not inside it, for two
      // reasons. The tab's navigator is not there yet: useNavigate hands back
      // a new function for each pathname, so the effect that registers it has
      // just dropped the old one and runs after the one that reports. And
      // React will not unmount a root from inside that root's own effects. A
      // commit's effects all run in one synchronous pass, so by the time a
      // microtask runs the registration has happened.
      queueMicrotask(() => {
        const open = tabsRef.current;
        const from = open.find((t) => t.id === tabId);
        // The tab may have closed or left for a proxied site in between.
        if (!from?.isInternal) return;
        // Not Reset: once signed in there is nothing left to do on it.
        if (from.internalPath !== "reset")
          signInReturn = { tabId, url: from.url };
        setSignIn(signInMode(url));
        // A tab opened for this page has nothing to go back to and nothing
        // else to show, so it goes: parked on the new-tab page it was one
        // more tab for every press of the link. Not a tab that has been
        // remounted: a sign-out reloads every tab, which empties its history,
        // and that is a tab the user was sitting on.
        const fresh = !canBack && !internalReloadKeys.current[tabId];
        if (fresh && open.length > 1) closeTabRef.current(tabId);
        // A replace: no login entry is left for Back to land on.
        else tabNavigators.current[tabId]?.("/h", { replace: true });
      });
    return () => {
      onLoginRoute = null;
    };
  }, []);

  const duplicateTab = useCallback(
    (id: number) => {
      const tab = tabs.find((t) => t.id === id);
      if (!tab) return;
      openTab(tab.url);
    },
    [tabs, openTab],
  );

  const closeOtherTabs = useCallback(
    (id: number) => {
      tabs.forEach((t) => {
        if (t.id !== id) {
          releaseTabFrames(t.id);
          internalRootRefs.current[t.id]?.unmount();
          delete internalRootRefs.current[t.id];
        }
      });
      setTabs((prev) => {
        const keep = prev.filter((t) => t.id === id);
        prev.forEach((t) => {
          if (t.id !== id) {
            delete frameContainerRefs.current[t.id];
            delete splitFrameContainerRefs.current[t.id];
          }
        });
        return keep;
      });
      setActiveId(id);
      setSplits({});
    },
    [tabs, releaseTabFrames],
  );

  useEffect(() => {
    if (splitId === null) return;
    const tab = tabs.find((t) => t.id === splitId);
    if (!tab) return;

    const container = splitFrameContainerRefs.current[splitId];
    if (!container || container.children.length > 0) return;

    if (tab.isInternal) {
      container.innerHTML = "";
      const iframe = document.createElement("iframe");
      // The same route and query the main pane renders: the internal id is
      // not always the route (launcher is /l).
      iframe.src = appUrl(routeForAddress(tab.url));
      iframe.className = "w-full h-full border-none bg-(--bg)";
      iframe.allowFullscreen = true;
      iframe.allow = "autoplay";
      fadeFrameInOnLoad(iframe);
      container.appendChild(iframe);
    } else if (tab.url) {
      container.innerHTML = "";
      const handle = mountEmbedFrame(container, tab.url);
      fadeFrameInOnLoad(handle.element);
      splitSjFrameRefs.current[splitId] = handle as unknown as Frame;
    }
  }, [splitId, activeId, tabs]);

  useEffect(() => {
    const splitIds = new Set(Object.values(splits));
    for (const [id, frame] of Object.entries(splitSjFrameRefs.current)) {
      if (splitIds.has(Number(id))) continue;
      releaseFrame(frame);
      delete splitSjFrameRefs.current[Number(id)];
    }
  }, [splits, releaseFrame]);

  useEffect(
    () => () => {
      for (const frame of Object.values(sjFrameRefs.current))
        releaseFrame(frame);
      for (const frame of Object.values(splitSjFrameRefs.current))
        releaseFrame(frame);
      pendingFrames.current = [];
    },
    [releaseFrame],
  );

  const handleSaveBookmark = useCallback((bm: BookmarkEntry) => {
    setBookmarks((prev) => {
      const next = [...prev, bm];
      saveBookmarks(next);
      return next;
    });
    setBookmarkModal(null);
  }, []);

  const removeBookmark = useCallback((idx: number) => {
    setBookmarks((prev) => {
      const next = prev.filter((_, i) => i !== idx);
      saveBookmarks(next);
      return next;
    });
  }, []);

  const handleBack = () =>
    activeTab?.isInternal
      ? tabNavigators.current[activeId]?.(-1)
      : sjFrameRefs.current[activeId]?.back();
  const handleForward = () =>
    activeTab?.isInternal
      ? tabNavigators.current[activeId]?.(1)
      : sjFrameRefs.current[activeId]?.forward();
  const handleRefresh = useCallback(() => {
    setLoading(true);
    // Pages read the shared identity instead of fetching their own, so Reload
    // has to drop it or a role or profile change would outlive the reload.
    if (tabsRef.current.find((t) => t.id === activeId)?.isInternal) refreshMe();
    if (reloadInternalTab(activeId)) {
      setLoading(false);
      return;
    }
    sjFrameRefs.current[activeId]?.reload();
  }, [activeId, reloadInternalTab]);

  const handlePopout = () => {
    const url = activeTab?.url;
    if (!url) return;
    // External pages are plain embeds, so popping out just opens the site
    // itself; internal pages reopen through the shell launch URL.
    const target = isInternal(url) ? appUrl(`/?${launchQuery(url)}`) : url;
    window.open(target, "_blank");
  };

  // An internal page has no frame of its own, and its container cannot go
  // fullscreen in its place: dialogs and portals render at the app root,
  // outside it, so one opened there was invisible and still blocked the page.
  // The whole document goes fullscreen instead, and the active tab is laid
  // over the shell chrome for as long as it lasts.
  const [pageFullscreen, setPageFullscreen] = useState(false);
  const handleFullscreen = () => {
    const frame = sjFrameRefs.current[activeId]?.element;
    if (frame) {
      void frame.requestFullscreen();
      return;
    }
    void document.documentElement
      .requestFullscreen()
      .then(() => setPageFullscreen(true))
      .catch(() => {});
  };
  useEffect(() => {
    const onChange = () => {
      if (!document.fullscreenElement) setPageFullscreen(false);
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const isSecure =
    activeTab?.url?.startsWith("https://") || activeTab?.isInternal;
  const displayUrl = activeTab?.url ?? "";

  const activeInternalPath = activeTab?.isInternal
    ? activeTab.internalPath
    : null;
  // Home shows no shell bars at all: the tabs strip, the address/toolbar
  // row and the bookmarks row under it only appear on Browser and every
  // other page. The sidebar stays, so navigation is still there. Split
  // view keeps the bars, since the other pane still needs them.
  const hideTopBar = false;
  // Back and Forward walk a proxied frame's history, or an internal tab's own
  // router. That one says whether it has anywhere to go, so there they are
  // shown disabled rather than silently doing nothing.
  const cannotGoBack =
    !activeTab || (activeTab.isInternal && !activeTab.canBack);
  const cannotGoForward =
    !activeTab || (activeTab.isInternal && !activeTab.canForward);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Music has a Ctrl+K of its own (songs and player commands), which
      // stays while its tab is in front; both opening at once fought over
      // the focus.
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && activeInternalPath !== "music") {
        e.preventDefault();
        setPalette((p) => (p === "open" ? "closed" : "open"));
      }
      if (e.ctrlKey && e.key.toLowerCase() === "h") {
        e.preventDefault();
        navigateTab(`${SCHEME}history`);
      }
      if (e.ctrlKey && e.key === "t") {
        e.preventDefault();
        openTab();
      }
      if (e.ctrlKey && e.key === "w") {
        e.preventDefault();
        closeTab(activeId);
      }
      if (e.ctrlKey && e.key === "l") {
        e.preventDefault();
        urlInputRef.current?.focus();
        urlInputRef.current?.select();
      }
      if (e.ctrlKey && e.key === "r") {
        e.preventDefault();
        handleRefresh();
      }
      if (e.ctrlKey && e.key === "Tab") {
        e.preventDefault();
        setTabs((prev) => {
          const idx = prev.findIndex((t) => t.id === activeId);
          const next = prev[(idx + 1) % prev.length];
          if (next) {
            setActiveId(next.id);
            setInputVal(
              next.isInternal ? `${SCHEME}${next.internalPath}` : next.url,
            );
          }
          return prev;
        });
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [activeId, activeInternalPath, openTab, handleRefresh, closeTab, navigateTab]);

  useEffect(() => {
    window.__flameNavigate = (url: string) => navigateTab(url);
    return () => {
      delete window.__flameNavigate;
    };
  }, [navigateTab]);

  useEffect(() => {
    window.__flameOpenTab = (url: string) => openTab(url);
    return () => {
      delete window.__flameOpenTab;
    };
  }, [openTab]);

  useEffect(() => {
    window.__flameOpenInBrowser = (raw: string) => {
      const url = resolveUrl(raw);
      if (!url) return;
      const path = isInternal(url) ? getInternalPath(url) : null;
      // Settings (and Fern's sign-in) are dialogs over the current tab, not
      // pages to send to Browser; navigateTab already opens them as such.
      if (
        (!__FERN__ && path === "settings") ||
        (__FERN_SHELL__ && path === "login")
      ) {
        navigateTab(raw);
        return;
      }
      const browserTab = tabsRef.current.find(
        (t) => t.internalPath === "browser",
      );
      if (path === "browser") {
        if (browserTab) {
          setActiveId(browserTab.id);
          setInputVal(`${SCHEME}browser`);
        } else openTab(url);
        return;
      }
      if (browserTab) {
        setActiveId(browserTab.id);
        navigateTab(url, browserTab.id);
      } else {
        // No Browser tab yet: a fresh tab at the target is the Browser
        // section showing it, and Home is untouched either way.
        openTab(url);
      }
    };
    return () => {
      delete window.__flameOpenInBrowser;
    };
  }, [navigateTab, openTab]);

  // Login fires this after storing a token, Profile and Chat after removing
  // it. Everything here keyed on sessionToken (staff entries, the email
  // banner, the party socket, cloud save) used to stay as it was until a
  // manual reload. Internal tabs are separate React roots that read the token
  // as they mount, hence the reload.
  useEffect(() => {
    const onSession = () => {
      const token = getSessionToken();
      refreshMe();
      // Before the state changes: the leave request is signed with the token
      // this render still holds. Nothing else closes the party socket.
      if (!token) leaveParty();
      setSessionToken(token);
      // Whichever shell drew the sign-in dialog, signing in is what closes it.
      if (__FERN_SHELL__ && token) setSignIn(null);
      for (const t of tabsRef.current) {
        if (t.internalPath !== "login" && t.internalPath !== "reset") {
          reloadInternalTab(t.id);
          continue;
        }
        // A form that is already up stays up on a sign-out. On a sign-in this
        // tab is the form that did it, and Login is already routing it onward:
        // a reload would put the form back up. With no ?next it lands on the
        // profile, so the tab is renamed to match.
        if (token && !new URLSearchParams(getInternalQuery(t.url)).has("next"))
          navigateTabRef.current("flame://profile", t.id);
      }
      // Fern: the page whose redirect opened the dialog. In the tab that asked
      // for it while that one still sits on the new-tab page it was sent to,
      // or else in a new one.
      const back = __FERN_SHELL__ && token ? signInReturn : null;
      if (back) {
        signInReturn = null;
        const parked = tabsRef.current.some(
          (t) => t.id === back.tabId && t.internalPath === "home",
        );
        if (parked) {
          navigateTabRef.current(back.url, back.tabId);
          setActiveId(back.tabId);
        } else openTabRef.current(back.url);
      }
    };
    window.addEventListener("flame:session", onSession);
    return () => window.removeEventListener("flame:session", onSession);
  }, [reloadInternalTab, leaveParty]);

  // Once a day, so a device whose fingerprint changed shape is on record
  // before its next sign-in. Here and not in a tab: one report per page.
  useEffect(() => {
    if (sessionToken) void syncDevice();
    // The browser check rides along, signed in or not: a site shows it on a
    // browser's first load of the day, a CDN copy once after an update.
    void syncCheck();
  }, [sessionToken]);

  // Park Sapphire where the detached flame://extensions page can reach it.
  // The instance is set by ensureSapphire once it has loaded.
  useEffect(() => {
    window.__flameLoadSapphire = () => void ensureSapphireRef.current().catch(() => {});
    return () => {
      delete window.__flameSapphire;
      delete window.__flameLoadSapphire;
    };
  }, []);
  // Recreate open website tabs after extension install/enable/disable. With an
  // enabled extension, setupEmbedFrame selects Sapphire inside Scramjet instead
  // of injecting privileged scripts into a cross-origin gateway iframe.
  useEffect(() => {
    const refresh = () => {
      const openSites = tabsRef.current.filter((tab) =>
        !tab.isInternal && /^https?:\\/\\//i.test(tab.url),
      );
      for (const tab of openSites) setupEmbedFrame(tab.id, tab.url);
    };
    window.__flameRefreshExtensionScripts = refresh;
    return () => {
      delete window.__flameRefreshExtensionScripts;
    };
  }, [setupEmbedFrame]);
  // The strip scrolls, so a tab opened or picked from elsewhere can sit off its
  // end. Waits out the new tab's width spring: until then it is 0 wide and
  // there is nothing to scroll to.
  useEffect(() => {
    const timer = setTimeout(() => {
      tabStripRef.current
        ?.querySelector("[data-active-tab]")
        ?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
    }, 300);
    return () => clearTimeout(timer);
  }, [activeId]);

  // What can move a tab. Without a layoutDependency framer re-measures every
  // tab on every App render, and App renders for reasons unrelated to the strip.
  const tabStripKey = `${tabs.map((t) => t.id)}|${activeId}|${JSON.stringify(splits)}`;

  const toggleSplit = () => {
    if (splitId !== null) {
      setSplits((prev) => {
        const next = { ...prev };
        delete next[activeId];
        return next;
      });
      return;
    }
    if (splitPicking) {
      setSplitPicking(false);
      return;
    }
    const other = tabs.find((t) => t.id !== activeId);
    if (other) setSplitPicking(true);
    else {
      const nextId = tabIdCounter;
      openTab();
      setSplits((prev) => ({
        ...prev,
        [activeId]: nextId,
      }));
    }
  };

  const splitTab = (id: number) => {
    // The tab menu calls this for "Remove split" as well, and it only ever
    // made one. The same update toggleSplit removes with.
    if (splits[id] !== undefined) {
      setSplits((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      return;
    }
    const other = tabs.find((t) => t.id !== id);
    if (other) setSplits((prev) => ({ ...prev, [id]: other.id }));
    else {
      const nextId = tabIdCounter;
      openTab();
      setSplits((prev) => ({ ...prev, [id]: nextId }));
    }
  };

  // Panes are stacked absolutely, so their order in the DOM shows nowhere, but
  // an iframe that is moved in the DOM reloads. Kept in creation order, a tab
  // dragged along the strip keeps its page.
  const paneTabs = [...tabs].sort((x, y) => x.id - y.id);

  // The live tab DOM: a React root or a proxied iframe per tab. Both shells
  // render this one element, in one place that never changes, because moving
  // it or swapping what is above it remounts every tab. Only the background
  // differs: Fern's content panel is a step up from its frame.
  const panes = (
    <div
      ref={splitContainerRef}
      className={`relative flex-1 ${__FERN__ ? "bg-(--bg-1)" : "bg-(--bg)"} overflow-hidden min-h-0 flex`}
    >
      <div
        className="relative overflow-hidden min-h-0 min-w-0 transition-[width] duration-150"
        style={{ width: splitId !== null ? `${splitPct}%` : "100%" }}
      >
        {paneTabs.map((tab) => (
          <div
            key={tab.id}
            // Fullscreen: fixed lifts the tab over the shell chrome but
            // stays under dialogs (z-50 and up). Most pages paint no
            // background of their own, and the -base name is the solid
            // colour: --bg is translucent under glass.
            className={`${tab.id === activeId && pageFullscreen ? "fixed z-40 bg-(--bg-base)" : "absolute"} inset-0 ${tab.id === activeId ? "block animate-[tabFadeIn_180ms_ease-out]" : "hidden"}`}
          >
            <div
              ref={(el) => {
                frameContainerRefs.current[tab.id] = el;
              }}
              className="w-full h-full overflow-y-auto overflow-x-hidden"
              style={{ contain: "layout" }}
            />
          </div>
        ))}
      </div>

      {splitId !== null && (
        <>
          <div
            onMouseDown={onDividerMouseDown}
            className="shrink-0 w-px bg-(--border-4) hover:bg-(--accent) active:bg-(--accent) cursor-col-resize transition-colors relative z-10"
          />
          <div className="relative overflow-hidden min-h-0 min-w-0 flex-1">
            {paneTabs.map((tab) => (
              <div
                key={tab.id}
                className={`absolute inset-0 ${tab.id === splitId ? "block" : "hidden"}`}
              >
                <div
                  ref={(el) => {
                    splitFrameContainerRefs.current[tab.id] = el;
                  }}
                  className="w-full h-full overflow-y-auto overflow-x-hidden"
                  style={{ contain: "layout" }}
                />
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );

  // What a shell draws from. Flame's chrome below reads these names straight
  // from this scope; Fern's (src/v2/Shell.tsx) gets them through this object,
  // which is new on every render, as the inline JSX is.
  const shell: Shell = {
    tabs,
    activeId,
    activeTab,
    activeInternalPath,
    setActiveId,
    openTab,
    closeTab,
    duplicateTab,
    closeOtherTabs,
    reorderTab,
    draggingTabId,
    setDraggingTabId,
    tabStripRef,
    tabStripKey,
    setContextMenu,
    navigateTab,
    handleBack,
    handleForward,
    handleRefresh,
    cannotGoBack,
    cannotGoForward,
    loading,
    inputVal,
    setInputVal,
    inputFocused,
    setInputFocused,
    urlInputRef,
    displayUrl,
    isSecure,
    bookmarks,
    setBookmarkModal,
    removeBookmark,
    getFavicon,
    getBookmarkLabel,
    musicState,
    progressStore,
    togglePlay,
    playNext,
    playPrev,
    musicTabId,
    sapphire,
    splits,
    setSplits,
    splitId,
    splitPicking,
    setSplitPicking,
    toggleSplit,
    splitTab,
    handlePopout,
    handleFullscreen,
    sessionToken,
    modPanel,
    activityPanel,
    sidebarOrder,
    signIn,
    setSignIn,
    setSettingsOpen,
    iframeRefs,
    sjFrameRefs,
    scramjetRef,
    panes,
  };

  return (
    <WallpaperProvider value={true}>
      <div className="glass-shell flex h-full overflow-hidden max-sm:flex-col-reverse">
        <WallpaperLayer />
        <SnowLayer />
        <AchievementPopup />
        <AdminOverlays />
        {proxyError && (
          <div
            role="alert"
            className="fixed inset-x-0 top-0 z-[9999] flex items-center justify-center gap-3 bg-rose-600 px-4 py-2 text-sm text-white shadow-lg"
          >
            <span className="min-w-0 truncate">{proxyError}</span>
            <button
              onClick={() => location.reload()}
              className="shrink-0 rounded bg-white/20 px-2 py-0.5 text-xs font-semibold hover:bg-white/30"
            >
              Reload
            </button>
            <button
              onClick={() => setProxyError(null)}
              aria-label="Dismiss"
              title="Dismiss"
              className="shrink-0 rounded px-1.5 py-0.5 text-xs hover:bg-white/20"
            >
              ✕
            </button>
          </div>
        )}
        {/* The seam. Fern draws its own chrome around the same panes. Flame's
            chrome keeps the indentation it had before this wrapped it, so the
            change that added the seam shows that none of it was touched. The
            test is the bare global so that each build drops the other side. */}
        {__FERN_SHELL__ ? (
          FernShell && <FernShell s={shell} />
        ) : (
          <>
        {/* One blur for the whole frame under glass, as in v2/Shell.tsx: a
            glass-pane per bar left the pages between them showing the
            wallpaper sharp through their tinted surfaces, with a seam where
            two bars met. Not an ancestor of anything, so it re-anchors no
            fixed overlay; below z-0 so it blurs the wallpaper only. */}
        <div aria-hidden className="glass-pane pointer-events-none fixed inset-0 -z-1" />
        {/* Below sm the root stacks in reverse, which makes this a bottom bar:
            one row that scrolls sideways. The max-height rule is for a
            landscape phone, where the column is taller than the screen. */}
        <div className={`shrink-0 flex flex-col w-10 ${LOOKED ? "bg-(--bg)" : "bg-(--bg-1) border-r border-(--border-4)"} py-2 scrollbar-none [@media(max-height:500px)]:overflow-y-auto max-sm:w-full max-sm:flex-row max-sm:overflow-x-auto max-sm:border-r-0 max-sm:border-t max-sm:px-1 max-sm:py-0`}>
          <div className="flex flex-col items-center gap-0.5 flex-1 max-sm:flex-row">
            {navTop.map(
              (item) => {
                const isActive = activeInternalPath === item.path;
                const tabForPath = tabs.find(
                  (t) => t.internalPath === item.path,
                );
                return (
                  <SidebarNavButton
                    key={item.path}
                    label={item.label}
                    active={isActive}
                    onClick={() => {
                      if (tabForPath) {
                        setActiveId(tabForPath.id);
                        setInputVal(`flame://${item.path}`);
                      } else {
                        openTab(`flame://${item.path}`);
                      }
                    }}
                  >
                    {item.icon}
                  </SidebarNavButton>
                );
              },
            )}
          </div>

          <div className="mx-2 my-1 border-t border-(--border-4) max-sm:hidden" />

          <div className="flex flex-col items-center gap-0.5 max-sm:flex-row">
            {navBottom.filter(
              (item) =>
                !item.gate ||
                { staff: modPanel, activity: activityPanel, admin: adminPanel }[item.gate],
            ).map((item) => {
              const isActive = activeInternalPath === item.path;
              const tabForPath = tabs.find((t) => t.internalPath === item.path);
              return (
                <SidebarNavButton
                  key={item.path}
                  label={item.label}
                  active={isActive}
                  onClick={() => {
                    if (tabForPath) {
                      setActiveId(tabForPath.id);
                      setInputVal(`flame://${item.path}`);
                    } else {
                      openTab(`flame://${item.path}`);
                    }
                  }}
                >
                  {item.path === "profile" && mePfp ? (
                    <SidebarAvatar src={mePfp} fallback={item.icon} />
                  ) : (
                    item.icon
                  )}
                </SidebarNavButton>
              );
            })}

            <SidebarNavButton
              label="Extensions"
              active={activeInternalPath === "extensions"}
              onClick={() => {
                const existing = tabs.find(
                  (t) => t.internalPath === "extensions",
                );
                if (existing) {
                  setActiveId(existing.id);
                  setInputVal("flame://extensions");
                } else {
                  openTab("flame://extensions");
                }
              }}
            >
              <Puzzle size={15} strokeWidth={2} />
            </SidebarNavButton>

            <SidebarNavButton
              label="Settings"
              active={__FERN__ && activeInternalPath === "settings"}
              // With Fern's look Settings is a page, as it is on Fern.
              onClick={() => {
                if (!__FERN__) return setSettingsOpen(true);
                const open = tabs.find((t) => t.internalPath === "settings");
                if (open) {
                  setActiveId(open.id);
                  setInputVal(`${SCHEME}settings`);
                } else openTab(`${SCHEME}settings`);
              }}
            >
              <SlidersHorizontal size={15} strokeWidth={2} />
            </SidebarNavButton>
          </div>
        </div>

        <div className="flex flex-col flex-1 min-w-0 overflow-hidden">
          <EmailNag
            sessionToken={sessionToken}
            onAddEmail={() => {
              // The email row is on the profile page; Settings has none.
              const existing = tabs.find((t) => t.internalPath === "profile");
              if (existing) {
                setActiveId(existing.id);
                setInputVal("flame://profile");
              } else {
                openTab("flame://profile");
              }
            }}
          />
          <div
            ref={tabStripRef}
            className={`shrink-0 flex items-center gap-1 px-2 pt-1.5 pb-1.5 ${LOOKED ? "bg-(--bg)" : "bg-(--bg-1) border-b border-(--border-4)"} overflow-hidden overflow-x-auto overflow-y-hidden scrollbar-none`}
            style={hideTopBar ? { display: "none" } : undefined}
          >
            {/* popLayout takes a closing tab out of the flow with a <style> it
                adds to document.head by default, which the shadow root never
                sees: the tab stayed in place for its whole exit and the rest
                jumped over after it. */}
            <AnimatePresence initial={false} mode="popLayout" root={appRoot()}>
              {tabs.map((tab) => {
                const isActive = tab.id === activeId;
                const thisSplitId = splits[tab.id];
                const hasSplit = thisSplitId !== undefined;
                const isPicking = splitPicking && !isActive;

                if (Object.values(splits).includes(tab.id) && !hasSplit)
                  return null;

                const tabDragProps = {
                  draggable: true,
                  onDragStart: (e: React.DragEvent<HTMLDivElement>) => {
                    setDraggingTabId(tab.id);
                    e.dataTransfer.setData("text/plain", String(tab.id));
                    e.dataTransfer.effectAllowed = "move";
                  },
                  onDragOver: (e: React.DragEvent<HTMLDivElement>) => {
                    if (draggingTabId === null || draggingTabId === tab.id)
                      return;
                    e.preventDefault();
                    reorderTab(draggingTabId, tab.id);
                  },
                  onDragEnd: () => setDraggingTabId(null),
                } as unknown as Record<string, unknown>;
                return (
                  <motion.div
                    key={tab.id}
                    layout
                    layoutDependency={tabStripKey}
                    data-active-tab={isActive || undefined}
                    {...tabDragProps}
                    initial={{ opacity: 0, scale: 0.9, width: 0 }}
                    animate={{
                      opacity: draggingTabId === tab.id ? 0.5 : 1,
                      scale: 1,
                      width: "auto",
                    }}
                    // Short and out of the way: the tabs behind slide in while
                    // it fades, so a fast second click lands on the next tab.
                    exit={{
                      opacity: 0,
                      scale: 0.8,
                      pointerEvents: "none",
                      transition: { duration: 0.15, ease: [0.2, 0, 0, 1] },
                    }}
                    transition={{
                      type: "spring",
                      stiffness: 350,
                      damping: 28,
                      mass: 0.6,
                    }}
                    onClick={() => {
                      if (isPicking) {
                        setSplits((prev) => ({ ...prev, [activeId]: tab.id }));
                        setSplitPicking(false);
                        return;
                      }
                      setActiveId(tab.id);
                      setInputVal(
                        tab.isInternal
                          ? `${SCHEME}${tab.internalPath}`
                          : tab.url,
                      );
                    }}
                    onAuxClick={(e) => {
                      if (e.button === 1) {
                        e.preventDefault();
                        closeTab(tab.id);
                      }
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setContextMenu({
                        x: e.clientX,
                        y: e.clientY,
                        tabId: tab.id,
                      });
                    }}
                    className={`group relative flex items-center gap-2 h-8 min-w-25 max-w-48 flex-1 shrink px-2.5 cursor-default select-none transition-shadow scroll-ml-2 scroll-mr-11 ${
                      hasSplit ? "max-w-70" : ""
                    } ${
                      isActive
                        ? LOOKED ? "text-black" : "text-(--bright-text)"
                        : isPicking
                          ? "text-(--bright-text) ring-1 ring-(--accent)/60"
                          : "text-(--text) hover:text-(--bright-text)"
                    }`}
                    style={{ borderRadius: CHROME_RADIUS }}
                  >
                    {isActive && (
                      <motion.div
                        layoutId="active-tab-bg"
                        className={`absolute inset-0 ${LOOKED ? "bg-(--accent)" : "bg-(--bg-4)"}`}
                        style={{ borderRadius: CHROME_RADIUS }}
                        transition={{
                          type: "spring",
                          duration: 0.25,
                          bounce: 0.05,
                        }}
                      />
                    )}
                    {!isActive && (
                      <div
                        className={`absolute inset-0 transition-opacity duration-150 ${isPicking ? "opacity-100 bg-orange-500/25" : "opacity-0 group-hover:opacity-100 bg-(--bg-2)"}`}
                        style={{ borderRadius: CHROME_RADIUS }}
                      />
                    )}

                    <div className="relative flex items-center gap-1.5 w-full min-w-0">
                      {tab.favicon ? (
                        <img
                          src={tab.favicon}
                          className="w-3.5 h-3.5 shrink-0"
                          style={{ borderRadius: "3px" }}
                          alt=""
                        />
                      ) : (
                        <div
                          className="w-3.5 h-3.5 shrink-0 bg-(--bg-4) flex items-center justify-center text-[7px] text-(--text)"
                          style={{ borderRadius: "3px" }}
                        >
                          {tab.title[0]?.toUpperCase()}
                        </div>
                      )}

                      {hasSplit ? (
                        (() => {
                          const splitTab = tabs.find(
                            (t) => t.id === thisSplitId,
                          );
                          return (
                            <div className="flex items-center gap-1.5 flex-1 min-w-0">
                              <span className="text-xs font-medium truncate">
                                {tab.title}
                              </span>
                              <span className="text-(--border-2) text-[10px] shrink-0 select-none">
                                |
                              </span>
                              {splitTab?.favicon ? (
                                <img
                                  src={splitTab.favicon}
                                  className="w-3.5 h-3.5 shrink-0"
                                  style={{ borderRadius: "3px" }}
                                  alt=""
                                />
                              ) : (
                                <div
                                  className="w-3.5 h-3.5 shrink-0 bg-(--bg-3) flex items-center justify-center text-[7px] text-(--text-muted)"
                                  style={{ borderRadius: "3px" }}
                                >
                                  {splitTab?.title[0]?.toUpperCase()}
                                </div>
                              )}
                              <span className="text-xs font-medium truncate text-(--text-muted)">
                                {splitTab?.title}
                              </span>
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSplits((prev) => {
                                    const next = { ...prev };
                                    delete next[tab.id];
                                    return next;
                                  });
                                }}
                                aria-label="Remove split"
                                title="Remove split"
                                className="shrink-0 w-4 h-4 flex items-center justify-center hover:bg-white/10 transition-all ml-auto"
                                style={{ borderRadius: "4px" }}
                              >
                                <X size={10} strokeWidth={2.5} />
                              </button>
                            </div>
                          );
                        })()
                      ) : (
                        <>
                          <span className="flex-1 text-xs font-medium truncate">
                            {tab.title}
                          </span>
                          {!isPicking && (
                            <button
                              onClick={(e) => closeTab(tab.id, e)}
                              aria-label="Close tab"
                              title="Close tab"
                              // Nothing hovers on a touch screen, so this
                              // stayed invisible and still took taps: a tap on
                              // the end of a tab closed it. Shown on the
                              // active tab only, inert on the rest.
                              className={`shrink-0 w-4 h-4 flex items-center justify-center hover:bg-white/10 opacity-0 group-hover:opacity-100 transition-all ${
                                isActive
                                  ? "touch:opacity-100 touch:h-6 touch:w-6"
                                  : "touch:pointer-events-none"
                              }`}
                              style={{ borderRadius: "4px" }}
                            >
                              <X size={10} strokeWidth={2.5} />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </motion.div>
                );
              })}
            </AnimatePresence>

            <motion.button
              whileTap={{ scale: 0.88 }}
              onClick={() => openTab()}
              aria-label="New tab"
              title="New tab"
              // Pinned so it stays reachable when the tabs scroll. No fill of
              // its own: on a glass pane it stacks on the strip's translucent
              // one and shows as a darker box.
              className="shrink-0 w-8 h-8 flex items-center justify-center text-(--text) hover:bg-(--bg-2) hover:text-(--bright-text) transition-colors sticky right-0 z-10"
              style={{ borderRadius: CHROME_RADIUS }}
            >
              <Plus size={13} strokeWidth={2.2} />
            </motion.button>
          </div>

          <div
            className={`shrink-0 relative flex items-center gap-1.5 px-2 py-1.5 ${LOOKED ? "bg-(--bg)" : "bg-(--bg-1) border-b border-(--border-4)"}`}
            style={hideTopBar ? { display: "none" } : undefined}
          >
            <AnimatePresence>
              {splitPicking && (
                <motion.div
                  initial={{ opacity: 0, y: -4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.15 }}
                  className="absolute left-1/2 -translate-x-1/2 top-full mt-1 z-50 bg-(--bg-1) border border-(--accent)/30 text-(--accent) text-[11px] font-medium px-3 py-1.5 shadow-lg whitespace-nowrap pointer-events-none"
                  style={{ borderRadius: "10px" }}
                >
                  Click a tab to split · Esc to cancel
                </motion.div>
              )}
            </AnimatePresence>

            <div className="flex items-center gap-0.5">
              {(
                [
                  {
                    label: "Back",
                    icon: <ArrowLeft size={14} strokeWidth={2.2} />,
                    action: handleBack,
                    disabled: cannotGoBack,
                  },
                  {
                    label: "Forward",
                    icon: <ArrowRight size={14} strokeWidth={2.2} />,
                    action: handleForward,
                    disabled: cannotGoForward,
                  },
                  {
                    label: "Reload",
                    icon: (
                      <RotateCw
                        size={13}
                        strokeWidth={2.2}
                        className={loading ? "animate-spin" : ""}
                      />
                    ),
                    action: handleRefresh,
                    disabled: false,
                  },
                ] as const
              ).map((btn, i) => (
                <motion.button
                  key={i}
                  whileTap={{ scale: 0.85 }}
                  onClick={btn.action}
                  aria-label={btn.label}
                  title={btn.label}
                  disabled={btn.disabled}
                  className={`w-8 h-8 flex items-center justify-center text-(--text) hover:bg-(--bg-3) hover:text-(--bright-text) transition-colors disabled:opacity-50 disabled:pointer-events-none${
                    btn.label === "Forward" ? " max-sm:hidden" : ""
                  }`}
                  style={{ borderRadius: CHROME_RADIUS }}
                >
                  {btn.icon}
                </motion.button>
              ))}
            </div>

            <motion.div
              layout
              // Static below sm so the suggestions anchor to the toolbar row and
              // span the screen; the field itself is about 130px on a phone.
              className={`flex-1 relative flex items-center gap-2 h-8 px-2.5 transition-colors cursor-text max-sm:static ${
                inputFocused
                  ? "bg-(--bg-3) border border-(--border-2)"
                  : "bg-(--bg-2) border border-(--border-4)"
              }`}
              style={{ borderRadius: CHROME_RADIUS }}
              onClick={() => urlInputRef.current?.focus()}
            >
              {inputFocused && (
                <Suggest
                  query={inputVal}
                  bookmarks={bookmarks}
                  tabs={tabs}
                  onSelect={(url) => {
                    navigateTab(url);
                    urlInputRef.current?.blur();
                  }}
                />
              )}
              <motion.div
                key={isSecure ? "secure" : "insecure"}
                initial={{ opacity: 0, scale: 0.7 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ duration: 0.15 }}
              >
                {isSecure ? (
                  <Lock
                    size={11}
                    strokeWidth={2}
                    className="shrink-0 text-green-500"
                  />
                ) : (
                  <Search
                    size={11}
                    strokeWidth={2}
                    className="shrink-0 text-(--text-muted)"
                  />
                )}
              </motion.div>
              <input
                ref={urlInputRef}
                type="text"
                value={inputFocused ? inputVal : displayUrl}
                onChange={(e) => setInputVal(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    navigateTab(inputVal);
                    urlInputRef.current?.blur();
                  }
                }}
                onFocus={(e) => {
                  setInputFocused(true);
                  setInputVal(displayUrl);
                  setTimeout(() => e.target.select(), 0);
                }}
                onBlur={() => setInputFocused(false)}
                placeholder="Search or enter a URL"
                className="flex-1 w-full bg-transparent outline-none text-[13px] text-(--bright-text) placeholder:text-(--text-muted) min-w-0"
              />
              <button
                type="button"
                aria-label="Go"
                title="Go"
                onClick={() => {
                  const target = inputVal.trim();
                  if (!target) return;
                  navigateTab(target);
                  urlInputRef.current?.blur();
                }}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text)"
              >
                <ArrowRight size={14} strokeWidth={2.2} />
              </button>
            </motion.div>

            <MusicWidget
              state={musicState}
              progress={progressStore}
              onToggle={togglePlay}
              onNext={playNext}
              onPrev={playPrev}
              onOpenMusic={() => {
                if (musicTabId !== undefined) setActiveId(musicTabId);
                else openTab("flame://music");
              }}
            />

            <ExtensionToolbar
              sapphire={sapphire}
              activeTabId={activeId}
              onOpenManager={() => openTab("flame://extensions")}
            />

            <div className="flex items-center gap-0.5">
              {(
                [
                  {
                    label: splitId !== null ? "Remove split" : "Split view",
                    wideOnly: true,
                    icon: (
                      <Columns2
                        size={13}
                        strokeWidth={2.2}
                        className={
                          splitId !== null || splitPicking
                            ? "text-(--accent)"
                            : ""
                        }
                      />
                    ),
                    action: toggleSplit,
                  },
                  {
                    label: "Bookmark this page",
                    icon: <Star size={13} strokeWidth={2.2} />,
                    action: () =>
                      activeTab?.url &&
                      setBookmarkModal({
                        url: activeTab.url,
                        name: activeTab.title,
                      }),
                  },
                  {
                    label: "Open in a new window",
                    wideOnly: true,
                    icon: <ExternalLink size={12} strokeWidth={2.2} />,
                    action: handlePopout,
                  },
                  {
                    label: "Fullscreen",
                    wideOnly: true,
                    icon: <Maximize2 size={12} strokeWidth={2.2} />,
                    action: handleFullscreen,
                  },
                ] as {
                  label: string;
                  // Hidden below sm: a phone has no room for a second pane or
                  // window, and the toolbar has to leave the address a width.
                  wideOnly?: boolean;
                  icon: React.ReactNode;
                  action: () => void;
                }[]
              ).map((btn, i) => (
                <motion.button
                  key={i}
                  whileTap={{ scale: 0.85 }}
                  onClick={btn.action}
                  aria-label={btn.label}
                  title={btn.label}
                  className={`w-8 h-8 flex items-center justify-center text-(--text) hover:bg-(--bg-3) hover:text-(--bright-text) transition-colors${
                    btn.wideOnly ? " max-sm:hidden" : ""
                  }`}
                  style={{ borderRadius: CHROME_RADIUS }}
                >
                  {btn.icon}
                </motion.button>
              ))}
            </div>
          </div>

          <AnimatePresence initial={false}>
            {bookmarks.length > 0 && !hideTopBar && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ type: "spring", duration: 0.3, bounce: 0.15 }}
                className={`shrink-0 flex items-center gap-1 px-2 py-1 ${LOOKED ? "bg-(--bg)" : "bg-(--bg-1) border-b border-(--border-4)"} overflow-x-auto scrollbar-none`}
              >
                <AnimatePresence initial={false}>
                  {bookmarks.map((bm, i) => (
                    <motion.div
                      key={i}
                      initial={{ opacity: 0, scale: 0.85, width: 0 }}
                      animate={{ opacity: 1, scale: 1, width: "auto" }}
                      exit={{ opacity: 0, scale: 0.85, width: 0 }}
                      transition={{
                        type: "spring",
                        duration: 0.2,
                        bounce: 0.15,
                      }}
                      className="group flex items-center gap-1 h-5 pl-1.5 pr-1 text-(--text) hover:bg-(--bg-3) hover:text-(--bright-text) transition-colors shrink-0 overflow-hidden"
                      style={{ borderRadius: "4px" }}
                    >
                      <button
                        onClick={() => navigateTab(bm.url)}
                        className="flex items-center gap-1.5 text-[11px] font-medium whitespace-nowrap"
                      >
                        <img
                          src={getFavicon(bm.url)}
                          className="w-3 h-3"
                          style={{ borderRadius: "2px" }}
                          alt=""
                        />
                        {getBookmarkLabel(bm)}
                      </button>
                      <button
                        onClick={async (e) => {
                          e.stopPropagation();
                          const ok = await confirmDialog({
                            title: "Remove bookmark?",
                            message: `"${getBookmarkLabel(bm)}"`,
                            confirmText: "Delete",
                            danger: true,
                          });
                          if (ok) removeBookmark(i);
                        }}
                        aria-label="Remove bookmark"
                        title="Remove bookmark"
                        className="w-3.5 h-3.5 flex items-center justify-center opacity-0 group-hover:opacity-100 hover:bg-red-500/10 hover:text-red-500 transition-all touch:opacity-100"
                        style={{ borderRadius: "3px" }}
                      >
                        <X size={9} strokeWidth={2.5} />
                      </button>
                    </motion.div>
                  ))}
                </AnimatePresence>
              </motion.div>
            )}
          </AnimatePresence>

          {/* The look's rounded content panel, with a gutter of the frame's colour
              beside and under it. Chosen at build time, so the panes' parent
              chain never changes while the app runs. */}
          <div className={LOOKED ? "flex min-h-0 flex-1 pr-2 pb-2 max-sm:p-0" : "contents"}>
            <div className={LOOKED ? "relative flex min-h-0 flex-1" : "contents"}>
              <div className={LOOKED ? "flex min-h-0 min-w-0 flex-1 overflow-hidden rounded-[10px] [--bg:var(--bg-1)] max-sm:rounded-none" : "contents"}>
                {panes}
              </div>
              {/* The frame's tint in the gutter and outside the panel's
                  rounded corners, as in v2/Shell.tsx: under glass nothing else
                  paints there, and a fill behind the panel would tint the
                  pages twice. */}
              {LOOKED && (
                <div
                  aria-hidden
                  className="pointer-events-none absolute top-0 -right-2 -bottom-2 left-0 overflow-hidden max-sm:hidden"
                >
                  <div className="absolute top-0 right-2 bottom-2 left-0 rounded-[10px] shadow-[0_0_0_16px_var(--bg)]" />
                </div>
              )}
            </div>
          </div>
        </div>
          </>
        )}

        <AnimatePresence>
          {contextMenu && (
            <TabContextMenu
              menu={contextMenu}
              tabs={tabs}
              splits={splits}
              onClose={() => setContextMenu(null)}
              onCloseTab={closeTab}
              onDuplicateTab={duplicateTab}
              onSplitTab={splitTab}
              onNewTab={() => openTab()}
              onCloseOthers={closeOtherTabs}
            />
          )}
        </AnimatePresence>

        <AnimatePresence>
          {bookmarkModal && (
            <>
              <motion.div
                className={FERN ? MODAL_BACKDROP : "fixed inset-0 z-50 bg-black/40 backdrop-blur-sm"}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setBookmarkModal(null)}
              />
              <motion.div
                className="fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none"
                initial={{ opacity: 0, scale: 0.95, y: 8 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95, y: 8 }}
                transition={{ type: "spring", duration: 0.25, bounce: 0.2 }}
              >
                <div className={FERN ? "pointer-events-auto w-full max-w-sm" : "pointer-events-auto"}>
                  <BookmarkModal
                    initial={bookmarkModal}
                    onSave={handleSaveBookmark}
                    onClose={() => setBookmarkModal(null)}
                  />
                </div>
              </motion.div>
            </>
          )}
        </AnimatePresence>

        {/* Mounted on first open and kept, so closing still plays its exit. */}
        {settingsMounted && (
          <Suspense fallback={null}>
            <SettingsModal
              open={settingsOpen}
              onClose={() => setSettingsOpen(false)}
            />
          </Suspense>
        )}
        {palette !== "unused" && (
          <Suspense fallback={null}>
            <CommandPalette s={shell} open={palette === "open"} onClose={() => setPalette("closed")} />
          </Suspense>
        )}
      </div>
    </WallpaperProvider>
  );
}
