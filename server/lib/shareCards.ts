/**
 * Song-card and listening-party payloads are posted as free-form JSON and are
 * rendered by the client as an <img> plus a couple of lines of text. Stored
 * verbatim, that let anyone embed an arbitrary remote image in chat: it skips
 * the upload moderation every real attachment goes through, and it leaks the
 * IP of everyone who scrolls past to a host of the sender's choosing.
 *
 * Everything that reaches the message row goes through here first: unknown
 * fields are dropped, strings are clamped, and artwork must live on one of the
 * CDNs our own music sources actually serve covers from.
 */

/** Hosts our music sources return artwork on (exact match or a subdomain). */
const ARTWORK_HOSTS = [
  "resources.tidal.com",
  "sndcdn.com",
  "soundcloud.com",
  "ytimg.com",
  "qobuz.com",
  "dzcdn.net",
  "deezer.com",
];

const SOURCES = [
  "tidal",
  "qobuz",
  "deezer",
  "soundcloud",
  "scdlp",
  "youtube",
];

/** Single-line, length-clamped text. Titles render in a one-line truncate. */
function text(raw: unknown, max: number): string {
  return String(raw ?? "")
    .replace(/[\r\n\t]+/g, " ")
    // Control chars and bidi overrides: invisible in the card, but they let a
    // sender scramble how the title and artist read.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
    .trim()
    .slice(0, max);
}

function num(raw: unknown, max: number): number | undefined {
  const n = Number(raw);
  if (!Number.isFinite(n)) return undefined;
  return Math.min(Math.max(Math.trunc(n), 0), max);
}

/**
 * Returns the artwork URL only if it points at a known cover CDN or at our own
 * origin; anything else (other hosts, data:/blob: URIs, protocol-relative
 * URLs) collapses to "" and the card falls back to its placeholder icon.
 */
export function safeArtworkUrl(raw: unknown): string {
  const url = String(raw ?? "").trim();
  if (!url) return "";
  // Same-origin path: served by us, so it is already moderated.
  if (/^\/[^/\\]/.test(url)) return url.slice(0, 500);
  let host: string;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return "";
    host = parsed.hostname.toLowerCase();
  } catch {
    return "";
  }
  const ok = ARTWORK_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  return ok ? url.slice(0, 500) : "";
}

/**
 * Hosts a track's permalink may point at. The share button copies this to the
 * clipboard, so an unchecked value hands the sender a link of their choosing.
 */
const PERMALINK_HOSTS = [
  "soundcloud.com",
  "youtube.com",
  "youtu.be",
  "tidal.com",
  "deezer.com",
  "qobuz.com",
];

function safePermalink(raw: unknown): string | undefined {
  const url = String(raw ?? "").trim();
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return undefined;
    const host = parsed.hostname.toLowerCase();
    const ok = PERMALINK_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
    return ok ? url.slice(0, 500) : undefined;
  } catch {
    return undefined;
  }
}

export interface SafeTrackShare {
  id: string | number;
  title: string;
  artist: string;
  artistId?: number;
  album?: string;
  albumId?: number;
  artwork: string;
  duration: number;
  explicit?: boolean;
  isrc?: string;
  isDash?: boolean;
  source?: string;
  permalinkUrl?: string;
}

function trackFields(raw: Record<string, unknown>): SafeTrackShare | null {
  const title = text(raw.title, 200);
  if (!title) return null;
  const id =
    typeof raw.id === "number" && Number.isFinite(raw.id)
      ? raw.id
      : text(raw.id, 300);
  if (id === "") return null;
  const source = SOURCES.includes(String(raw.source)) ? String(raw.source) : undefined;
  return {
    id,
    title,
    artist: text(raw.artist, 200) || "Unknown",
    // Kept because the player's context menu navigates by them.
    artistId: num(raw.artistId, Number.MAX_SAFE_INTEGER),
    album: text(raw.album, 200) || undefined,
    albumId: num(raw.albumId, Number.MAX_SAFE_INTEGER),
    artwork: safeArtworkUrl(raw.artwork),
    duration: num(raw.duration, 86_400) ?? 0,
    explicit: raw.explicit === true || undefined,
    isrc: text(raw.isrc, 32).replace(/[^A-Za-z0-9]/g, "") || undefined,
    isDash: raw.isDash === true || undefined,
    source,
    permalinkUrl: safePermalink(raw.permalinkUrl),
  };
}

/** Sanitized song card, ready to store, or null if the payload is unusable. */
export function sanitizeTrackShare(input: unknown): string | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const track = trackFields(input as Record<string, unknown>);
  return track ? JSON.stringify(track) : null;
}

/** Sanitized listening-party invite, ready to store, or null if unusable. */
export function sanitizePartyInvite(input: unknown): string | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;
  const partyId = text(raw.partyId, 64);
  if (!partyId) return null;
  // The invite carries only what the card shows -- no id, so it is not run
  // through trackFields (which requires one).
  const t =
    raw.track && typeof raw.track === "object" && !Array.isArray(raw.track)
      ? (raw.track as Record<string, unknown>)
      : null;
  const title = t ? text(t.title, 200) : "";
  return JSON.stringify({
    partyId,
    hostName: text(raw.hostName, 60) || "Someone",
    track: title
      ? {
          title,
          artist: text(t!.artist, 200) || "Unknown",
          artwork: safeArtworkUrl(t!.artwork),
        }
      : null,
  });
}
