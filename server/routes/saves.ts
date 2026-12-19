import { FastifyInstance } from "fastify";
import { and, asc, eq } from "drizzle-orm";
import { db } from "../data/db";
import { cloudSaveOrigins, cloudSaves } from "../data/schema";
import { getUserFromAccessToken } from "../lib/auth";
import { MAX_BLOB_BYTES, MAX_ORIGIN_LENGTH, lsForResponse, splitLegacyBlob, stripDeviceLocalKeys } from "../lib/cloudSaves";

const JSON_TYPE = "application/json; charset=utf-8";

export async function savesRoutes(fastify: FastifyInstance) {
  // Cherri v2 route, removed in the July rewrite. Browsers still running a
  // cached v2 bundle poll it forever — one client accounted for 2164 requests
  // in an hour. 410 rather than 404 so a sane client stops asking.
  fastify.get("/api/cloud-saves/:userId", async (_req, reply) =>
    reply.code(410).send({ error: "Gone. Cloud saves moved to /api/saves." }),
  );

  // A user whose data still sits in the legacy one-blob-per-user table gets
  // it split into per-origin rows the first time anything touches their
  // saves, and the blob is dropped. Lazy on purpose: the legacy table is
  // 2 GB, and most of it belongs to accounts that will never come back.
  const migrateLegacy = async (userId: string): Promise<boolean> => {
    const [legacy] = await db
      .select()
      .from(cloudSaves)
      .where(eq(cloudSaves.userId, userId))
      .limit(1);
    if (!legacy) return false;
    const rows = splitLegacyBlob(legacy.ls, legacy.idb);
    db.transaction((tx) => {
      for (const r of rows) {
        tx.insert(cloudSaveOrigins)
          .values({ userId, origin: r.origin, ls: r.ls, idb: r.idb, hash: null, updatedAt: legacy.updatedAt })
          .onConflictDoNothing()
          .run();
      }
      tx.delete(cloudSaves).where(eq(cloudSaves.userId, userId)).run();
    });
    return true;
  };

  fastify.get("/api/saves", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const query = req.query as { origin?: string; meta?: string };
    const origin = String(query.origin ?? "").slice(0, MAX_ORIGIN_LENGTH);

    // Which copy is stored, without the copy: the client asks this to decide
    // whether a multi-MB download is worth making at all.
    if (query.meta === "1") {
      if (!origin) return reply.status(400).send({ error: "Missing origin" });
      const readMeta = () =>
        db
          .select({ updatedAt: cloudSaveOrigins.updatedAt, hash: cloudSaveOrigins.hash })
          .from(cloudSaveOrigins)
          .where(and(eq(cloudSaveOrigins.userId, me.id), eq(cloudSaveOrigins.origin, origin)))
          .limit(1);
      let [meta] = await readMeta();
      // Same lazy split as the full read, or a legacy save would look absent.
      if (!meta && (await migrateLegacy(me.id))) [meta] = await readMeta();
      return reply.send({ updatedAt: meta?.updatedAt ?? null, hash: meta?.hash ?? null });
    }

    const readOrigin = () =>
      db
        .select({ ls: cloudSaveOrigins.ls, idb: cloudSaveOrigins.idb, updatedAt: cloudSaveOrigins.updatedAt })
        .from(cloudSaveOrigins)
        .where(and(eq(cloudSaveOrigins.userId, me.id), eq(cloudSaveOrigins.origin, origin)))
        .limit(1);

    if (origin) {
      let [row] = await readOrigin();
      if (!row && (await migrateLegacy(me.id))) [row] = await readOrigin();
      if (!row) return reply.send({ ls: null, idb: null, updatedAt: null });
      // The body is assembled from the stored strings (see lsForResponse):
      // this runs on every App, Games, Launcher and Emulator mount.
      return reply
        .type(JSON_TYPE)
        .send(`{"ls":${lsForResponse(row.ls)},"idb":${row.idb || "null"},"updatedAt":${JSON.stringify(row.updatedAt)}}`);
    }

    // Whole map, keyed by origin — the shape the legacy blob had. Oldest
    // first: a view-as window (src/lib/cloudSave.ts) lays the copies over each
    // other in this order, so the newest wins a key two of them hold.
    await migrateLegacy(me.id);
    const rows = await db
      .select()
      .from(cloudSaveOrigins)
      .where(eq(cloudSaveOrigins.userId, me.id))
      .orderBy(asc(cloudSaveOrigins.updatedAt));
    const ls: string[] = [];
    const idb: string[] = [];
    let updatedAt: string | null = null;
    for (const r of rows) {
      const key = JSON.stringify(r.origin);
      ls.push(`${key}:${lsForResponse(r.ls)}`);
      if (r.idb) idb.push(`${key}:${r.idb}`);
      if (!updatedAt || r.updatedAt > updatedAt) updatedAt = r.updatedAt;
    }
    return reply
      .type(JSON_TYPE)
      .send(`{"ls":{${ls.join(",")}},"idb":{${idb.join(",")}},"updatedAt":${JSON.stringify(updatedAt)}}`);
  });

  // Body is scoped to a single origin (the frame doing the sync only ever
  // sees its own storage). Upload overwrites that origin's row and nothing
  // else; `hash` (the client's digest of the payload) lets an unchanged
  // upload return before any JSON is touched.
  fastify.put(
    "/api/saves",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });

    const body = (req.body as { origin?: string; ls?: unknown; idb?: unknown; hash?: unknown }) ?? {};
    const origin = String(body.origin ?? "").slice(0, MAX_ORIGIN_LENGTH);
    if (!origin) return reply.status(400).send({ error: "Missing origin" });
    const hash = typeof body.hash === "string" && body.hash.length <= 64 ? body.hash : null;

    if (hash) {
      const [current] = await db
        .select({ hash: cloudSaveOrigins.hash, updatedAt: cloudSaveOrigins.updatedAt })
        .from(cloudSaveOrigins)
        .where(and(eq(cloudSaveOrigins.userId, me.id), eq(cloudSaveOrigins.origin, origin)))
        .limit(1);
      if (current?.hash && current.hash === hash)
        return reply.send({ success: true, unchanged: true, updatedAt: current.updatedAt });
    }

    // Hash was computed client-side over the unstripped payload, so it is
    // stored as sent; only the stored copy is trimmed.
    const ls = JSON.stringify(stripDeviceLocalKeys(body.ls ?? {}));
    const idb = body.idb === undefined ? null : JSON.stringify(body.idb);
    // Only reachable up to the body limit, which is the server default of
    // 1 MiB: no bodyLimit is set on this route, so anything larger is a 413
    // before this handler runs. The client knows that number and does not send
    // a larger save (API_BODY_LIMIT_BYTES in src/lib/cloudSave.ts); change the
    // two together.
    if (ls.length > MAX_BLOB_BYTES || (idb && idb.length > MAX_BLOB_BYTES))
      return reply.status(413).send({ error: "Save data too large" });

    // Make sure the other origins' rows exist before this one lands, so a
    // later whole-map read does not find a legacy blob and re-split it over
    // a newer row.
    await migrateLegacy(me.id);

    const updatedAt = new Date().toISOString();
    await db
      .insert(cloudSaveOrigins)
      .values({ userId: me.id, origin, ls, idb, hash, updatedAt })
      .onConflictDoUpdate({
        target: [cloudSaveOrigins.userId, cloudSaveOrigins.origin],
        set: { ls, idb, hash, updatedAt },
      });

    return reply.send({ success: true, updatedAt });
  },
  );
}
