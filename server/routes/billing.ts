import { eq } from "drizzle-orm";
import { FastifyInstance } from "fastify";
import type Stripe from "stripe";
import { db } from "../data/db";
import { users } from "../data/schema";
import { getUserFromAccessToken } from "../lib/auth";
import { stripeGrantIsLive } from "../lib/permissions";
import {
  createBillingPortal,
  createCheckoutSession,
  getStripeConfigError,
  resolveRequestOrigin,
  sanitizeReturnTo,
  stripe,
} from "../lib/stripe";
import { broadcastUserUpdate } from "../lib/userMeta";
import { invalidateUser } from "../lib/userCache";

function customerIdOf(sub: Stripe.Subscription): string {
  return typeof sub.customer === "string" ? sub.customer : sub.customer.id;
}

// current_period_end moved from the subscription to its items in the Stripe
// 2025-03-31 API version, so both shapes are read. If a future shape breaks
// both, say so loudly — entitlement stays granted on status alone (see
// stripeGrantIsLive), but renewals would otherwise stop being tracked with no
// signal at all.
function periodEndOf(sub: Stripe.Subscription): string | null {
  const item = sub.items?.data?.[0] as { current_period_end?: number } | undefined;
  const seconds =
    (sub as unknown as { current_period_end?: number }).current_period_end ??
    item?.current_period_end;
  if (!seconds) {
    console.error(
      `[billing] subscription ${sub.id} (status ${sub.status}) exposed no current_period_end — check the Stripe API version`,
    );
    return null;
  }
  return new Date(seconds * 1000).toISOString();
}

// Syncs a Stripe subscription onto the local user row. Entitlement itself is
// derived at read time (hasPlusEntitlement), so this just needs to keep the
// stripe_* columns accurate — renewals push stripePeriodEnd forward, a
// deleted sub leaves status "canceled" with a past period end and perks stop
// on their own.
async function syncSubscription(sub: Stripe.Subscription, hintUserId?: string | null) {
  const customerId = customerIdOf(sub);
  const userId = hintUserId ?? sub.metadata?.userId ?? null;

  let user: { id: string } | undefined;
  if (userId) {
    [user] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
  }
  if (!user) {
    [user] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.stripeCustomerId, customerId))
      .limit(1);
  }
  if (!user) {
    console.warn(`[billing] no local user for subscription ${sub.id} (customer ${customerId})`);
    return false;
  }

  await db
    .update(users)
    .set({
      stripeCustomerId: customerId,
      stripeSubscriptionId: sub.id,
      stripeStatus: sub.status,
      stripePeriodEnd: periodEndOf(sub),
      updatedAt: new Date().toISOString(),
    })
    .where(eq(users.id, user.id));
  invalidateUser(user.id);
  // Push the entitlement change to any open tabs immediately — the synthetic
  // PLUS badge rides along in the same broadcast the coin shop uses.
  broadcastUserUpdate(user.id).catch(() => {});
  return true;
}

export async function billingRoutes(fastify: FastifyInstance) {
  // The webhook needs the exact raw body for signature verification, so it
  // lives in its own encapsulated scope with a pass-through JSON parser —
  // the global parser everywhere else stays untouched.
  await fastify.register(async (scope) => {
    scope.addContentTypeParser(
      "application/json",
      { parseAs: "string" },
      (_req, body, done) => done(null, body),
    );
    scope.post(
      "/api/billing/webhook",
      { config: { rateLimit: false } },
      async (req, reply) => {
        const secret = process.env.STRIPE_WEBHOOK_SECRET;
        if (!secret) return reply.status(503).send({ error: "Webhook not configured" });
        const sig = req.headers["stripe-signature"];
        let event: Stripe.Event;
        try {
          event = await stripe.webhooks.constructEventAsync(
            typeof req.body === "string" ? req.body : "",
            typeof sig === "string" ? sig : "",
            secret,
          );
        } catch (err) {
          return reply.status(400).send({
            error: `Webhook signature verification failed: ${err instanceof Error ? err.message : String(err)}`,
          });
        }

        try {
          switch (event.type) {
            case "checkout.session.completed": {
              const session = event.data.object;
              const subId =
                typeof session.subscription === "string"
                  ? session.subscription
                  : session.subscription?.id;
              if (subId) {
                const sub = await stripe.subscriptions.retrieve(subId);
                await syncSubscription(
                  sub,
                  session.client_reference_id ?? session.metadata?.userId ?? null,
                );
              }
              break;
            }
            case "customer.subscription.created":
            case "customer.subscription.updated":
            case "customer.subscription.deleted":
              await syncSubscription(event.data.object);
              break;
          }
        } catch (err) {
          console.error("[billing] webhook handler error", err);
        }
        return reply.send({ received: true });
      },
    );
  });

  fastify.post(
    "/api/billing/checkout",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const configError = getStripeConfigError();
      if (configError) return reply.status(503).send({ error: `Billing is not configured: ${configError}` });
      const me = await getUserFromAccessToken(req);
      if (!me) return reply.status(401).send({ error: "Log in to subscribe." });

      const [row] = await db
        .select({
          stripeCustomerId: users.stripeCustomerId,
          stripeStatus: users.stripeStatus,
          stripePeriodEnd: users.stripePeriodEnd,
        })
        .from(users)
        .where(eq(users.id, me.id))
        .limit(1);
      if (stripeGrantIsLive(row)) {
        return reply.status(409).send({ error: "You already have an active subscription." });
      }

      const returnTo = sanitizeReturnTo((req.body as { returnTo?: unknown })?.returnTo);
      const session = await createCheckoutSession({
        userId: me.id,
        email: me.email,
        customerId: row?.stripeCustomerId ?? null,
        origin: resolveRequestOrigin(req),
        returnTo,
      });
      if (!session.url) return reply.status(502).send({ error: "Stripe did not return a checkout URL." });
      return reply.send({ url: session.url });
    },
  );

  // The success page calls this so perks land instantly even if the webhook
  // hasn't arrived yet — same sync path, just triggered from the redirect.
  fastify.get("/api/billing/verify", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const sessionId = String((req.query as { session_id?: unknown })?.session_id ?? "").trim();
    if (!sessionId) return reply.status(400).send({ error: "Missing session_id" });

    let checkout: Stripe.Checkout.Session;
    try {
      checkout = await stripe.checkout.sessions.retrieve(sessionId);
    } catch {
      return reply.status(404).send({ error: "Checkout session not found." });
    }
    // Only the buyer may sync their own session onto their account.
    if (checkout.client_reference_id && checkout.client_reference_id !== me.id) {
      return reply.status(403).send({ error: "That checkout belongs to a different account." });
    }
    if (checkout.status !== "complete") {
      return reply.status(409).send({ error: "Payment not complete yet.", status: checkout.status });
    }
    const subId =
      typeof checkout.subscription === "string" ? checkout.subscription : checkout.subscription?.id;
    if (!subId) return reply.status(502).send({ error: "Checkout has no subscription." });
    const sub = await stripe.subscriptions.retrieve(subId);
    await syncSubscription(sub, me.id);
    return reply.send({ active: true, status: sub.status, currentPeriodEnd: periodEndOf(sub) });
  });

  fastify.get("/api/billing/status", async (req, reply) => {
    const me = await getUserFromAccessToken(req);
    if (!me) return reply.status(401).send({ error: "Unauthorized" });
    const [row] = await db
      .select({
        stripeCustomerId: users.stripeCustomerId,
        stripeStatus: users.stripeStatus,
        stripePeriodEnd: users.stripePeriodEnd,
      })
      .from(users)
      .where(eq(users.id, me.id))
      .limit(1);
    const periodEnd = row?.stripePeriodEnd ?? null;
    // Must agree with hasPlusEntitlement — this endpoint is what the account
    // page shows the customer, so a mismatch reads as "Stripe took my money
    // and the app says I'm not subscribed".
    return reply.send({
      active: stripeGrantIsLive(row),
      status: row?.stripeStatus ?? null,
      currentPeriodEnd: periodEnd,
      hasBillingAccount: Boolean(row?.stripeCustomerId),
    });
  });

  fastify.post(
    "/api/billing/portal",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const configError = getStripeConfigError();
      if (configError) return reply.status(503).send({ error: `Billing is not configured: ${configError}` });
      const me = await getUserFromAccessToken(req);
      if (!me) return reply.status(401).send({ error: "Unauthorized" });
      const [row] = await db
        .select({ stripeCustomerId: users.stripeCustomerId })
        .from(users)
        .where(eq(users.id, me.id))
        .limit(1);
      if (!row?.stripeCustomerId) return reply.status(404).send({ error: "No billing account" });
      const returnTo = sanitizeReturnTo((req.body as { returnTo?: unknown })?.returnTo);
      const session = await createBillingPortal(
        row.stripeCustomerId,
        resolveRequestOrigin(req),
        returnTo,
      );
      return reply.send({ url: session.url });
    },
  );
}
