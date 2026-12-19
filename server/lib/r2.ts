// Cloudflare R2: the permanent store behind the on-disk music caches (album
// art, yt-dlp audio). The disk keeps the hot copies and the sweep holds it
// small; R2 keeps everything, so an evicted cover or track comes back from
// here instead of from a provider that rate-limits us or a fresh yt-dlp run.
//
// Unconfigured (dev, tests, other deploys) means `r2` is null and every
// caller behaves as it did before R2.

import { S3Client } from "bun";

function client(): S3Client | null {
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET } = process.env;
  if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET) return null;
  return new S3Client({
    accessKeyId: R2_ACCESS_KEY_ID,
    secretAccessKey: R2_SECRET_ACCESS_KEY,
    bucket: R2_BUCKET,
    endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  });
}

export const r2 = client();

const HEADERS_TIMEOUT_MS = 10_000;

/**
 * The object as a Response, or null when it is missing or R2 can't answer:
 * callers fall back to the origin rather than failing a cover or a play.
 * Fetched through a presigned URL so the one GET also carries the stored
 * content type. The timeout covers the headers only; a slow body is left to
 * the caller's own reader.
 */
export async function r2Get(key: string): Promise<Response | null> {
  if (!r2) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), HEADERS_TIMEOUT_MS);
  try {
    const res = await fetch(r2.presign(key, { expiresIn: 60 }), { signal: ctrl.signal });
    if (res.ok && res.body) return res;
    await res.body?.cancel().catch(() => {});
    if (res.status !== 404) console.warn(`[r2] get ${key}: ${res.status}`);
  } catch (err) {
    console.warn(`[r2] get ${key}:`, err instanceof Error ? err.message : err);
  } finally {
    clearTimeout(timer);
  }
  return null;
}

/**
 * Whether the key is stored, by a HEAD: a Class B read, so asking before a PUT
 * (Class A, over ten times the price) pays for itself on anything copied before
 * hitCounter.ts decided what to keep. An error answers true, so a copy is
 * skipped rather than repeated; a missing one only costs a refetch later.
 */
export async function r2Has(key: string): Promise<boolean> {
  if (!r2) return true;
  try {
    return await r2.exists(key);
  } catch (err) {
    console.warn(`[r2] head ${key}:`, err instanceof Error ? err.message : err);
    return true;
  }
}

/** Stores a copy. Failure is logged, not thrown: everything kept here can be
 * fetched again from its origin, so a lost write costs one refetch later. */
export async function r2Put(key: string, body: Buffer | Blob, type: string): Promise<void> {
  if (!r2) return;
  try {
    await r2.write(key, body, { type });
  } catch (err) {
    console.warn(`[r2] put ${key}:`, err instanceof Error ? err.message : err);
  }
}

/**
 * Uploads a file from disk; throws on failure. Streamed through a presigned
 * PUT because both obvious routes hold the file in memory: under Linux
 * `r2.write(key, Bun.file(...))` never let go of it (~3 MB a track, untouched
 * by a forced GC), which OOM-killed the backfill at 7.9 GB, and fetch with a
 * BunFile body reads the whole file first. Measured on prod, five ~180 MB
 * tracks at once peak at 86 MB this way. R2 takes up to 5 GB in one PUT.
 */
export async function r2PutFile(key: string, file: string, type: string): Promise<void> {
  if (!r2) return;
  const body = Bun.file(file);
  const res = await fetch(r2.presign(key, { method: "PUT", expiresIn: 3600, type }), {
    method: "PUT",
    body: body.stream(),
    // A stream carries no length of its own; the signed PUT needs one.
    headers: { "content-type": type, "content-length": String(body.size) },
    duplex: "half",
  } as RequestInit);
  await res.body?.cancel().catch(() => {});
  if (!res.ok) throw new Error(`R2 answered ${res.status}`);
}
