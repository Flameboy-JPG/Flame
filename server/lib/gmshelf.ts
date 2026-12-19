// gmshelf: the game catalog and files behind the Games page's default source.
//
// The files live on an R2 bucket behind a custom domain, and that domain is
// blocked on many school networks. Pointing browsers straight at it would
// leave exactly those users with an empty shelf, so the backend fetches the
// catalog and every game file itself (see routes/gmshelf.ts) and the browser
// only ever talks to us.

/** Top-level folders of the bucket. Anything else under it is not a game. */
export const GMSHELF_REPOS: ReadonlySet<string> = new Set([
  "ckv",
  "ugs",
  "truffled",
  "seraph",
  "gmshelf",
]);

export const GMSHELF_DEFAULT_ORIGIN = "https://gmshelf.x8r.dev";
export const GMSHELF_CATALOG_PATH = "gmshelf/gmshelf.json";

export function gmshelfOrigin(env: string | undefined = process.env.GMSHELF_ORIGIN): string {
  const raw = (env ?? "").trim() || GMSHELF_DEFAULT_ORIGIN;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return GMSHELF_DEFAULT_ORIGIN;
    return u.origin;
  } catch {
    return GMSHELF_DEFAULT_ORIGIN;
  }
}

/**
 * Maps the wildcard part of /api/gmshelf/files/* to an upstream URL, or null
 * for anything that is not a plain path inside an allowed repo folder.
 *
 * The allowlist is the whole defence: without it this route is an open proxy
 * to whatever the origin serves, and `..` segments could climb out of a repo.
 * Segments are re-encoded rather than forwarded raw so a decoded `%2F` or `?`
 * in a file name can never change which URL is fetched. The query string is
 * dropped on purpose; game files are static.
 */
export function gmshelfUpstreamUrl(origin: string, wildcard: string): string | null {
  if (!wildcard || wildcard.length > 1024) return null;
  const segments = wildcard.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") return null;
    if (/[\\\0]/.test(seg)) return null;
  }
  if (segments.length < 2 || !GMSHELF_REPOS.has(segments[0])) return null;
  return `${origin}/${segments.map(encodeURIComponent).join("/")}`;
}

export interface GmshelfGame {
  id: string;
  title: string;
  cover: string | null;
  /** Path under the files route, e.g. "ckv/ckv/foo.html". */
  path: string;
}

/**
 * Trims the upstream catalog to what the Games page uses. Entries with a path
 * the files route would refuse are dropped here, so the shelf never shows a
 * card that can only 404. `alts` (backup copies in other repos) is left out:
 * it is a third of the payload and nothing reads it yet.
 */
export function normalizeGmshelfCatalog(raw: unknown): GmshelfGame[] {
  const list = (raw as { games?: unknown } | null)?.games;
  if (!Array.isArray(list)) return [];
  const out: GmshelfGame[] = [];
  for (const g of list) {
    if (!g || typeof g !== "object") continue;
    const { id, title, cover, path } = g as Record<string, unknown>;
    if (typeof id !== "string" || typeof title !== "string" || typeof path !== "string") continue;
    if (!gmshelfUpstreamUrl("http://x", path)) continue;
    const okCover =
      typeof cover === "string" && gmshelfUpstreamUrl("http://x", cover) ? cover : null;
    out.push({ id, title, cover: okCover, path });
  }
  return out;
}
