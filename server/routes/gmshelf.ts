import { FastifyInstance } from "fastify";
import {
  GMSHELF_CATALOG_PATH,
  gmshelfOrigin,
  gmshelfUpstreamUrl,
  normalizeGmshelfCatalog,
  type GmshelfGame,
} from "../lib/gmshelf";
import { proxyUpstreamRanged } from "../lib/rangeProxy";
import { ConcurrencyGate, GateBusyError } from "../lib/concurrencyGate";
import { SourceBreaker, SourceParkedError } from "../lib/sourceBreaker";

export const CATALOG_FRESH_MS = 10 * 60_000;
const CATALOG_TIMEOUT_MS = 15_000;
/** One game page pulls hundreds of files at once; this bounds how many are in
 * flight to the origin, and the queue bounds how many may wait behind them. */
const FILE_SLOTS = 48;
const FILE_QUEUE = 400;

const breaker = new SourceBreaker();
const fileGate = new ConcurrencyGate(FILE_SLOTS, FILE_QUEUE);

let catalog: { games: GmshelfGame[]; at: number } | null = null;
let inflight: Promise<GmshelfGame[]> | null = null;

async function fetchCatalog(): Promise<GmshelfGame[]> {
  breaker.assertAvailable("gmshelf");
  try {
    const res = await fetch(`${gmshelfOrigin()}/${GMSHELF_CATALOG_PATH}`, {
      signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`catalog HTTP ${res.status}`);
    const games = normalizeGmshelfCatalog(await res.json());
    // An empty list is a broken upload, not a catalog: keep the last good one.
    if (!games.length) throw new Error("catalog had no usable games");
    breaker.recordSuccess("gmshelf");
    catalog = { games, at: Date.now() };
    return games;
  } catch (e) {
    if (!(e instanceof SourceParkedError) && breaker.recordFailure("gmshelf", e))
      console.warn(`[gmshelf] catalog fetch failed: ${e instanceof Error ? e.message : e}`);
    throw e;
  }
}

/** Fresh copy when we have one, else refetch; on failure the stale copy wins
 * over an error, since a shelf that is ten minutes old is still a shelf. */
async function getCatalog(): Promise<GmshelfGame[]> {
  if (catalog && Date.now() - catalog.at < CATALOG_FRESH_MS) return catalog.games;
  inflight ??= fetchCatalog().finally(() => {
    inflight = null;
  });
  try {
    return await inflight;
  } catch (e) {
    if (catalog) return catalog.games;
    throw e;
  }
}

export async function gmshelfRoutes(fastify: FastifyInstance) {
  fastify.get("/api/gmshelf/catalog", async (_req, reply) => {
    try {
      const games = await getCatalog();
      return reply.header("cache-control", "public, max-age=300").send({ games });
    } catch {
      return reply.status(503).send({ error: "The game library is unavailable right now." });
    }
  });

  // Not rate limited per IP: one game load is hundreds of requests, and a
  // whole school shares an address. The gate above is the real limit. HEAD is
  // off because the proxy writes the response itself and has no bodyless mode.
  fastify.get(
    "/api/gmshelf/files/*",
    { config: { rateLimit: false }, exposeHeadRoute: false },
    async (req, reply) => {
      const wildcard = (req.params as { "*": string })["*"];
      const upstream = gmshelfUpstreamUrl(gmshelfOrigin(), wildcard);
      if (!upstream) return reply.status(404).send({ error: "Not found" });

      try {
        breaker.assertAvailable("gmshelf");
      } catch {
        return reply.status(503).send({ error: "The game library is unavailable right now." });
      }

      const abort = new AbortController();
      req.raw.on("close", () => abort.abort());

      try {
        const outcome = await fileGate.run(() =>
          proxyUpstreamRanged(req, reply, upstream, {
            signal: abort.signal,
            passStatuses: [404],
            fallbackContentType: "application/octet-stream",
            // Game files are immutable in practice; letting the edge and the
            // browser keep them is what spares this process the traffic.
            responseHeaders: { "cache-control": "public, max-age=86400" },
          }),
        );
        // Only "could not reach the origin" counts against it. A 404 (a game
        // probing an optional asset) or a client that left proves it is up.
        if (outcome === "upstream-failed" || reply.statusCode === 502)
          breaker.recordFailure("gmshelf", new Error(`file ${outcome}`));
        else breaker.recordSuccess("gmshelf");
      } catch (e) {
        if (e instanceof GateBusyError)
          return reply.header("retry-after", "2").status(503).send({ error: "Busy, try again." });
        throw e;
      }
    },
  );
}
