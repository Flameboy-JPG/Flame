import { useEffect, useRef } from "react";

// A still picture: every frame of the old pointer effect was identical once
// Home turned it off, so the grid is drawn once and again on resize instead of
// ~800 dots x 60 fps on a Chromebook for nothing.
export default function DotGrid({
  dotSize,
  gap,
  baseColor,
  className = "",
}: {
  dotSize: number;
  gap: number;
  baseColor: string;
  className?: string;
}) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const wrap = wrapperRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;

    const circle = new Path2D();
    circle.arc(0, 0, dotSize / 2, 0, Math.PI * 2);

    const draw = () => {
      const { width, height } = wrap.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;

      // Sizing the canvas also clears it and resets its transform.
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.scale(dpr, dpr);

      const cols = Math.floor((width + gap) / (dotSize + gap));
      const rows = Math.floor((height + gap) / (dotSize + gap));
      const cell = dotSize + gap;

      const gridW = cell * cols - gap;
      const gridH = cell * rows - gap;

      const startX = (width - gridW) / 2 + dotSize / 2;
      const startY = (height - gridH) / 2 + dotSize / 2;

      ctx.fillStyle = baseColor;
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          ctx.save();
          ctx.translate(startX + x * cell, startY + y * cell);
          ctx.fill(circle);
          ctx.restore();
        }
      }
    };

    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [dotSize, gap, baseColor]);

  return (
    <section
      className={`p-4 flex items-center justify-center h-full w-full relative ${className}`}
    >
      <div ref={wrapperRef} className="w-full h-full relative">
        <canvas
          ref={canvasRef}
          className="absolute inset-0 w-full h-full pointer-events-none"
        />
      </div>
    </section>
  );
}
