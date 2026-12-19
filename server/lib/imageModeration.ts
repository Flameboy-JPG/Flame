import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { db } from "../data/db";
import { imageHashBlocklist } from "../data/schema";
import sharp from "sharp";
import { ConcurrencyGate, GateBusyError } from "./concurrencyGate";
import { SharpBusyError, withSharpTransform } from "./sharpLimiter";
import { LruCache } from "./userCache";



// OpenAI's own moderation endpoint, and nothing else. The OpenAI-dialect
// reseller it used to go through (and the vision-model fallbacks behind it)
// started answering 401 to everything, which refused every image upload on
// the site. OpenAI's endpoint is free, so the two keys are only there to
// spread rate limits and cover for each other.
// Overridable so a local end-to-end run can point text and image checks at a
// fake server instead of spending a real key on test traffic.
const MOD_URL = (process.env.OPENAI_MODERATION_URL ?? "https://api.openai.com/v1/moderations").trim();
const MOD_MODEL = "omni-moderation-latest";
const MOD_KEYS = [process.env.OPENAI_API_KEY, process.env.OPENAI_API_KEY_2]
  .map((k) => (k ?? "").trim())
  .filter(Boolean);

/** No call may hang an upload indefinitely. */
const MOD_TIMEOUT_MS = 20_000;

/** Longest edge of the still sent for checking. Plenty for a classifier, and
 * it keeps a 5 MB photo from travelling as 7 MB of base64. */
const STILL_EDGE = 1024;

const QUARANTINE_DIR = path.join(process.cwd(), "server", "data", "quarantine");

/**
 * When the moderation service can't be reached or doesn't answer usefully,
 * let the upload through instead of refusing it.
 *
 * Off by default, so an outage still fails closed. Turn it on when keeping
 * uploads working through a provider outage matters more than screening every
 * image — the hash blocklist and the manual review path are unaffected either
 * way.
 */
const FAIL_OPEN = /^(1|true|yes)$/i.test(process.env.IMAGE_MODERATION_FAIL_OPEN ?? "");

export interface ModerationResult {
  flagged: boolean;
  reason?: string;
  /**
   * True when nothing actually judged the image — the request failed, the
   * service errored, or the response didn't parse. Distinct from a real
   * verdict, because a non-answer must not be recorded as one.
   */
  unavailable?: boolean;
  /** The upload itself can't be checked (too big to decode, unreadable). The
   * uploader's problem, but not a verdict: nothing is quarantined. */
  userError?: string;
  /** Not flagged, but a category scored above the caller's `mediumAbove`. */
  medium?: boolean;
}


const MAGIC: Record<string, (b: Buffer) => boolean> = {
  "image/jpeg": (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  "image/jpg": (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  "image/png": (b) =>
    b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  "image/gif": (b) => b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46,
  "image/webp": (b) =>
    b[0] === 0x52 &&
    b[1] === 0x49 &&
    b[2] === 0x46 &&
    b[3] === 0x46 &&
    b[8] === 0x57 &&
    b[9] === 0x45 &&
    b[10] === 0x42 &&
    b[11] === 0x50,
};


export function magicBytesOk(buffer: Buffer, claimedMime: string): boolean {
  const check = MAGIC[claimedMime];
  return check ? check(buffer) : true;
}

const ALLOWED_IMAGE_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
};

export function extFor(claimedMime: string): string | null {
  return ALLOWED_IMAGE_EXT[claimedMime] ?? null;
}

function sha256hex(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

async function isHashBlocked(hash: string): Promise<string | null> {
  const [row] = await db
    .select({ reason: imageHashBlocklist.reason })
    .from(imageHashBlocklist)
    .where(eq(imageHashBlocklist.hash, hash))
    .limit(1);
  if (!row) return null;
  return row.reason ?? "previously flagged content";
}

async function recordBlockedHash(
  hash: string,
  reason: string,
  uploaderId: string,
  uploaderUsername: string,
) {
  try {
    await db
      .insert(imageHashBlocklist)
      .values({
        hash,
        reason,
        uploaderId,
        uploaderUsername,
        createdAt: new Date().toISOString(),
      })
      .onConflictDoNothing();
  } catch {
    
  }
}

async function quarantine(filename: string, buffer: Buffer) {
  try {
    await fs.mkdir(QUARANTINE_DIR, { recursive: true });
    await fs.writeFile(path.join(QUARANTINE_DIR, filename), buffer);
  } catch (err) {
    console.error("[moderation] failed to quarantine", filename, err);
  }
}


/** Turns category scores into a verdict: any category at or over the
 *  threshold rejects, and the reason names the top three. */
function verdictFor(
  scores: Record<string, number>,
  threshold: number,
  mediumAbove?: number,
): ModerationResult {
  const overs = Object.entries(scores).filter(([, v]) => v >= threshold);
  if (!overs.length) {
    const medium = mediumAbove !== undefined && Object.values(scores).some((v) => v > mediumAbove);
    return medium ? { flagged: false, medium: true } : { flagged: false };
  }
  const top = overs
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([k, v]) => `${k.replace(/[-_/]/g, " ")} (${v.toFixed(2)})`)
    .join(", ");
  return { flagged: true, reason: top || "policy violation" };
}

// Threshold semantics: any category whose score meets or exceeds `threshold`
// causes rejection. Default matches OpenAI's own `flagged` boolean (~0.5).
// Raise it (e.g. 0.9) for cases where false positives are worse than false
// negatives — profile pictures, banners.
// Each call ships the image as base64 inside a JSON body (about 1.4x the
// file) and waits on a remote model; with no cap, an upload burst held every
// copy in memory at once. Refused callers report "unavailable", which the
// caller already treats as "try again in a minute".
const moderationGate = new ConcurrencyGate(3, 24);
const QUEUE_FULL: ModerationResult = {
  flagged: true,
  unavailable: true,
  reason: "moderation queue is full",
};

/** Frames worth checking in an animation: first, middle and last; a still
 * image has just the one. A checker that reads only the first frame is
 * fooled by an animation that starts clean. */
export function framesToCheck(pages: number): number[] {
  const n = Math.max(1, Math.floor(pages));
  return [...new Set([0, Math.floor((n - 1) / 2), n - 1])];
}

/**
 * The upload as PNG stills OpenAI accepts (it takes no animated images),
 * downscaled. Decoding goes through the shared sharp gate and the same pixel
 * budget as avatar processing: a chat upload used to reach moderation
 * without ever being decoded here.
 */
export async function stillsFor(buffer: Buffer): Promise<Buffer[] | { userError: string } | { busy: true }> {
  let meta: sharp.Metadata;
  try {
    meta = await sharp(buffer, { limitInputPixels: MAX_DECODE_PIXELS }).metadata();
  } catch {
    return { userError: "That image couldn't be read" };
  }
  const budget = decodeBudgetError(meta);
  if (budget) return { userError: budget };
  try {
    return await withSharpTransform(() =>
      Promise.all(
        framesToCheck(meta.pages ?? 1).map((page) =>
          sharp(buffer, { page, pages: 1, limitInputPixels: MAX_DECODE_PIXELS })
            .rotate()
            .resize(STILL_EDGE, STILL_EDGE, { fit: "inside", withoutEnlargement: true })
            .png()
            .toBuffer(),
        ),
      ),
    );
  } catch (err) {
    if (err instanceof SharpBusyError) return { busy: true };
    return { userError: "That image couldn't be read" };
  }
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

let nextKey = 0;

type ModerationCall = { scores: Record<string, number> } | { error: string };

/**
 * One input through OpenAI's moderation endpoint. Keys take turns so a burst
 * spreads across both accounts' rate limits; a key that is refused, rate
 * limited or down hands the same request to the other. A 400 is about the
 * input, which another key wouldn't change. Without `signal` each attempt
 * gets MOD_TIMEOUT_MS; with one, it bounds the whole call.
 */
async function callModeration(
  input: unknown,
  keys: string[] = MOD_KEYS,
  fetchImpl: FetchLike = fetch,
  signal?: AbortSignal,
): Promise<ModerationCall> {
  if (!keys.length) return { error: "no OPENAI_API_KEY configured" };
  const body = JSON.stringify({ model: MOD_MODEL, input });
  const first = nextKey++ % keys.length;
  let lastError = "moderation service unreachable";
  for (let i = 0; i < keys.length; i++) {
    const keyNo = ((first + i) % keys.length) + 1;
    let res: Response;
    try {
      res = await fetchImpl(MOD_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${keys[keyNo - 1]}` },
        body,
        signal: signal ?? AbortSignal.timeout(MOD_TIMEOUT_MS),
      });
    } catch {
      lastError = `key ${keyNo}: unreachable`;
      continue;
    }
    if (!res.ok) {
      // The body is OpenAI's own explanation, the only way to tell a bad key
      // from a rate limit from an outage in the logs.
      const detail = (await res.text().catch(() => "")).slice(0, 300);
      lastError = `key ${keyNo}: moderation error (${res.status})${detail ? `: ${detail}` : ""}`;
      if (res.status === 400) break;
      continue;
    }
    let data: { results?: { category_scores?: Record<string, number> }[] };
    try {
      data = await res.json();
    } catch {
      lastError = `key ${keyNo}: invalid moderation response`;
      continue;
    }
    const scores = data.results?.[0]?.category_scores;
    // A 200 without scores is a non-answer, not a clean bill of health.
    if (!scores || !Object.keys(scores).length) {
      lastError = `key ${keyNo}: moderation response had no scores`;
      continue;
    }
    return { scores };
  }
  return { error: lastError };
}

/** One still through callModeration, as a verdict at `threshold`. */
export async function moderateStill(
  png: Buffer,
  threshold: number,
  keys: string[] = MOD_KEYS,
  fetchImpl: FetchLike = fetch,
  mediumAbove?: number,
): Promise<ModerationResult> {
  const r = await callModeration(
    [{ type: "image_url", image_url: { url: `data:image/png;base64,${png.toString("base64")}` } }],
    keys,
    fetchImpl,
  );
  return "scores" in r ? verdictFor(r.scores, threshold, mediumAbove) : { flagged: true, unavailable: true, reason: r.error };
}

/* ------------------------------------------------------------ chat text -- */

// Its own gate: a burst of new-account messages must not queue image uploads
// behind it, or the other way round. A refused caller fails open like an
// outage does.
const textGate = new ConcurrencyGate(6, 48);
// Short, because a probation account's send waits on it.
const TEXT_TIMEOUT_MS = 2_000;
// Copypasta from many fresh accounts is the common case. Only answers are
// kept: an outage must not stick to a text for the TTL.
const textCache = new LruCache<TextScores>("textModeration", 2_000, 15 * 60_000, Date.now, false);

/** `hate` is the higher of hate and hate/threatening. */
export type TextScores = { sexual: number; minors: number; hate: number };

/**
 * OpenAI's sexual, sexual/minors and hate scores for a chat message, or null
 * when there was no answer (no key, timeout, error, queue full). Never
 * throws: null means "allow".
 */
export async function moderateTextOmni(
  text: string,
  keys: string[] = MOD_KEYS,
  fetchImpl: FetchLike = fetch,
): Promise<TextScores | null> {
  try {
    const input = text.slice(0, 4_000);
    if (!input.trim()) return null;
    const key = createHash("sha1").update(input).digest("hex");
    const hit = textCache.get(key);
    if (hit) return hit;
    // Started before the queue, so waiting for a slot counts against it.
    const signal = AbortSignal.timeout(TEXT_TIMEOUT_MS);
    const r = await textGate.run(() => callModeration(input, keys, fetchImpl, signal));
    if (!("scores" in r)) return null;
    const scores = {
      sexual: Number(r.scores.sexual) || 0,
      minors: Number(r.scores["sexual/minors"]) || 0,
      hate: Math.max(Number(r.scores.hate) || 0, Number(r.scores["hate/threatening"]) || 0),
    };
    textCache.set(key, scores);
    return scores;
  } catch {
    return null;
  }
}

function moderateStillGated(png: Buffer, threshold: number, mediumAbove?: number): Promise<ModerationResult> {
  return moderationGate
    .run(() => moderateStill(png, threshold, MOD_KEYS, fetch, mediumAbove))
    .catch((e) => (e instanceof GateBusyError ? QUEUE_FULL : Promise.reject(e)));
}

export interface ModerateUploadOptions {
  processed: Buffer;
  processedMime: string;
  original: Buffer;
  filename: string;
  uploaderId: string;
  uploaderUsername: string;
  /** 0..1 — a category score at or above this rejects. Default ~OpenAI's own
   *  `flagged` behavior. Raise for surfaces where FPs are painful. */
  threshold?: number;
  /** Refuse when the check is down even if IMAGE_MODERATION_FAIL_OPEN is on. */
  failClosed?: boolean;
  /** An unflagged image with a category above this comes back `medium: true`. */
  mediumAbove?: number;
}


export async function moderateUpload(
  opts: ModerateUploadOptions,
): Promise<ModerationResult> {
  const hash = sha256hex(opts.original);

  const blocked = await isHashBlocked(hash);
  if (blocked) {
    await quarantine(`reupload_${Date.now()}_${opts.filename}`, opts.original);
    alert(opts.uploaderUsername, opts.uploaderId, `hash-blocked: ${blocked}`);
    return { flagged: true, reason: blocked };
  }

  const threshold = opts.threshold ?? 0.5;
  const stills = await stillsFor(opts.processed);
  if ("userError" in stills) return { flagged: true, userError: stills.userError };
  let ai: ModerationResult = "busy" in stills ? QUEUE_FULL : { flagged: false };
  let medium = false;
  for (const still of "busy" in stills ? [] : stills) {
    ai = await moderateStillGated(still, threshold, opts.mediumAbove);
    if (ai.medium) medium = true;
    if (ai.flagged) break;
  }

  // No verdict came back, so there is nothing to act on. This branch used to
  // fall through to the one below and treat "the service is down" as "this
  // image is banned": it quarantined the file and wrote the hash to the
  // blocklist permanently, so once the outage passed that image could never be
  // uploaded again — by anyone — and the reason on record was an HTTP status.
  // Refusing the upload for now is defensible; branding it is not.
  if (ai.unavailable) {
    const open = FAIL_OPEN && !opts.failClosed;
    console.warn(`[moderation] ${ai.reason} — ${open ? "allowing" : "refusing"} ${opts.filename}`);
    if (open) return { flagged: false };
    return {
      flagged: true,
      unavailable: true,
      reason: "couldn't be checked right now, try again in a minute",
    };
  }

  if (ai.flagged) {
    const reason = ai.reason ?? "policy violation";
    await quarantine(opts.filename, opts.processed);
    await recordBlockedHash(hash, reason, opts.uploaderId, opts.uploaderUsername);
    alert(opts.uploaderUsername, opts.uploaderId, reason);
    return { flagged: true, reason };
  }
  return medium ? { flagged: false, medium: true } : { flagged: false };
}

/**
 * How to answer an upload moderateUpload refused.
 *
 * A verdict is the uploader's problem and permanent (422). A service that
 * couldn't answer is ours and temporary (503) — saying "rejected by content
 * moderation" there accuses someone of posting something they didn't, and
 * tells them to stop retrying the one thing that would work.
 */
export function rejectionFor(mod: ModerationResult): {
  status: 400 | 422 | 503;
  error: string;
} {
  if (mod.userError) return { status: 400, error: mod.userError };
  if (mod.unavailable) {
    return {
      status: 503,
      error: "Couldn't check that image right now. Try again in a minute.",
    };
  }
  return {
    status: 422,
    error: `Image rejected by content moderation${mod.reason ? `: ${mod.reason}` : ""}`,
  };
}

function alert(username: string, userId: string, reason: string) {
  console.error(
    `\n${"█".repeat(56)}\n  CONTENT MODERATION ALERT\n  User   : ${username} (${userId})\n  Reason : ${reason}\n  Time   : ${new Date().toISOString()}\n${"█".repeat(56)}\n`,
  );
}

/* ------------------------------------------------------- decode budget -- */

/**
 * Ceiling on how much raw pixel data an upload is allowed to expand into.
 *
 * libvips decodes an animated image as `pages` full frames of RGBA — width x
 * height x 4 x pages bytes — all at once, and that allocation lives outside
 * the JS heap where `process.memoryUsage()` cannot see it and `sharp.cache
 * (false)` does not help. A small file can declare enormous dimensions and
 * frame counts, so file size is not a proxy for decode cost: a few hundred KB
 * of APNG can expand past a gigabyte.
 *
 * 50 megapixels is roughly 200MB peak per operation, which is generous for
 * anything legitimate — a 4000x4000 still is 16MP, and a 500x500 animation at
 * 60 frames is 15MP — while keeping a single upload from taking the process
 * down.
 */
export const MAX_DECODE_PIXELS = 50_000_000;

/** Independent of the pixel budget: a frame count this high is not a real
 * avatar, and each frame costs a separate libvips allocation. */
export const MAX_DECODE_FRAMES = 240;

/**
 * Check decoded size against the budget *before* handing a buffer to sharp for
 * real. Returns an error string to reject with, or null if it's safe.
 *
 * Call this on the metadata read, which only parses headers, rather than on a
 * pipeline that has already decoded the frames it is meant to protect against.
 */
export function decodeBudgetError(meta: {
  width?: number;
  height?: number;
  pages?: number;
}): string | null {
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  const pages = Math.max(1, meta.pages ?? 1);
  if (!width || !height) return "Couldn't read image dimensions";
  if (pages > MAX_DECODE_FRAMES)
    return `That image has too many frames (${pages}; limit ${MAX_DECODE_FRAMES})`;
  const total = width * height * pages;
  if (total > MAX_DECODE_PIXELS)
    return "That image is too large to process — try a smaller or shorter one";
  return null;
}
