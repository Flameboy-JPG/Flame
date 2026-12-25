// Who is signed in, fetched once and shared. Every shell tab is a React root in
// the same JS realm, so the shell, the email banner and each page used to ask
// for the same three answers independently on every open.
//
// Each getter resolves null when there is no session (no token, or the server
// answers 401/403) and rejects when it could not tell (network, 5xx). Only an
// answer is cached; a rejection is forgotten so the next caller asks again.

import { getSessionToken, setSessionToken } from "./session";
import { localUsernameFromToken } from "./localAuth";

export type Me = {
  id: string;
  username: string;
  display?: string;
  pfp?: string;
  email?: string | null;
  emailVerified?: boolean;
  [field: string]: unknown;
};

export type ModAccess = {
  panel: boolean;
  audit: boolean;
  chat: boolean;
  activity: boolean;
  /** The risk dossier and console: riskTier is "mod", "admin", "manager" or "owner". */
  risk?: boolean;
  riskTier?: string;
  labels: Record<string, string>;
};

export type MyPermissions = { permissions: number; mediaRevoked: boolean };

/** Fired on window by refreshMe(). Whoever holds a copy of an answer refetches. */
export const ME_REFRESHED = "flame:me";

// Keyed on the token that asked, so a second account signing in on this page
// never reads the first one's answer.
type Entry = { token: string; answer: Promise<unknown> };
const cache = new Map<string, Entry>();

function once<T>(
  path: string,
  read: (body: Record<string, unknown>, entry: Entry) => T | null,
): Promise<T | null> {
  const token = getSessionToken();
  if (!token) return Promise.resolve(null);
  const hit = cache.get(path);
  if (hit?.token === token) return hit.answer as Promise<T | null>;

  const entry: Entry = { token, answer: Promise.resolve(null) };
  entry.answer = fetch(path, { headers: { Authorization: `Bearer ${token}` } })
    .then(async (res) => {
      if (res.status === 401 || res.status === 403) return null;
      if (!res.ok) throw new Error(`${path} answered ${res.status}`);
      return read((await res.json()) as Record<string, unknown>, entry);
    })
    .catch((err: unknown) => {
      if (cache.get(path) === entry) cache.delete(path);
      throw err;
    });
  cache.set(path, entry);
  return entry.answer as Promise<T | null>;
}

export function getMe(): Promise<Me | null> {
  const localName = localUsernameFromToken(getSessionToken());
  if (localName) {
    return Promise.resolve({
      id: localName,
      username: localName,
      display: localName,
      email: null,
    });
  }
  return once<Me>("/api/auth/me", (body, entry) => {
    // A stale access token is answered from the refresh cookie, with a new
    // token alongside the user. No caller sees the response any more, so it is
    // stored here, unless another account signed in while this was in flight.
    if (typeof body.token === "string" && getSessionToken() === entry.token) {
      setSessionToken(body.token);
      entry.token = body.token;
    }
    return (body.user as Me | undefined) ?? null;
  });
}

export function getModAccess(): Promise<ModAccess | null> {
  if (localUsernameFromToken(getSessionToken())) return Promise.resolve(null);
  return once<ModAccess>("/api/mod/access", (body) => body as ModAccess);
}

/** Staff is whoever the Mod panel opens for. Not being able to tell is a no:
 * the callers are conveniences (no ads), never a gate. */
export function isStaff(): Promise<boolean> {
  return getModAccess().then(
    (access) => !!access?.panel,
    () => false,
  );
}

export function getMyPermissions(): Promise<MyPermissions | null> {
  if (localUsernameFromToken(getSessionToken())) {
    return Promise.resolve({ permissions: 0, mediaRevoked: false });
  }
  return once<MyPermissions>(
    "/api/me/permissions",
    (body) => body as MyPermissions,
  );
}

/** Call after anything that changes the answers under the same token: a
 * profile edit, an email save, a role change. Signing in or out changes the
 * token, which already misses the cache. */
export function refreshMe(): void {
  cache.clear();
  window.dispatchEvent(new Event(ME_REFRESHED));
}

// The notify bus hands one parsed frame object to every subscriber, so the
// object itself says which push this is.
const refreshedFor = new WeakSet<object>();

/** refreshMe() for a pushed frame, once however many listeners act on that
 * frame. The shell's reporter and an open chat tab both do, and a second
 * refresh would send every holder back for the answers it just fetched. */
export function refreshMeFor(frame: unknown): void {
  if (typeof frame === "object" && frame !== null) {
    if (refreshedFor.has(frame)) return;
    refreshedFor.add(frame);
  }
  refreshMe();
}
