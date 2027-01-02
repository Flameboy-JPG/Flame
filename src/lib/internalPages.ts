import {
  Bot,
  Book,
  BookOpen,
  Clapperboard,
  Calendar,
  Gamepad2,
  Globe,
  Home,
  Logs,
  MessageSquare,
  MessagesSquare,
  Music,
  Music2,
  Puzzle,
  Radar,
  ScrollText,
  Settings,
  Shield,
  ShoppingBag,
  Star,
  Trophy,
  Dices,
  User,
  Users,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { matchPath } from "react-router-dom";
import { BRAND, LOOK, NAME } from "./brand";

// Every flame:// page, declared once. The shell's routes, tab titles and
// sidebar (App.tsx), the standalone routes (main.tsx), Home's drawer and
// shortcut icons, and the address-bar suggestions are all read from this list;
// they used to be five hand-kept lists that had drifted apart. Adding a page is
// one entry here plus its component in PAGE_COMPONENTS in App.tsx, which the
// compiler asks for.
//
// The per-surface overrides (navLabel, navIcon, suggestIcon, appLabel) hold
// the places where those lists already differed, so nothing on screen moved.

export type InternalPage = {
  /** flame://<id>, and what a tab's internalPath holds. */
  id: string;
  /** Its route, in a tab's router and standalone. Only Flame's Settings has
   * none: there it is a modal the shell opens, not a page. */
  path?: string;
  /** Tab title. */
  label: string;
  /** Home's drawer and shortcut tiles, and the default elsewhere. */
  icon?: LucideIcon;
  /** Sidebar group. Order within a group is the order of this list. */
  nav?: "top" | "bottom";
  navLabel?: string;
  navIcon?: LucideIcon;
  /** Sidebar entry shown only to those /api/mod/access lets in. */
  gate?: "staff" | "activity" | "admin";
  /** Position in Home's All Apps drawer. A number because the drawer's order
   * (AI before Chat) is not the sidebar's. */
  drawer?: number;
  /** Offered by the address bar. */
  suggest?: true;
  suggestIcon?: LucideIcon;
  /** Drawer and suggestion label, where it is longer than the tab title. */
  appLabel?: string;
  /** Reached from another page (a reset link, a ROM, a member row), so the
   * bare word typed in the address bar searches the web instead. */
  hidden?: true;
  /** Fern's sidebar: the position there (1 is first) and its label where it
   * differs from the tab title. `own` marks a label that is Fern's name for
   * the page and not the look's: Flame wearing the look keeps its own. */
  fern?: { nav: number; label?: string; own?: true };
  /** A page that exists on one site only. The other brand's registry, routes
   * and lookups skip it, so its address falls through to Home there. */
  only?: "flame" | "fern";
};

// Exported for the test, which reads both sites' lists out of it.
export const PAGES = [
  { id: "home", path: "/h", label: "Home", icon: Home, nav: "top", suggest: true, suggestIcon: Globe },
  { id: "browser", path: "/browser", label: "Browser", icon: Globe, hidden: true },
  { id: "history", path: "/history", label: "History", icon: Logs, hidden: true },
  { id: "g", path: "/g", label: "Games", icon: Gamepad2, nav: "top", drawer: 1, suggest: true, fern: { nav: 4 } },
  { id: "music", path: "/music", label: "Music", icon: Music, nav: "top", navIcon: Music2, drawer: 2, suggest: true, fern: { nav: 3 } },
  { id: "movies", path: "/movies", label: "Movies", icon: Clapperboard, nav: "top", drawer: 12, suggest: true },
  { id: "manga", path: "/manga", label: "Manga", icon: BookOpen, nav: "top", drawer: 13, suggest: true },
  { id: "books", path: "/books", label: "Books", icon: Book, nav: "top", drawer: 14, suggest: true },
  { id: "chat", path: "/chat", label: "Chatrooms", icon: MessagesSquare, nav: "top", navLabel: "Chat", navIcon: MessageSquare, drawer: 4, suggest: true, fern: { nav: 2 } },
  { id: "assistant", path: "/assistant", label: "AI", appLabel: "AI Assistant", icon: Bot, nav: "top", drawer: 3, suggest: true, fern: { nav: 1, label: `${NAME} AI` } },
  { id: "shop", path: "/shop", label: "Shop", icon: ShoppingBag, hidden: true },
  { id: "settings", label: "Settings", icon: Star, suggest: true, suggestIcon: Settings, fern: { nav: 7 }, only: "flame" },
  { id: "settings", path: "/settings", label: "Settings", icon: Settings, suggest: true, only: "fern", fern: { nav: 7 } },
  { id: "play", path: "/p", label: "Playables", icon: Dices, hidden: true },
  { id: "members", path: "/members", label: "Members", icon: Users, hidden: true },
  { id: "profile", path: "/profile", label: "Profile", icon: User, nav: "bottom", drawer: 5, suggest: true },
  { id: "adminpanel", path: "/adminpanel", label: "Admin Panel", icon: Shield, nav: "bottom", gate: "admin" },
  { id: "changelog", path: "/changelog", label: "Changelog", icon: Calendar, hidden: true },
  { id: "mod", path: "/mod", label: "Mod panel", icon: Shield, hidden: true },
  { id: "activity", path: "/activity", label: "Activity", icon: Radar, hidden: true },
  { id: "extensions", path: "/extensions", label: "Extensions", icon: Puzzle, drawer: 10, suggest: true },
  { id: "tools", path: "/tools", label: "Tools", icon: Wrench, drawer: 7, suggest: true },
  { id: "leaderboard", path: "/leaderboard", label: "Leaderboards", icon: Trophy, drawer: 11, suggest: true },
  { id: "login", path: "/login", label: "Login", suggest: true, suggestIcon: User },
  { id: "embed", path: "/embed", label: "Embed" },
  { id: "launcher", path: "/l", label: "Launcher" },
  { id: "compat", path: "/compat", label: "Compat" },
  { id: "achievements", path: "/achievements", label: "Achievements" },
  { id: "reset", path: "/reset", label: "Reset password", hidden: true },
  { id: "verify-email", path: "/verify-email", label: "Verify email", hidden: true },
  { id: "legal", path: "/legal", label: "Legal", hidden: true },
  { id: "emu", path: "/emu", label: "Emulator", hidden: true },
  { id: "profile/view", path: "/profile/view/:handle", label: "Profile", hidden: true },
] as const satisfies readonly InternalPage[];

type Routed = Extract<(typeof PAGES)[number], { path: string }>;
/** The ids that need a component, as literals. */
export type RoutedPageId = Routed["id"];

/** The pages that exist on `brand`. Pure and taking the brand, so the filter is
 * testable without a Fern build. `site` is whose site it is, where that is not
 * the look: Flame in Fern's look is `("fern", "flame")`. */
export function pagesFor<T extends InternalPage>(
  pages: readonly T[],
  brand: "flame" | "fern",
  site: "flame" | "fern" = brand,
): T[] {
  return pages
    .filter((p) => !p.only || p.only === brand)
    // A tab is titled from `label`, so Fern's name for a page ("Marketplace")
    // has to be there too, or the tab says "Shop" beside a link that does not.
    .map((p) =>
      brand === "fern" && p.fern?.label && (!p.fern.own || site === "fern")
        ? ({ ...p, label: p.fern.label } as T)
        : p,
    );
}

const LIVE = pagesFor(PAGES, LOOK, BRAND);

export const INTERNAL_PAGES: readonly InternalPage[] = LIVE;

export const ROUTED_PAGES: readonly Routed[] = LIVE.filter(
  (p): p is Routed => "path" in p,
);

const BY_ID = new Map(INTERNAL_PAGES.map((p) => [p.id, p]));

export function internalPage(id: string): InternalPage | undefined {
  return BY_ID.get(id);
}

/** `pages` in the person's order (the `sidebarOrder` setting): the ids it
 * names come first, in its order, and the rest follow in the order they came
 * in. So a page added later lands after the ones already arranged, and an id
 * that is no page here (it is the other site's, or was removed) does nothing. */
export function orderPages<T extends { id: string }>(
  pages: readonly T[],
  order: readonly string[],
): T[] {
  const rank = (p: T) => {
    const at = order.indexOf(p.id);
    return at < 0 ? order.length : at;
  };
  // Array.prototype.sort is stable, which is what keeps the rest in place.
  return [...pages].sort((a, b) => rank(a) - rank(b));
}

/** The sidebar's entries as each shell draws them, in the person's order:
 * Flame's rail is two groups with a rule between them and an entry stays in
 * its own, Fern's link list is one. Both shells and the Settings list read
 * this, so they cannot disagree about what is in the sidebar. Who may see a
 * gated entry is not known here; the caller filters on `gate` as it draws. */
export function sidebarGroups(
  fernShell: boolean,
  order: readonly string[],
  pages: readonly InternalPage[] = INTERNAL_PAGES,
): InternalPage[][] {
  const groups = fernShell
    ? [pages.filter((p) => p.fern).sort((a, b) => a.fern!.nav - b.fern!.nav)]
    : (["top", "bottom"] as const).map((nav) => pages.filter((p) => p.nav === nav));
  return groups.map((group) => orderPages(group, order));
}

/** The scheme this site shows. Both are accepted on either site, because
 * addresses are pasted between them. */
export const SCHEME = BRAND + "://";

const ANY_SCHEME = /^(?:flame|fern):\/\//i;

/** What follows flame:// or fern:// (the scheme in any case), or null for an
 * address that uses neither. */
export function internalRest(url: string): string | null {
  const m = ANY_SCHEME.exec(url);
  return m ? url.slice(m[0].length) : null;
}

export function isInternalUrl(url: string): boolean {
  return internalRest(url) !== null;
}

/** The route a flame:// or fern:// address renders, query included. An address
 * nothing answers to gets Home, as it always has. */
export function routeForAddress(url: string): string {
  const rest = internalRest(url) ?? "";
  const q = rest.indexOf("?");
  const name = q >= 0 ? rest.slice(0, q) : rest;
  const query = q >= 0 ? rest.slice(q) : "";
  const path = BY_ID.get(name)?.path;
  if (path && !path.includes(":")) return path + query;
  // A pattern with its parameters filled in is spelled as the route itself:
  // flame://profile/view/@name.
  const filled = `/${name}`;
  const pattern = ROUTED_PAGES.some(
    (p) => p.path.includes(":") && matchPath(p.path, filled),
  );
  return (pattern ? filled : "/h") + query;
}

/** The reverse, for a route a tab's own router has moved to: which page that
 * is and the address that leads back to it. Null for a route no page owns. */
export function addressForRoute(
  route: string,
): { id: string; label: string; url: string } | null {
  const q = route.indexOf("?");
  const pathname = q >= 0 ? route.slice(0, q) : route;
  const page = ROUTED_PAGES.find((p) => matchPath(p.path, pathname));
  if (!page) return null;
  const name = page.path.includes(":") ? pathname.slice(1) : page.id;
  return {
    id: page.id,
    label: page.label,
    url: SCHEME + name + (q >= 0 ? route.slice(q) : ""),
  };
}
