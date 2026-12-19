import { useEffect, useRef, useState, type ImgHTMLAttributes } from "react";
import { canAnimate, useAnimStill } from "../lib/animStill";

// A touch screen has no hover to start an animation with, so there the file
// plays as it always did. Read once: the primary pointer does not change.
let noHover: boolean | null = null;
const touchOnly = () =>
  (noHover ??= typeof matchMedia === "function" && matchMedia("(hover: none)").matches);

/**
 * An <img> that holds still until the pointer or keyboard focus is on it.
 *
 * An <img> cannot be paused, so a looping GIF or WebP costs decode and paint
 * for as long as it is on screen. This shows a first-frame still instead and
 * swaps the real file in while the image, or the button or link around it, is
 * hovered or focused. The real file is not even requested until then when a
 * `still` is given (Giphy names its own); otherwise the file is read once to
 * find out whether it is animated (src/lib/animStill.ts), and only an animated
 * one gets a still.
 *
 * Not animated, not readable, `enabled` false or no hover on this device: it is
 * a plain <img>, so nothing it draws changes. Keep the size on the className;
 * the still is drawn at the same box.
 */
export default function StillImg({
  src,
  still,
  enabled = true,
  alt = "",
  ...rest
}: ImgHTMLAttributes<HTMLImageElement> & {
  src: string;
  /** A still that already exists for `src`, such as a Giphy `_s.gif`. */
  still?: string | null;
  enabled?: boolean;
}) {
  const ref = useRef<HTMLImageElement>(null);
  const [hot, setHot] = useState(false);
  const [stillFailed, setStillFailed] = useState<string | null>(null);

  const gated = enabled && !touchOnly() && (!!still || canAnimate(src));
  const made = useAnimStill(src, gated && !still);
  const chosen = still && stillFailed !== still ? still : made;

  // The hover is taken from the nearest button or link, so a GIF inside its
  // "open" button plays when the button is hovered, not only the picture.
  useEffect(() => {
    const img = ref.current;
    if (!gated || !img) return;
    const host = img.closest<HTMLElement>("button, a, [data-still-host]") ?? img;
    const on = () => setHot(true);
    const off = () => setHot(false);
    host.addEventListener("pointerenter", on);
    host.addEventListener("pointerleave", off);
    host.addEventListener("focusin", on);
    host.addEventListener("focusout", off);
    return () => {
      host.removeEventListener("pointerenter", on);
      host.removeEventListener("pointerleave", off);
      host.removeEventListener("focusin", on);
      host.removeEventListener("focusout", off);
      setHot(false);
    };
  }, [gated]);

  const shown = gated && !hot && chosen ? chosen : src;
  return (
    <img
      ref={ref}
      {...rest}
      alt={alt}
      src={shown}
      onError={(e) => {
        // A still that 404s must not leave a broken picture: show the file.
        if (still && shown === still) setStillFailed(still);
        rest.onError?.(e);
      }}
    />
  );
}
