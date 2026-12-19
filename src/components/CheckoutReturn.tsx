import { useEffect } from "react";
import { verifyCheckout } from "../lib/billing";

// Handles the redirect back from Stripe Checkout. Mounted once at the router
// root so it works no matter which page (or domain) the user checked out
// from. Verifies the session against the backend — which syncs the sub
// immediately rather than waiting on the webhook — then reloads to a clean
// URL so every open Plus check picks up the new entitlement.
export default function CheckoutReturn() {
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const checkout = params.get("checkout");
    if (!checkout) return;
    const sessionId = params.get("session_id");
    params.delete("checkout");
    params.delete("session_id");
    const qs = params.toString();
    const clean = window.location.pathname + (qs ? `?${qs}` : "") + window.location.hash;

    if (checkout === "success" && sessionId) {
      verifyCheckout(sessionId).finally(() => window.location.replace(clean));
    } else {
      window.history.replaceState(null, "", clean);
    }
  }, []);

  return null;
}
