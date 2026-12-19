import { useEffect, useState } from "react";
import { rgbToHsl } from "../lib/color";

function hslToHex(h: number, s: number, l: number): string {
  const hue2rgb = (p: number, q: number, t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  let r: number, g: number, b: number;
  if (s === 0) {
    r = g = b = l;
  } else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue2rgb(p, q, h + 1 / 3);
    g = hue2rgb(p, q, h);
    b = hue2rgb(p, q, h - 1 / 3);
  }
  const toHex = (x: number) =>
    Math.round(x * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function extractVibrant(img: HTMLImageElement): string | null {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const maxDim = 64;
  let w = img.naturalWidth || img.width;
  let h = img.naturalHeight || img.height;
  if (w === 0 || h === 0) return null;

  if (w > maxDim || h > maxDim) {
    const scale = Math.min(maxDim / w, maxDim / h);
    w = Math.floor(w * scale);
    h = Math.floor(h * scale);
  }

  canvas.width = w;
  canvas.height = h;

  try {
    ctx.drawImage(img, 0, 0, w, h);
    const { data } = ctx.getImageData(0, 0, w, h);

    type Candidate = { h: number; s: number; l: number };
    let candidates: Candidate[] = [];

    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b, a] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
      if (a < 125) continue;
      const [hv, s, l] = rgbToHsl(r, g, b);
      if (s >= 0.3 && l >= 0.3 && l <= 0.8)
        candidates.push({ h: hv / 6, s, l });
    }

    if (candidates.length === 0) {
      for (let i = 0; i < data.length; i += 4) {
        const [r, g, b, a] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
        if (a < 125) continue;
        const [hv, s, l] = rgbToHsl(r, g, b);
        if (l > 0.1 && l < 0.95) candidates.push({ h: hv / 6, s, l });
      }
    }

    if (candidates.length === 0) return null;

    candidates.sort(
      (a, b) => b.s - a.s || Math.abs(a.l - 0.5) - Math.abs(b.l - 0.5),
    );

    const best = candidates[0];
    return hslToHex(best.h, best.s, best.l);
  } catch {
    return null;
  }
}

export function useVibrantColor(
  imageUrl: string | null | undefined,
): string | null {
  const [color, setColor] = useState<string | null>(null);

  useEffect(() => {
    if (!imageUrl) {
      setColor(null);
      return;
    }

    let cancelled = false;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (!cancelled) setColor(extractVibrant(img));
    };
    img.onerror = () => {
      if (!cancelled) setColor(null);
    };
    img.src = imageUrl;

    return () => {
      cancelled = true;
    };
  }, [imageUrl]);

  return color;
}
