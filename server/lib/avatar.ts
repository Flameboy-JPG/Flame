/** Picture used for accounts that have never uploaded one: the Cherri logo.
 * Flat and low-contrast enough that it never fights with an equipped
 * avatar_decoration. */
const DEFAULT_PFP = "/favicon.svg";

/** Placeholder avatar for a user. The seed is ignored -- every account that
 * has not set a picture gets the same logo -- but kept so call sites read the
 * same as before. */
export function defaultPfp(_seed?: string): string {
  return DEFAULT_PFP;
}

/**
 * Hosts a pfp may point at besides our own. Only the generator that produced
 * the old default avatars -- accounts created before uploads existed still
 * carry one, and rejecting it would break their picture on the next settings
 * save.
 */
const PFP_HOSTS = ["api.dicebear.com"];

/** Paths on our own origin a pfp may point at. */
const PFP_PATHS = [/^\/uploads\/pfps\/[\w.-]+$/, /^\/favicon\.svg$/];

/**
 * A pfp is rendered as an <img> next to every message the account has ever
 * sent, so a URL the sender picks is an image they can post anywhere at once:
 * it skips the moderation that /api/users/upload-pfp runs over a real upload,
 * and it pulls from a host that sees the IP of everyone in the channel. The
 * settings PATCH used to store the string as given -- it now only accepts what
 * our own upload endpoint hands back.
 *
 * Returns the URL to store, or null if it is not one of ours.
 */
export function sanitizePfpUrl(raw: unknown): string | null {
  const url = String(raw ?? "").trim();
  if (!url || url.length > 500) return null;
  // Uploads carry a ?v= cache-buster; the path is what has to check out.
  const path = url.split("?")[0];
  if (PFP_PATHS.some((re) => re.test(path))) return url;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase();
    return PFP_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))
      ? url
      : null;
  } catch {
    return null;
  }
}

/**
 * Banners are a Plus perk that deliberately accepts a remote image URL, along
 * with plain colors and CSS gradients, so this only rules out the things that
 * are never a banner: other schemes (`data:`, `javascript:`) and anything long
 * enough to be a payload rather than a value.
 */
const MAX_BANNER_LENGTH = 500;

export function sanitizeBanner(raw: unknown): string | null {
  const value = String(raw ?? "").trim();
  if (!value) return "";
  if (value.length > MAX_BANNER_LENGTH) return null;
  if (value.startsWith("/")) return value;
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
    // Has a scheme, so it is meant as a URL: https only.
    try {
      return new URL(value).protocol === "https:" ? value : null;
    } catch {
      return null;
    }
  }
  // A color or gradient. `url(` in it would fetch remote media the same way a
  // bare URL does, without going past the check above.
  return /url\s*\(/i.test(value) ? null : value;
}
