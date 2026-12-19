import { FastifyInstance } from "fastify";
import { randomUUID } from "crypto";
import { promises as fs, createReadStream } from "fs";
import path from "path";
import { and, eq } from "drizzle-orm";
import { db } from "../data/db";
import { roms } from "../data/schema";
import { getUserFromAccessToken, getUserFromTokenString } from "../lib/auth";
import { proxyUpstreamRanged } from "../lib/rangeProxy";
import {
  CURATED_GAMES,
  RETROBREWS_BRANCH,
  RETROBREWS_COLLECTIONS,
  RETROBREWS_RAW,
  type RetrobrewsCollection,
} from "../config/arcade-catalog";

// EmulatorJS core id per ROM extension. See
// https://emulatorjs.org/docs/system-list for the full core list.
const SYSTEM_BY_EXT: Record<string, string> = {
  nes: "nes",
  fds: "nes",
  smc: "snes",
  sfc: "snes",
  gb: "gb",
  gbc: "gb",
  gba: "gba",
  md: "segaMD",
  gen: "segaMD",
  smd: "segaMD",
  gg: "segaGG",
  sms: "segaMS",
  n64: "n64",
  z64: "n64",
  v64: "n64",
  nds: "nds",
  psx: "psx",
  bin: "psx",
  cue: "psx",
  pce: "pce",
  a26: "atari2600",
  a78: "atari7800",
};

const MAX_ROM_BYTES = 64 * 1024 * 1024;
const ROOT_DIR = path.join(process.cwd(), "server", "data", "roms");

export async function emulatorRoutes(fastify: FastifyInstance) {
  fastify.get("/api/emulator/roms", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });

    const rows = await db
      .select()
      .from(roms)
      .where(eq(roms.userId, user.id));
    return reply.send(rows);
  });

  fastify.post("/api/emulator/roms/upload", {
    config: { rateLimit: { max: 5, timeWindow: "1 minute" } },
  }, async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });

    const data = await req.file({ limits: { fileSize: MAX_ROM_BYTES } });
    if (!data) return reply.status(400).send({ error: "No file uploaded" });

    const ext = path.extname(data.filename).slice(1).toLowerCase();
    const system = SYSTEM_BY_EXT[ext];
    if (!system)
      return reply
        .status(400)
        .send({ error: `Unsupported ROM file type: .${ext}` });

    const buffer = await data.toBuffer();
    if (data.file.truncated)
      return reply.status(413).send({ error: "ROM too large (max 64 MB)" });

    const id = randomUUID();
    const filename = `${id}.${ext}`;
    const userDir = path.join(ROOT_DIR, user.id);
    await fs.mkdir(userDir, { recursive: true });
    await fs.writeFile(path.join(userDir, filename), buffer);

    const name = String(
      (data.fields.name as { value?: string } | undefined)?.value ??
        path.basename(data.filename, path.extname(data.filename)),
    ).slice(0, 200);

    const [inserted] = await db
      .insert(roms)
      .values({
        id,
        userId: user.id,
        name,
        system,
        filename,
        sizeBytes: buffer.length,
        createdAt: new Date().toISOString(),
      })
      .returning();

    return reply.send(inserted);
  });

  fastify.get("/api/emulator/roms/:id", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });
    const { id } = req.params as { id: string };

    const [row] = await db
      .select()
      .from(roms)
      .where(and(eq(roms.id, id), eq(roms.userId, user.id)))
      .limit(1);
    if (!row) return reply.status(404).send({ error: "ROM not found" });
    return reply.send(row);
  });

  fastify.delete("/api/emulator/roms/:id", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });
    const { id } = req.params as { id: string };

    const [row] = await db
      .select()
      .from(roms)
      .where(and(eq(roms.id, id), eq(roms.userId, user.id)))
      .limit(1);
    if (!row) return reply.status(404).send({ error: "ROM not found" });

    await db.delete(roms).where(eq(roms.id, id));
    await fs
      .unlink(path.join(ROOT_DIR, user.id, row.filename))
      .catch(() => {});
    return reply.send({ success: true });
  });

  // EmulatorJS fetches the ROM itself (not via our app's fetch wrapper), so
  // auth travels as a query token here rather than an Authorization header.
  fastify.get("/api/emulator/roms/:id/file", async (req, reply) => {
    const { id } = req.params as { id: string };
    const { token } = req.query as { token?: string };
    const user = await getUserFromTokenString(token);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });

    const [row] = await db
      .select()
      .from(roms)
      .where(and(eq(roms.id, id), eq(roms.userId, user.id)))
      .limit(1);
    if (!row) return reply.status(404).send({ error: "ROM not found" });

    const filePath = path.join(ROOT_DIR, user.id, row.filename);
    reply.header("content-type", "application/octet-stream");
    return reply.send(createReadStream(filePath));
  });

  // --- Arcade ---
  //
  // Three curated sources, merged into one index:
  //
  //   Homebrew Hub (hh.gbdev.io)  GB / GBC / GBA / NES  — gbdev's database
  //   retrobrews (GitHub)         SNES / Genesis / SMS / ColecoVision / 2600
  //   arcade-catalog.ts           N64, hand-listed
  //
  // Deliberately NOT a generic ROM search. Archive.org's software and
  // "homebrew" subjects are dominated by bulk dumps of commercial ROM sets and
  // unauthorised ports of commercial games; we don't surface those. Every
  // source here is curated and carries only author-released games, so the
  // catalog stays clean without us vetting each entry.
  //
  // ROMs are streamed from upstream through /rom, never rehosted here.
  const HH_BASE = "https://hh3.gbdev.io";

  // Homebrew Hub platform -> EmulatorJS core.
  const HH_CORE: Record<string, string> = {
    GB: "gb",
    GBC: "gb",
    GBA: "gba",
    NES: "nes",
  };

  // Roughly a quarter of entries omit `platform` entirely, so fall back to the
  // repo the entry came from. Without this those games get silently dropped.
  const HH_CORE_BY_BASEPATH: Record<string, string> = {
    "database-gb": "gb",
    "database-gba": "gba",
    "database-nes": "nes",
  };

  const coreFor = (entry: HHEntry): string | null =>
    HH_CORE[entry.platform ?? ""] ??
    HH_CORE_BY_BASEPATH[entry.basepath ?? ""] ??
    null;

  const PAGE_SIZE = 50;
  // Homebrew Hub caps its search at 10 per page and offers no platform filter,
  // so we pull the whole index once and cache it. It's ~1.1k entries, which is
  // small enough to hold in memory and lets console tabs and search work across
  // the entire catalog rather than just whatever landed on the current page.
  const INDEX_TTL_MS = 60 * 60 * 1000;
  const HH_FETCH_CONCURRENCY = 8;

  interface HHFile {
    filename: string;
    playable?: boolean;
    default?: boolean;
  }
  // Homebrew Hub's fields are looser than they look. `title` is null on a
  // playable entry, and `developer` is usually a string but is a list for
  // co-authored games and an object for a couple of entries. Model that
  // honestly and normalise on the way in — everything downstream assumes
  // plain strings.
  type HHDeveloper = string | string[] | { name?: string } | null;

  interface HHEntry {
    slug: string;
    title?: string | null;
    developer?: HHDeveloper;
    platform?: string | null;
    typetag?: string;
    description?: string | null;
    basepath?: string;
    files?: HHFile[];
    screenshots?: string[];
  }

  function normaliseAuthor(dev: HHDeveloper): string {
    if (typeof dev === "string") return dev.trim() || "Unknown";
    if (Array.isArray(dev)) {
      const names = dev.filter((d): d is string => typeof d === "string" && !!d.trim());
      return names.length ? names.join(", ") : "Unknown";
    }
    if (dev && typeof dev === "object") return dev.name?.trim() || "Unknown";
    return "Unknown";
  }

  // Homebrew Hub serves ROMs and screenshots from the same static path.
  const hhAsset = (basepath: string, slug: string, file: string) =>
    `${HH_BASE}/static/${basepath}/entries/${slug}/${file}`;

  // An entry is only playable if it has a file flagged playable and a platform
  // we have a core for. Prefer the file marked `default`.
  function playableFile(entry: HHEntry): HHFile | null {
    const files = (entry.files ?? []).filter((f) => f.playable);
    return files.find((f) => f.default) ?? files[0] ?? null;
  }

  interface HHSearchPage {
    entries?: HHEntry[];
    page_total?: number;
  }

  async function fetchHHPage(page: number): Promise<HHSearchPage | null> {
    const url = new URL(`${HH_BASE}/api/search`);
    url.searchParams.set("page", String(page));
    url.searchParams.set("typetag", "game");

    const res = await fetch(url.toString(), {
      // Homebrew Hub 403s requests without a User-Agent.
      headers: { "User-Agent": "cherri-arcade" },
      signal: AbortSignal.timeout(15000),
    }).catch(() => null);
    if (!res?.ok) return null;
    return (await res.json().catch(() => null)) as HHSearchPage | null;
  }

  // What we hand the client.
  interface ArcadeGame {
    id: string;
    name: string;
    author: string;
    system: string;
    platform: string;
    description: string;
    img: string;
  }

  // What we keep server-side. `romUrl` never leaves this process: /rom resolves
  // it from the id, so a client can't hand us an arbitrary URL to fetch.
  interface IndexEntry extends ArcadeGame {
    romUrl: string;
  }

  // Allowlist rather than deleting romUrl, so a server-only field added to
  // IndexEntry later can't leak to the client by omission.
  const toClient = (g: IndexEntry): ArcadeGame => ({
    id: g.id,
    name: g.name,
    author: g.author,
    system: g.system,
    platform: g.platform,
    description: g.description,
    img: g.img,
  });

  // Ids are namespaced per source. Homebrew Hub keeps its bare slug so that
  // favourites saved before the other sources existed still resolve. The
  // separator is "~" and not ":" because the client packs a launch string as
  // `arcade:<id>:<system>` and splits it on ":".
  const RETROBREWS_PREFIX = "rb~";
  const CURATED_PREFIX = "cg~";

  // A few Homebrew Hub entries are playable but have no title, so fall back to
  // their slug. Everything downstream — search, dedupe, the card — assumes a
  // name is always present, and a nameless entry otherwise takes the whole
  // catalog down with it.
  const nameFromSlug = (slug: string) =>
    slug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

  function toArcadeGame(entry: HHEntry): IndexEntry | null {
    const file = playableFile(entry);
    const core = coreFor(entry);
    if (!file || !core || !entry.basepath) return null;
    const cover = entry.screenshots?.[0];
    return {
      id: entry.slug,
      name: entry.title?.trim() || nameFromSlug(entry.slug),
      author: normaliseAuthor(entry.developer ?? null),
      system: core,
      platform: entry.platform ?? "",
      description: entry.description ?? "",
      img: cover ? hhAsset(entry.basepath, entry.slug, cover) : "",
      romUrl: hhAsset(entry.basepath, entry.slug, file.filename),
    };
  }

  // --- retrobrews ---
  //
  // Each collection repo is flat: a gamelist.xml describing every entry, with
  // the ROM and its cover art sitting next to it under the same slug.

  const XML_ENTITIES: Record<string, string> = {
    amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'",
  };

  const decodeXml = (s: string) =>
    s.replace(/&(#39|amp|lt|gt|quot|apos);/g, (m, e) => XML_ENTITIES[e] ?? m);

  const tag = (xml: string, name: string): string => {
    const m = xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
    return m ? decodeXml(m[1].trim()) : "";
  };

  // Paths in gamelist.xml are repo-relative ("./astrohawk.smc").
  const rbAsset = (repo: string, p: string) =>
    `${RETROBREWS_RAW}/${repo}/${RETROBREWS_BRANCH}/${p.replace(/^\.\//, "")}`;

  async function fetchRetrobrews(
    col: RetrobrewsCollection,
  ): Promise<IndexEntry[]> {
    const url = `${RETROBREWS_RAW}/${col.repo}/${RETROBREWS_BRANCH}/gamelist.xml`;
    const res = await fetch(url, {
      signal: AbortSignal.timeout(15000),
    }).catch(() => null);
    if (!res?.ok) return [];

    const xml = await res.text().catch(() => "");
    const games: IndexEntry[] = [];

    for (const [, block] of xml.matchAll(/<game>([\s\S]*?)<\/game>/g)) {
      const romPath = tag(block, "path");
      const name = tag(block, "name");
      if (!romPath || !name) continue;

      const slug = romPath.replace(/^\.\//, "").replace(/\.[^.]+$/, "");
      const image = tag(block, "image");
      games.push({
        id: `${RETROBREWS_PREFIX}${col.repo}~${slug}`,
        name,
        author: tag(block, "developer") || "Unknown",
        system: col.system,
        platform: col.platform,
        description: tag(block, "desc"),
        img: image ? rbAsset(col.repo, image) : "",
        romUrl: rbAsset(col.repo, romPath),
      });
    }
    return games;
  }

  const curatedEntries = (): IndexEntry[] =>
    CURATED_GAMES.map((g) => ({
      id: `${CURATED_PREFIX}${g.slug}`,
      name: g.name,
      author: g.author,
      system: g.system,
      platform: g.platform,
      description: g.description,
      img: g.img,
      romUrl: g.romUrl,
    }));

  let indexCache: { games: IndexEntry[]; at: number } | null = null;
  let indexInFlight: Promise<IndexEntry[]> | null = null;

  async function fetchHomebrewHub(): Promise<IndexEntry[]> {
    const first = await fetchHHPage(1);
    if (!first) throw new Error("Homebrew Hub is unavailable");
    const total = first.page_total ?? 1;

    const games: IndexEntry[] = (first.entries ?? [])
      .map(toArcadeGame)
      .filter((g): g is IndexEntry => g !== null);

    // Pull the remaining pages in bounded-concurrency batches so we don't open
    // 100+ sockets against Homebrew Hub at once.
    const pending = Array.from({ length: total - 1 }, (_, i) => i + 2);
    while (pending.length) {
      const batch = pending.splice(0, HH_FETCH_CONCURRENCY);
      const pages = await Promise.all(batch.map(fetchHHPage));
      for (const page of pages) {
        for (const entry of page?.entries ?? []) {
          const game = toArcadeGame(entry);
          if (game) games.push(game);
        }
      }
    }
    return games;
  }

  const dedupeKey = (g: IndexEntry) =>
    `${g.system}::${g.name.toLowerCase().replace(/[^a-z0-9]/g, "")}`;

  async function buildIndex(): Promise<IndexEntry[]> {
    // Sources are independent: one being down shouldn't empty the whole
    // Arcade. Homebrew Hub going away should still leave SNES and N64 playable.
    const [hh, ...collections] = await Promise.all([
      fetchHomebrewHub().catch(() => [] as IndexEntry[]),
      ...RETROBREWS_COLLECTIONS.map((c) => fetchRetrobrews(c)),
    ]);

    const games: IndexEntry[] = [];
    const seen = new Set<string>();

    // Order matters: Homebrew Hub first, so where a game appears in both it
    // and a retrobrews collection, we keep the richer Homebrew Hub metadata.
    for (const source of [hh, ...collections, curatedEntries()]) {
      for (const game of source) {
        const key = dedupeKey(game);
        if (seen.has(key)) continue;
        seen.add(key);
        games.push(game);
      }
    }

    if (!games.length) throw new Error("No arcade sources are available");
    return games;
  }

  async function getIndex(): Promise<IndexEntry[]> {
    if (indexCache && Date.now() - indexCache.at < INDEX_TTL_MS)
      return indexCache.games;
    // Collapse concurrent cold-cache requests into one upstream crawl.
    if (!indexInFlight) {
      indexInFlight = buildIndex()
        .then((games) => {
          indexCache = { games, at: Date.now() };
          return games;
        })
        .finally(() => {
          indexInFlight = null;
        });
    }
    try {
      return await indexInFlight;
    } catch (err) {
      // Serve a stale index rather than an error if we have one.
      if (indexCache) return indexCache.games;
      throw err;
    }
  }

  fastify.get("/api/emulator/arcade/games", async (req, reply) => {
    const user = await getUserFromAccessToken(req);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });

    const { q = "", page = "1", system = "all" } =
      req.query as Record<string, string>;

    let all: IndexEntry[];
    try {
      all = await getIndex();
    } catch (err) {
      req.log.error({ err }, "arcade index build failed");
      return reply.status(502).send({ error: "The arcade catalog is unavailable" });
    }

    // Console counts describe the whole catalog (after search), so the tabs
    // show real totals rather than whatever happened to land on this page.
    const query = q.trim().toLowerCase();
    const matched = query
      ? all.filter(
          (g) =>
            g.name.toLowerCase().includes(query) ||
            g.author.toLowerCase().includes(query),
        )
      : all;

    const counts: Record<string, number> = { all: matched.length };
    for (const g of matched) counts[g.system] = (counts[g.system] ?? 0) + 1;

    const filtered =
      system === "all" ? matched : matched.filter((g) => g.system === system);

    const pageTotal = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    const pageNum = Math.min(Math.max(1, Number(page) || 1), pageTotal);
    const start = (pageNum - 1) * PAGE_SIZE;

    return reply.send({
      games: filtered.slice(start, start + PAGE_SIZE).map(toClient),
      page: pageNum,
      pageTotal,
      total: filtered.length,
      counts,
    });
  });

  // EmulatorJS fetches this directly, so auth travels as a ?token= query param
  // rather than an Authorization header. The upstream URL is resolved from our
  // own index by id, never taken from the request, so this can't be turned into
  // an open proxy.
  fastify.get("/api/emulator/arcade/rom/:slug", async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const { token } = req.query as { token?: string };
    const user = await getUserFromTokenString(token);
    if (!user) return reply.status(401).send({ error: "Unauthorized" });

    let index: IndexEntry[];
    try {
      index = await getIndex();
    } catch {
      return reply.status(502).send({ error: "The arcade catalog is unavailable" });
    }

    const game = index.find((g) => g.id === slug);
    if (!game) return reply.status(404).send({ error: "Unknown game" });

    // Same as the music proxy: closing the tab mid-download leaves the
    // upstream ROM streaming into a buffer nobody will ever read.
    const abort = new AbortController();
    req.raw.on("close", () => abort.abort());

    // Chunked rather than piped: Bun's fetch buffers a whole body with no
    // backpressure, and ROMs run to tens of MB each. The proxy pulls one
    // range at a time so a slow or paused client holds one chunk, not one
    // ROM. Release assets on github.com redirect to their object store, which
    // fetch follows on every chunk.
    await proxyUpstreamRanged(req, reply, game.romUrl, {
      headers: { "User-Agent": "cherri-arcade" },
      signal: abort.signal,
      fallbackContentType: "application/octet-stream",
      responseHeaders: { "cache-control": "public, max-age=86400" },
    });
  });
}
