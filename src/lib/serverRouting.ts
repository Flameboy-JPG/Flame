import { authHeaders } from "./session";

export type ServerRoute = "migrate" | "routex";

const ROUTING_ENDPOINT =
  "https://flame-api.sharvesh-vijayanand.workers.dev/api/server-routing";

export async function getServerRoute(): Promise<ServerRoute> {
  try {
    const response = await fetch(ROUTING_ENDPOINT, {
      method: "GET",
      cache: "no-store",
      mode: "cors",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return "migrate";
    const body = (await response.json()) as { route?: unknown };
    return body.route === "routex" ? "routex" : "migrate";
  } catch {
    // The requested default is Migrate, including while the control service is unavailable.
    return "migrate";
  }
}

export async function saveServerRoute(route: ServerRoute): Promise<void> {
  const response = await fetch(ROUTING_ENDPOINT, {
    method: "PUT",
    mode: "cors",
    headers: {
      ...authHeaders(true),
      "content-type": "application/json",
    },
    body: JSON.stringify({ route }),
    cache: "no-store",
  });
  const body = (await response.json().catch(() => ({}))) as { error?: string };
  if (!response.ok) throw new Error(body.error || `Could not save server route (${response.status})`);
}
