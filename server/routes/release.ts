import { FastifyInstance } from "fastify";
import { join } from "node:path";
import { writeAuditEvent } from "../lib/auditLog";
import { broadcastToSignedIn } from "../lib/realtime";
import { createReleaseStore, pollGithub, RELEASE_MAX_BYTES, releaseReposFrom } from "../lib/releaseManifest";
import { requireActor } from "../lib/requireActor";

export const MAX_FORCE_REASON_LEN = 160;

/**
 * The loader manifest, from us rather than a CDN (lib/releaseManifest.ts).
 * A copy asks `GET /api/release/<owner>/<repo>/m.json` among its first
 * sources; scripts/deploy-svg.sh hands each publish over with a POST.
 */
export async function releaseRoutes(fastify: FastifyInstance) {
  const repos = releaseReposFrom(join(import.meta.dir, "../../backends.json"));
  const store = createReleaseStore({
    repos,
    dir: join(process.cwd(), "server/data/db"),
    // Open tabs check their worker within the next half minute, spread out so
    // a publish is not every tab asking at once (src/lib/updateCheck.ts).
    onNew: (repo, seq) => broadcastToSignedIn({ type: "release", repo, seq }),
  });
  if (repos.length && process.env.NODE_ENV !== "test") pollGithub(store, repos);

  await fastify.register(async (scope) => {
    // The signature is over the exact text, so the body is kept as it came.
    scope.addContentTypeParser(["application/json", "text/plain"], { parseAs: "string", bodyLimit: RELEASE_MAX_BYTES }, (_req, body, done) =>
      done(null, body),
    );

    scope.get("/api/release/:owner/:repo/m.json", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req, reply) => {
      const { owner, repo } = req.params as { owner: string; repo: string };
      const held = store.get(`${owner}/${repo}`);
      // Copies run on any origin, and what they read is signed, so any may read it.
      reply.header("access-control-allow-origin", "*").header("cache-control", "no-store");
      if (!held) return reply.status(404).send({ error: "No release yet" });
      return reply.type("application/json").send(held.text);
    });

    scope.post("/api/release/:owner/:repo/m.json", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
      const { owner, repo } = req.params as { owner: string; repo: string };
      const name = `${owner}/${repo}`;
      if (!store.has(name)) return reply.status(404).send({ error: "Unknown repo" });
      const result = await store.offer(name, String(req.body ?? ""));
      if (result === "bad") return reply.status(400).send({ error: "Not a manifest signed for this repo" });
      return reply.send({ ok: true, taken: result === "new", seq: store.get(name)?.seq ?? null });
    });
  });

  fastify.post("/api/release/force-reload", async (req, reply) => {
    const me = await requireActor(req, reply, { owner: true });
    if (!me) return;
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as {
      repo?: unknown;
      reason?: unknown;
    };
    const repo = typeof body.repo === "string" ? body.repo.trim().slice(0, 120) : "";
    const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, MAX_FORCE_REASON_LEN) : "";
    broadcastToSignedIn({
      type: "release",
      force: true,
      ...(repo ? { repo } : {}),
      ...(reason ? { reason } : {}),
    });
    await writeAuditEvent({
      type: "release.force_reload",
      actor: { id: me.id, username: me.username },
      target: { label: repo || "all clients" },
      ...(reason ? { reason } : {}),
      at: new Date().toISOString(),
    });
    return reply.send({ ok: true });
  });
}
