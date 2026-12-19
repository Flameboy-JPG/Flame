import { FastifyInstance } from "fastify";
import { getUserFromAccessToken } from "../lib/auth";

const GIPHY_KEY = process.env.GIPHY_KEY;
const GIPHY_TIMEOUT_MS = 10_000;

interface GiphyGif {
  id: string;
  title: string;
  rating?: string;
  images: {
    fixed_width?: { url: string; width: string; height: string };
    fixed_width_small_still?: { url: string };
    downsized_still?: { url: string };
  };
}

function shape(data: GiphyGif[]) {
  return data
    // rating=g is enforced on the request, but Giphy occasionally returns
    // unrated ("", "y") or mis-tagged entries, so drop anything not exactly G.
    .filter((g) => String(g.rating ?? "").toLowerCase() === "g")
    .map((g) => {
      const url = g.images.fixed_width?.url;
      if (!url) return null;
      return {
        id: g.id,
        title: g.title,
        url,
        preview:
          g.images.fixed_width_small_still?.url ??
          g.images.downsized_still?.url ??
          url,
        width: Number(g.images.fixed_width?.width) || 200,
        height: Number(g.images.fixed_width?.height) || 200,
      };
    })
    .filter(Boolean);
}

export async function giphyRoutes(fastify: FastifyInstance) {
  
  fastify.get("/api/giphy", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });
    if (!GIPHY_KEY)
      return reply.status(503).send({ error: "Giphy is not configured" });

    const q = String((req.query as { q?: string })?.q ?? "").trim();
    const offset = Math.min(
      Math.max(Number((req.query as { offset?: string })?.offset) || 0, 0),
      4000,
    );

    const base = q
      ? `https://api.giphy.com/v1/gifs/search?q=${encodeURIComponent(q)}&`
      : `https://api.giphy.com/v1/gifs/trending?`;
    const url = `${base}api_key=${GIPHY_KEY}&limit=24&offset=${offset}&rating=g&bundle=messaging_non_clips`;

    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(GIPHY_TIMEOUT_MS) });
      if (!res.ok)
        return reply.status(502).send({ error: "Giphy request failed" });
      const json = (await res.json()) as { data?: GiphyGif[] };
      return reply.send(shape(json.data ?? []));
    } catch (err) {
      fastify.log.error(err);
      return reply.status(502).send({ error: "Giphy request failed" });
    }
  });
}


/**
 * Anything Giphy hosts used to pass, and Giphy hosts more than GIFs: an
 * account's own avatar lands at media.giphy.com/avatars/<name>/<id>/200h.png,
 * so uploading any picture to a Giphy profile turned it into an image that
 * could be posted here without ever going through upload moderation.
 *
 * Only the CDN paths the GIF corpus is served from are accepted now, and only
 * as an image file -- no /avatars/, no /channel_assets/, no HTML.
 */
const GIF_HOST = /^(?:media|media\d+|i)\.giphy\.com$/;
const GIF_PATH = /^\/(?:media|stickers)\/[\w./-]+\.(?:gif|webp|mp4)$/i;

export function isGiphyUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return false;
    if (!GIF_HOST.test(u.hostname)) return false;
    return GIF_PATH.test(u.pathname);
  } catch {
    return false;
  }
}

/** Resolved GIF URLs, keyed by id. Giphy's per-id lookup is stable. */
const gifCache = new Map<string, { url: string; at: number }>();
const GIF_CACHE_TTL_MS = 30 * 60_000;
const GIF_CACHE_MAX = 2_000;
const GIF_ID_RE = /^[A-Za-z0-9]{1,64}$/;

/**
 * Turns a GIF id from the picker into the URL to store, by asking Giphy for
 * that id and taking the URL out of the answer. The client never gets to name
 * the URL, so a message can only ever hold a real, rated-G entry from the
 * corpus the picker searches.
 */
export async function resolveGiphyGif(id: unknown): Promise<string | null> {
  const gifId = String(id ?? "").trim();
  if (!GIF_ID_RE.test(gifId) || !GIPHY_KEY) return null;

  const hit = gifCache.get(gifId);
  if (hit && Date.now() - hit.at < GIF_CACHE_TTL_MS) return hit.url;
  if (hit) gifCache.delete(gifId);

  try {
    const res = await fetch(
      `https://api.giphy.com/v1/gifs/${gifId}?api_key=${GIPHY_KEY}`,
      { signal: AbortSignal.timeout(GIPHY_TIMEOUT_MS) },
    );
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: GiphyGif };
    const gif = json.data;
    if (!gif || String(gif.rating ?? "").toLowerCase() !== "g") return null;
    const url = gif.images?.fixed_width?.url;
    if (!url || !isGiphyUrl(url)) return null;
    gifCache.set(gifId, { url, at: Date.now() });
    // TTL was only checked on read, so an id fetched once and never asked for
    // again sat here for the life of the process. Sweep on write.
    if (gifCache.size > GIF_CACHE_MAX) {
      const cutoff = Date.now() - GIF_CACHE_TTL_MS;
      for (const [k, v] of gifCache) if (v.at < cutoff) gifCache.delete(k);
      while (gifCache.size > GIF_CACHE_MAX) {
        const oldest = gifCache.keys().next().value;
        if (oldest === undefined) break;
        gifCache.delete(oldest);
      }
    }
    return url;
  } catch {
    return null;
  }
}
