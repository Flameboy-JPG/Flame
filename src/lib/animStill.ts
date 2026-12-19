import { useCallback, useSyncExternalStore } from "react";

/**
 * First-frame stills for animated images that have no still of their own.
 *
 * An <img> cannot be paused, so a looping GIF/WebP/APNG keeps decoding and
 * compositing for as long as it is on screen: a member list of animated
 * avatars or a channel full of animated emoji is that many animations running
 * on the main thread's frame budget. The page draws one of these stills
 * instead and swaps the real file in while the pointer is over it (StillImg).
 *
 * The file is read once per URL, its header says whether it is animated, and
 * only an animated one is decoded to a still. Anything that fails (a host that
 * sends no CORS headers, a browser without createImageBitmap) stays as it was:
 * the image plays, which is the old behaviour and never a broken picture.
 */

// Enough for every header that matters: the WebP VP8X flags are at byte 20, a
// GIF's loop extension sits behind a colour table of at most 768 bytes, and an
// APNG's acTL chunk comes before the first IDAT.
const HEAD_BYTES = 4096;
// An animation bigger than this is left to play: decoding it just for a still
// would cost more than the still saves.
const MAX_BYTES = 6 * 1024 * 1024;
// Widest side of a still. A pfp is 150px and an emoji 128px; an attachment is
// shown at most 384px wide, so 512 is crisp on a 1.5x screen.
const MAX_SIDE = 512;
// Stills are tiny, but a long session scrolls past thousands of avatars.
const MAX_STILLS = 400;
const MAX_PARALLEL = 3;

/** Files that can hold an animation, by name. Everything else is never fetched. */
export function canAnimate(url: string): boolean {
  const path = url.split(/[?#]/, 1)[0].toLowerCase();
  return /\.(?:gif|webp|png|apng)$/.test(path);
}

const ascii = (b: Uint8Array, at: number, text: string): boolean => {
  if (at + text.length > b.length) return false;
  for (let i = 0; i < text.length; i++) if (b[at + i] !== text.charCodeAt(i)) return false;
  return true;
};

function includes(b: Uint8Array, text: string): boolean {
  for (let i = 0; i + text.length <= b.length; i++) if (ascii(b, i, text)) return true;
  return false;
}

/**
 * Whether these leading bytes are an animated GIF, WebP or PNG. A GIF counts
 * as animated when it carries a loop extension, which is what every encoder
 * writes for one; a one-shot GIF without it is treated as still, so it plays
 * as before. False for anything it cannot recognise.
 */
export function isAnimatedImage(head: Uint8Array): boolean {
  if (ascii(head, 0, "GIF8")) return includes(head, "NETSCAPE2.0") || includes(head, "ANIMEXTS1.0");
  if (ascii(head, 0, "RIFF") && ascii(head, 8, "WEBP")) {
    // VP8X's flags byte: bit 1 is "has animation".
    return ascii(head, 12, "VP8X") && head.length > 20 && (head[20] & 0x02) !== 0;
  }
  if (head.length > 8 && head[0] === 0x89 && ascii(head, 1, "PNG")) {
    let at = 8;
    while (at + 12 <= head.length) {
      const len = ((head[at] << 24) | (head[at + 1] << 16) | (head[at + 2] << 8) | head[at + 3]) >>> 0;
      if (ascii(head, at + 4, "acTL")) return true;
      if (ascii(head, at + 4, "IDAT")) return false;
      at += 12 + len;
    }
  }
  return false;
}

// null is both "being read" and "nothing to show", which is the same answer.
const entries = new Map<string, { still: string | null }>();
const waiting: string[] = [];
const listeners = new Map<string, Set<() => void>>();
let running = 0;
let made = 0;

const notify = (url: string) => listeners.get(url)?.forEach((fn) => fn());

async function readAnimated(url: string): Promise<Blob | null> {
  const res = await fetch(url, { cache: "force-cache", credentials: "omit" });
  const reader = res.body?.getReader();
  if (!res.ok || !reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  let head: Uint8Array | null = null;
  for (;;) {
    const { done, value } = await reader.read();
    if (value) {
      chunks.push(value);
      size += value.length;
    }
    if (!head && (done || size >= HEAD_BYTES)) {
      const all = new Uint8Array(size);
      let off = 0;
      for (const c of chunks) {
        all.set(c, off);
        off += c.length;
      }
      head = all;
      // Not animated: the rest of the body is never read.
      if (!isAnimatedImage(head)) {
        void reader.cancel().catch(() => {});
        return null;
      }
    }
    if (size > MAX_BYTES) {
      void reader.cancel().catch(() => {});
      return null;
    }
    if (done) break;
  }
  return new Blob(chunks as BlobPart[]);
}

async function makeStill(url: string): Promise<string | null> {
  if (made >= MAX_STILLS) return null;
  const blob = await readAnimated(url);
  if (!blob) return null;
  // createImageBitmap draws an animation's first frame.
  const bitmap = await createImageBitmap(blob);
  try {
    const k = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * k));
    const h = Math.max(1, Math.round(bitmap.height * k));
    let out: Blob | null;
    if (typeof OffscreenCanvas !== "undefined") {
      const canvas = new OffscreenCanvas(w, h);
      canvas.getContext("2d")?.drawImage(bitmap, 0, 0, w, h);
      out = await canvas.convertToBlob({ type: "image/webp", quality: 0.85 });
    } else {
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      canvas.getContext("2d")?.drawImage(bitmap, 0, 0, w, h);
      out = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/webp", 0.85));
    }
    if (!out) return null;
    made++;
    return URL.createObjectURL(out);
  } finally {
    bitmap.close();
  }
}

function pump() {
  while (running < MAX_PARALLEL && waiting.length) {
    // Newest first: what was asked for last is what is on screen now.
    const url = waiting.pop()!;
    running++;
    makeStill(url)
      .catch(() => null)
      .then((still) => {
        entries.set(url, { still });
        running--;
        if (still) notify(url);
        pump();
      });
  }
}

/** Starts reading `url` once; later calls for the same URL do nothing. */
export function requestStill(url: string): void {
  if (!url || entries.has(url) || !canAnimate(url)) return;
  entries.set(url, { still: null });
  waiting.push(url);
  pump();
}

/** The still for `url` once it is known to be animated and has been drawn. */
export function peekStill(url: string): string | null {
  return entries.get(url)?.still ?? null;
}

function watch(url: string, fn: () => void): () => void {
  let set = listeners.get(url);
  if (!set) listeners.set(url, (set = new Set()));
  set.add(fn);
  return () => {
    set.delete(fn);
    if (!set.size) listeners.delete(url);
  };
}

/**
 * The still of `url` while it is wanted, or null: not animated, not read yet,
 * unreadable, or not wanted. Null always means "show the file itself".
 */
export function useAnimStill(url: string, wanted: boolean): string | null {
  const subscribe = useCallback(
    (fn: () => void) => {
      if (!wanted) return () => {};
      requestStill(url);
      return watch(url, fn);
    },
    [url, wanted],
  );
  const snapshot = useCallback(() => (wanted ? peekStill(url) : null), [url, wanted]);
  return useSyncExternalStore(subscribe, snapshot, () => null);
}
