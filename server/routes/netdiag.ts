import type { FastifyInstance, FastifyRequest } from "fastify";
import { netDiagSummary, parseNetReport, recordNetReport } from "../lib/netDiag";
import { realClientIp } from "../lib/request-ip";
import { requireActor } from "../lib/requireActor";

// A page reports a code at most once a minute and eight times in all
// (src/lib/proxy/faultLog.ts), so this is generous even for a school behind one address.
export const NET_REPORTS_PER_MINUTE = 60;

export async function netDiagRoutes(fastify: FastifyInstance) {
  // The proxy's error codes, as the browser met them. Anonymous on purpose: the
  // people it matters for cannot reach the proxy, and often cannot sign in.
  fastify.post(
    "/api/diag/net",
    {
      config: {
        rateLimit: {
          max: NET_REPORTS_PER_MINUTE,
          timeWindow: "1 minute",
          keyGenerator: (req: FastifyRequest) => `ip:${realClientIp(req)}`,
        },
      },
    },
    async (req, reply) => {
      const report = parseNetReport(req.body);
      if (!report) return reply.status(400).send({ error: "Invalid report" });
      recordNetReport(report);
      return reply.status(202).send({ ok: true });
    },
  );

  // Owners: how often each code was reported to this process since it started.
  // Each server process counts its own.
  fastify.get("/api/diag/net", async (req, reply) => {
    const me = await requireActor(req, reply, { owner: true });
    if (!me) return;
    return netDiagSummary();
  });
}
