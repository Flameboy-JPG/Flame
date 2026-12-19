import Stripe from "stripe";

const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY ?? "";
const STRIPE_PRICE_ID = process.env.STRIPE_PRICE_ID ?? "";

export const stripe = new Stripe(STRIPE_SECRET_KEY || "sk_unconfigured");

export function getStripeConfigError(): string | null {
  if (!STRIPE_SECRET_KEY) return "Missing STRIPE_SECRET_KEY";
  if (!STRIPE_SECRET_KEY.startsWith("sk_")) return "STRIPE_SECRET_KEY should start with sk_";
  if (!STRIPE_PRICE_ID) return "Missing STRIPE_PRICE_ID";
  if (!STRIPE_PRICE_ID.startsWith("price_")) return "STRIPE_PRICE_ID must be a Stripe price id that starts with price_";
  return null;
}

// Cherri is served from many domains that all hit this same backend, so the
// return origin comes from the request itself (Origin header first, then
// Host). Anything that doesn't parse as http(s) falls back to the request
// host, and failing that, localhost — never to a caller-supplied string,
// so Checkout can't be turned into an open redirect.
export function resolveRequestOrigin(req: {
  headers: Record<string, unknown>;
}): string {
  const raw = req.headers.origin;
  if (typeof raw === "string" && raw.length > 0 && raw.length <= 200) {
    try {
      const url = new URL(raw);
      if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
    } catch { /* fall through */ }
  }
  const host = req.headers.host;
  if (typeof host === "string" && host.length > 0 && host.length <= 200) {
    const proto = host.startsWith("localhost") || host.startsWith("127.0.0.1") ? "http" : "https";
    return `${proto}://${host}`;
  }
  return "http://localhost:2000";
}

// Only same-site paths may be returned to — a full URL here would be an open
// redirect straight off the Stripe receipt page.
export function sanitizeReturnTo(raw: unknown): string {
  if (typeof raw !== "string") return "/";
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.length > 500) return "/";
  return raw;
}

function withCheckoutParams(returnTo: string, params: Record<string, string>): string {
  const [path, query = ""] = returnTo.split("?");
  const search = new URLSearchParams(query);
  for (const [k, v] of Object.entries(params)) search.set(k, v);
  const qs = search.toString();
  return qs ? `${path}?${qs}` : path;
}

export async function createCheckoutSession(opts: {
  userId: string;
  email?: string | null;
  customerId?: string | null;
  origin: string;
  returnTo: string;
}) {
  const successPath = withCheckoutParams(opts.returnTo, {
    checkout: "success",
    session_id: "{CHECKOUT_SESSION_ID}",
  });
  const cancelPath = withCheckoutParams(opts.returnTo, { checkout: "cancel" });
  return stripe.checkout.sessions.create({
    mode: "subscription",
    line_items: [{ price: STRIPE_PRICE_ID, quantity: 1 }],
    success_url: `${opts.origin}${successPath}`,
    cancel_url: `${opts.origin}${cancelPath}`,
    allow_promotion_codes: true,
    billing_address_collection: "required",
    client_reference_id: opts.userId,
    metadata: { userId: opts.userId },
    subscription_data: { metadata: { userId: opts.userId } },
    ...(opts.customerId ? { customer: opts.customerId } : opts.email ? { customer_email: opts.email } : {}),
  });
}

export async function createBillingPortal(customerId: string, origin: string, returnTo: string) {
  return stripe.billingPortal.sessions.create({
    customer: customerId,
    return_url: `${origin}${returnTo}`,
  });
}
