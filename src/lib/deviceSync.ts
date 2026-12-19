import { adoptDid } from "./deviceId";
import { deviceFields } from "./fingerprint";
import { authHeaders, sessionUserId, setSessionToken } from "./session";

// A device is recorded at sign-in, and sessions last a month, so a change in
// how a device is described would otherwise reach the moderation tables only
// as people signed in again. One report a day per browser; the date is stored
// per account so a different account on the same browser is reported too.
// The key is new with the device id, so every browser reports once after the
// rollout instead of waiting out a day stamped by the old report.
const SYNCED_KEY = "cherri_dev_sync";
const OLD_SYNCED_KEY = "cherri_device_synced";
const INTERVAL_MS = 24 * 60 * 60_000;
// Off the boot path: the library's collection is the slowest thing a page
// runs, and the first seconds belong to whatever the person opened.
const DELAY_MS = 15_000;

let pending = false;

export function syncDevice(): Promise<void> {
  if (pending) return Promise.resolve();
  pending = true;
  return new Promise<void>((resolve) => {
    const go = () => {
      // A hidden tab waits until it is looked at, so a browser restoring
      // twenty tabs collects once, in the one in front.
      if (document.visibilityState !== "visible") {
        document.addEventListener("visibilitychange", go, { once: true });
        return;
      }
      void report().finally(() => {
        pending = false;
        resolve();
      });
    };
    setTimeout(go, DELAY_MS);
  });
}

async function report(): Promise<void> {
  const userId = sessionUserId();
  if (!userId) return;
  const stamp = `${userId}:`;
  try {
    localStorage.removeItem(OLD_SYNCED_KEY);
    const last = localStorage.getItem(SYNCED_KEY) ?? "";
    if (last.startsWith(stamp) && Date.now() - Number(last.slice(stamp.length)) < INTERVAL_MS) return;
  } catch {
    // No storage: report every load, which is what the sign-in did anyway.
  }
  // No time cap: nobody is waiting on this, and a report without the
  // fingerprint is refused.
  const fields = await deviceFields(undefined, Infinity);
  if (!fields.fingerprint) return;
  try {
    const res = await fetch("/api/auth/device", {
      method: "POST",
      headers: authHeaders(true),
      body: JSON.stringify(fields),
    });
    if (!res.ok) return;
    localStorage.setItem(SYNCED_KEY, `${stamp}${Date.now()}`);
    const data = (await res.json().catch(() => ({}))) as { did?: unknown; token?: unknown };
    void adoptDid(data.did);
    // A token re-issued to carry the device id. Not announced with the
    // cherri:session event: that reloads every tab for a sign-in, and this is
    // the same session. Dropped if the person signed out while it was in flight.
    if (typeof data.token === "string" && sessionUserId(data.token) === userId && sessionUserId() === userId)
      setSessionToken(data.token);
  } catch {
    // Offline or storage gone: next load tries again.
  }
}
