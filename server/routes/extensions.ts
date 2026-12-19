import { FastifyInstance } from "fastify";
import { getUserFromAccessToken } from "../lib/auth";
import {
  EXTENSION_CATALOG,
  crxUrl,
  isValidExtensionId,
} from "../config/extension-catalog";
import { readBodyAtMost } from "../lib/readBodyAtMost";

/** Chrome Web Store CRX files run a few MB; the largest legitimate ones are tens. */
const MAX_CRX_BYTES = 64 * 1024 * 1024;

// Marketplace for Sapphire extensions, backed by the live Chrome Web Store.
//
//   /catalog       a small hand-picked "featured" set (extension-catalog.ts)
//   /search?q=     live search scraped from chromewebstore.google.com
//   /crx/:id       downloads any extension's CRX through us
//
// There is no official Web Store API, so /search parses the store's
// server-rendered search page. That HTML shape is Google's and can change
// without notice — the parser is deliberately loose and returns [] rather than
// throwing when it can't find cards. The /crx download endpoint uses a stable,
// long-lived update URL and is far less fragile.
export async function extensionRoutes(fastify: FastifyInstance) {
  // A desktop-Chrome UA — the store serves a JS-only shell to unknown agents.
  const STORE_UA =
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

  interface StoreResult {
    id: string;
    name: string;
    icon: string;
    rating: string | null;
  }

  // Chrome-store boilerplate that shows up as card text but isn't a name.
  const NAME_NOISE = new Set(["Featured", "Ad", "Sponsored"]);

  function parseSearchHtml(html: string): StoreResult[] {
    const results: StoreResult[] = [];
    const seen = new Set<string>();

    // Each result card carries data-item-id="<extId>". Split on it and read
    // the id, icon, rating, and name out of each card's leading markup.
    for (const block of html.split('data-item-id="').slice(1)) {
      const idMatch = block.match(/^([a-p]{32})/);
      if (!idMatch) continue;
      const id = idMatch[1];
      if (seen.has(id)) continue;

      const head = block.slice(0, 4000);
      const icon = head.match(
        /https:\/\/lh3\.googleusercontent\.com\/[A-Za-z0-9_\-=]+/,
      );
      const rating = head.match(/>(\d\.\d)</);

      let name: string | null = null;
      for (const raw of head.matchAll(/>([^<>]{2,75})</g)) {
        const t = decodeEntities(raw[1]).trim();
        if (
          !t ||
          NAME_NOISE.has(t) ||
          /^[\d.]+$/.test(t) ||
          t.startsWith("Average rating") ||
          t.startsWith("Learn more")
        )
          continue;
        name = t;
        break;
      }
      if (!name || !icon) continue;

      seen.add(id);
      results.push({ id, name, icon: icon[0], rating: rating?.[1] ?? null });
    }
    return results;
  }

  const ENTITIES: Record<string, string> = {
    amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'",
  };
  const decodeEntities = (s: string) =>
    s.replace(/&(amp|lt|gt|quot|apos|#39);/g, (m, e) => ENTITIES[e] ?? m);

  // Short-lived cache so repeated/identical searches don't re-hit the store.
  const SEARCH_TTL_MS = 10 * 60 * 1000;
  const searchCache = new Map<string, { at: number; results: StoreResult[] }>();
  // Both caches below check their TTL on read but nothing evicted, so an entry
  // fetched once and never asked for again stayed for the life of the process.
  const sweep = <T extends { at: number }>(m: Map<string, T>, ttl: number, max: number) => {
    if (m.size <= max) return;
    const cutoff = Date.now() - ttl;
    for (const [k, v] of m) if (v.at < cutoff) m.delete(k);
    if (m.size > max) m.clear();
  };

  interface DetailMeta {
    name: string;
    icon: string | null;
    description: string | null;
    rating: string | null;
  }

  const ogTag = (html: string, prop: string): string | null => {
    const m = html.match(
      new RegExp(`<meta property="${prop}" content="([^"]*)"`),
    );
    return m ? decodeEntities(m[1]) : null;
  };

  // Detail metadata lives longer than search — an extension's name/icon barely
  // changes. The store page is reachable by id alone; it redirects to the
  // canonical slug URL.
  const DETAIL_TTL_MS = 24 * 60 * 60 * 1000;
  const detailCache = new Map<string, { at: number; meta: DetailMeta | null }>();

  async function fetchDetailMeta(id: string): Promise<DetailMeta | null> {
    const hit = detailCache.get(id);
    if (hit && Date.now() - hit.at < DETAIL_TTL_MS) return hit.meta;

    const res = await fetch(`https://chromewebstore.google.com/detail/${id}`, {
      headers: { "User-Agent": STORE_UA, "Accept-Language": "en-US,en" },
      redirect: "follow",
      signal: AbortSignal.timeout(15000),
    }).catch(() => null);

    let meta: DetailMeta | null = null;
    if (res?.ok) {
      const html = await res.text();
      const title = ogTag(html, "og:title");
      if (title) {
        meta = {
          // The store suffixes titles with " - Chrome Web Store".
          name: title.replace(/\s*-\s*Chrome Web Store\s*$/, "").trim(),
          icon: ogTag(html, "og:image"),
          description: ogTag(html, "og:description"),
          rating: html.match(/(\d\.\d)\s*out of\s*5/)?.[1] ?? null,
        };
      }
    }
    detailCache.set(id, { at: Date.now(), meta });
    sweep(detailCache, DETAIL_TTL_MS, 2_000);
    return meta;
  }

  async function searchStore(query: string): Promise<StoreResult[]> {
    const key = query.toLowerCase();
    const hit = searchCache.get(key);
    if (hit && Date.now() - hit.at < SEARCH_TTL_MS) return hit.results;

    const url = `https://chromewebstore.google.com/search/${encodeURIComponent(query)}`;
    const res = await fetch(url, {
      headers: { "User-Agent": STORE_UA, "Accept-Language": "en-US,en" },
      signal: AbortSignal.timeout(15000),
    }).catch(() => null);
    if (!res?.ok) throw new Error("store search failed");

    const results = parseSearchHtml(await res.text());
    searchCache.set(key, { at: Date.now(), results });
    sweep(searchCache, SEARCH_TTL_MS, 500);
    return results;
  }

  // Featured picks, shown before the user searches. The curated list is just
  // ids + a category; the display data (name, icon, rating, description) is
  // pulled live from each extension's store page so featured cards match what
  // search returns. The hardcoded catalog values are the fallback when the
  // store can't be reached, so this never renders empty.
  fastify.get("/api/extensions/catalog", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });

    const extensions = await Promise.all(
      EXTENSION_CATALOG.map(async (base) => {
        const meta = await fetchDetailMeta(base.id).catch(() => null);
        return {
          id: base.id,
          category: base.category,
          name: meta?.name || base.name,
          icon: meta?.icon || base.icon,
          description: meta?.description || base.description,
          rating: meta?.rating ?? null,
        };
      }),
    );
    return reply.send({ extensions });
  });

  // Live Web Store search.
  fastify.get("/api/extensions/search", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });

    const { q = "" } = req.query as { q?: string };
    const query = q.trim();
    if (query.length < 2) return reply.send({ results: [] });

    try {
      return reply.send({ results: await searchStore(query) });
    } catch {
      return reply.status(502).send({ error: "The Web Store is unavailable" });
    }
  });

  // Streams any extension's CRX. The id is constrained to the Web Store's id
  // format and always fetched from Google's update endpoint, so this can only
  // ever return a Chrome extension — it's a CRX fetcher, not a general proxy.
  // The browser can't call the update endpoint itself (no CORS header), which
  // is why this exists.
  fastify.get("/api/extensions/crx/:id", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });

    const { id } = req.params as { id: string };
    if (!isValidExtensionId(id))
      return reply.status(400).send({ error: "Invalid extension id" });

    const upstream = await fetch(crxUrl(id), {
      redirect: "follow",
      signal: AbortSignal.timeout(30000),
    }).catch(() => null);

    // An empty 204 means the store declined to serve this build.
    if (!upstream?.ok || upstream.status === 204)
      return reply
        .status(502)
        .send({ error: "Extension temporarily unavailable" });

    // Bounded while reading: an unbounded arrayBuffer() on a proxied download
    // is a native allocation the size of whatever the store sends.
    const buf = upstream.body ? await readBodyAtMost(upstream.body, MAX_CRX_BYTES) : null;
    if (!buf) return reply.status(502).send({ error: "Extension too large" });
    if (buf.length < 4 || buf.toString("latin1", 0, 4) !== "Cr24")
      return reply.status(502).send({ error: "Upstream did not return a CRX" });

    reply.header("content-type", "application/x-chrome-extension");
    reply.header("content-length", String(buf.length));
    reply.header("cache-control", "public, max-age=86400");
    return reply.send(buf);
  });
}
