import { authHeaders } from "./session";

export type AdminRole = "Owner" | "Co-Owner" | "Admin" | "User";
export type AdminMe = {
  username: string; role: AdminRole; color: string; permissions: string[];
  chatAdminMode?: { enabled: boolean; by: string | null; at: string | null };
  can: { panel: boolean; roles: boolean; profiles: boolean; editProfiles: boolean;
    banWarn: boolean; security: boolean; commands: boolean; giveAchievements?: boolean; chatAdminMode?: boolean };
};
export async function adminFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { ...authHeaders(!!init?.body), ...(init?.headers ?? {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as any)?.error || `Request failed (${res.status})`);
  return body as T;
}
export const getAdminMe = () => adminFetch<AdminMe>("/api/admin/me").catch(() => null);
export const fmtDuration = (secs: number) => {
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m`;
};
