// Local-only: settings and changes are saved in this browser's localStorage.
// Cloud save is disabled, so nothing is pushed to or pulled from a backend
// and local changes are never overwritten.

export const CLOUD_SAVE_RESTORED = "flame:cloudsave-restored";

export function lastCloudSaveAt(): string | null {
  return null;
}

export async function pullCloudSave(_force?: boolean): Promise<void> {}

export type CloudPush = { ok: boolean; updatedAt?: string };

export function pushCloudSave(): Promise<CloudPush> {
  return Promise.resolve({ ok: true });
}
