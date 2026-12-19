import { FastifyInstance } from "fastify";
import { requireActor } from "../lib/requireActor";
import {
  cleanArtist,
  cleanEvent,
  cleanTrack,
  clearTaste,
  importTaste,
  readTasteSummary,
  recordListens,
  setArtistFeedback,
  setTrackFeedback,
} from "../lib/taste";
import type { ClientTrack } from "../lib/tidal";

export const MAX_EVENTS = 50;
export const MAX_IMPORT_FAVS = 500;
export const MAX_IMPORT_RECENT = 30;

function asObject(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

// Past the limit a list is cut, not refused, and one bad entry is dropped, not
// the batch: a minute of listening shouldn't be lost to one odd track. Only a
// body that isn't the right shape at all gets a 400.
function cleanTracks(list: unknown[], max: number): ClientTrack[] {
  return list.slice(0, max).flatMap((t) => cleanTrack(t) ?? []);
}

// /api/taste: the signed-in listener's plays, skips, likes and hidden songs and
// artists (server/lib/taste.ts). Not under /api/music/: Caddy sends that path
// to the media process, which never touches the database.
export async function tasteRoutes(fastify: FastifyInstance) {
  fastify.get("/api/taste", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const me = await requireActor(req, reply);
    if (!me) return;
    return readTasteSummary(me.id);
  });

  fastify.post("/api/taste/events", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const me = await requireActor(req, reply);
    if (!me) return;
    const events = asObject(req.body)?.events;
    if (!Array.isArray(events)) return reply.status(400).send({ error: "Expected { events: [...] }" });
    const now = Date.now();
    recordListens(me.id, events.slice(0, MAX_EVENTS).flatMap((e) => cleanEvent(e, now) ?? []));
    return reply.status(204).send();
  });

  fastify.post("/api/taste/feedback", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const me = await requireActor(req, reply);
    if (!me) return;
    const body = asObject(req.body);
    const value = body?.value;
    if (value !== 1 && value !== -1 && value !== 0)
      return reply.status(400).send({ error: "value must be 1, -1 or 0" });
    if (body?.track !== undefined) {
      const track = cleanTrack(body.track);
      if (!track) return reply.status(400).send({ error: "Invalid track" });
      setTrackFeedback(me.id, track, value);
      return { ok: true };
    }
    const artist = cleanArtist(body?.artist);
    if (!artist) return reply.status(400).send({ error: "Expected a track or an artist" });
    if (value === 1) return reply.status(400).send({ error: "An artist can only be hidden (-1) or unhidden (0)" });
    setArtistFeedback(me.id, artist, value);
    return { ok: true };
  });

  fastify.post("/api/taste/import", { config: { rateLimit: { max: 3, timeWindow: "1 minute" } } }, async (req, reply) => {
    const me = await requireActor(req, reply);
    if (!me) return;
    const body = asObject(req.body);
    const favs = body?.favs ?? [];
    const recent = body?.recent ?? [];
    if (!body || !Array.isArray(favs) || !Array.isArray(recent))
      return reply.status(400).send({ error: "Expected { favs: [...], recent: [...] }" });
    return {
      imported: importTaste(me.id, cleanTracks(favs, MAX_IMPORT_FAVS), cleanTracks(recent, MAX_IMPORT_RECENT)),
    };
  });

  fastify.delete("/api/taste", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    const me = await requireActor(req, reply);
    if (!me) return;
    clearTaste(me.id);
    return { ok: true };
  });
}
