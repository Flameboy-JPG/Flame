import { FastifyInstance } from "fastify";

export async function suggestRoutes(fastify: FastifyInstance) {
    fastify.get("/api/suggest", async (req, reply) => {
      const { q } = req.query as { q?: string };
      if (!q) return reply.send([]);
      const res = await fetch(
        `https://duckduckgo.com/ac/?q=${encodeURIComponent(q)}&type=list`,
        { signal: AbortSignal.timeout(10_000) },
      );
      const [, suggestions] = (await res.json()) as [string, string[]];
      return reply.send(suggestions);
    });
}
