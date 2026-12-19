import { FastifyInstance } from "fastify";
import { getUserFromAccessToken } from "../lib/auth";

const API = "https://lc.nocturne.lol/api";

// The upstream runs every enabled vendor before answering, and a couple of them
// (iboss, paloalto) can sit near their 4s timeout each, so the whole call needs
// a long ceiling.
const UPSTREAM_TIMEOUT_MS = 60_000;
const FILTERS_TTL_MS = 60 * 60 * 1000;

interface GlFilter {
  key: string;
  name: string;
  emoji: string;
}

interface UpstreamVendorRow {
  category: string | null;
  blocked: boolean | null;
  error: string | null;
}

interface UpstreamCheckResponse {
  ok?: boolean;
  host?: string;
  cached?: boolean;
  blocked?: boolean;
  blockedBy?: string[];
  vendors?: Record<string, UpstreamVendorRow>;
  error?: string;
}

let filterCache: { at: number; list: GlFilter[] } | null = null;

/** Turn a vendor key like "blocksi_ai" into a display name like "Blocksi AI". */
function prettify(key: string): string {
  return key
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((part) => (part.length <= 3 ? part.toUpperCase() : part[0].toUpperCase() + part.slice(1)))
    .join(" ");
}

/**
 * The upstream vendor catalogue, cached for an hour. It needs no auth, so a
 * failure here is never fatal: the check route falls back to passing the raw
 * vendor name through and letting the upstream reject it.
 */
async function getFilters(): Promise<GlFilter[]> {
  if (filterCache && Date.now() - filterCache.at < FILTERS_TTL_MS)
    return filterCache.list;
  const res = await fetch(`${API}/check/vendors`, {
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`vendors ${res.status}`);
  const json = ((await res.json().catch(() => null)) ?? {}) as {
    vendors?: string[];
  };
  const list = (json.vendors ?? []).map((key) => ({
    key,
    name: prettify(key),
    emoji: "",
  }));
  if (list.length) filterCache = { at: Date.now(), list };
  return list;
}

/** Match a user-typed filter by key or display name, ignoring case and spaces. */
function resolveFilter(input: string, list: GlFilter[]): GlFilter | undefined {
  const norm = (s: string) => s.toLowerCase().replace(/[\s_-]/g, "");
  const want = norm(input);
  return (
    list.find((f) => norm(f.key) === want) ??
    list.find((f) => norm(f.name) === want)
  );
}

/**
 * Normalise whatever the user typed into a full URL the upstream accepts. It
 * takes "example.com" or a full URL; anything with a scheme other than http(s)
 * (javascript:, data:) is rejected rather than forwarded.
 */
function normalizeTarget(input: string): string | null {
  const raw = input.trim().replace(/^<|>$/g, "");
  if (!raw || /\s/.test(raw)) return null;
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (!u.hostname.includes(".")) return null;
  return u.toString().slice(0, 300);
}

/**
 * Validate a link-check card before it is stored on a message. The client is
 * what builds the card, so this is the only thing standing between a crafted
 * POST and a message that renders as an authoritative-looking report — every
 * field is length-capped and anything unrecognised is dropped rather than
 * passed through.
 */
export function sanitizeLinkCheck(input: unknown): string | null {
  if (!input || typeof input !== "object") return null;
  const card = input as Record<string, unknown>;
  const url = String(card.url ?? "").slice(0, 300);
  if (!url) return null;
  const status =
    card.status === "loading" || card.status === "error" ? card.status : "done";
  const rows = Array.isArray(card.results) ? card.results.slice(0, 80) : [];
  const results = rows.map((r) => {
    const row = (r ?? {}) as Record<string, unknown>;
    return {
      filter: String(row.filter ?? "").slice(0, 40),
      name: String(row.name ?? "").slice(0, 60),
      emoji: String(row.emoji ?? "").slice(0, 8),
      category: String(row.category ?? "").slice(0, 80),
      blocked: typeof row.blocked === "boolean" ? row.blocked : null,
    };
  });
  if (status === "done" && !results.length) return null;
  return JSON.stringify({
    url,
    status,
    filter: card.filter ? String(card.filter).slice(0, 40) : undefined,
    error: card.error ? String(card.error).slice(0, 200) : undefined,
    results,
  });
}

export async function linkCheckRoutes(fastify: FastifyInstance) {
  fastify.get(
    "/api/linkcheck/filters",
    { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const user = await getUserFromAccessToken(req);
      if (!user) return reply.status(401).send({ error: "Unauthorized" });
      try {
        return reply.send({ filters: await getFilters() });
      } catch (err) {
        fastify.log.error(err);
        return reply.status(502).send({ error: "Couldn't load filters" });
      }
    },
  );

  fastify.get(
    "/api/linkcheck",
    // Upstream limit is 30 checks per 15 minutes on the anonymous plan; keep
    // per-user well below the shared ceiling so one user cannot burn the whole
    // window for everyone.
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const user = await getUserFromAccessToken(req);
      if (!user) return reply.status(401).send({ error: "Unauthorized" });

      const query = req.query as { url?: string; filter?: string };
      const target = normalizeTarget(String(query.url ?? ""));
      if (!target) return reply.status(400).send({ error: "Invalid URL" });

      const catalogue = await getFilters().catch(() => [] as GlFilter[]);

      const wanted = String(query.filter ?? "").trim();
      let filter: GlFilter | undefined;
      if (wanted) {
        filter = resolveFilter(wanted, catalogue);
        // Only reject locally when the catalogue actually loaded — an empty
        // cache would otherwise turn every filter name into "unknown".
        if (!filter && catalogue.length)
          return reply.status(400).send({
            error: `Unknown filter "${wanted}"`,
            filters: catalogue.map((f) => f.key),
          });
      }

      const body: Record<string, string> = { url: target };
      if (wanted) body.vendor = filter?.key ?? wanted;

      try {
        const res = await fetch(`${API}/check`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        });
        // The upstream answers with a literal `null` body under load, which
        // parses fine and then throws on access — `?? {}` guards that.
        const json = ((await res.json().catch(() => null)) ??
          {}) as UpstreamCheckResponse;
        if (!res.ok || json.ok === false) {
          return reply.status(res.status === 429 ? 429 : 502).send({
            error: json.error || "Link check failed",
          });
        }

        const vendors = json.vendors ?? {};
        const nameFor = (key: string) =>
          catalogue.find((f) => f.key === key)?.name ?? prettify(key);

        const rows = Object.entries(vendors).map(([key, row]) => ({
          filter: key,
          name: nameFor(key),
          emoji: "",
          category: row.category ?? "",
          // `blocked` is null when the vendor itself errored; keep the three
          // states apart so the client can say "unknown" instead of "clear".
          blocked: row.error ? null : row.blocked,
          error: !!row.error,
        }));

        return reply.send({
          url: target,
          results: rows,
        });
      } catch (err) {
        fastify.log.error(err);
        return reply.status(502).send({ error: "Link check failed" });
      }
    },
  );
}
