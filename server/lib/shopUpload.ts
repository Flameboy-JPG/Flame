import sharp from "sharp";
import { extFor } from "./imageModeration";
import { withSharpTransform } from "./sharpLimiter";

export const SHOP_UPLOAD_MAX_BYTES = 4 * 1024 * 1024;
export const SHOP_IMAGE_MIN_EDGE = 128;
export const SHOP_IMAGE_MAX_EDGE = 1024;
export type ShopImageKind = "avatar_decoration" | "profile_effect";

// JPEG has no transparency, and both kinds are drawn over something.
export function shopImageMime(mime: string): string | null {
  if (mime === "image/jpeg" || mime === "image/jpg") return null;
  return extFor(mime);
}

// A decoration is drawn as a square frame around a round avatar, so an
// off-ratio image would sit wrong on every profile that wears it.
export function checkShopImage(
  meta: { width?: number; height?: number },
  kind: ShopImageKind,
): string | null {
  const w = meta.width ?? 0;
  const h = meta.height ?? 0;
  if (!w || !h) return "Couldn't read image dimensions";
  if (Math.min(w, h) < SHOP_IMAGE_MIN_EDGE) return `Image must be at least ${SHOP_IMAGE_MIN_EDGE}px on each side`;
  if (Math.max(w, h) > SHOP_IMAGE_MAX_EDGE) return `Image must be at most ${SHOP_IMAGE_MAX_EDGE}px on each side`;
  if (kind === "avatar_decoration" && w !== h) return "Decorations must be square";
  return null;
}

// The first frame, drawn in place of the animation until it is hovered
// (DecoratedAvatar, ShopPreview). Effects are cut to the 144x80 shop
// thumbnail at 2x, anchored top, the same crop scripts/build-deco-posters.ts
// makes for the built-in ones. Only the first frame: sharp reads an APNG's
// default image and nothing after it.
export function makeStill(buf: Buffer, kind: ShopImageKind): Promise<Buffer> {
  return withSharpTransform(() => {
    const first = sharp(buf, { pages: 1 });
    return kind === "avatar_decoration"
      ? first.resize(288, 288, { fit: "inside", withoutEnlargement: true }).webp({ quality: 85 }).toBuffer()
      : first.resize(288, 160, { fit: "cover", position: "top" }).webp({ quality: 80 }).toBuffer();
  });
}
