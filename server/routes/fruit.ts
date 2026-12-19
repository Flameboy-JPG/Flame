import { FastifyInstance } from "fastify";
import { createReadStream, promises as fs } from "node:fs";
import { byteRange, fruitDir, fruitPath, fruitType } from "../lib/fruitFiles";

/**
 * The games library, file by file (server/lib/fruitFiles.ts). The page frames
 * a game's index.html straight from here, so this is the one route that
 * serves HTML; the game's own scripts and assets then load relative to it.
 */
export async function fruitRoutes(fastify: FastifyInstance) {
  const root = fruitDir();

  fastify.get(
    "/fruit/*",
    // One game load is hundreds of requests: the per-IP limit would cut a
    // Unity game off halfway through its data files.
    { config: { rateLimit: false } },
    async (req, reply) => {
      const file = fruitPath(root, (req.params as { "*": string })["*"]);
      if (!file) return reply.status(404).send({ error: "Not found" });
      let size: number;
      try {
        const stat = await fs.stat(file);
        if (!stat.isFile()) return reply.status(404).send({ error: "Not found" });
        size = stat.size;
      } catch {
        return reply.status(404).send({ error: "Not found" });
      }

      const type = fruitType(file);
      reply.header("content-type", type);
      reply.header("accept-ranges", "bytes");
      // A page is revalidated so a game update reaches people; what it loads
      // keeps its name across updates too, but a day of a stale sprite is fine.
      reply.header("cache-control", type.startsWith("text/html") ? "no-cache" : "public, max-age=86400");

      const range = byteRange(req.headers.range, size);
      if (range) {
        const [start, end] = range;
        reply.status(206);
        reply.header("content-range", `bytes ${start}-${end}/${size}`);
        reply.header("content-length", end - start + 1);
        return reply.send(createReadStream(file, { start, end }));
      }
      reply.header("content-length", size);
      return reply.send(createReadStream(file));
    },
  );
}
