import { localUsernameFromToken } from "./localAuth";
// The one place that knows where the session token is kept and how it goes
// into a request, so a change to either is made here and not at fifty call
// sites.
const TOKEN_KEY = "session_token";

export function getSessionToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

/** Stores it and nothing more: telling the shell (the flame:session event)
 * is the caller's, since a rotated token must not reload every tab. */
export function setSessionToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearSessionToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}

/** Headers for an /api call as whoever is signed in right now. Signed out
 * there is no Authorization header at all, never `Bearer null`. `json` is for
 * a call that sends a JSON body, signed in or not. */
export function authHeaders(json = false): Record<string, string> {
  const headers: Record<string, string> = json ? { "Content-Type": "application/json" } : {};
  const token = getSessionToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

/** The signed-in user's id, read out of the session token with no request.
 * Unverified, so it only decides what to show (your own profile gets an Edit
 * button, not an Add friend one); the server still checks every call. */
export function sessionUserId(
  token: string | null = getSessionToken(),
): string | null {
  const localName = localUsernameFromToken(token);
  if (localName) return localName;
  try {
    const body = token?.split(".")[1];
    if (!body) return null;
    const payload: unknown = JSON.parse(atob(body.replace(/-/g, "+").replace(/_/g, "/")));
    const sub = (payload as { sub?: unknown } | null)?.sub;
    return typeof sub === "string" && sub ? sub : null;
  } catch {
    return null;
  }
}
