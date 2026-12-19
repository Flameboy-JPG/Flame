import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type MouseEvent,
} from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowLeft,
  ArrowRight,
  CircleUserRound,
  Columns2,
  ExternalLink,
  Globe,
  Lock,
  Maximize2,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  RotateCw,
  Search,
  Star,
  Trash2,
  User,
} from "lucide-react";
import type { Controller } from "@mercuryworkshop/scramjet-controller";
import type { Tab } from "../App";
import ContextMenu, { type MenuEntry } from "../components/ContextMenu";
import ExtensionToolbar from "../components/ExtensionToolbar";
import Suggest from "../components/Suggestions";
import { safeAvatarUrl } from "../lib/artwork";
import { INTERNAL_PAGES, SCHEME, internalPage } from "../lib/internalPages";
import { ME_REFRESHED, getMe } from "../lib/me";
import Hold from "./Hold";
import MediaPill from "./MediaPill";
import type { Shell } from "./Shell";

const SPRING = { type: "spring", duration: 0.45, bounce: 0.18 } as const;
const EASE = [0.2, 0, 0, 1] as const;

const TOOL =
  "flex size-8 shrink-0 items-center justify-center rounded-chip outline-none active:scale-90 disabled:pointer-events-none disabled:opacity-50";
const TOOL_VARIANT = {
  neutral:
    "text-(--text) transition-[background-color,color,opacity,scale] hover:bg-(--bg-2) hover:text-(--bright-text)",
  primary: "bg-(--accent) text-black transition-[opacity,scale] hover:opacity-85",
  accent: "text-(--accent) transition-[background-color,opacity,scale] hover:bg-(--bg-2)",
  tonal:
    "bg-(--bg-3) text-(--text) transition-[background-color,color,opacity,scale] hover:bg-(--bright-text)/10 hover:text-(--bright-text)",
};

// disabled:pointer-events-none is not in the brief's string: a disabled button
// swallows the click, and this one sits in the address field, where a click
// has to reach the pill behind it and focus the input.
const SITE_INFO =
  "-my-0.5 flex h-6 shrink-0 items-center gap-1.5 rounded-chip outline-none transition-[background-color,color,scale] enabled:active:scale-95 disabled:pointer-events-none disabled:cursor-text";
const SITE_SECURE =
  "-mx-1 px-1 text-(--text-muted) enabled:hover:bg-(--bright-text)/10 enabled:hover:text-(--bright-text)";
const SITE_INSECURE = "-ml-1.5 bg-rose-500/10 px-1.5 text-rose-400 enabled:hover:bg-rose-500/20";

// shrink-0 and whitespace-nowrap are not in the brief's string: squeezed on a
// phone, "Sign in" would break onto two lines inside a 28px pill.
const ACCOUNT =
  "flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-chip px-2.5 text-[13px] font-medium outline-none";

// w-60, the width ShellMenu asks ContextMenu for: the menu is placed by its
// left edge, and this one hangs from the right edge of its button.
const MENU_WIDTH = 240;

/** Focuses the tab a page is open in, or opens it. Through openTab even for a
 * page that is a dialog today: openTab is what knows that. */
function openPage(s: Shell, id: string) {
  const open = s.tabs.find((t) => t.internalPath === id);
  if (open) s.setActiveId(open.id);
  else s.openTab(SCHEME + id);
}

/** A proxied tab's address. Null for an internal page, and for an extension's
 * new-tab page, which is neither. */
function siteOf(tab: Tab | null): URL | null {
  if (!tab || tab.isInternal) return null;
  try {
    const url = new URL(tab.url);
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

// Scramjet gives a proxied page no storage of its own: the page's localStorage
// and sessionStorage are the app's, with every key written as
// `${location.host}@${key}` (client/dom/storage.ts in scramjet 2.0.67). That
// prefix is all that tells one site's keys from another's and from ours, which
// never start with a host and an @.
function clearStorage(host: string) {
  try {
    for (const store of [localStorage, sessionStorage]) {
      for (const key of Object.keys(store)) {
        if (key.startsWith(`${host}@`)) store.removeItem(key);
      }
    }
  } catch {
    // Storage is blocked in this browser, so there is nothing of the site's.
  }
}

/** Whether the jar sends this cookie to `hostname`: its own getCookies() test,
 * less a cookie set on a bare TLD, which is no one site's. A cookie on a parent
 * domain counts, as it does in a browser's own "clear site data": the sign-in
 * for www.example.com is kept on .example.com. */
function cookieIsFor(domain: string, hostOnly: boolean, hostname: string) {
  if (domain === hostname) return true;
  return !hostOnly && domain.includes(".") && hostname.endsWith(`.${domain}`);
}

// One jar holds every proxied site's cookies, and the controller types it as
// `any`. In scramjet 2.0.67 (shared/cookie.ts) dump() is JSON of
// { ".domain@path@name": { domain: ".domain", hostOnly, ... } } and load()
// replaces the jar with such a string. Anything that does not look like that
// leaves the jar alone: a wrong guess here signs the user out of every other
// site. Open pages of the same site keep their own copy until they navigate.
async function clearCookies(controller: Controller | null, hostname: string) {
  const jar = controller?.cookieJar as
    | { dump?: () => unknown; load?: (cookies: string) => void }
    | undefined;
  if (
    !controller ||
    typeof jar?.dump !== "function" ||
    typeof jar.load !== "function" ||
    typeof controller.persistCookies !== "function"
  )
    return;
  const dump = jar.dump();
  const all: unknown = typeof dump === "string" ? JSON.parse(dump) : null;
  if (!all || typeof all !== "object" || Array.isArray(all)) return;
  const kept: Record<string, unknown> = {};
  let removed = 0;
  for (const [id, cookie] of Object.entries(all)) {
    const { domain, hostOnly } = (cookie ?? {}) as { domain?: unknown; hostOnly?: unknown };
    if (typeof domain !== "string" || !domain.startsWith(".")) return;
    if (cookieIsFor(domain.slice(1), hostOnly === true, hostname)) removed += 1;
    else kept[id] = cookie;
  }
  if (!removed) return;
  jar.load(JSON.stringify(kept));
  // Writes the saved copy and tells the app's other windows to reread it.
  await controller.persistCookies();
}

/** Where a button's menu is open, and the handlers that toggle it. ContextMenu
 * closes itself on a press anywhere outside it, its own button included, so a
 * click that only toggled would close the menu and open it again. */
function useMenu(place: (button: DOMRect) => { x: number; y: number }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const pressedOpen = useRef(false);
  const close = useCallback(() => setAt(null), []);
  const trigger = {
    onPointerDown: () => {
      pressedOpen.current = !!at;
    },
    onClick: (e: MouseEvent<HTMLElement>) => {
      const wasOpen = pressedOpen.current || !!at;
      pressedOpen.current = false;
      setAt(wasOpen ? null : place(e.currentTarget.getBoundingClientRect()));
    },
  };
  return { at, close, trigger };
}

function ToolButton({
  label,
  variant = "neutral",
  className = "",
  ...rest
}: {
  label: string;
  variant?: keyof typeof TOOL_VARIANT;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      aria-label={label}
      data-tip={label}
      className={`tip ${TOOL} ${TOOL_VARIANT[variant]} ${className}`}
      {...rest}
    />
  );
}

function SiteInfo({ s }: { s: Shell }) {
  const menu = useMenu((button) => ({ x: button.left, y: button.bottom + 6 }));
  const site = siteOf(s.activeTab);
  const page = internalPage(s.activeInternalPath ?? "");
  const PageIcon = page?.navIcon ?? page?.icon;
  const [icon, Icon] = s.inputFocused
    ? (["search", Search] as const)
    : site
      ? s.isSecure
        ? (["lock", Lock] as const)
        : (["globe", Globe] as const)
      : PageIcon
        ? ([page!.id, PageIcon] as const)
        : (["search", Search] as const);
  const insecure = !!site && !s.isSecure && !s.inputFocused;

  // Asked for by holding the button in the popover, which says what goes.
  const clear = async () => {
    if (!site) return;
    menu.close();
    clearStorage(site.host);
    await clearCookies(s.scramjetRef.current, site.hostname).catch(() => {});
    s.handleRefresh();
  };

  return (
    <>
      {/* title, not the tip the other top-bar buttons use: the address pill
          clips, and the tip hangs outside its button. */}
      <button
        type="button"
        disabled={!site || s.inputFocused}
        aria-label="Site information"
        title="Site information"
        className={`${SITE_INFO} ${insecure ? SITE_INSECURE : SITE_SECURE}`}
        {...menu.trigger}
      >
        <span className="relative flex size-4 items-center justify-center">
          <AnimatePresence initial={false}>
            <motion.span
              key={icon}
              initial={{ opacity: 0, scale: 0.6 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.6 }}
              transition={{ duration: 0.15 }}
              className="absolute inset-0 flex items-center justify-center"
            >
              <Icon size={14} />
            </motion.span>
          </AnimatePresence>
        </span>
        {insecure && <span className="text-xs font-medium max-sm:hidden">Not secure</span>}
      </button>
      {/* ContextMenu's exit plays only under an AnimatePresence. */}
      <AnimatePresence>
        {menu.at && site && (
          <ContextMenu
            key="menu"
            x={menu.at.x}
            y={menu.at.y}
            panelClass="w-72"
            onClose={menu.close}
            header={
              <div className="flex items-center gap-2.5">
                {s.isSecure ? (
                  <Lock size={14} className="shrink-0 text-(--text-muted)" />
                ) : (
                  <Globe size={14} className="shrink-0 text-rose-400" />
                )}
                <div className="min-w-0">
                  <p className="font-medium text-(--bright-text)">
                    {s.isSecure ? "Connection is secure" : "Connection is not secure"}
                  </p>
                  <p className="truncate text-xs text-(--text-muted)">{site.host}</p>
                </div>
              </div>
            }
            items={[]}
            footer={
              <div className="px-1 pt-1 pb-0.5">
                <Hold
                  tone="danger"
                  onHold={() => void clear()}
                  className="h-9 w-full rounded-pill px-4 text-[13px] font-medium"
                >
                  <Trash2 size={14} />
                  Hold to clear site data
                </Hold>
                <p className="px-1.5 pt-1.5 text-xs text-(--text-muted)">
                  Clears its cookies and saved data. You will be signed out of it, and the page reloads.
                </p>
              </div>
            }
          />
        )}
      </AnimatePresence>
    </>
  );
}

function AddressBar({ s }: { s: Shell }) {
  // Taken out before use: `ref={s.urlInputRef}` makes the react-hooks lint read
  // every later `s.x` in the render as a ref access.
  const { urlInputRef } = s;
  return (
    // translate-none below sm, not translate-x-0: any translate but `none`
    // keeps this the box the suggestions are placed from, and on a phone they
    // have to span the bar and not the field.
    <div className="absolute left-1/2 top-1/2 z-10 w-2/5 min-w-0 -translate-x-1/2 -translate-y-1/2 max-sm:static max-sm:w-auto max-sm:flex-1 max-sm:translate-none">
      <div
        className="relative flex cursor-text items-center gap-2 overflow-hidden rounded-pill bg-(--bg-2) px-3 py-1.5 transition-colors focus-within:bg-(--bg-3)/60"
        // Its own padding only. The site menu is a portal, and React bubbles
        // a click in a portal to here: every pick in it would focus the field.
        onClick={(e) => e.target === e.currentTarget && urlInputRef.current?.focus()}
      >
        <SiteInfo s={s} />
        <input
          ref={urlInputRef}
          type="text"
          aria-label="Address"
          value={s.inputFocused ? s.inputVal : s.displayUrl}
          onChange={(e) => s.setInputVal(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") s.navigateTab(s.inputVal);
            // Cherri's field keeps focus after Enter and has no Escape, which
            // leaves the suggestions up over the page that was asked for.
            if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
          }}
          onFocus={(e) => {
            s.setInputFocused(true);
            s.setInputVal(s.displayUrl);
            setTimeout(() => e.target.select(), 0);
          }}
          onBlur={() => s.setInputFocused(false)}
          placeholder="Search or enter address"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          enterKeyHint="go"
          className="h-5 w-full min-w-0 bg-transparent text-[13px] text-(--bright-text) outline-none placeholder:text-(--text-muted)"
        />
        <AnimatePresence>
          {s.loading && (
            <motion.span
              key="bar"
              initial={{ scaleX: 0.06, opacity: 1 }}
              animate={{
                scaleX: 0.92,
                transition: { duration: 12, ease: [0.05, 0.75, 0.2, 1] },
              }}
              exit={{
                scaleX: 1,
                opacity: 0,
                transition: {
                  scaleX: { duration: 0.24 },
                  opacity: { duration: 0.2, delay: 0.24 },
                },
              }}
              className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] origin-left rounded-full bg-(--accent) shadow-[0_-2px_6px_color-mix(in_srgb,var(--accent)_55%,transparent),0_-6px_16px_color-mix(in_srgb,var(--accent)_22%,transparent)]"
            />
          )}
        </AnimatePresence>
      </div>
      {/* Beside the pill, not in it as in Cherri: the pill clips. */}
      {s.inputFocused && (
        <Suggest
          query={s.inputVal}
          bookmarks={s.bookmarks}
          tabs={s.tabs}
          onSelect={(url) => {
            s.navigateTab(url);
            urlInputRef.current?.blur();
          }}
        />
      )}
      <AnimatePresence>
        {s.splitPicking && (
          <motion.div
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.15 }}
            className="pointer-events-none absolute inset-x-0 top-full mt-2 flex justify-center"
          >
            <span className="whitespace-nowrap rounded-chip bg-(--accent) px-2.5 py-1 text-xs font-medium text-black shadow-sm">
              Click a tab to split · Esc to cancel
            </span>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function ShellMenu({
  s,
  bookmarked,
  onBookmark,
}: {
  s: Shell;
  bookmarked: boolean;
  onBookmark: () => void;
}) {
  const menu = useMenu((button) => ({ x: button.right - MENU_WIDTH, y: button.bottom + 6 }));

  const items = (): (MenuEntry | false)[] => {
    // A touch screen has no room for a second pane or window, and no star in
    // the bar: Cherri's toolbar makes the same trade below sm.
    const touch = window.matchMedia("(hover: none)").matches;
    const pages = INTERNAL_PAGES.filter(
      (p) =>
        !p.fern &&
        p.id !== "profile" &&
        (p.drawer !== undefined || (p.gate === "activity" && s.activityPanel)),
    ).sort((a, b) => (a.drawer ?? Infinity) - (b.drawer ?? Infinity));
    return [
      s.sessionToken
        ? { label: "Profile", icon: <User size={14} />, onSelect: () => openPage(s, "profile") }
        : {
            label: "Sign in",
            icon: <CircleUserRound size={14} />,
            onSelect: () => s.setSignIn("login"),
          },
      ...pages.map((p) => {
        const Icon = p.navIcon ?? p.icon;
        return {
          label: p.navLabel ?? p.label,
          icon: Icon ? <Icon size={14} /> : null,
          onSelect: () => openPage(s, p.id),
        };
      }),
      "divider",
      !touch && {
        label: s.splitId !== null ? "Remove split" : "Split view",
        icon: <Columns2 size={14} />,
        onSelect: s.toggleSplit,
      },
      !touch && {
        label: "Open in a new window",
        icon: <ExternalLink size={14} />,
        onSelect: s.handlePopout,
      },
      !touch && { label: "Fullscreen", icon: <Maximize2 size={14} />, onSelect: s.handleFullscreen },
      touch && {
        label: bookmarked ? "Remove bookmark" : "Bookmark this page",
        icon: <Star size={14} />,
        onSelect: onBookmark,
      },
    ];
  };

  return (
    <>
      <ToolButton label="Menu" aria-haspopup="menu" aria-expanded={!!menu.at} {...menu.trigger}>
        <Menu size={16} />
      </ToolButton>
      <AnimatePresence>
        {menu.at && (
          <ContextMenu
            key="menu"
            x={menu.at.x}
            y={menu.at.y}
            panelClass="w-60"
            items={items()}
            onClose={menu.close}
          />
        )}
      </AnimatePresence>
    </>
  );
}

function AccountPill({ s }: { s: Shell }) {
  const [name, setName] = useState<string | null>(null);
  const [pfp, setPfp] = useState<string>();
  // The picture that failed to load, so the next one gets its own try. null
  // and not undefined to begin with: an account with no picture has no pfp
  // field, and "nothing failed" must not read as "that one failed".
  const [bad, setBad] = useState<string | null>(null);
  const token = s.sessionToken;
  // The token is only the trigger, as in App: getMe() reads the stored one and
  // answers null without it. App answers `cherri:session` with refreshMe(),
  // so this event covers a sign-in, a sign-out and a rename.
  useEffect(() => {
    let stale = false;
    const load = () => {
      getMe()
        .then((me) => {
          if (stale) return;
          setName(me?.username ?? null);
          setPfp(me?.pfp);
        })
        .catch(() => {});
    };
    load();
    window.addEventListener(ME_REFRESHED, load);
    return () => {
      stale = true;
      window.removeEventListener(ME_REFRESHED, load);
    };
  }, [token]);

  if (!token)
    return (
      <button
        type="button"
        onClick={() => s.setSignIn("login")}
        className={`${ACCOUNT} bg-(--bg-2) text-(--bright-text) transition-colors hover:bg-(--bg-3)`}
      >
        <CircleUserRound size={16} />
        Sign in
      </button>
    );
  return (
    <motion.button
      type="button"
      // The tip lines up with the right edge: centred, it would run off the
      // window when the pill is narrow.
      aria-label="Profile"
      data-tip="Profile"
      initial={{ scale: 0.9 }}
      animate={{ scale: 1 }}
      whileTap={{ scale: 0.95 }}
      transition={SPRING}
      onClick={() => openPage(s, "profile")}
      className={`tip [--tip-x:100%] ${ACCOUNT} bg-(--accent) text-black transition-opacity hover:opacity-85`}
    >
      {/* Their picture, or the default one safeAvatarUrl() answers with for
          an account that has none. Pulled out to the pill's edge so it sits
          the same 4px from the left as from the top; below lg, where the name
          is hidden, from the right too. max-w-none: there the pill's content
          box is 8px wide, and an image is capped at its container's width. */}
      {name === null || (pfp ?? "") === bad ? (
        <CircleUserRound size={16} />
      ) : (
        <img
          src={safeAvatarUrl(pfp)}
          alt=""
          draggable={false}
          onError={() => setBad(pfp ?? "")}
          className="-ml-1.5 size-5 max-w-none shrink-0 rounded-full object-cover max-lg:-mr-1.5"
        />
      )}
      {/* Hidden below lg, not only below sm: the address is centred at 40% of
          the bar, which leaves this side 30%. Three buttons and a pill with a
          12-letter name need about 230px, so under some 800px of window the
          star would slide beneath the address. */}
      <span className="max-w-32 truncate max-lg:hidden">{name ?? "Profile"}</span>
    </motion.button>
  );
}

export default function TopBar({
  s,
  open,
  onToggle,
}: {
  s: Shell;
  /** Whether the sidebar is expanded. */
  open: boolean;
  onToggle: () => void;
}) {
  const [reloads, setReloads] = useState(0);
  const tab = s.activeTab;
  const bookmark = tab?.url ? s.bookmarks.findIndex((b) => b.url === tab.url) : -1;
  const bookmarked = bookmark >= 0;
  // Cherri's star only ever adds. This one shows whether the page is saved, so
  // a second press has to take it back out.
  const toggleBookmark = () => {
    if (bookmarked) s.removeBookmark(bookmark);
    else if (tab?.url) s.setBookmarkModal({ url: tab.url, name: tab.title });
  };

  return (
    // bg-(--bg): the tint under glass. See the note on the sidebar in Shell.tsx.
    <div className="relative z-10 flex h-11 shrink-0 items-center gap-0.5 bg-(--bg) px-2">
      <div className="flex h-full w-[calc(30%-0.5rem)] min-w-fit shrink-0 items-center gap-0.5 max-sm:w-auto">
        <ToolButton
          label={open ? "Collapse sidebar" : "Expand sidebar"}
          onClick={onToggle}
          // The first thing in the window: a centred tip would run off its edge.
          className="ml-1 [--tip-x:0%] max-sm:hidden"
        >
          {open ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
        </ToolButton>
        <ToolButton label="Back" onClick={s.handleBack} disabled={s.cannotGoBack}>
          <ArrowLeft size={16} />
        </ToolButton>
        <ToolButton
          label="Forward"
          onClick={s.handleForward}
          disabled={s.cannotGoForward}
          className="max-sm:hidden"
        >
          <ArrowRight size={16} />
        </ToolButton>
        <ToolButton
          label="Reload"
          onClick={() => {
            setReloads((n) => n + 1);
            s.handleRefresh();
          }}
        >
          <motion.span
            key={reloads}
            initial={reloads ? { rotate: -360 } : false}
            animate={{ rotate: 0 }}
            transition={{ duration: 0.45, ease: EASE }}
            className="flex"
          >
            <RotateCw size={16} />
          </motion.span>
        </ToolButton>
        <div className="@container flex h-full min-w-0 flex-1 items-center justify-end pl-1 pr-2 max-sm:flex-none">
          <div className="hidden max-w-full min-w-0 @min-[8rem]:flex max-sm:flex">
            <MediaPill s={s} />
          </div>
        </div>
      </div>

      <AddressBar s={s} />

      <span className="flex-1 max-sm:hidden" />
      <ToolButton
        label={bookmarked ? "Remove bookmark" : "Bookmark this page"}
        variant={bookmarked ? "accent" : "neutral"}
        onClick={toggleBookmark}
        className="max-sm:hidden"
      >
        <motion.span
          key={String(bookmarked)}
          initial={bookmarked ? { scale: 0.6 } : false}
          animate={{ scale: 1 }}
          transition={SPRING}
          className="flex"
        >
          <Star size={16} fill={bookmarked ? "currentColor" : "none"} />
        </motion.span>
      </ToolButton>
      {/* contents: when there is nothing to show, no empty box takes a gap. */}
      <div className="contents max-sm:hidden">
        <ExtensionToolbar
          sapphire={s.sapphire}
          activeTabId={s.activeId}
          onOpenManager={() => openPage(s, "extensions")}
          compact
          triggerClassName={`${TOOL} ${TOOL_VARIANT.neutral}`}
        />
      </div>
      <ShellMenu s={s} bookmarked={bookmarked} onBookmark={toggleBookmark} />
      <AccountPill s={s} />
    </div>
  );
}
