import { useEffect, useRef } from "react";
import { useReducedMotion } from "motion/react";
import { readSpectrum } from "../lib/spectrum";

const BAR = 2;
const GAP = 2;
// The bars stand on the widget's bottom edge. The progress line runs along
// that edge too and is drawn over them.
const FLOOR = 0;
// A canvas this small costs little, but the shell is always on screen and the
// target is a Chromebook: thirty frames a second reads as smooth for bars.
const FRAME_MS = 33;

/**
 * The row of bars behind the player widget. A canvas and its own frame loop,
 * so nothing in React renders while it moves. With the track paused, or for a
 * visitor who asked for less motion, it is a still row of dots.
 */
export default function SpectrumBars({ playing }: { playing: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const still = useReducedMotion();

  useEffect(() => {
    const canvas = ref.current;
    const g = canvas?.getContext("2d");
    if (!canvas || !g) return;
    let bars = new Uint8Array(0);
    let w = 0;
    let h = 0;
    let color = "";
    let colorAt = -Infinity;

    const size = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      bars = new Uint8Array(Math.max(1, Math.floor((w + GAP) / (BAR + GAP))));
    };
    const draw = (now: number) => {
      // The accent comes from the theme through the canvas's own text color.
      // Read once a second: asking for a computed style every frame makes the
      // browser recalculate styles every frame.
      if (now - colorAt > 1000) {
        color = getComputedStyle(canvas).color;
        colorAt = now;
      }
      g.clearRect(0, 0, w, h);
      g.fillStyle = color;
      // Half the widget at the loudest: any taller and the bars run through
      // the title.
      const room = (h - FLOOR) * 0.5;
      for (let i = 0; i < bars.length; i++) {
        const tall = Math.max(BAR, (bars[i] / 255) * room);
        g.fillRect(i * (BAR + GAP), h - FLOOR - tall, BAR, tall);
      }
    };

    size();
    draw(performance.now());
    const resized = new ResizeObserver(() => {
      size();
      draw(performance.now());
    });
    resized.observe(canvas);
    if (!playing || still) return () => resized.disconnect();

    let frame = 0;
    let last = 0;
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      // Zero wide: the widget is hidden (a phone with nothing loaded).
      if (now - last < FRAME_MS || w === 0) return;
      last = now;
      readSpectrum(bars, now / 1000);
      draw(now);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      resized.disconnect();
    };
  }, [playing, still]);

  return (
    <canvas
      ref={ref}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 -z-10 h-full w-full text-(--accent) opacity-25"
    />
  );
}
