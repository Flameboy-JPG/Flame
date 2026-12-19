import { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
import { db } from "../data/db";
import { pushSubscriptions } from "../data/schema";
import { getUserFromAccessToken } from "../lib/auth";
import { vapidKeys } from "../lib/pushNotify";

export const MAX_ENDPOINT_LENGTH = 2048;
export const MAX_KEY_LENGTH = 256;

// Browser push subscriptions. The client subscribes through its service
// worker with the public key from /api/push/config and hands the result
// here; delivery happens in lib/pushNotify.ts.
export async function pushRoutes(fastify: FastifyInstance) {
  fastify.get("/api/push/config", async (_req, reply) => {
    const keys = vapidKeys();
    return reply.send({ publicKey: keys?.publicKey ?? null });
  });

  fastify.post("/api/push/subscribe", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    if (!vapidKeys()) return reply.status(404).send({ error: "Push is not configured" });
    const body = (req.body ?? {}) as {
      endpoint?: unknown;
      keys?: { p256dh?: unknown; auth?: unknown };
    };
    const endpoint = String(body.endpoint ?? "").trim();
    const p256dh = String(body.keys?.p256dh ?? "").trim();
    const auth = String(body.keys?.auth ?? "").trim();
    if (!endpoint.startsWith("https://") || endpoint.length > MAX_ENDPOINT_LENGTH)
      return reply.status(400).send({ error: "Invalid endpoint" });
    if (!p256dh || !auth || p256dh.length > MAX_KEY_LENGTH || auth.length > MAX_KEY_LENGTH)
      return reply.status(400).send({ error: "Invalid subscription keys" });
    // The endpoint is the identity: a browser that re-subscribes after a
    // sign-out lands on the new account.
    await db
      .insert(pushSubscriptions)
      .values({ endpoint, userId: me.id, p256dh, auth, createdAt: new Date().toISOString() })
      .onConflictDoUpdate({
        target: pushSubscriptions.endpoint,
        set: { userId: me.id, p256dh, auth },
      });
    return reply.send({ ok: true });
  });

  fastify.delete("/api/push/subscribe", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const endpoint = String((req.body as { endpoint?: unknown } | undefined)?.endpoint ?? "").trim();
    if (!endpoint) return reply.status(400).send({ error: "Missing endpoint" });
    await db
      .delete(pushSubscriptions)
      .where(and(eq(pushSubscriptions.endpoint, endpoint), eq(pushSubscriptions.userId, me.id)));
    return reply.send({ ok: true });
  });
}
