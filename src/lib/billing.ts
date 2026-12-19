import { authHeaders, getSessionToken } from "./session";
import { allowLeave } from "./shellNavigate";

// The page the user was on is sent up as returnTo so Stripe drops them back
// on the exact screen they left, on whichever domain they came from.
function currentPath(): string {
  return window.location.pathname + window.location.search;
}

async function redirectTo(url: string): Promise<never> {
  allowLeave();
  window.location.assign(url);
  return new Promise(() => {});
}

export async function startCheckout(): Promise<void> {
  const res = await fetch("/api/billing/checkout", {
    method: "POST",
    headers: authHeaders(true),
    body: JSON.stringify({ returnTo: currentPath() }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Could not start checkout");
  return redirectTo(data.url);
}

export async function openBillingPortal(): Promise<void> {
  const res = await fetch("/api/billing/portal", {
    method: "POST",
    headers: authHeaders(true),
    body: JSON.stringify({ returnTo: currentPath() }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Could not open the billing portal");
  return redirectTo(data.url);
}

export type BillingStatus = {
  active: boolean;
  status: string | null;
  currentPeriodEnd: string | null;
  hasBillingAccount: boolean;
};

export async function getBillingStatus(): Promise<BillingStatus | null> {
  if (!getSessionToken()) return null;
  const res = await fetch("/api/billing/status", { headers: authHeaders() });
  if (!res.ok) return null;
  return res.json();
}

// Called on the Stripe success redirect so perks land immediately instead of
// waiting for the webhook. Returns true once the sub is synced locally.
//
// Stripe can bounce the buyer back a moment before the session flips to
// "complete", which the backend answers with a 409. That is the one failure
// worth waiting on: give it a few seconds rather than reloading into an
// un-synced account, which is what "I paid and got nothing" looks like when
// the webhook is also missing or misconfigured.
export async function verifyCheckout(sessionId: string): Promise<boolean> {
  const t = getSessionToken();
  if (!t) return false;
  const url = `/api/billing/verify?session_id=${encodeURIComponent(sessionId)}`;
  const delays = [0, 1000, 2000, 4000];
  for (const wait of delays) {
    if (wait) await new Promise((r) => setTimeout(r, wait));
    const res = await fetch(url, { headers: { Authorization: `Bearer ${t}` } });
    if (res.ok) return true;
    if (res.status !== 409) return false;
  }
  return false;
}
