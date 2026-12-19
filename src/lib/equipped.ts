import { useCallback, useEffect, useSyncExternalStore, type CSSProperties } from "react";

// Equipped items surfaced from /api/users/equipped. Each slot is keyed by
// shopItems.kind and carries the item's payload straight from the shop seed.
// Cached in-memory per session so the profile popover doesn't re-fetch every
// time you hover a mention, and batched so a member list of N people costs
// one request rather than N.
export interface EquippedNameTag {
  itemId: string;
  payload: { text?: string; color?: string };
}

export interface EquippedMap {
  avatar_decoration?: { itemId: string; payload: { style?: string } };
  username_color?: { itemId: string; payload: { color?: string } };
  /** The first tag worn; kept for readers of the old one-per-slot shape. */
  name_tag?: EquippedNameTag;
  /** Every name tag worn, in the order they were put on. */
  name_tags?: EquippedNameTag[];
  profile_effect?: { itemId: string; payload: { style?: string } };
}

export function equippedNameTags(map: EquippedMap): EquippedNameTag[] {
  if (map.name_tags?.length) return map.name_tags;
  return map.name_tag ? [map.name_tag] : [];
}

const cache = new Map<string, EquippedMap>();
const inflight = new Map<string, Promise<EquippedMap>>();
// Keyed by username. One shared set woke every mounted avatar and name (three
// per message row, two per member row) whenever any single user's entry
// landed, which in a busy channel meant the whole chat re-rendering on each
// new author seen.
const listeners = new Map<string, Set<() => void>>();

function notify(names: Iterable<string>) {
  for (const name of names) for (const fn of listeners.get(name) ?? []) fn();
}

/** Subscribes to one user's entry; exported for the test. */
export function subscribeEquipped(username: string, fn: () => void): () => void {
  let set = listeners.get(username);
  if (!set) listeners.set(username, (set = new Set()));
  set.add(fn);
  return () => {
    set.delete(fn);
    if (set.size === 0) listeners.delete(username);
  };
}

// The member list renders a row per member and the message list a decorated
// avatar per author, so a naive fetch-per-user meant hundreds of requests on
// mount — enough to trip the caller's own 300/min rate limit on a busy server.
// Requests raised in the same tick are collected and sent as one instead.
const queue = new Set<string>();
const waiters = new Map<string, { resolve: (v: EquippedMap) => void }[]>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

// The server caps a batch at 200; stay under it so a huge member list is split
// into a few requests rather than silently truncated.
const MAX_BATCH = 100;

function settle(username: string, value: EquippedMap) {
  cache.set(username, value);
  inflight.delete(username);
  for (const w of waiters.get(username) ?? []) w.resolve(value);
  waiters.delete(username);
}

async function flush() {
  flushTimer = null;
  const names = [...queue];
  queue.clear();
  if (names.length === 0) return;

  for (let i = 0; i < names.length; i += MAX_BATCH) {
    const chunk = names.slice(i, i + MAX_BATCH);
    try {
      const res = await fetch("/api/users/equipped", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ usernames: chunk }),
      });
      const data = res.ok ? ((await res.json()) as Record<string, EquippedMap>) : {};
      // Cache an empty map for anyone the server left out, so a missing user
      // is not re-requested on every render.
      for (const name of chunk) settle(name, data[name] ?? {});
    } catch {
      for (const name of chunk) settle(name, {});
    }
  }
  notify(names);
}

function load(username: string, force = false): Promise<EquippedMap> {
  const cached = cache.get(username);
  if (cached && !force) return Promise.resolve(cached);
  const existing = inflight.get(username);
  if (existing) return existing;

  const p = new Promise<EquippedMap>((resolve) => {
    const list = waiters.get(username) ?? [];
    list.push({ resolve });
    waiters.set(username, list);
  });
  inflight.set(username, p);
  queue.add(username);
  // A timer rather than a microtask: React commits an entire list in one pass,
  // but the effects that request each row do not all run in the same microtask.
  if (flushTimer === null) flushTimer = setTimeout(flush, 16);
  return p;
}

// Invalidation refetches instead of deleting the entry. Mounted readers only
// request on mount, so a bare delete left every open name row on {} until it
// happened to remount — the change looked like it never arrived. Keeping the
// stale value until flush() lands the fresh one also avoids an unstyled flash.

/** Re-fetches one user's entry (e.g. after they change their style). */
export function invalidateEquipped(username: string) {
  // Nobody has asked for this user, so nobody is showing them.
  if (cache.has(username)) void load(username, true);
}

/** Applies an entry pushed with user_meta. Every open chat page gets that
 * event (no other page does), so refetching on it was a request per chat page
 * per profile change. */
export function setEquipped(username: string, value: EquippedMap) {
  if (!cache.has(username)) return;
  cache.set(username, value);
  notify([username]);
}

/** Re-fetches everything cached; call after the current user changes
 * equipment when we don't know their username offhand. */
export function invalidateAllEquipped() {
  for (const name of [...cache.keys()]) void load(name, true);
}

/** Non-hook read for places a hook can't go (and the test). */
export { load as loadEquipped };

// A stable empty value: a fresh `{}` per render changed identity every time
// and broke memoized readers.
const EMPTY: EquippedMap = {};
const noop = () => {};

export function useEquipped(username: string | null | undefined): EquippedMap {
  const subscribe = useCallback(
    (fn: () => void) => (username ? subscribeEquipped(username, fn) : noop),
    [username],
  );
  const value = useSyncExternalStore(subscribe, () => (username && cache.get(username)) || EMPTY);
  useEffect(() => {
    if (!username) return;
    if (!cache.has(username)) void load(username);
  }, [username]);
  return value;
}

// x-height ratio (height of 1ex over font-size, measured in the browser) of the
// default UI font, and of the curated faces in Profile's USERNAME_FONTS that sit
// far enough from it to look the wrong size next to other names: at the same
// font-size Press Start 2P rendered 1.8x the width of a normal name, Bungee and
// Silkscreen 1.3x, Caveat 0.7x. The other four are within 7% and left alone, as
// is any face not listed here.
const UI_FONT_ASPECT = 0.52;
const NAME_FONT_ASPECTS: Record<string, number> = {
  "Press Start 2P": 0.766,
  Bungee: 0.735,
  Silkscreen: 0.641,
  Caveat: 0.374,
};

// How far to pull a face toward the UI font's x-height: 0 leaves it at its own
// size, 1 matches it exactly. 1 was tried first and was too much — it shrank
// the display faces to ~70%, which put the pixel fonts off their grid and
// under their fixed-radius glow, and names became hard to read. Halfway still
// tames them (Press Start 2P 1.8x -> 1.5x) without costing legibility.
const NAME_FONT_PULL = 0.5;

// Family + size normalisation for a custom username font. Shared with the
// Profile and Shop previews so they show the size chat will actually render.
export function usernameFontStyle(
  font: string | undefined,
): { fontFamily?: string; fontSizeAdjust?: string } {
  const clean = font?.replace(/[^A-Za-z0-9 ]/g, "").trim();
  if (!clean) return {};
  const style: { fontFamily: string; fontSizeAdjust?: string } = {
    fontFamily: `'${clean}', sans-serif`,
  };
  const aspect = NAME_FONT_ASPECTS[clean];
  if (aspect) {
    // font-size-adjust renders at (value / aspect) of the font-size, so this
    // lands the scale at (UI / aspect) ** PULL. A string because React appends
    // "px" to a bare number.
    style.fontSizeAdjust = (
      aspect * (UI_FONT_ASPECT / aspect) ** NAME_FONT_PULL
    ).toFixed(3);
  }
  return style;
}

/** What a username style stores: the username_color payload, and the body of
 * POST /api/users/username-style. */
export interface UsernameStylePayload {
  color?: string;
  glow?: string;
  gradient?: [string, string];
  font?: string;
}

// The CSS for a username style: solid colour or gradient (drawn through
// background-clip: text), glow, and font. Shared because the Profile editor
// and the Shop preview each built this by hand beside the one chat uses, and
// a preview that differs from the real thing is worse than none.
//
// `{ color: false }` is for a name whose colour belongs to something else (a
// coloured role wins in chat). It drops the gradient as well as the colour, as
// a background-clip fill would paint straight over the role colour, and keeps
// the font and glow.
export function usernameStyleCss(
  p: UsernameStylePayload,
  opts?: { color?: boolean },
): CSSProperties {
  const style: CSSProperties = {};
  if (opts?.color !== false) {
    if (p.gradient) {
      style.backgroundImage = `linear-gradient(90deg, ${p.gradient[0]}, ${p.gradient[1]})`;
      style.WebkitBackgroundClip = "text";
      style.backgroundClip = "text";
      style.WebkitTextFillColor = "transparent";
      style.color = "transparent";
    } else if (p.color) {
      style.color = p.color;
    }
  }
  if (p.glow) style.textShadow = `0 0 6px ${p.glow}, 0 0 14px ${p.glow}80`;
  return Object.assign(style, usernameFontStyle(p.font));
}
