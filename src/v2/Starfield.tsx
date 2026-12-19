import { useEffect, useRef } from "react";
import { onSettingsChange } from "../lib/settings";

type Star = {
  x: number;
  y: number;
  size: number;
  alpha: number;
  speed: number;
  phase: number;
};
type Constellation = {
  x: number;
  y: number;
  points: { dx: number; dy: number }[];
  links: [number, number][];
};
type Meteor = {
  x: number;
  y: number;
  length: number;
  speed: number;
  angle: number;
  alpha: number;
};

const STAR_COUNT = 120;
const CONSTELLATION_COUNT = 5;
const TAU = Math.PI * 2;
// The pause before the next frame is asked for. Past one 60Hz refresh (16.7ms)
// and short of two (33.3ms), so the frame that follows is the second one: 30
// a second.
const FRAME_WAIT_MS = 24;
// Motion is counted in 60fps steps, so the speeds below read the same whatever
// rate the loop really gets.
const STEP_MS = 1000 / 60;

const between = (min: number, max: number) => min + Math.random() * (max - min);

// Positions are fractions of the box, so a resize moves the same sky instead of
// dealing a new one.
function makeStars(): Star[] {
  return Array.from({ length: STAR_COUNT }, () => ({
    x: Math.random(),
    y: Math.random(),
    size: between(0.5, 2),
    alpha: between(0.15, 0.45),
    speed: between(0.005, 0.025),
    phase: between(0, TAU),
  }));
}

// Only the centre is a fraction: the points around it are in pixels, or a wide
// pane would stretch every figure sideways.
function makeConstellations(): Constellation[] {
  return Array.from({ length: CONSTELLATION_COUNT }, () => {
    const count = 4 + Math.floor(Math.random() * 4);
    const radius = between(60, 140);
    const points = Array.from({ length: count }, (_, i) => {
      const angle = (i / count) * TAU + Math.random() * 0.5;
      const reach = radius * between(0.6, 1);
      return { dx: Math.cos(angle) * reach, dy: Math.sin(angle) * reach };
    });
    const links: [number, number][] = [];
    for (let i = 0; i < count; i++) {
      links.push([i, (i + 1) % count]);
      if (Math.random() > 0.5) links.push([i, (i + 2) % count]);
    }
    return { x: Math.random(), y: Math.random(), points, links };
  });
}

function makeMeteor(width: number, height: number): Meteor {
  return {
    x: Math.random() * width,
    y: Math.random() * height * 0.5,
    length: between(60, 140),
    speed: between(2, 5),
    angle: Math.PI / 4 + Math.random() * 0.3,
    alpha: 0.6,
  };
}

export default function Starfield() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    // The constellations never move, so they are drawn once here and copied in
    // each frame instead of stroking some hundred paths 30 times a second.
    const layer = document.createElement("canvas").getContext("2d");
    const probe = document.createElement("canvas").getContext("2d");
    if (!canvas || !ctx || !layer || !probe) return;
    probe.canvas.width = probe.canvas.height = 1;

    const stars = makeStars();
    const constellations = makeConstellations();
    let meteors: Meteor[] = [];

    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    // The pause between two frames of a running loop.
    let wait = 0;
    let last = 0;
    let lastMeteor = 0;
    let ink = "";
    let tint = "";
    let coloursStale = true;
    let layerStale = true;

    // A token can hold any colour syntax (hex, rgb(), color-mix() in a custom
    // theme); a canvas pixel hands every one of them back as plain channels,
    // which the meteor's fade to transparent needs. The grey is what stays if
    // the token is missing or will not parse: an ignored assignment keeps the
    // previous fillStyle.
    const channels = (token: string): string => {
      probe.clearRect(0, 0, 1, 1);
      probe.fillStyle = "#888";
      probe.fillStyle = getComputedStyle(canvas).getPropertyValue(token).trim();
      probe.fillRect(0, 0, 1, 1);
      const [r, g, b] = probe.getImageData(0, 0, 1, 1).data;
      return `${r}, ${g}, ${b}`;
    };

    const drawLayer = () => {
      const { width, height } = layer.canvas;
      layer.clearRect(0, 0, width, height);
      layer.lineWidth = 1;
      layer.strokeStyle = `rgba(${tint}, 0.08)`;
      for (const c of constellations) {
        const at = c.points.map((p) => ({
          x: c.x * width + p.dx,
          y: c.y * height + p.dy,
        }));
        for (const [a, b] of c.links) {
          layer.beginPath();
          layer.moveTo(at[a].x, at[a].y);
          layer.lineTo(at[b].x, at[b].y);
          layer.stroke();
        }
        for (const p of at) {
          layer.fillStyle = `rgba(${tint}, 0.35)`;
          layer.beginPath();
          layer.arc(p.x, p.y, 2, 0, TAU);
          layer.fill();
          layer.fillStyle = `rgba(${tint}, 0.1)`;
          layer.beginPath();
          layer.arc(p.x, p.y, 4, 0, TAU);
          layer.fill();
        }
      }
    };

    const paint = () => {
      const { width, height } = canvas;
      if (coloursStale) {
        coloursStale = false;
        // --bright-text for the field and --accent for the figures and
        // meteors: both are picked per theme to stand out from its background,
        // so the same low alphas hold on a light theme as on a dark one.
        ink = `rgb(${channels("--bright-text")})`;
        tint = channels("--accent");
        layerStale = true;
      }
      if (layerStale) {
        layerStale = false;
        drawLayer();
      }

      ctx.clearRect(0, 0, width, height);

      // One fillStyle and a globalAlpha per star: a colour string each would be
      // 120 allocations and parses a frame.
      ctx.fillStyle = ink;
      for (const s of stars) {
        ctx.globalAlpha = (s.alpha * (Math.sin(s.phase) + 1)) / 2;
        ctx.beginPath();
        ctx.arc(s.x * width, s.y * height, s.size, 0, TAU);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      ctx.drawImage(layer.canvas, 0, 0);

      ctx.lineWidth = 2;
      for (const m of meteors) {
        const tailX = m.x - Math.cos(m.angle) * m.length;
        const tailY = m.y - Math.sin(m.angle) * m.length;
        const head = `rgba(${tint}, ${m.alpha})`;
        const trail = ctx.createLinearGradient(m.x, m.y, tailX, tailY);
        trail.addColorStop(0, head);
        trail.addColorStop(1, `rgba(${tint}, 0)`);
        ctx.strokeStyle = trail;
        ctx.beginPath();
        ctx.moveTo(m.x, m.y);
        ctx.lineTo(tailX, tailY);
        ctx.stroke();
        ctx.fillStyle = head;
        ctx.beginPath();
        ctx.arc(m.x, m.y, 2, 0, TAU);
        ctx.fill();
      }
    };

    const advance = (steps: number, now: number) => {
      const { width, height } = canvas;
      for (const s of stars) s.phase += s.speed * steps;
      if (now - lastMeteor > 1500 + Math.random() * 2000) {
        lastMeteor = now;
        meteors.push(makeMeteor(width, height));
      }
      meteors = meteors.filter((m) => {
        m.x += Math.cos(m.angle) * m.speed * steps;
        m.y += Math.sin(m.angle) * m.speed * steps;
        m.alpha -= 0.01 * steps;
        return m.alpha > 0 && m.x < width + 100 && m.y < height + 100;
      });
    };

    const tick = (now: number) => {
      advance(last ? (now - last) / STEP_MS : 1, now);
      last = now;
      paint();
      // The next frame is asked for when it is nearly due, not on every
      // refresh to be turned down: each request is a main frame for the whole
      // document, hidden tabs included, and this took 60 a second to draw 30.
      // `frame` keeps the id that just fired, which still reads as "running".
      wait = window.setTimeout(() => {
        frame = requestAnimationFrame(tick);
      }, FRAME_WAIT_MS);
    };

    // The one place the loop starts and stops. A shell tab behind another one
    // is display:none: its box is 0x0 and the document still says "visible",
    // so the box is the test and the ResizeObserver is the wake-up. Hidden
    // tabs share this main thread, so a hidden one must not hold a frame.
    const sync = () => {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (!width || !height || document.hidden) {
        cancelAnimationFrame(frame);
        clearTimeout(wait);
        frame = 0;
        return;
      }
      if (canvas.width !== width || canvas.height !== height) {
        // No devicePixelRatio: a 2x canvas is four times the pixels to clear
        // and blend every frame, for dots that are soft on purpose.
        canvas.width = layer.canvas.width = width;
        canvas.height = layer.canvas.height = height;
        layerStale = true;
      }
      // Sizing a canvas wipes it, and the loop's next draw can be two frames
      // away: without this a dragged pane edge flickers.
      paint();
      if (!still && !frame) {
        // So the first frame back neither jumps ahead nor fires a meteor.
        last = 0;
        lastMeteor = performance.now();
        frame = requestAnimationFrame(tick);
      }
    };

    // Settings saves and announces the change before it applies the theme to
    // the document, so the tokens are read on the next frame, not here. A
    // running loop gets there by itself; anything else needs the one frame.
    const reread = () => {
      coloursStale = true;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        sync();
      });
    };
    // The accent cross-fades for 200ms (registered in main.tsx), so that first
    // read is the old colour or one on the way: read again once it has landed.
    let settled = 0;
    const offSettings = onSettingsChange(() => {
      reread();
      clearTimeout(settled);
      settled = window.setTimeout(reread, 300);
    });

    // Observing also delivers the first size, which is the first paint.
    const observer = new ResizeObserver(sync);
    observer.observe(canvas);
    document.addEventListener("visibilitychange", sync);

    return () => {
      offSettings();
      clearTimeout(settled);
      observer.disconnect();
      document.removeEventListener("visibilitychange", sync);
      cancelAnimationFrame(frame);
      clearTimeout(wait);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 size-full"
    />
  );
}
