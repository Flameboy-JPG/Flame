import { promises as fs } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { isGiphyUrl } from "../routes/giphy";
import { stillsFor } from "./imageModeration";
import { withSharpTransform } from "./sharpLimiter";

/**
 * Chat attachments were stored byte-for-byte: a phone photo or a 4K screenshot
 * went to every viewer as a multi-MB file and decoded to a 30-50 MB bitmap,
 * shown in a slot at most 320px tall. On the Chromebooks most users are on,
 * a scrollback with a few of those is most of the tab's memory.
 *
 * 1600px still covers the lightbox on a 2x screen. Small files are left alone
 * (re-encoding saves nothing), and so are animations, which sharp would
 * flatten or re-time. The original is what moderation and the hash blocklist
 * saw; only the stored copy changes.
 */
export const CHAT_IMAGE_MAX_EDGE = 1600;
const SHRINK_MIN_BYTES = 200 * 1024;

export async function shrinkChatImage(input: Buffer): Promise<{ data: Buffer; ext: "webp" } | null> {
  if (input.length < SHRINK_MIN_BYTES) return null;
  return withSharpTransform(async () => {
    const meta = await sharp(input).metadata();
    if ((meta.pages ?? 1) > 1) return null;
    const data = await sharp(input)
      .rotate()
      .resize({
        width: CHAT_IMAGE_MAX_EDGE,
        height: CHAT_IMAGE_MAX_EDGE,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: 82 })
      .toBuffer();
    return data.length < input.length ? { data, ext: "webp" } : null;
  });
}

/** Where the upload routes write (routes/chat.ts, routes/dms.ts). */
const UPLOAD_DIR = path.join(process.cwd(), "public", "uploads", "chat");
/** An upload stops at 5 MB and a picker GIF is far smaller. */
const STILL_SOURCE_MAX_BYTES = 8 * 1024 * 1024;
/** A photo comes out near 150 KB; past this something is off, and four of
 * them ride in one request body. */
const STILL_MAX_BYTES = 1024 * 1024;
const STRIP_MAX_WIDTH = 1536;

async function storedImage(imageUrl: string, signal: AbortSignal): Promise<Buffer | null> {
  if (imageUrl.startsWith("/uploads/chat/")) {
    const name = path.basename(imageUrl);
    // DM uploads share the folder. They are private and never leave the server.
    if (name.startsWith("dm-")) return null;
    const file = path.join(UPLOAD_DIR, name);
    if ((await fs.stat(file)).size > STILL_SOURCE_MAX_BYTES) return null;
    return fs.readFile(file, { signal });
  }
  // The only other thing a message's image can be is a picker GIF.
  if (!isGiphyUrl(imageUrl)) return null;
  const res = await fetch(imageUrl, { signal });
  if (!res.ok || Number(res.headers.get("content-length")) > STILL_SOURCE_MAX_BYTES) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  const data = Buffer.from(await res.arrayBuffer());
  return data.length > STILL_SOURCE_MAX_BYTES ? null : data;
}

/**
 * A message's image as a small JPEG data URL, for a vision model that is not
 * us: the stored file is up to 5 MB, may be animated, and has no address an
 * outside provider is sure to reach. An animation becomes its first, middle
 * and last frame side by side, since one frame can be the clean one. Null
 * when there is nothing to show (file gone, too big, unreadable, sharp busy,
 * `signal` fired): the caller says the image can't be seen. Never throws.
 */
export async function chatImageStill(imageUrl: string, signal: AbortSignal): Promise<string | null> {
  try {
    const source = await storedImage(imageUrl, signal);
    if (!source) return null;
    const stills = await stillsFor(source);
    if (!Array.isArray(stills) || signal.aborted) return null;
    const jpeg = await withSharpTransform(() =>
      (stills.length > 1
        ? sharp(stills, { join: { across: stills.length } }).resize({
            width: STRIP_MAX_WIDTH,
            withoutEnlargement: true,
          })
        : sharp(stills[0])
      )
        // Grey, so a transparent sticker's black or white lines both survive.
        .flatten({ background: "#808080" })
        .jpeg({ quality: 80 })
        .toBuffer(),
    );
    return jpeg.length > STILL_MAX_BYTES ? null : `data:image/jpeg;base64,${jpeg.toString("base64")}`;
  } catch {
    return null;
  }
}
