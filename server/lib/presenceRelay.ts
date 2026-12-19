/**
 * Heartbeats answered by a ROLE=api worker, handed to chat in batches.
 *
 * At the 2026-11-13 peak /api/presence/heartbeat was 72% of chat's requests
 * (about 310 a second, most of them signed-out visitors pinging every 25 s)
 * and chat's one thread had nothing left for chat. Who is online still lives
 * in chat's memory, so a worker only collects the ids it saw and posts them
 * to chat every RELAY_EVERY_MS: one request instead of several hundred.
 */
import { createHmac, timingSafeEqual } from "crypto";
import { requireSecret } from "./auth";
import { clearPresence, schedulePresenceBroadcast, touchPresence } from "./realtime";

export const RELAY_PATH = "/api/internal/presence";
export const RELAY_HEADER = "x-presence-relay";
// Well inside realtime.ts's 45 s heartbeat window, so a relayed heartbeat
// lands with most of that window left.
export const RELAY_EVERY_MS = 2_000;
// A worker that cannot reach chat keeps what it saw for the next try, up to
// here: about a minute of visitors at the peak rate.
export const RELAY_MAX_IDS = 20_000;
const RELAY_TIMEOUT_MS = 5_000;
const ID_MAX_LENGTH = 64;

// Derived, so the two processes need no new secret. Caddy forwards /api/*
// from outside to chat, which is why the loopback address alone proves nothing.
const key = createHmac("sha256", requireSecret("JWT_SECRET", "cherri_jwt_secret_placeholder"))
  .update("presence-relay")
  .digest("hex");

export const relayKey = () => key;

export function relayKeyOk(header: unknown): boolean {
  if (typeof header !== "string" || header.length !== key.length) return false;
  return timingSafeEqual(Buffer.from(header), Buffer.from(key));
}

export type RelayBatch = { users: string[]; visitors: string[]; signedIn: string[] };

const users = new Set<string>();
const visitors = new Set<string>();
// Visitor ids whose browser has since signed in: chat stops counting them twice.
const signedIn = new Set<string>();

const room = () => RELAY_MAX_IDS - users.size - visitors.size - signedIn.size > 0;

/** Worker side: a signed-in heartbeat. */
export function relayUser(userId: string, visitorId: string | null): void {
  if (room()) users.add(userId);
  if (visitorId && room()) signedIn.add(visitorId);
}

/** Worker side: a signed-out heartbeat. */
export function relayVisitor(visitorId: string): void {
  if (room()) visitors.add(visitorId);
}

/** Empties what was collected. Exported for the test. */
export function takeRelayBatch(): RelayBatch | null {
  if (!users.size && !visitors.size && !signedIn.size) return null;
  const batch = { users: [...users], visitors: [...visitors], signedIn: [...signedIn] };
  users.clear();
  visitors.clear();
  signedIn.clear();
  return batch;
}

function putBack(batch: RelayBatch): void {
  for (const id of batch.users) if (room()) users.add(id);
  for (const id of batch.visitors) if (room()) visitors.add(id);
  for (const id of batch.signedIn) if (room()) signedIn.add(id);
}

let sending = false;

async function flush(chatUrl: string): Promise<void> {
  // One at a time: a slow chat must not collect a queue of these.
  if (sending) return;
  const batch = takeRelayBatch();
  if (!batch) return;
  sending = true;
  try {
    const res = await fetch(chatUrl + RELAY_PATH, {
      method: "POST",
      headers: { "content-type": "application/json", [RELAY_HEADER]: key },
      body: JSON.stringify(batch),
      signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
    });
    await res.body?.cancel();
    if (!res.ok) throw new Error(`chat answered ${res.status}`);
  } catch (err) {
    // Dropping these would show everyone who heartbeated here as offline
    // until their next one, 25 s later.
    putBack(batch);
    console.warn("[presence] relay to chat failed, will retry:", err instanceof Error ? err.message : err);
  } finally {
    sending = false;
  }
}

/** Worker side: starts posting batches to chat. */
export function startPresenceRelay(chatUrl = process.env.CHAT_URL || "http://127.0.0.1:7001"): void {
  setInterval(() => void flush(chatUrl), RELAY_EVERY_MS).unref?.();
}

const ids = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string" && v.length > 0 && v.length <= ID_MAX_LENGTH).slice(0, RELAY_MAX_IDS)
    : [];

/** Chat side: marks a worker's batch as seen now. Returns how many ids it took. */
export function applyRelayedPresence(body: unknown): number {
  const batch = (body ?? {}) as Partial<Record<keyof RelayBatch, unknown>>;
  const seenUsers = ids(batch.users);
  const seenVisitors = ids(batch.visitors);
  const nowSignedIn = ids(batch.signedIn);
  for (const id of nowSignedIn) clearPresence(`anon:${id}`);
  for (const id of seenVisitors) touchPresence(`anon:${id}`);
  let cameOnline = false;
  for (const id of seenUsers) if (touchPresence(id)) cameOnline = true;
  if (cameOnline) schedulePresenceBroadcast();
  return seenUsers.length + seenVisitors.length + nowSignedIn.length;
}
