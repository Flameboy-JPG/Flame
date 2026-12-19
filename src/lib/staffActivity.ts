import {
  Compass,
  Gamepad2,
  Globe,
  LogOut,
  MessageSquare,
  MousePointerClick,
  Music,
  Shield,
  ShoppingBag,
  UserCog,
  Users,
  type LucideIcon,
} from "lucide-react";
import { appUrl } from "./assetUrl";
import { formatMinutes } from "./duration";

// Everything the staff activity console (cherri://activity) needs to turn
// server rows into words. Categories mirror server/lib/activitySessions.ts,
// which assigns them.

export type ActivityCat =
  | "chat"
  | "sites"
  | "media"
  | "games"
  | "social"
  | "shop"
  | "account"
  | "safety"
  | "app"
  | "presence"
  | "other";

export const FILTER_CATS: ActivityCat[] = ["chat", "sites", "media", "games", "social", "shop", "account", "safety"];

export const CATEGORIES: Record<ActivityCat, { label: string; icon: LucideIcon }> = {
  chat: { label: "Chat", icon: MessageSquare },
  sites: { label: "Sites", icon: Globe },
  media: { label: "Media", icon: Music },
  games: { label: "Games", icon: Gamepad2 },
  social: { label: "Social", icon: Users },
  shop: { label: "Shop", icon: ShoppingBag },
  account: { label: "Account", icon: UserCog },
  safety: { label: "Safety", icon: Shield },
  app: { label: "App", icon: Compass },
  presence: { label: "Presence", icon: LogOut },
  other: { label: "Other", icon: MousePointerClick },
};

export interface ActivityEntry {
  id: number;
  action: string;
  detail: string | null;
  at: string;
  userId?: string;
  cat?: ActivityCat;
  flagged?: boolean;
}

export interface ActivityGroup {
  cat: ActivityCat;
  place: string | null;
  firstId: number;
  lastId: number;
  start: string;
  end: string;
  n: number;
  actions: Record<string, number>;
  titles: string[];
  flagged: boolean;
  match?: boolean;
}

export interface Visit {
  start: string;
  end: string;
  live: boolean;
  estimated: boolean;
  partial?: boolean;
  firstId: number;
  lastId: number;
  counts: Partial<Record<ActivityCat, number>>;
  top: string[];
  groups: ActivityGroup[];
}

export const MESSAGE_ACTION = "POST /api/chat/channels/:name/messages";

// Anything not listed reads as its route, with the params filled in.
export const ACTION_LABELS: Record<string, string> = {
  "auth.login": "Logged in",
  "auth.register": "Created their account",
  "POST /api/auth/logout": "Logged out",
  "POST /api/auth/accept-terms": "Agreed to the terms",
  [MESSAGE_ACTION]: "Sent a message in #{name}",
  "POST /api/chat/channels/:name/upload": "Uploaded a file in #{name}",
  "PATCH /api/chat/messages/:id": "Edited a message",
  "DELETE /api/chat/messages/:id": "Deleted a message",
  "POST /api/chat/messages/:id/react": "Reacted to a message",
  "POST /api/polls/:id/vote": "Voted in a poll",
  "POST /api/shop/buy": "Bought something in the shop",
  "POST /api/shop/gift": "Gifted a shop item",
  "POST /api/wallet/gift": "Gifted coins",
  "POST /api/friends/request": "Sent a friend request",
  "POST /api/friends/respond": "Answered a friend request",
  "POST /api/friends/remove": "Removed a friend",
  "POST /api/users/upload-pfp": "Changed their profile picture",
  "POST /api/users/upload-banner": "Changed their banner",
  "PATCH /api/users/settings": "Edited their profile",
  "POST /api/users/:username/view": "Viewed @{username}'s profile",
  "POST /api/voice/join": "Joined voice",
  "POST /api/voice/leave": "Left voice",
  "POST /api/mod/report": "Filed a report",
  "POST /api/presence/scope": "Changed who sees their activity",
};

export function parseDetail(detail: string | null): Record<string, string> {
  try {
    const parsed = detail ? JSON.parse(detail) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

const minutesBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 60_000;

export function describe(entry: Pick<ActivityEntry, "action" | "detail" | "at">): string {
  const d = parseDetail(entry.detail);
  if (entry.action === "status") return d.subtitle ? `${d.title} — ${d.subtitle}` : (d.title ?? "");
  if (entry.action === "presence.offline") {
    return d.since ? `Went offline after ${formatMinutes(minutesBetween(d.since, entry.at))} on` : "Went offline";
  }
  const template = ACTION_LABELS[entry.action] ?? entry.action.replace(/:(\w+)/g, "{$1}");
  return template.replace(/\{(\w+)\}/g, (_, key: string) => d[key] ?? key);
}

const listed = (titles: string[], n: number) =>
  `${titles.slice(0, 2).join(", ")}${n > 2 ? ` +${n - 2}` : ""}`;

/** One line for a folded group: "38 messages · 2 reactions in #general". */
export function groupLabel(group: ActivityGroup): string {
  const { actions, n, titles, cat, place } = group;
  if (cat === "chat") {
    const parts = [
      [actions[MESSAGE_ACTION], "message"],
      [actions["POST /api/chat/messages/:id/react"], "reaction"],
      [actions["PATCH /api/chat/messages/:id"], "edit"],
      [actions["DELETE /api/chat/messages/:id"], "deletion"],
      [actions["POST /api/chat/channels/:name/upload"], "upload"],
    ]
      .filter(([count]) => count)
      .map(([count, word]) => `${count} ${word}${count === 1 ? "" : "s"}`);
    const where = place ? ` in ${place}` : "";
    if (parts.length) return `${parts.join(" · ")}${where}`;
  }
  const statuses = actions.status ?? 0;
  if (statuses === n && titles.length) {
    if (n === 1) return titles[0];
    if (cat === "sites") return `Visited ${n} sites: ${listed(titles, n)}`;
    if (cat === "media") return `Played ${n}: ${listed(titles, n)}`;
    return listed(titles, n);
  }
  if (cat === "presence") return "Went offline";
  const [action] = Object.keys(actions);
  const paramsJson = place?.startsWith(`${action} `) ? place.slice(action.length + 1) : null;
  const label = describe({ action, detail: paramsJson, at: group.end });
  return n > 1 ? `${label} ×${n}` : label;
}

const dayKey = (t: Date) => `${t.getFullYear()}-${t.getMonth()}-${t.getDate()}`;

/** "2026-10-02" for the date input, in the viewer's own calendar. */
export function isoDay(t: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
}

export function dayLabel(iso: string, now = Date.now()): string {
  const t = new Date(iso);
  const today = new Date(now);
  const yesterday = new Date(now);
  yesterday.setDate(today.getDate() - 1);
  if (dayKey(t) === dayKey(today)) return "Today";
  if (dayKey(t) === dayKey(yesterday)) return "Yesterday";
  return t.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
}

const CLOCK = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });
const CLOCK_SECONDS = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
export const clock = (iso: string, seconds = false) => (seconds ? CLOCK_SECONDS : CLOCK).format(new Date(iso));

export type TimelineItem<T> =
  | { type: "day"; key: string; label: string }
  | { type: "gap"; key: string; minutes: number }
  | { type: "entry"; key: string; entry: T };

/** Day headers and "without activity" breaks for a newest-first list. */
export function withDayHeaders<T extends { id: number; at: string }>(
  entries: T[],
  gapMs: number,
  now = Date.now(),
): TimelineItem<T>[] {
  const items: TimelineItem<T>[] = [];
  let prev: T | null = null;
  for (const entry of entries) {
    const day = dayKey(new Date(entry.at));
    if (!prev || dayKey(new Date(prev.at)) !== day) {
      items.push({ type: "day", key: `day-${day}-${entry.id}`, label: dayLabel(entry.at, now) });
    } else if (Date.parse(prev.at) - Date.parse(entry.at) > gapMs) {
      items.push({ type: "gap", key: `gap-${entry.id}`, minutes: minutesBetween(entry.at, prev.at) });
    }
    items.push({ type: "entry", key: `e-${entry.id}`, entry });
    prev = entry;
  }
  return items;
}

export type HourRow = { start: number; cells: number[]; total: number };

/**
 * Minutes online in each local hour of the last `days` days, newest day
 * first, from visit spans. Done here rather than on the server so the grid
 * follows the viewer's own clock.
 */
export function hourGrid(visits: [string, string][], now = Date.now(), days = 7): HourRow[] {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const rows: HourRow[] = Array.from({ length: days }, (_, i) => {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    return { start: d.getTime(), cells: new Array<number>(24).fill(0), total: 0 };
  });
  const byDay = new Map(rows.map((r) => [r.start, r]));
  const from = rows[days - 1].start;
  for (const [start, end] of visits) {
    let t = Math.max(Date.parse(start), from);
    const stop = Math.min(Date.parse(end), now);
    while (t < stop) {
      const at = new Date(t);
      const hour = new Date(t);
      hour.setMinutes(0, 0, 0);
      const next = Math.min(stop, hour.getTime() + 60 * 60_000);
      const midnight = new Date(t);
      midnight.setHours(0, 0, 0, 0);
      const row = byDay.get(midnight.getTime());
      if (row) {
        const minutes = (next - t) / 60_000;
        row.cells[at.getHours()] += minutes;
        row.total += minutes;
      }
      t = next;
    }
  }
  return rows;
}

/** An API path with the set params as its query string. */
export function activityUrl(path: string, params: Record<string, string | number | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") query.set(key, String(value));
  }
  const text = query.toString();
  return text ? `${path}?${text}` : path;
}

/** Opens a cherri:// page in a new shell tab; outside the shell, a new window. */
export function openInShell(internal: string): void {
  const open = window.__cherriOpenTab ?? window.parent?.__cherriOpenTab;
  if (open) open(`cherri://${internal}`);
  else window.open(appUrl(`/${internal}`), "_blank", "noopener");
}

export const openActivity = (username: string) => openInShell(`activity?u=${encodeURIComponent(username)}`);
