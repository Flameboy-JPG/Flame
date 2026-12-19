// The games library served at /fruit/ (routes/fruit.ts): a clone of x8rr/games
// that scripts/fruit-sync.sh keeps current. Its list is built into the app
// (public/assets/json/fruit.json); the files are only ever read from here.
import path from "node:path";

export function fruitDir(env: string | undefined = process.env.FRUIT_DIR): string {
  return path.resolve(env || path.join(import.meta.dir, "..", "..", "vendor", "games"));
}

/**
 * The file under `root` that the wildcard part of /fruit/* names, or null for
 * anything that would leave it. The wildcard arrives still percent-encoded
 * from some clients, and a decoded `..` is the same escape as a plain one.
 */
export function fruitPath(root: string, wildcard: string): string | null {
  let rel: string;
  try {
    rel = decodeURIComponent(wildcard.split("?")[0]);
  } catch {
    return null;
  }
  if (!rel || rel.includes("\0")) return null;
  const file = path.resolve(root, rel);
  // A dot-folder is git's (.git/config names the remote) and never a game's.
  if (!file.startsWith(root + path.sep) || /(^|[\\/])\.[^\\/]/.test(path.relative(root, file))) return null;
  return file;
}

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json",
  wasm: "application/wasm",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  ico: "image/x-icon",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  mp4: "video/mp4",
  webm: "video/webm",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  txt: "text/plain; charset=utf-8",
  xml: "application/xml",
  swf: "application/x-shockwave-flash",
};

/** Unity and Construct ship their data as .data, .unityweb, .bin and so on: bytes either way. */
export function fruitType(file: string): string {
  return TYPES[path.extname(file).slice(1).toLowerCase()] ?? "application/octet-stream";
}

/** `[start, end]` for a single `bytes=` range within `size`, or null to send the whole file. */
export function byteRange(header: string | undefined, size: number): [number, number] | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? "");
  if (!m || (!m[1] && !m[2])) return null;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start <= end && start < size ? [start, end] : null;
}
