import { copyText } from "../../lib/clipboard";

// A track reaches the menu from search results, but also from playlists and
// chat cards other people wrote, so a permalink is only trusted for the hosts
// the sources really link to. Anything else would copy a link of the sender's
// choosing.
const PERMALINK_HOST = /(^|\.)(soundcloud\.com|youtube\.com|youtu\.be|tidal\.com)$/;

interface Shareable {
  id: string | number;
  source?: string;
  permalinkUrl?: string;
}

/**
 * The page a track lives on at its source, or null when it has none. Tidal
 * results carry no permalink from the server, so theirs is built from the id;
 * the other sources (ytm, soundcloud) send one with the track.
 */
export function trackShareUrl(t: Shareable): string | null {
  if (t.source === "tidal") return t.id ? `https://listen.tidal.com/track/${t.id}` : null;
  try {
    const u = new URL(t.permalinkUrl ?? "");
    return u.protocol === "https:" && PERMALINK_HOST.test(u.hostname) ? u.href : null;
  } catch {
    return null;
  }
}

/** Click handler for the context menu's "Copy link", or undefined to hide it. */
export function copyLinkAction(t: Shareable): (() => void) | undefined {
  const url = trackShareUrl(t);
  return url ? () => void copyText(url) : undefined;
}
