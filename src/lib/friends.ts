// Friend-request and block calls for pages outside chat. Each resolves to a
// result instead of throwing, with the server's own message when it sent one
// ("Already friends or pending", "This user isn't accepting friend requests"),
// so a caller only has to show it.

import { getSessionToken } from "./session";

export type FriendActionResult = { ok: true } | { ok: false; error: string };

async function post(path: string, body: object, fallback: string): Promise<FriendActionResult> {
  try {
    const res = await fetch(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${getSessionToken()}`,
      },
      body: JSON.stringify(body),
    });
    if (res.ok) return { ok: true };
    const data: unknown = await res.json().catch(() => null);
    const error = (data as { error?: unknown } | null)?.error;
    return { ok: false, error: typeof error === "string" && error ? error : fallback };
  } catch {
    return { ok: false, error: fallback };
  }
}

/** Sends a friend request by username; a leading @ is accepted. */
export function sendFriendRequest(username: string): Promise<FriendActionResult> {
  return post(
    "/api/friends/request",
    { username: username.trim().replace(/^@/, "") },
    "Couldn't send the friend request.",
  );
}

/** Blocks a user. The server also drops any friendship or pending request
 * between the two, in either direction. */
export function blockUser(
  target: { userId: string } | { username: string },
): Promise<FriendActionResult> {
  return post("/api/blocks", target, "Couldn't block that user.");
}
