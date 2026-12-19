

import { asNative } from "./nativize";

function hashStringToSeed(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}


function seededRandom(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}


function noiseImageData(imageData: ImageData, seed: number): ImageData {
  const rand = seededRandom(seed);
  const data = imageData.data;
  for (let i = 0; i < data.length; i += 4) {
    if (rand() < 0.02) {
      const channel = i + Math.floor(rand() * 3); 
      const delta = rand() < 0.5 ? 1 : -1;
      data[channel] = Math.max(0, Math.min(255, data[channel] + delta));
    }
  }
  return imageData;
}


export function installCanvasNoise(win: Window, sessionSeed: string): void {
  const seed = hashStringToSeed(sessionSeed);
  const w = win as unknown as {
    CanvasRenderingContext2D: { prototype: CanvasRenderingContext2D };
    HTMLCanvasElement: { prototype: HTMLCanvasElement };
    document: Document;
  };

  const ctxProto = w.CanvasRenderingContext2D.prototype;
  const origGetImageData = ctxProto.getImageData;
  const patchedGetImageData = function (
    this: CanvasRenderingContext2D,
    ...args: Parameters<typeof origGetImageData>
  ): ImageData {
    const result = origGetImageData.apply(this, args);
    return noiseImageData(result, seed);
  };
  try {
    ctxProto.getImageData = asNative(
      patchedGetImageData,
      "function getImageData() { [native code] }",
    ) as typeof origGetImageData;
  } catch {
    
  }

  const canvasProto = w.HTMLCanvasElement.prototype;

  function noisedCopy(canvas: HTMLCanvasElement): HTMLCanvasElement {
    const sourceCtx = canvas.getContext("2d");
    if (!sourceCtx) throw new Error("not a 2d canvas");
    const { width, height } = canvas;
    const imgData = sourceCtx.getImageData(0, 0, width, height); 
    const off = w.document.createElement("canvas");
    off.width = width;
    off.height = height;
    off.getContext("2d")!.putImageData(imgData, 0, 0);
    return off;
  }

  const origToDataURL = canvasProto.toDataURL;
  const patchedToDataURL = function (
    this: HTMLCanvasElement,
    ...args: Parameters<typeof origToDataURL>
  ): string {
    try {
      const off = noisedCopy(this);
      return origToDataURL.apply(off, args);
    } catch {
      return origToDataURL.apply(this, args); 
    }
  };
  try {
    canvasProto.toDataURL = asNative(
      patchedToDataURL,
      "function toDataURL() { [native code] }",
    ) as typeof origToDataURL;
  } catch {
    
  }

  const origToBlob = canvasProto.toBlob;
  const patchedToBlob = function (
    this: HTMLCanvasElement,
    callback: BlobCallback,
    ...rest: unknown[]
  ): void {
    try {
      const off = noisedCopy(this);
      (origToBlob as (this: HTMLCanvasElement, ...a: unknown[]) => void).apply(off, [
        callback,
        ...rest,
      ]);
    } catch {
      (origToBlob as (this: HTMLCanvasElement, ...a: unknown[]) => void).apply(this, [
        callback,
        ...rest,
      ]);
    }
  };
  try {
    canvasProto.toBlob = asNative(
      patchedToBlob,
      "function toBlob() { [native code] }",
    ) as typeof origToBlob;
  } catch {
    
  }
}
