// Flame achievements — localStorage first, synced to Cloudflare (D1 via
// /api/achievements/me) when signed in. Local stays the offline fallback;
// merges are union/max so no device can erase another's progress.
// State is keyed by username (lowercase); guests use "guest" and their
// progress merges into the account on first sign-in on this device.
import { getMe } from "./me";
import { authHeaders, getSessionToken } from "./session";
import { assetUrl } from "./assetUrl";

export type AchievementDef = {
  id: string;
  title: string;
  /** Shown in the profile list and the unlock popup. */
  description: string;
  icon: string;
  color: string;
  special?: boolean;
};

const D = (
  id: string,
  title: string,
  description: string,
  icon: string,
  color: string,
): AchievementDef => ({ id, title, description, icon, color });

export const ACHIEVEMENTS: AchievementDef[] = [
  D("welcome", "First Spark", "You joined Flame. Welcome in!", "🔥", "#ff6a00"),
  D("official-member", "Flame Certified", "You made an official Flame account.", "🪪", "#f59e0b"),
  D("smashkarts-player", "Kart Rookie", "You opened Smash Karts in the browser.", "🏎️", "#38bdf8"),
  D("smashkarts-grinder", "Asphalt Addict", "You played Smash Karts for 2 hours total.", "🛞", "#0ea5e9"),
  D("smashkarts-pro", "Kart Ace", "You played Smash Karts for 3 hours total.", "🏁", "#2563eb"),
  D("smashkarts-king", "King of the Karts", "You played Smash Karts for 5 hours total.", "👑", "#7c3aed"),
  D("time-5m", "Warming Up", "You spent 5 minutes on Flame.", "⏱️", "#fb923c"),
  D("time-10m", "Double Digits", "You spent 10 minutes on Flame.", "🔟", "#f97316"),
  D("time-20m", "Twenty Deep", "You spent 20 minutes on Flame.", "🕐", "#ea580c"),
  D("time-40m", "Almost an Hour", "You spent 40 minutes on Flame.", "⏳", "#dc2626"),
  D("time-1h", "One-Hour Inferno", "You spent 1 hour on Flame.", "🌋", "#b91c1c"),
  D("time-2h", "Two-Hour Blaze", "You spent 2 hours on Flame.", "🔥", "#991b1b"),
  D("time-5h", "Five-Alarm Flame", "You spent 5 hours on Flame.", "🚨", "#7f1d1d"),
  D("time-10h", "Ten-Hour Titan", "You spent 10 hours on Flame.", "🏆", "#78350f"),
  D("streak-2", "Back Again", "You visited Flame 2 days in a row.", "📅", "#22c55e"),
  D("streak-5", "Five-Day Fire", "You visited Flame 5 days in a row.", "🗓️", "#16a34a"),
  D("streak-10", "Ten-Day Torch", "You visited Flame 10 days in a row.", "🔦", "#15803d"),
  D("streak-20", "Twenty-Day Wildfire", "You visited Flame 20 days in a row.", "🌲", "#166534"),
  D("streak-30", "Month of Flame", "You visited Flame 30 days in a row.", "🌙", "#14532d"),
  D("streak-50", "Fifty-Day Inferno", "You visited Flame 50 days in a row.", "☄️", "#052e16"),
  D("music-first", "Press Play", "You played your first song.", "🎵", "#ec4899"),
  D("ai-first", "Talk to the Flame", "You sent your first message to Flame AI.", "🤖", "#a855f7"),
  D("games-first", "Game On", "You tried your first game.", "🎮", "#06b6d4"),
  D("extensions-first", "Power-Up Installed", "You downloaded your first extension.", "🧩", "#14b8a6"),
  D("websites-1", "First Stop", "You opened your first website.", "🌐", "#60a5fa"),
  D("websites-2", "Double Surf", "You opened 2 different websites.", "🏄", "#3b82f6"),
  D("websites-5", "Web Wanderer", "You opened 5 different websites.", "🧭", "#2563eb"),
  D("websites-10", "Net Explorer", "You opened 10 different websites.", "🗺️", "#1d4ed8"),
  D("websites-20", "Browser Boss", "You opened 20 different websites.", "💼", "#1e40af"),
  D("websites-50", "Fifty Sites Deep", "You opened 50 different websites.", "🌊", "#1e3a8a"),
  D("websites-100", "Century Surfer", "You opened 100 different websites.", "💯", "#172554"),
  D("websites-500", "Internet Legend", "You opened 500 different websites.", "👑", "#0f172a"),
  D("morning", "Early Bird Blaze", "You stayed on Flame for 5 minutes in the morning.", "🌅", "#fbbf24"),
  D("afternoon", "Afternoon Heat", "You stayed on Flame for 5 minutes in the afternoon.", "☀️", "#f59e0b"),
  D("evening", "Golden Hour Glow", "You stayed on Flame for 5 minutes in the evening.", "🌇", "#f97316"),
  D("night", "Night Owl Inferno", "You stayed on Flame for 5 minutes at night.", "🦉", "#312e81"),
  D("all-star", "Triple Threat", "You visited Music, Games, and the Browser.", "⭐", "#eab308"),
  D("songs-20", "Rising Star", "You listened to 20 songs.", "🎤", "#db2777"),
  D("songs-50", "Stadium Star", "You listened to 50 songs.", "🎸", "#be185d"),
  D("songs-100", "Galaxy Rockstar", "You listened to 100 songs.", "🌌", "#831843"),
  D("chat-first", "First Words", "You sent your first chat message.", "💬", "#34d399"),
  D("chat-20", "Chat Machine", "You sent 20 chat messages.", "🗣️", "#10b981"),
  D("dm-first", "Whisper Mode", "You direct-messaged someone.", "🤫", "#059669"),
  D("friends-5", "Squad Builder", "You added 5 friends.", "👥", "#2dd4bf"),
  D("friends-20", "Social Inferno", "You added 20 friends.", "🎉", "#0d9488"),
  D("gamer-20", "Arcade Regular", "You played 20 games.", "🕹️", "#0891b2"),
  D("gamer-50", "Pro Player", "You played 50 games.", "🥇", "#0e7490"),
  D("gaming-master", "Library Legend", "You tried every game in the library.", "📚", "#155e75"),
  D("all-dayer", "Around the Clock", "You visited in the morning, afternoon, evening, and night.", "🕰️", "#9333ea"),
  D("freebee", "Ultimate Flame", "You completed every other achievement. Legendary!", "💎", "#f43f5e"),
];

export const SPECIAL_ACHIEVEMENTS: AchievementDef[] = [
  { ...D("special-owner", "Owner", "Owner of Flame.", "👑", "#ef4444"), special: true },
  { ...D("special-co-owner", "Co-Owner", "Co-Owner of Flame.", "🔥", "#f97316"), special: true },
  { ...D("special-admin", "Admin", "Admin of Flame.", "🛡️", "#facc15"), special: true },
];

export const badgeUrl = (id: string) => assetUrl(`achievements/${id}.svg`);

type Stats = {
  seconds: number;
  smashSeconds: number;
  songs: number;
  chat: number;
  websites: string[];
  games: string[];
  gamePlays: number;
  friends: number;
  parts: string[];
  sections: string[];
  streak: number;
  lastDay: string;
  catalogTotal: number;
};
type State = { unlocked: Record<string, number>; seen: string[]; stats: Stats };

const emptyStats = (): Stats => ({
  seconds: 0, smashSeconds: 0, songs: 0, chat: 0, websites: [], games: [],
  gamePlays: 0, friends: 0, parts: [], sections: [], streak: 0, lastDay: "",
  catalogTotal: 0,
});

const keyFor = (user: string) => `flame-achievements:${user.toLowerCase()}`;
let currentUser = "guest";

function load(user = currentUser): State {
  try {
    const raw = localStorage.getItem(keyFor(user));
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<State>;
      const unlocked = parsed.unlocked ?? {};
      return {
        unlocked,
        // Migration: anything already unlocked before seen-tracking existed
        // counts as seen, so its popup never fires again.
        seen: parsed.seen ?? Object.keys(unlocked),
        stats: { ...emptyStats(), ...(parsed.stats ?? {}) },
      };
    }
  } catch { /* corrupted storage starts fresh */ }
  return { unlocked: {}, seen: [], stats: emptyStats() };
}
function writeLocal(state: State, user = currentUser) {
  try { localStorage.setItem(keyFor(user), JSON.stringify(state)); } catch { /* full/blocked */ }
  window.dispatchEvent(new CustomEvent("flame:achievements"));
}
const seenKeyFor = (user: string) => `flame-achievements-seen:${user.toLowerCase()}`;
function loadSeen(user = currentUser): Set<string> {
  try {
    const raw = localStorage.getItem(seenKeyFor(user));
    if (raw) return new Set(JSON.parse(raw) as string[]);
  } catch { /* fall through */ }
  return new Set(load(user).seen);
}
function persistSeen(seen: Set<string>, user = currentUser) {
  try { localStorage.setItem(seenKeyFor(user), JSON.stringify([...seen])); } catch { /* blocked */ }
}
let lastUnlockedCount = -1;
function save(state: State, user = currentUser) {
  writeLocal(state, user);
  const count = Object.keys(state.unlocked).length;
  // Unlocks sync fast; plain progress (the 5s timer) syncs on the throttle.
  scheduleSync(count !== lastUnlockedCount ? 1000 : 15000);
  lastUnlockedCount = count;
}

// --- Cloudflare sync ---
let syncTimer: ReturnType<typeof setTimeout> | null = null;
let syncInFlight = false;
function scheduleSync(delay: number) {
  if (currentUser === "guest" || !getSessionToken() || syncTimer) return;
  syncTimer = setTimeout(() => { syncTimer = null; void syncNow(); }, delay);
}
function mergeInto(mine: State, other: Partial<State>) {
  for (const [id, at] of Object.entries(other.unlocked ?? {}))
    if (!mine.unlocked[id] || at < mine.unlocked[id]) mine.unlocked[id] = at;
  mine.seen = [...new Set([...mine.seen, ...(other.seen ?? []), ...Object.keys(mine.unlocked)])];
  const a = { ...emptyStats(), ...(other.stats ?? {}) }, b = mine.stats;
  b.seconds = Math.max(a.seconds, b.seconds);
  b.smashSeconds = Math.max(a.smashSeconds, b.smashSeconds);
  b.songs = Math.max(a.songs, b.songs);
  b.chat = Math.max(a.chat, b.chat);
  b.gamePlays = Math.max(a.gamePlays, b.gamePlays);
  b.friends = Math.max(a.friends, b.friends);
  b.streak = Math.max(a.streak, b.streak);
  b.catalogTotal = Math.max(a.catalogTotal, b.catalogTotal);
  b.websites = [...new Set([...a.websites, ...b.websites])];
  b.games = [...new Set([...a.games, ...b.games])];
  b.parts = [...new Set([...a.parts, ...b.parts])];
  b.sections = [...new Set([...a.sections, ...b.sections])];
  if ((Date.parse(a.lastDay) || 0) > (Date.parse(b.lastDay) || 0)) b.lastDay = a.lastDay;
}
async function syncNow() {
  if (syncInFlight || currentUser === "guest" || !getSessionToken()) return;
  syncInFlight = true;
  const user = currentUser;
  try {
    const res = await fetch("/api/achievements/me", {
      method: "PUT", headers: authHeaders(true), body: JSON.stringify(load(user)),
    });
    if (!res.ok) return;
    const remote = (await res.json()) as Partial<State>;
    if (user !== currentUser) return;
    const mine = load(user);
    mergeInto(mine, remote); // silent: popups already fired where earned
    evaluate(mine, false);
    mine.seen = [...new Set([...mine.seen, ...Object.keys(mine.unlocked)])];
    persistSeen(new Set(mine.seen), user);
    writeLocal(mine, user);
  } catch { /* offline: local state stands, next save retries */ }
  finally { syncInFlight = false; }
}
/** On sign-in: pull server state, merge with local, upload the union once. */
async function loadFromServer() {
  if (currentUser === "guest" || !getSessionToken()) return;
  const user = currentUser;
  try {
    const res = await fetch("/api/achievements/me", { headers: authHeaders() });
    if (res.ok) {
      const remote = (await res.json()) as Partial<State>;
      if (user !== currentUser) return;
      const mine = load(user);
      mergeInto(mine, remote);
      evaluate(mine, false);
      mine.seen = [...new Set([...mine.seen, ...Object.keys(mine.unlocked)])];
      persistSeen(new Set(mine.seen), user);
      writeLocal(mine, user);
    }
  } catch { /* offline fallback */ }
  void syncNow(); // uploads pre-Cloudflare local progress on first sync
}
// Other users' unlocked sets, fetched from the public endpoint.
const remoteCache = new Map<string, Set<string>>();
export function remoteUnlockedFor(username: string): Set<string> | null {
  return remoteCache.get(username.toLowerCase()) ?? null;
}
export async function fetchAchievementsFor(username: string): Promise<void> {
  try {
    const res = await fetch(`/api/achievements/${encodeURIComponent(username)}`);
    if (!res.ok) return;
    const body = (await res.json()) as { unlocked?: Record<string, number> };
    remoteCache.set(username.toLowerCase(),
      new Set(Object.keys(body.unlocked ?? {}).filter((id) =>
        ACHIEVEMENTS.some((a) => a.id === id))));
    window.dispatchEvent(new CustomEvent("flame:achievements"));
  } catch { /* offline: local-only view */ }
}

// Popup queue: one at a time, next shows after the current is closed.
const popupQueue: AchievementDef[] = [];
let popupShowing = false;
export function nextPopup(): AchievementDef | null {
  if (popupShowing) return null;
  const next = popupQueue.shift() ?? null;
  if (next) popupShowing = true;
  return next;
}
export function closePopup() {
  popupShowing = false;
  window.dispatchEvent(new CustomEvent("flame:achievement-popup"));
}

/** Admin-granted achievements delivered by the poll: unlock now, queue the
 *  popup once (seen-tracking stops repeats), count/list update at once. */
export function applyAchievementGrants(ids: string[]) {
  const valid = ids.filter((id) => ACHIEVEMENTS.some((a) => a.id === id));
  if (!valid.length) return;
  const state = load();
  for (const id of valid) grant(state, id, true);
  evaluate(state);
  save(state);
}

function grant(state: State, id: string, popup = true) {
  const seen = loadSeen();
  if (state.unlocked[id]) {
    if (!seen.has(id)) { seen.add(id); persistSeen(seen); }
    if (!state.seen.includes(id)) state.seen.push(id);
    return;
  }
  state.unlocked[id] = Date.now();
  const alreadySeen = seen.has(id) || state.seen.includes(id);
  seen.add(id);
  persistSeen(seen); // before any refresh can re-fire this popup
  if (!state.seen.includes(id)) state.seen.push(id);
  // No popup for Welcome, the final Freebee, or anything already seen.
  if (popup && !alreadySeen && id !== "welcome" && id !== "freebee") {
    const def = ACHIEVEMENTS.find((a) => a.id === id);
    if (def) {
      popupQueue.push(def);
      window.dispatchEvent(new CustomEvent("flame:achievement-popup"));
    }
  }
}

function evaluate(state: State, popup = true) {
  const s = state.stats;
  const at = (cond: boolean, id: string) => { if (cond) grant(state, id, popup); };
  at(s.smashSeconds > 0, "smashkarts-player");
  at(s.smashSeconds >= 7200, "smashkarts-grinder");
  at(s.smashSeconds >= 10800, "smashkarts-pro");
  at(s.smashSeconds >= 18000, "smashkarts-king");
  for (const [sec, id] of [[300,"time-5m"],[600,"time-10m"],[1200,"time-20m"],[2400,"time-40m"],[3600,"time-1h"],[7200,"time-2h"],[18000,"time-5h"],[36000,"time-10h"]] as const)
    at(s.seconds >= sec, id);
  for (const n of [2,5,10,20,30,50]) at(s.streak >= n, `streak-${n}`);
  at(s.songs >= 1, "music-first");
  at(s.songs >= 20, "songs-20"); at(s.songs >= 50, "songs-50"); at(s.songs >= 100, "songs-100");
  at(s.gamePlays >= 1, "games-first");
  at(s.gamePlays >= 20, "gamer-20"); at(s.gamePlays >= 50, "gamer-50");
  at(s.catalogTotal > 0 && s.games.length >= s.catalogTotal, "gaming-master");
  for (const n of [1,2,5,10,20,50,100,500]) at(s.websites.length >= n, `websites-${n}`);
  for (const part of ["morning","afternoon","evening","night"]) at(s.parts.includes(part), part);
  at(["morning","afternoon","evening","night"].every((p) => s.parts.includes(p)), "all-dayer");
  at(["music","games","browser"].every((x) => s.sections.includes(x)), "all-star");
  at(s.chat >= 1, "chat-first"); at(s.chat >= 20, "chat-20");
  at(s.friends >= 5, "friends-5"); at(s.friends >= 20, "friends-20");
  // Freebee/Ultimate Flame: all other 49 unlocked.
  if (ACHIEVEMENTS.every((a) => a.id === "freebee" || state.unlocked[a.id]))
    grant(state, "freebee", popup);
}

function update(fn: (state: State) => void) {
  const state = load();
  fn(state);
  evaluate(state);
  save(state);
}

export function unlockedIdsFor(username: string): Set<string> {
  const state = load(username);
  const ids = new Set([...Object.keys(state.unlocked), ...state.seen, ...loadSeen(username)]);
  // Progress earned before sign-in resolved lives under the guest key;
  // it is the signed-in user's own, so count it on their profile.
  if (username.toLowerCase() === currentUser && currentUser !== "guest") {
    const guest = load("guest");
    for (const id of [...Object.keys(guest.unlocked), ...guest.seen, ...loadSeen("guest")]) ids.add(id);
  }
  return new Set([...ids].filter((id) => ACHIEVEMENTS.some((a) => a.id === id)));
}
export function achievementCount(username: string): number {
  const ids = unlockedIdsFor(username);
  return ACHIEVEMENTS.filter((a) => ids.has(a.id)).length;
}

// --- Record hooks (called from app surfaces) ---
export const recordSong = () => update((s) => { s.stats.songs += 1; addSection(s, "music"); });
export const recordAiMessage = () => update((s) => grant(s, "ai-first"));
export const recordExtension = () => update((s) => grant(s, "extensions-first"));
export const recordChatMessage = () => update((s) => { s.stats.chat += 1; });
export const recordDm = () => update((s) => grant(s, "dm-first"));
export const recordFriends = (count: number) =>
  update((s) => { s.stats.friends = Math.max(s.stats.friends, count); });
export const recordGame = (launch: string, catalogTotal?: number) =>
  update((s) => {
    s.stats.gamePlays += 1;
    if (launch && !s.stats.games.includes(launch)) s.stats.games.push(launch);
    if (catalogTotal) s.stats.catalogTotal = catalogTotal;
    addSection(s, "games");
  });
export const recordCatalogTotal = (total: number) =>
  update((s) => { if (total > 0) s.stats.catalogTotal = total; });
function addSection(s: State, section: string) {
  if (!s.stats.sections.includes(section)) s.stats.sections.push(section);
}
export const recordSection = (section: "music" | "games" | "browser") =>
  update((s) => addSection(s, section));

let smashActive = false;
export function recordWebsite(url: string) {
  let host = "";
  try { host = new URL(url).hostname.replace(/^www\./, "").toLowerCase(); } catch { return; }
  if (!host) return;
  smashActive = host === "smashkarts.io" || host.endsWith(".smashkarts.io");
  update((s) => {
    if (!s.stats.websites.includes(host)) s.stats.websites.push(host);
    addSection(s, "browser");
    if (smashActive) s.stats.smashSeconds = Math.max(s.stats.smashSeconds, 1);
  });
}

const partOfDay = (h: number) =>
  h >= 5 && h < 12 ? "morning" : h >= 12 && h < 17 ? "afternoon" : h >= 17 && h < 21 ? "evening" : "night";

let started = false;
export function initAchievements() {
  if (started) return;
  started = true;
  // Retroactive: welcome on first visit, official member if account exists.
  update((s) => grant(s, "welcome", false));
  getMe().then((me) => {
    if (!me?.username) return;
    const user = me.username.toLowerCase();
    if (user !== currentUser) {
      // Merge guest progress into the account, then switch key.
      const mine = load(user);
      mergeInto(mine, load("guest"));
      currentUser = user;
      persistSeen(new Set([...loadSeen(user), ...loadSeen("guest"), ...mine.seen]), user);
      grant(mine, "welcome", false);
      grant(mine, "official-member");
      evaluate(mine);
      save(mine);
      void loadFromServer();
    } else {
      update((s) => grant(s, "official-member"));
      void loadFromServer();
    }
  }).catch(() => {});

  // Day streak.
  update((s) => {
    const today = new Date().toDateString();
    if (s.stats.lastDay !== today) {
      const yesterday = new Date(Date.now() - 86400000).toDateString();
      s.stats.streak = s.stats.lastDay === yesterday ? s.stats.streak + 1 : 1;
      s.stats.lastDay = today;
    }
  });

  // Time on Flame + time-of-day (5 continuous minutes) + Smash Karts time.
  let partStart = Date.now();
  let part = partOfDay(new Date().getHours());
  setInterval(() => {
    if (document.visibilityState !== "visible") { partStart = Date.now(); return; }
    const nowPart = partOfDay(new Date().getHours());
    if (nowPart !== part) { part = nowPart; partStart = Date.now(); }
    update((s) => {
      s.stats.seconds += 5;
      if (smashActive) s.stats.smashSeconds += 5;
      if (Date.now() - partStart >= 300000 && !s.stats.parts.includes(part))
        s.stats.parts.push(part);
    });
  }, 5000);
}
