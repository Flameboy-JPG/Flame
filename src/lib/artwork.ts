import { assetUrl, mediaUrl } from "./assetUrl";

/** The default avatar ships with the build, so it follows the page, not the API. */
const DEFAULT_AVATAR = () => assetUrl("favicon.svg");

/**
 * Cover art that reaches us from another user -- a shared song card, a party
 * invite, a friend's now-playing activity -- is only rendered if it lives on a
 * CDN one of our music sources actually serves covers from. The server applies
 * the same allowlist on write (server/lib/shareCards.ts); this is the render-
 * side half, so rows stored before that check still can't embed a remote image.
 */

const ARTWORK_HOSTS = [
  "resources.tidal.com",
  "sndcdn.com",
  "soundcloud.com",
  "ytimg.com",
  "qobuz.com",
  "dzcdn.net",
  "deezer.com",
];

/** Where a profile picture may live: our own uploads, or the generator that
 * produced the old default avatars. Mirrors server/lib/avatar.ts. */
const PFP_PATHS = [/^\/uploads\/pfps\/[\w.-]+$/, /^\/favicon\.svg$/];
const PFP_HOSTS = ["api.dicebear.com"];

/**
 * A pfp is drawn next to every message its owner sent, so one pointing at an
 * outside host is an image posted channel-wide without passing upload
 * moderation. The settings route rejects those on write; this covers avatar
 * URLs snapshotted onto older messages.
 *
 * Falls back to the default avatar rather than to nothing, so a scrubbed
 * account still renders as a person.
 */
export function safeAvatarUrl(raw: unknown): string {
  const url = String(raw ?? "").trim();
  // mediaUrl() sends /uploads/ to the API; on a same-origin deploy it is a
  // no-op. Without it the SVG build asks the CDN for every avatar and 404s.
  if (!url) return DEFAULT_AVATAR();
  if (PFP_PATHS.some((re) => re.test(url.split("?")[0]))) return mediaUrl(url);
  try {
    const parsed = new URL(url, window.location.origin);
    if (parsed.origin === window.location.origin) return url;
    if (parsed.protocol !== "https:") return DEFAULT_AVATAR();
    const host = parsed.hostname.toLowerCase();
    return PFP_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))
      ? url
      : DEFAULT_AVATAR();
  } catch {
    return DEFAULT_AVATAR();
  }
}

/** The URL if it is safe to render, otherwise "" (cards fall back to an icon). */
export function safeArtworkUrl(raw: unknown): string {
  const url = String(raw ?? "").trim();
  if (!url) return "";
  // Backend-served covers must point at the API origin on CDN builds; on
  // same-origin deploys mediaUrl() is a no-op.
  if (/^\/[^/\\]/.test(url)) return mediaUrl(url);
  let host: string;
  try {
    const parsed = new URL(url, window.location.origin);
    if (parsed.origin === window.location.origin) return url;
    if (parsed.protocol !== "https:") return "";
    host = parsed.hostname.toLowerCase();
  } catch {
    return "";
  }
  return ARTWORK_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))
    ? url
    : "";
}
