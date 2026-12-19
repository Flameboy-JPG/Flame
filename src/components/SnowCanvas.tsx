import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { appRoot } from "../lib/app-root";
import { onSettingsChange, readSettings } from "../lib/settings";
import { snowColor, snowParams, type SnowStyle } from "../lib/snow";

interface Flake {
  x: number;
  y: number;
  r: number;
  /** 0 far, 1 mid, 2 near: which batch draws it, and how strong it is. */
  layer: 0 | 1 | 2;
  fall: number;
  swayAmp: number;
  swayFreq: number;
  phase: number;
}

// A full-viewport layer composited on top of everything: past 1.5x the extra
// pixels cost a Chromebook more than the sharper dots are worth.
const MAX_DPR = 1.5;
// Near flakes are drawn solid and far ones faint, so the depth reads without a
// blur. Three batches is three fills a frame, not one per flake.
const LAYER_ALPHA = [0.45, 0.7, 1] as const;

type Params = ReturnType<typeof snowParams>;

function newFlake(w: number, h: number, p: Params, anywhere: boolean): Flake {
  const layer = (Math.random() < 0.45 ? 0 : Math.random() < 0.6 ? 1 : 2) as Flake["layer"];
  const r = (0.7 + layer * 0.7 + Math.random() * 0.9) * p.size;
  return {
    // With wind, flakes enter from the upwind side too, or that edge goes bare.
    x: Math.random() * (w + h * 0.4 * Math.abs(p.wind)) - (p.wind > 0 ? h * 0.4 : 0),
    y: anywhere ? Math.random() * h : -r - Math.random() * 60,
    r,
    layer,
    // Nearer flakes fall faster; px per second.
    fall: (18 + layer * 14 + Math.random() * 10) * p.speed,
    swayAmp: 6 + Math.random() * 14,
    swayFreq: 0.4 + Math.random() * 0.6,
    phase: Math.random() * Math.PI * 2,
  };
}

/**
 * One canvas for the whole app, portalled to the app root so no pane's blur or
 * transform re-anchors it. Everything per frame lives in this effect's closure:
 * nothing here sets React state, so the shell never re-renders for a flake.
 */
export default function SnowCanvas() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    let w = 0;
    let h = 0;
    let flakes: Flake[] = [];
    let raf = 0;
    let last = 0;
    let fill = "rgba(255, 255, 255, 0.8)";
    let style: SnowStyle = readSettings().snowStyle;
    let p = snowParams(style, window.innerWidth, window.innerHeight);

    // The theme's own colours, read where they resolve (the shadow root the
    // canvas is in). Re-read on a settings change, which is how a theme changes.
    const readColor = () => {
      const bg = getComputedStyle(canvas).getPropertyValue("--bg-base").trim();
      // The canvas normalises any CSS colour it is handed to #rrggbb, which is
      // simpler than parsing hsl() and the rest here.
      ctx.fillStyle = "#000000";
      if (bg) ctx.fillStyle = bg;
      fill = snowColor(String(ctx.fillStyle));
    };

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      p = snowParams(style, w, h);
      if (flakes.length > p.count) flakes = flakes.slice(0, p.count);
      while (flakes.length < p.count) flakes.push(newFlake(w, h, p, true));
      readColor();
    };

    // A new style reshapes every flake at once; easing them over would leave
    // a mix of old and new sizes on screen for a minute.
    const restyle = (next: SnowStyle) => {
      if (
        next.amount === style.amount &&
        next.size === style.size &&
        next.speed === style.speed &&
        next.wind === style.wind
      )
        return;
      style = next;
      flakes = [];
      resize();
    };

    const frame = (t: number) => {
      raf = requestAnimationFrame(frame);
      // Every frame, moved by the time that passed rather than by a fixed step,
      // so a late frame does not show as a stutter. A stall (a long task, a tab
      // switch) is capped so the flakes carry on instead of jumping.
      const dt = Math.min(t - last, 100) / 1000;
      last = t;
      const drift = p.wind * (22 * p.speed);
      for (const f of flakes) {
        f.phase += f.swayFreq * dt;
        f.y += f.fall * dt;
        f.x += (drift * (0.6 + f.layer * 0.25) + Math.cos(f.phase) * f.swayAmp * f.swayFreq) * dt;
        if (f.y - f.r > h) Object.assign(f, newFlake(w, h, p, false));
        else if (f.x < -f.r * 2) f.x += w + f.r * 4;
        else if (f.x > w + f.r * 2) f.x -= w + f.r * 4;
      }
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = fill;
      for (let layer = 0; layer < 3; layer++) {
        ctx.globalAlpha = LAYER_ALPHA[layer];
        ctx.beginPath();
        for (const f of flakes) {
          if (f.layer !== layer) continue;
          ctx.moveTo(f.x + f.r, f.y);
          ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        }
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    };

    const start = () => {
      if (raf || document.hidden) return;
      last = performance.now();
      raf = requestAnimationFrame(frame);
    };
    const stop = () => {
      cancelAnimationFrame(raf);
      raf = 0;
    };
    const onVisibility = () => (document.hidden ? stop() : start());

    resize();
    start();
    window.addEventListener("resize", resize);
    document.addEventListener("visibilitychange", onVisibility);
    // After the theme is applied: the listener runs once the write is done,
    // and applySettings() follows it in the same task.
    const offSettings = onSettingsChange((s) => {
      restyle(s.snowStyle);
      requestAnimationFrame(readColor);
    });
    return () => {
      stop();
      window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", onVisibility);
      offSettings();
    };
  }, []);

  // z-40: over the shell and its pages, under every modal (z-50 and up).
  return createPortal(
    <canvas
      ref={ref}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-40 h-full w-full"
    />,
    appRoot(),
  );
}
