import { FastifyInstance } from "fastify";
import { timingSafeEqual } from "crypto";

const MALQ_HOST = "http://127.0.0.1:4400";

/**
 * Public relay for inbound @cherrion.top email.
 *
 * Flow:
 *   Cloudflare Email Worker
 *     → POST /api/malq-inbound   (this route, public, secret-gated)
 *       → POST http://127.0.0.1:4400/api/v1/inbound   (malq, loopback-only)
 *
 * The CF Worker can only reach public endpoints; malq listens on loopback so
 * it never needs to expose account-creation infrastructure to the internet.
 *
 * Set MALQ_INBOUND_SECRET to a long random string on both the server and in
 * the CF Worker's secrets (wrangler secret put INBOUND_SECRET).
 */
export async function malqRoutes(fastify: FastifyInstance) {
  const secret = process.env.MALQ_INBOUND_SECRET;
  if (!secret) {
    console.warn("[malq-relay] MALQ_INBOUND_SECRET not set — /api/malq-inbound is DISABLED");
    return;
  }

  fastify.post("/api/malq-inbound", async (req, reply) => {
    // Constant-time comparison guards against timing attacks on the secret.
    const provided = (req.headers["x-malq-secret"] as string | undefined) ?? "";
    if (provided.length !== secret.length || !secretsEqual(provided, secret)) {
      return reply.code(401).send({ error: "Unauthorized" });
    }

    const body = req.body as {
      from?: string;
      to?: string;
      subject?: string;
      body?: string;
    };

    if (!body?.from || !body?.to || typeof body.body !== "string") {
      return reply.code(400).send({ error: "Missing fields" });
    }

    // Relay to malq's loopback endpoint.
    const res = await fetch(`${MALQ_HOST}/api/v1/inbound`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        from: body.from,
        to: body.to,
        subject: body.subject ?? "",
        body: body.body,
      }),
    }).catch((e) => {
      fastify.log.error("[malq-relay] failed to reach malq: " + e.message);
      return null;
    });

    if (!res?.ok) {
      return reply.code(502).send({ error: "malq relay failed" });
    }

    return { ok: true };
  });
}

function secretsEqual(a: string, b: string): boolean {
  // We already verified lengths are equal before calling this.
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}
