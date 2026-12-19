/**
 * Crop geometry shared by the avatar and banner uploads.
 *
 * The client picks a focus point and a zoom over a cover-fitted preview
 * (ImageCropper), and sends those three numbers with the file. Both are
 * normalised — focus is 0..1 across whatever slack the zoom leaves, so the
 * same numbers apply to any source size — which is why the server can redo
 * the crop from them without the browser re-encoding the image.
 */

export type CropRequest = { focusX: number; focusY: number; zoom: number };

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

/** Coerces untrusted form fields into a crop, falling back to dead centre. */
export function clampCrop(raw: {
  focusX?: unknown;
  focusY?: unknown;
  zoom?: unknown;
}): CropRequest {
  const num = (value: unknown, fallback: number) => {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  };
  return {
    focusX: clamp(num(raw.focusX, 0.5), 0, 1),
    focusY: clamp(num(raw.focusY, 0.5), 0, 1),
    zoom: clamp(num(raw.zoom, 1), 1, 3),
  };
}

/**
 * The region to hand sharp's `.extract()`, in source pixels. `aspect` is the
 * target's width/height (1 for avatars, 10/3 for banners): the crop starts as
 * the largest box of that shape that fits the source — matching the preview's
 * cover fit — then shrinks by the zoom and slides by the focus point.
 */
export function cropRegion(
  width: number,
  height: number,
  aspect: number,
  crop: CropRequest,
) {
  const sourceAspect = width / height;
  const coverWidth = sourceAspect > aspect ? height * aspect : width;
  const coverHeight = sourceAspect > aspect ? height : width / aspect;
  const cropWidth = Math.max(1, Math.round(coverWidth / crop.zoom));
  const cropHeight = Math.max(1, Math.round(coverHeight / crop.zoom));
  return {
    left: Math.round((width - cropWidth) * crop.focusX),
    top: Math.round((height - cropHeight) * crop.focusY),
    width: cropWidth,
    height: cropHeight,
  };
}
