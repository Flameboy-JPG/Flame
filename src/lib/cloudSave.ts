// Settings sync against the Flame backend (/api/saves on the Cloudflare
// Worker). localStorage is the live copy; this pulls it down on sign-in and
// pushes changes up.
import { authHeaders, getSessionToken } from "./session";

export const CLOUD_SAVE_RESTORED = "flame:cloudsave-restored";

let lastAt: string | null = null;
export function lastCloudSaveAt(): string | null {
  return lastAt;
}

const SKIP = new Set(["session_token", "flame_api_base", "flame_local_accounts"]);

function collect(): Record<string, string> {
  const ls: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k || SKIP.has(k)) continue;
    const v = localStorage.getItem(k);
    if (v !== null) ls[k] = v;
  }
  return ls;
}

async function hashOf(text: string): Promise<string> {
  const bits = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function pullCloudSave(_force?: boolean): Promise<void> {
  if (!getSessionToken()) return;
  try {
    const res = await fetch(`/api/saves?origin=${encodeURIComponent(location.origin)}`, {
      headers: authHeaders(),
    });
    if (!res.ok) return;
    const data = (await res.json()) as { ls?: Record<string, string> | null; updatedAt?: string };
    if (!data.ls) return;
    for (const [k, v] of Object.entries(data.ls)) {
      if (!SKIP.has(k) && typeof v === "string") localStorage.setItem(k, v);
    }
    lastAt = data.updatedAt ?? lastAt;
    window.dispatchEvent(new Event(CLOUD_SAVE_RESTORED));
  } catch {
    /* offline: keep local settings */
  }
}

export type CloudPush = { ok: boolean; updatedAt?: string };

let pushing: Promise<CloudPush> | null = null;
export function pushCloudSave(): Promise<CloudPush> {
  if (!getSessionToken()) return Promise.resolve({ ok: false });
  pushing ??= (async () => {
    try {
      const ls = collect();
      const hash = await hashOf(JSON.stringify(ls));
      const res = await fetch("/api/saves", {
        method: "PUT",
        headers: authHeaders(true),
        body: JSON.stringify({ origin: location.origin, ls, idb: null, hash }),
      });
      const data = (await res.json().catch(() => ({}))) as { updatedAt?: string };
      if (res.ok) lastAt = data.updatedAt ?? new Date().toISOString();
      return { ok: res.ok, updatedAt: data.updatedAt };
    } catch {
      return { ok: false };
    } finally {
      pushing = null;
    }
  })();
  return pushing;
}
