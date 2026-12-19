import { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import { ImageIcon, X as XIcon } from "lucide-react";
import { clamp } from "../lib/clamp";

/**
 * Focus point (0..1 of the slack the zoom leaves) plus zoom. Normalised on
 * purpose: the server redoes the crop against the full-resolution source with
 * these three numbers, so nothing is re-encoded in the browser and an
 * animated pfp keeps its frames. Mirrors server/lib/imageCrop.ts.
 */
export type ImageCrop = {
  focusX: number;
  focusY: number;
  zoom: number;
};

type Props = {
  file: File;
  kind: "pfp" | "banner";
  busy?: boolean;
  onCancel: () => void;
  onApply: (crop: ImageCrop) => void;
};

type Size = { width: number; height: number };
type Point = { x: number; y: number };

export default function ImageCropper({
  file,
  kind,
  busy = false,
  onCancel,
  onApply,
}: Props) {
  const frameRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    pointerId: number;
    start: Point;
    origin: Point;
  } | null>(null);
  const [natural, setNatural] = useState<Size>({ width: 0, height: 0 });
  const [frame, setFrame] = useState<Size>({ width: 0, height: 0 });
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState<Point>({ x: 0, y: 0 });

  // An object URL rather than a FileReader data URL: no base64 copy of the
  // image in memory, and it's ready on the first render.
  const src = useMemo(() => URL.createObjectURL(file), [file]);
  useEffect(() => () => URL.revokeObjectURL(src), [src]);

  useEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    const measure = () =>
      setFrame({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onCancel]);

  // The preview is cover-fitted, same as the server's crop box, so the two
  // agree about what "no zoom, centred" shows.
  const baseScale =
    natural.width && frame.width
      ? Math.max(frame.width / natural.width, frame.height / natural.height)
      : 1;
  const rendered = {
    width: natural.width * baseScale * zoom,
    height: natural.height * baseScale * zoom,
  };
  const limits = {
    x: Math.max(0, (rendered.width - frame.width) / 2),
    y: Math.max(0, (rendered.height - frame.height) / 2),
  };

  function bounded(point: Point, nextZoom = zoom): Point {
    if (!natural.width || !frame.width) return point;
    const scale =
      Math.max(frame.width / natural.width, frame.height / natural.height) *
      nextZoom;
    const maxX = Math.max(0, (natural.width * scale - frame.width) / 2);
    const maxY = Math.max(0, (natural.height * scale - frame.height) / 2);
    return {
      x: clamp(point.x, -maxX, maxX),
      y: clamp(point.y, -maxY, maxY),
    };
  }

  function changeZoom(next: number) {
    const value = clamp(next, 1, 3);
    setZoom(value);
    setOffset((current) => bounded(current, value));
  }

  function apply() {
    onApply({
      focusX: limits.x ? clamp(0.5 - offset.x / (limits.x * 2), 0, 1) : 0.5,
      focusY: limits.y ? clamp(0.5 - offset.y / (limits.y * 2), 0, 1) : 0.5,
      zoom,
    });
  }

  return (
    <motion.div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <motion.section
        role="dialog"
        aria-modal="true"
        aria-labelledby="crop-title"
        onMouseDown={(e) => e.stopPropagation()}
        className="w-[26rem] max-w-full overflow-hidden rounded-2xl border border-(--border-4) bg-(--bg-1) p-4 shadow-2xl"
        initial={{ opacity: 0, scale: 0.94, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.94, y: 10 }}
        transition={{ type: "spring", duration: 0.35, bounce: 0.2 }}
      >
        <div className="mb-3 flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2
              id="crop-title"
              className="text-base font-semibold text-(--bright-text)"
            >
              Adjust {kind === "pfp" ? "profile picture" : "banner"}
            </h2>
            <p className="text-xs text-(--text-muted)">
              Drag to reposition. Scroll or use the slider to resize.
            </p>
          </div>
          <button
            onClick={onCancel}
            aria-label="Close"
            title="Close"
            className="rounded-lg p-1 text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text)"
          >
            <XIcon size={16} strokeWidth={2.2} />
          </button>
        </div>

        <div
          ref={frameRef}
          className={`relative overflow-hidden bg-(--bg-2) cursor-grab touch-none select-none active:cursor-grabbing ${
            kind === "pfp"
              ? "mx-auto aspect-square w-48 rounded-full"
              : "aspect-[10/3] w-full rounded-xl"
          }`}
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            dragRef.current = {
              pointerId: event.pointerId,
              start: { x: event.clientX, y: event.clientY },
              origin: offset,
            };
          }}
          onPointerMove={(event) => {
            const drag = dragRef.current;
            if (!drag || drag.pointerId !== event.pointerId) return;
            setOffset(
              bounded({
                x: drag.origin.x + event.clientX - drag.start.x,
                y: drag.origin.y + event.clientY - drag.start.y,
              }),
            );
          }}
          onPointerUp={(event) => {
            if (dragRef.current?.pointerId === event.pointerId)
              dragRef.current = null;
          }}
          onPointerCancel={() => {
            dragRef.current = null;
          }}
          onWheel={(event) => changeZoom(zoom - event.deltaY * 0.0015)}
        >
          {src && (
            <img
              src={src}
              alt="Crop preview"
              draggable={false}
              className="absolute left-1/2 top-1/2 max-w-none"
              onLoad={(event) => {
                setNatural({
                  width: event.currentTarget.naturalWidth,
                  height: event.currentTarget.naturalHeight,
                });
                setOffset({ x: 0, y: 0 });
              }}
              style={{
                width: rendered.width || undefined,
                height: rendered.height || undefined,
                transform: `translate(calc(-50% + ${offset.x}px), calc(-50% + ${offset.y}px))`,
              }}
            />
          )}
        </div>

        <div className="mt-4 flex items-center gap-2">
          <ImageIcon size={12} className="shrink-0 text-(--text-muted)" />
          <input
            aria-label="Zoom"
            type="range"
            min="1"
            max="3"
            step="0.01"
            value={zoom}
            onChange={(event) => changeZoom(Number(event.target.value))}
            className="h-1 flex-1 accent-(--accent)"
          />
          <ImageIcon size={18} className="shrink-0 text-(--text-muted)" />
        </div>

        <div className="mt-4 flex items-center gap-2">
          <button
            onClick={() => {
              setZoom(1);
              setOffset({ x: 0, y: 0 });
            }}
            className="rounded-lg bg-(--bg-3) px-3 py-2 text-sm font-medium text-(--text-muted) hover:text-(--bright-text)"
          >
            Reset
          </button>
          <span className="flex-1" />
          <button
            onClick={onCancel}
            className="rounded-lg bg-(--bg-3) px-3 py-2 text-sm font-medium text-(--text-muted) hover:text-(--bright-text)"
          >
            Cancel
          </button>
          <button
            onClick={apply}
            disabled={!natural.width || busy}
            className="rounded-lg bg-(--accent) px-3 py-2 text-sm font-medium text-black disabled:opacity-40"
          >
            {busy ? "Uploading…" : "Apply"}
          </button>
        </div>
      </motion.section>
    </motion.div>
  );
}
