// Same rule as GIF_ID_RE in server/routes/giphy.ts.
const GIF_ID_RE = /^[A-Za-z0-9]{1,64}$/;

/**
 * The Giphy id inside a stored GIF URL (`/media/[v1.x/]<id>/200w.gif`).
 * A GIF message only keeps the URL, but sending needs the id, so this is how a
 * GIF someone else posted gets favorited. A wrong guess is harmless: the server
 * resolves the id through Giphy and refuses one it can't find.
 */
export function giphyIdFromUrl(url: string): string | null {
  try {
    const u = new URL(url);
    if (!/(^|\.)giphy\.com$/.test(u.hostname)) return null;
    const id = u.pathname.split("/").at(-2) ?? "";
    return GIF_ID_RE.test(id) ? id : null;
  } catch {
    return null;
  }
}

// Giphy's own renditions are `<name>.gif` with `<name>_s.gif` as the first
// frame, for the sizes and for the original. Anything else (an mp4, a
// rendition with another naming) has no still we can name.
const GIF_NAME_RE = /^(?:giphy|\d+w?|\d+h?)$/;

/**
 * The first-frame still of a Giphy GIF URL, or null when it isn't one we can
 * name. The picker draws 24 GIFs at once and a message can hold one, and an
 * <img> gives no way to pause a GIF, so they show this and swap in the real
 * file on hover. Same host and path rules as giphyIdFromUrl.
 */
export function giphyStillUrl(url: string): string | null {
  try {
    const u = new URL(url);
    if (!/(^|\.)giphy\.com$/.test(u.hostname)) return null;
    const parts = u.pathname.split("/");
    const file = parts.at(-1) ?? "";
    const dot = file.lastIndexOf(".");
    if (dot < 1) return null;
    const ext = file.slice(dot + 1).toLowerCase();
    const name = file.slice(0, dot);
    if ((ext !== "gif" && ext !== "webp") || !GIF_NAME_RE.test(name)) return null;
    if (!/^\/(?:media|stickers)\//.test(u.pathname)) return null;
    parts[parts.length - 1] = `${name}_s.gif`;
    u.pathname = parts.join("/");
    return u.toString();
  } catch {
    return null;
  }
}
