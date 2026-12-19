// The second shell: a top bar, a sidebar of vertical tabs and page links, and a
// rounded content panel, drawn around the same panes the first shell uses.
// Keep the type, and keep to these rules.
//
// {s.panes} is the live tab DOM: a React root or a proxied iframe per tab.
// React keeps it only while its place in the tree never changes, and pages'
// fixed overlays and the fullscreen pane are positioned from inside it.
// - Render {s.panes} once, unconditionally, under a parent chain that is never
//   swapped, keyed or picked by a JS branch. No conditional or keyed sibling
//   before it. Phone layout is max-sm: classes on the same DOM.
// - No transform, filter, backdrop-filter (so no glass-pane), contain,
//   will-change, motion `layout` or portal on any ancestor of it: each
//   re-anchors what is fixed inside the tabs, or remounts them.
// - Its root is `relative flex-1 min-h-0 overflow-hidden flex`, so its parent
//   is a flex container that has a height.
// - This component is a child of App's root, `div.glass-shell.flex.h-full` (a
//   row; column-reverse below sm), beside the wallpaper layer and the shared
//   modals. So the frame is `flex-1 min-w-0 min-h-0`, not `h-dvh w-full`.
// - A lazy() inside the shell needs its own Suspense. Without one the whole
//   app suspends and the panes are hidden until the chunk is in. There is
//   none here: the sign-in form is a plain import() into a root of its own.
// - `s` is a new object on every App render, so memo() on a component that
//   takes it does nothing. Pass a memoised leaf the members it reads.
// - App looks for s.tabStripRef on the tab list with data-active-tab on the
//   active row (it scrolls that into view) and s.urlInputRef on the address
//   input (Ctrl+L). Destructure a ref out of `s` before passing it to `ref`,
//   as Sidebar does, or the react-hooks lint flags every read of `s`.
// - A fullscreen page is the active pane made `fixed z-40`. Nothing in the
//   chrome may reach z-40, and no ancestor of the panes may be a stacking
//   context (a z-index, or an opacity that stays below 1).
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";
import { Loader2, MoreHorizontal, Plus, X, type LucideIcon } from "lucide-react";
import {
  AnimatePresence,
  MotionConfig,
  animate,
  motion,
  useMotionValue,
  useReducedMotion,
} from "motion/react";
import type { Controller, Frame } from "@mercuryworkshop/scramjet-controller";
import type { Sapphire } from "@x8r/sapphire/src/sapphire";
import type { BookmarkEntry, Tab } from "../App";
import EmailNag from "../components/EmailNag";
import ErrorBoundary from "../components/ErrorBoundary";
import { confirmDialog } from "../lib/dialog";
import { SCHEME, internalPage, sidebarGroups } from "../lib/internalPages";
import type { MusicHostState, ProgressStore } from "../lib/music";
import { readJson, writeJson } from "../lib/storage";
import { MODAL_BACKDROP, MODAL_PANEL } from "../lib/ui";
import TopBar from "./TopBar";

type Setter<T> = Dispatch<SetStateAction<T>>;

/** What App() hands a shell. The names are App's own. */
export type Shell = {
  // Tabs. openTab() with no address is a new tab. closeTab keeps the last one.
  tabs: Tab[];
  activeId: number;
  activeTab: Tab | null;
  /** The active tab's page id (`chat`), when it is an internal page. */
  activeInternalPath: string | null | undefined;
  setActiveId: Setter<number>;
  openTab: (url?: string) => void;
  closeTab: (id: number, e?: MouseEvent) => void;
  duplicateTab: (id: number) => void;
  closeOtherTabs: (id: number) => void;
  reorderTab: (fromId: number, toId: number) => void;
  draggingTabId: number | null;
  setDraggingTabId: Setter<number | null>;
  tabStripRef: RefObject<HTMLDivElement | null>;
  /** Changes when a tab can have moved: motion's layoutDependency. */
  tabStripKey: string;
  /** Opens the shared tab menu, which App draws for both shells. */
  setContextMenu: Setter<{ x: number; y: number; tabId: number } | null>;

  // Navigation. An address in either scheme, a page id or a search all go
  // through navigateTab and openTab. Back, Forward and Reload act on the
  // active tab only.
  navigateTab: (raw: string, tabId?: number) => void;
  handleBack: () => void;
  handleForward: () => void;
  handleRefresh: () => void;
  cannotGoBack: boolean;
  cannotGoForward: boolean;
  loading: boolean;

  // Address bar. The field shows inputVal while focused and displayUrl
  // otherwise, and copies displayUrl into inputVal as it takes focus.
  inputVal: string;
  setInputVal: Setter<string>;
  inputFocused: boolean;
  setInputFocused: Setter<boolean>;
  urlInputRef: RefObject<HTMLInputElement | null>;
  displayUrl: string;
  isSecure: boolean | undefined;

  // Bookmarks. The bar shows while there is at least one; there is no setting.
  // setBookmarkModal opens the shared Add bookmark dialog.
  bookmarks: BookmarkEntry[];
  setBookmarkModal: Setter<{ url: string; name: string } | null>;
  removeBookmark: (idx: number) => void;
  getFavicon: (url: string) => string;
  getBookmarkLabel: (bm: BookmarkEntry) => string;

  // Music. The position ticks in progressStore: read it in the leaf that
  // draws it, with useSyncExternalStore.
  musicState: MusicHostState;
  progressStore: ProgressStore;
  togglePlay: () => void;
  playNext: () => void;
  playPrev: () => void;
  /** The tab the player page is open in, if any. */
  musicTabId: number | undefined;

  // Extensions. Null until something asks for the extension host.
  sapphire: Sapphire | null;

  // Split, pop-out, fullscreen. splits maps a tab to the tab beside it.
  // toggleSplit, handlePopout and handleFullscreen act on the active tab.
  splits: Record<number, number>;
  setSplits: Setter<Record<number, number>>;
  splitId: number | null;
  splitPicking: boolean;
  setSplitPicking: Setter<boolean>;
  toggleSplit: () => void;
  splitTab: (id: number) => void;
  handlePopout: () => void;
  handleFullscreen: () => void;

  // Session. App keeps no user object: for who is signed in, call getMe()
  // (src/lib/me.ts) when sessionToken changes and on the ME_REFRESHED event.
  sessionToken: string | null;
  modPanel: boolean;
  activityPanel: boolean;
  /** The `sidebarOrder` setting: the same array until the order changes. */
  sidebarOrder: string[];
  /** Set when something navigated to the login address. The shell draws the
   * dialog; App clears this on a sign-in. */
  signIn: null | "login" | "register";
  setSignIn: Setter<null | "login" | "register">;
  setSettingsOpen: Setter<boolean>;

  // Proxy. Keyed by tab id; a tab on an internal page has no entry.
  iframeRefs: RefObject<Record<number, HTMLIFrameElement>>;
  sjFrameRefs: RefObject<Record<number, Frame>>;
  scramjetRef: RefObject<Controller | null>;

  // The slot. See the rules at the top of this file.
  panes: ReactNode;
};

const SPRING = { type: "spring", duration: 0.45, bounce: 0.18 } as const;
const SIDE_SPRING = { type: "spring", duration: 0.5, bounce: 0.2 } as const;

// One key for both halves, so a cloud-save pull restores them together.
const SIDE_KEY = "cherri_sidebar";
const SIDE_DEFAULT = 248;
const SIDE_MIN = 200;
const SIDE_MAX = 400;
const SIDE_RAIL = 56;

type Side = { open: boolean; w: number };

const clampSide = (w: number) =>
  Math.min(SIDE_MAX, Math.max(SIDE_MIN, Math.round(w)));
// A drag chases the pointer on a stiff spring, and past either limit the edge
// gives a fraction of the distance, so it stretches and springs back on
// release instead of stopping dead.
const SIDE_DRAG = { type: "spring", stiffness: 900, damping: 60, mass: 0.6 } as const;
const SIDE_GIVE = 0.22;
const stretchSide = (w: number) =>
  w < SIDE_MIN
    ? SIDE_MIN - (SIDE_MIN - w) * SIDE_GIVE
    : w > SIDE_MAX
      ? SIDE_MAX + (w - SIDE_MAX) * SIDE_GIVE
      : w;

function loadSide(): Side {
  const v = readJson<Partial<Side> | null>(SIDE_KEY, null);
  return { open: v?.open !== false, w: clampSide(Number(v?.w) || SIDE_DEFAULT) };
}

function saveSide(patch: Partial<Side>) {
  try {
    writeJson(SIDE_KEY, { ...loadSide(), ...patch });
  } catch {
    // Full or blocked storage: the sidebar still works for this visit.
  }
}

// One tab per page, as in Cherri's sidebar: a link pressed twice comes back to
// the tab it opened instead of stacking up copies.
function goTo(s: Shell, id: string) {
  const open = s.tabs.find((t) => t.internalPath === id);
  if (open) {
    s.setActiveId(open.id);
    s.setInputVal(SCHEME + id);
  } else s.openTab(SCHEME + id);
}

// The rail variants are sm: only. Below sm the sidebar is display:contents and
// its open or closed state must not change the strip and the bottom bar.
const NAV_ROW =
  "mb-1 flex h-9 w-full items-center gap-2 rounded-chip pr-1.5 pl-2.5 text-left text-[13px] text-(--text) outline-none transition-colors hover:bg-(--accent)/10 hover:text-(--bright-text) active:scale-[0.97] active:bg-(--accent)/15 sm:group-data-[rail]/side:mx-auto sm:group-data-[rail]/side:size-9 sm:group-data-[rail]/side:justify-center sm:group-data-[rail]/side:p-0 max-sm:mb-0 max-sm:size-10 max-sm:shrink-0 max-sm:justify-center max-sm:p-0";

function NavRow({
  icon: Icon,
  label,
  name = label,
  onClick,
}: {
  icon?: LucideIcon;
  label: string;
  /** The accessible name, where it is not the label as drawn. */
  name?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={name}
      title={name}
      onClick={onClick}
      className={NAV_ROW}
    >
      <span className="flex size-5 shrink-0 items-center justify-center">
        {Icon && <Icon size={15} />}
      </span>
      <span className="truncate sm:group-data-[rail]/side:hidden max-sm:hidden">
        {label}
      </span>
    </button>
  );
}

function Favicon({
  src,
  icon: Icon,
  letter,
  spin,
}: {
  src: string;
  icon?: LucideIcon;
  letter: string;
  spin: boolean;
}) {
  // The address that would not load, not a flag: another address is another
  // try with nothing to reset.
  const [failed, setFailed] = useState("");
  const img = src === failed ? "" : src;
  return (
    <span className="relative flex size-5 shrink-0 items-center justify-center">
      {/* Drawn straight from the props, and faded in by CSS as the key
          changes. This was AnimatePresence mode="wait", which left the spinner
          up when loading ended in the render that swapped the old icon for
          it: a child that mounts already on its way out reports its exit
          once, at mount, where AnimatePresence does not act on it (motion
          12.38), and no exit ever runs. It stayed until the next load. */}
      <span
        key={spin ? "spin" : img || (Icon ? "icon" : "chip")}
        className="flex animate-[tabFadeIn_180ms_ease-out] items-center justify-center"
      >
        {spin ? (
          <Loader2 size={14} className="animate-spin" />
        ) : img ? (
          // Not draggable: a drag that starts on the image would carry the
          // image, not the tab.
          <img
            src={img}
            alt=""
            draggable={false}
            onError={() => setFailed(img)}
            className="size-4 rounded-sm"
          />
        ) : Icon ? (
          <Icon size={15} />
        ) : (
          // Tinted from the row's own text colour, so it reads on the accent
          // fill of the active row as well as on the sidebar.
          <span className="flex size-4 items-center justify-center rounded-sm bg-current/15 text-[10px] font-semibold">
            {letter}
          </span>
        )}
      </span>
    </span>
  );
}

const TAB_ROW =
  "group flex w-full cursor-default select-none items-center gap-2 rounded-chip py-1.5 pr-1.5 pl-2.5 text-left outline-none transition-[opacity,scale,box-shadow] focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-current/50 sm:group-data-[rail]/side:mx-auto sm:group-data-[rail]/side:size-9 sm:group-data-[rail]/side:justify-center sm:group-data-[rail]/side:p-0 max-sm:w-auto max-sm:max-w-40 max-sm:shrink-0";
const TAB_ON = "bg-(--accent) text-black shadow-[0_1px_3px_rgb(0_0_0/0.6)]";
const TAB_OFF =
  "text-(--text) hover:bg-(--accent)/10 hover:text-(--bright-text) active:bg-(--accent)/15";
// Inset: the list clips at its top edge, which cut the ring off the first row.
const TAB_PICK =
  "bg-(--accent)/10 text-(--bright-text) ring-1 ring-inset ring-(--accent)/60";
const TAB_BUTTON =
  "size-6 shrink-0 items-center justify-center rounded-chip outline-none transition-all sm:group-data-[rail]/side:hidden";

// ponytail: not memoised. `s` is new on every App render, as Cherri's inline
// strip is; give this primitive props and memo() if a profile shows the rows.
function TabRow({ s, tab, partner }: { s: Shell; tab: Tab; partner?: Tab }) {
  const active = tab.id === s.activeId;
  const picking = s.splitPicking && !active;
  const title = partner ? `${tab.title} | ${partner.title}` : tab.title;
  const page =
    tab.isInternal && tab.internalPath ? internalPage(tab.internalPath) : undefined;

  const select = () => {
    if (picking) {
      s.setSplits((prev) => ({ ...prev, [s.activeId]: tab.id }));
      s.setSplitPicking(false);
      return;
    }
    s.setActiveId(tab.id);
    s.setInputVal(tab.isInternal ? `${SCHEME}${tab.internalPath}` : tab.url);
  };

  return (
    <motion.div
      layout
      // Held still during a drag, so a reorder then lands without a slide. A
      // row that slides out from under the pointer is still the row under it
      // for most of the spring, and each dragover in that time swapped the
      // pair straight back.
      layoutDependency={s.draggingTabId === null ? s.tabStripKey : "drag"}
      initial={{ opacity: 0, scale: 0.96 }}
      animate={{ opacity: s.draggingTabId === tab.id ? 0.5 : 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.96, height: 0, marginTop: 0 }}
      whileTap={{ scale: 0.98 }}
      transition={SPRING}
      // shrink-0: in the phone strip a row keeps its width and the list scrolls.
      className="mt-1.5 first:mt-0 max-sm:mt-0 max-sm:shrink-0"
    >
      <div
        role="tab"
        aria-selected={active}
        aria-label={title}
        title={title}
        tabIndex={0}
        data-active-tab={active || undefined}
        draggable
        onDragStart={(e) => {
          s.setDraggingTabId(tab.id);
          e.dataTransfer.setData("text/plain", String(tab.id));
          e.dataTransfer.effectAllowed = "move";
        }}
        onDragOver={(e) => {
          if (s.draggingTabId === null || s.draggingTabId === tab.id) return;
          e.preventDefault();
          s.reorderTab(s.draggingTabId, tab.id);
        }}
        onDragEnd={() => s.setDraggingTabId(null)}
        onClick={select}
        onKeyDown={(e) => {
          // Only for the row itself: Enter on the close button is the button's.
          if (e.target !== e.currentTarget) return;
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          select();
        }}
        onAuxClick={(e) => {
          if (e.button === 1) {
            e.preventDefault();
            s.closeTab(tab.id);
          }
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          s.setContextMenu({ x: e.clientX, y: e.clientY, tabId: tab.id });
        }}
        className={`${TAB_ROW} ${active ? TAB_ON : picking ? TAB_PICK : TAB_OFF}`}
      >
        <Favicon
          src={tab.favicon}
          icon={page?.navIcon ?? page?.icon}
          letter={tab.title[0]?.toUpperCase() ?? ""}
          spin={active && s.loading}
        />
        <span
          className={`min-w-0 flex-1 truncate text-[13px] transition-colors sm:group-data-[rail]/side:hidden ${active ? "font-semibold" : ""}`}
        >
          {title}
        </span>
        {active && (
          // iOS sends no contextmenu on a long-press, so on touch this is the
          // only way to the tab menu.
          <button
            type="button"
            aria-label="Tab options"
            title="Tab options"
            onClick={(e) => {
              e.stopPropagation();
              const r = e.currentTarget.getBoundingClientRect();
              s.setContextMenu({ x: r.left, y: r.bottom + 4, tabId: tab.id });
            }}
            className={`hidden touch:flex ${TAB_BUTTON} text-black hover:bg-black/10!`}
          >
            <MoreHorizontal size={13} />
          </button>
        )}
        {!picking && (
          <button
            type="button"
            aria-label="Close tab"
            title="Close tab"
            onClick={(e) => s.closeTab(tab.id, e)}
            // Nothing hovers on a touch screen, so on the other rows this is
            // invisible there and must not take the tap meant for the tab.
            className={`flex ${TAB_BUTTON} ${
              active
                ? "text-black hover:bg-black/10!"
                : "text-(--bright-text) opacity-0 hover:bg-(--accent)/15! focus-visible:opacity-100 group-hover:opacity-100 touch:pointer-events-none"
            }`}
          >
            <X size={13} />
          </button>
        )}
      </div>
    </motion.div>
  );
}

function Sidebar({ s, open }: { s: Shell; open: boolean }) {
  const { tabStripRef, sidebarOrder } = s;
  // Sorted when the person's order changes: the registry is fixed for the life
  // of the page. Who may see a gated entry is not, so that part is filtered as
  // it is drawn.
  const links = useMemo(() => sidebarGroups(true, sidebarOrder)[0], [sidebarOrder]);
  const [w, setW] = useState(() => loadSide().w);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ x: number; w: number } | null>(null);
  const partners = Object.values(s.splits);
  const still = useReducedMotion();
  // A motion value, not state: a drag moves the width on every frame, and as
  // state each move re-rendered every tab row.
  const width = useMotionValue(open ? w : SIDE_RAIL);
  const resting = open ? w : SIDE_RAIL;
  useEffect(() => {
    if (still) width.set(resting);
    else animate(width, resting, SIDE_SPRING);
  }, [width, resting, still]);

  // Worked out from the event, not from `w`: the last move may not have
  // rendered yet when the button comes up.
  const endDrag = (e: ReactPointerEvent) => {
    const from = drag.current;
    if (!from) return;
    drag.current = null;
    const next = clampSide(from.w + e.clientX - from.x);
    setW(next);
    setDragging(false);
    saveSide({ w: next });
    // Also here, not only from the effect: released past a limit, the width
    // it settles to is the one it already had, and nothing would bring the
    // stretched edge back.
    if (still) width.set(next);
    else animate(width, next, SIDE_SPRING);
  };

  return (
    // The inline width motion writes needs no clearing below sm: an element
    // that is display:contents has no box for it to size.
    <motion.aside
      style={{ width }}
      data-rail={open ? undefined : ""}
      className="group/side relative flex shrink-0 flex-col max-sm:contents"
    >
      {/* Below sm it is the list inside that scrolls, not this strip: New Tab
          sits outside the scroller and so stays on screen however many tabs
          there are. The list's own padding is room for the active row's
          shadow, which the scroller would otherwise clip. */}
      {/* bg-(--bg) on this, the links below and the top bar is for glass:
          there --bg is the translucent tint and App's root paints nothing, so
          without it there is blurred wallpaper and nothing behind the labels.
          With glass off it is the colour the root already paints. The blur
          itself is the one layer in FernShell, not a glass-pane here. */}
      <div
        ref={tabStripRef}
        className="flex min-h-0 flex-1 flex-col bg-(--bg) max-sm:order-first max-sm:flex-none max-sm:flex-row max-sm:items-center max-sm:gap-0.5 max-sm:px-2"
      >
        {/* pb-0.5 and the row's own mb-1 make the 6px gap under New Tab. */}
        <div className="px-2 pb-0.5 max-sm:contents">
          <NavRow icon={Plus} label="New Tab" name="New tab" onClick={() => s.openTab()} />
        </div>
        <div
          role="tablist"
          aria-orientation="vertical"
          className="min-h-0 flex-1 overflow-y-auto px-2 pb-2 scrollbar-none max-sm:flex max-sm:min-w-0 max-sm:items-center max-sm:gap-1.5 max-sm:overflow-x-auto max-sm:overflow-y-hidden max-sm:px-1 max-sm:py-1.5"
        >
          <AnimatePresence initial={false}>
            {s.tabs.map((tab) => {
              const partnerId = s.splits[tab.id];
              // The second tab of a split is drawn in its partner's row, as
              // in Cherri's strip.
              if (partnerId === undefined && partners.includes(tab.id)) return null;
              return (
                <TabRow
                  key={tab.id}
                  s={s}
                  tab={tab}
                  partner={s.tabs.find((t) => t.id === partnerId)}
                />
              );
            })}
          </AnimatePresence>
        </div>
      </div>

      <nav className="bg-(--bg) px-2 pb-2 max-sm:order-last max-sm:flex max-sm:shrink-0 max-sm:justify-around max-sm:overflow-x-auto max-sm:border-t max-sm:border-(--border-4) max-sm:px-1 max-sm:pb-0 scrollbar-none">
        {links.filter(
          (p) =>
            !p.gate || { staff: s.modPanel, activity: s.activityPanel }[p.gate],
        ).map((p) => (
          <NavRow
            key={p.id}
            icon={p.navIcon ?? p.icon}
            label={p.fern!.label ?? p.navLabel ?? p.label}
            // An entry with no route is the Settings modal. One that gains a
            // route becomes a tab with no change here.
            onClick={() => (p.path ? goTo(s, p.id) : s.setSettingsOpen(true))}
          />
        ))}
      </nav>

      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
        title="Drag to resize, double-click to reset"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          // Stops the drag from selecting the text it passes over.
          e.preventDefault();
          // Captured, or the proxied iframes swallow the moves the moment the
          // pointer is over the content panel.
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, w };
          setDragging(true);
        }}
        onPointerMove={(e) => {
          const from = drag.current;
          if (!from) return;
          const to = stretchSide(from.w + e.clientX - from.x);
          if (still) width.set(to);
          else animate(width, to, SIDE_DRAG);
        }}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDoubleClick={() => {
          setW(SIDE_DEFAULT);
          saveSide({ w: SIDE_DEFAULT });
        }}
        // z-1, under the top bar's z-10: at the same level this, coming later
        // in the tree, drew over the address suggestions in a narrow window.
        data-dragging={dragging ? "" : undefined}
        className="group absolute inset-y-0 right-0 z-1 flex w-1.5 cursor-col-resize touch-none items-center sm:group-data-[rail]/side:hidden max-sm:hidden"
      >
        <div className="h-9 w-[3px] rounded-full bg-(--accent)/20 transition-[height,background-color] duration-200 ease-out group-hover:h-12 group-hover:bg-(--accent)/45 group-data-[dragging]:h-16 group-data-[dragging]:bg-(--accent)" />
      </div>
    </motion.aside>
  );
}

// ponytail: appears and goes without the height spring Cherri's bar has; each
// frame of that reflows the page under it.
function BookmarksBar({ s }: { s: Shell }) {
  if (s.bookmarks.length === 0) return null;
  return (
    // Tinted like the rest of the frame, and out over the gutter beside it.
    <div className="-mr-2 flex h-8 shrink-0 items-center gap-1 overflow-x-auto bg-(--bg) pr-2 pb-1.5 scrollbar-none max-sm:mr-0 max-sm:px-2">
      {s.bookmarks.map((bm, i) => {
        const label = s.getBookmarkLabel(bm);
        const icon = s.getFavicon(bm.url);
        return (
          <div
            key={i}
            className="group flex h-6 shrink-0 items-center gap-1.5 rounded-chip px-2.5 text-xs text-(--text) transition-colors hover:bg-(--accent)/10 hover:text-(--bright-text)"
          >
            <button
              type="button"
              onClick={() => s.navigateTab(bm.url)}
              className="flex items-center gap-1.5 outline-none"
            >
              {icon && <img src={icon} alt="" className="size-3.5 rounded-sm" />}
              <span className="max-w-40 truncate">{label}</span>
            </button>
            <button
              type="button"
              aria-label="Remove bookmark"
              title="Remove bookmark"
              onClick={async () => {
                const ok = await confirmDialog({
                  title: "Remove bookmark?",
                  message: `"${label}"`,
                  confirmText: "Delete",
                  danger: true,
                });
                if (ok) s.removeBookmark(i);
              }}
              className="-mr-1.5 flex size-4 shrink-0 items-center justify-center rounded-chip opacity-0 outline-none transition-colors hover:bg-rose-500/15 hover:text-rose-400 focus-visible:opacity-100 group-hover:opacity-100 touch:opacity-100"
            >
              <X size={12} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

// Not lazy(): see the rules at the top. The same chunk App's login route uses.
const loadLogin = () => import("../pages/Login");

// Login knows nothing of the dialog. It navigates when it is done (on to the
// profile) or to the reset page, so its router leaving /login is the signal.
function LoginLeft({ onLeave }: { onLeave: (path: string) => void }) {
  const { pathname } = useLocation();
  useEffect(() => {
    if (pathname !== "/login") onLeave(pathname);
  }, [pathname, onLeave]);
  return null;
}

function LoginHost({
  register,
  onLeave,
}: {
  register: boolean;
  onLeave: (path: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  // The root below is rendered once and outlives many renders of the shell;
  // this is how it reaches the handlers of the latest one.
  const leave = useRef(onLeave);
  useEffect(() => {
    leave.current = onLeave;
  });

  useEffect(() => {
    // A root of its own: Login navigates, and a router cannot nest under the
    // app's. In a fresh element so StrictMode's second run gets a clean one.
    const el = host.current!.appendChild(document.createElement("div"));
    const root = createRoot(el);
    let gone = false;
    loadLogin().then(
      ({ default: Login }) => {
        if (gone) return;
        // No route for the form: it stays mounted when its router moves on,
        // so the card keeps its shape while the dialog fades out.
        root.render(
          <ErrorBoundary>
            <MemoryRouter initialEntries={["/login" + (register ? "?register=1" : "")]}>
              <Login />
              <LoginLeft onLeave={(path) => leave.current(path)} />
            </MemoryRouter>
          </ErrorBoundary>,
        );
      },
      // A chunk that will not load (offline, or a deploy since this page was
      // opened): close, so there is never an empty card to be stuck behind.
      () => {
        if (!gone) leave.current("");
      },
    );
    // Deferred: React will not unmount a root while it is committing another.
    return () => {
      gone = true;
      queueMicrotask(() => {
        root.unmount();
        el.remove();
      });
    };
  }, [register]);

  return <div ref={host} />;
}

function SignInDialog({ s }: { s: Shell }) {
  const { signIn, setSignIn } = s;
  const signedOut = !s.sessionToken;

  // Fetched ahead for whoever may need it, so the card never opens empty.
  useEffect(() => {
    if (signedOut) void loadLogin().catch(() => {});
  }, [signedOut]);

  useEffect(() => {
    if (!signIn) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSignIn(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [signIn, setSignIn]);

  return (
    <AnimatePresence>
      {signIn && (
        <motion.div
          className={MODAL_BACKDROP}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          onClick={() => setSignIn(null)}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={signIn === "register" ? "Create account" : "Sign in"}
            className={`${MODAL_PANEL} max-h-full overflow-y-auto`}
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.96 }}
            transition={{ duration: 0.15 }}
            onClick={(e) => e.stopPropagation()}
          >
            <LoginHost
              register={signIn === "register"}
              // A sign-in sends the form on to the profile and App has already
              // closed the dialog by then. The one address worth following is
              // the reset link.
              onLeave={(path) => {
                setSignIn(null);
                if (path === "/reset") s.openTab(SCHEME + "reset");
              }}
            />
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export default function FernShell({ s }: { s: Shell }) {
  const [open, setOpen] = useState(() => loadSide().open);

  return (
    // No DOM node of its own, so it can sit above the panes.
    <MotionConfig reducedMotion="user">
      {/* The enter is opacity only, and in CSS: a transform on this element,
          even for 200ms, would re-anchor every fixed overlay in the tabs. */}
      <div className="flex min-h-0 min-w-0 flex-1 animate-[tabFadeIn_200ms_ease-out] flex-col text-(--bright-text)">
        {/* The frame's one blur under glass, behind everything in it. A
            glass-pane each on the top bar and the sidebar left the content
            panel and the gutter around it showing the wallpaper sharp, and a
            seam wherever two of them met. Not an ancestor of the panes, so it
            re-anchors nothing; below z-0 so it blurs the wallpaper only. */}
        <div aria-hidden className="glass-pane pointer-events-none fixed inset-0 -z-1" />
        <EmailNag
          sessionToken={s.sessionToken}
          // The email row is on the profile page; Settings has none.
          onAddEmail={() => goTo(s, "profile")}
        />
        <TopBar
          s={s}
          open={open}
          onToggle={() => {
            saveSide({ open: !open });
            setOpen(!open);
          }}
        />
        <div className="flex min-h-0 flex-1 max-sm:flex-col">
          <Sidebar s={s} open={open} />
          <div className="flex min-h-0 min-w-0 flex-1 flex-col pr-2 pb-2 max-sm:p-0">
            {/* Always here, drawing nothing when there are none, so what
                sits before the panes never changes. */}
            <BookmarksBar s={s} />
            {/* --bg is stepped up for the pages only: their roots paint
                bg-(--bg) and have to match the panel, not the frame. */}
            <div className="relative flex min-h-0 flex-1">
              <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden rounded-[10px] [--bg:var(--bg-1)] max-sm:rounded-none">
                {s.panes}
              </div>
              {/* The frame's tint in the gutter and outside the panel's
                  rounded corners, where nothing else paints under glass. A
                  spread shadow because it stops at the panel's edge: a fill
                  behind the panel would tint the pages a second time. */}
              <div
                aria-hidden
                className="pointer-events-none absolute top-0 -right-2 -bottom-2 left-0 overflow-hidden max-sm:hidden"
              >
                <div className="absolute top-0 right-2 bottom-2 left-0 rounded-[10px] shadow-[0_0_0_16px_var(--bg)]" />
              </div>
            </div>
          </div>
        </div>
        <SignInDialog s={s} />
      </div>
    </MotionConfig>
  );
}
