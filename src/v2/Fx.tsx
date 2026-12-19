import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import {
  motion,
  useMotionValueEvent,
  useReducedMotion,
  useSpring,
  type Transition,
} from "motion/react";

// Small effects for the pages. Each one moves on an interaction or once as it
// appears, then stops: a hidden shell tab shares this main thread, so nothing
// here may loop on its own. Nothing runs at import either, so a build that
// uses none of it drops the file.

const SPRING = { type: "spring", duration: 0.45, bounce: 0.18 } as const;
const INSTANT = { duration: 0 } as const;
// What `rounded-chip` comes to on each site, as a number: motion needs one in
// `style` and cannot read the variable. Keep it with --radius-chip in main.tsx.
const GLIDE_RADIUS = __FERN_BRAND__ ? 9999 : 8;

// The highlight that slides between the items of a segmented control or a tab
// row. Render it inside the selected item only, as that item's first child;
// the item is `relative` and its content sits above it:
//
//   <button className="relative ...">
//     {selected && <Glide id="games-view" />}
//     <span className="relative z-10">Browse</span>
//   </button>
//
// `id` is the layoutId, so it must be unique per group on a page: two groups
// sharing one would pass a single highlight between them.
export function Glide({ id, className }: { id: string; className?: string }) {
  const still = useReducedMotion();
  return (
    <motion.span
      layoutId={id}
      aria-hidden="true"
      className={`absolute inset-0 rounded-chip bg-(--accent)${className ? ` ${className}` : ""}`}
      // Inline as well as the class: motion only keeps the corners round
      // while the pill stretches for a radius it finds in `style`.
      style={{ borderRadius: GLIDE_RADIUS }}
      transition={still ? INSTANT : SPRING}
    />
  );
}

// The pointer half of the `spot` utility (src/tailwind.src.css). Put the ref
// on a grid or list that is there from the first render and `spot` on its
// cards. The listener is on that element, not on `window`: inside the closed
// shadow root `window` only ever sees the host as the target. No state, so
// moving the pointer renders nothing.
// One file for the whole kit is worth a page reload when it is edited in dev.
// eslint-disable-next-line react-refresh/only-export-components
export function useSpotlight<T extends HTMLElement>(): RefObject<T | null> {
  const ref = useRef<T>(null);
  useEffect(() => {
    const el = ref.current;
    // The glow is drawn on hover, so there is nothing to aim without one.
    if (!el || !window.matchMedia("(hover: hover)").matches) return;
    let frame = 0;
    let target: Element | null = null;
    let x = 0;
    let y = 0;
    const write = () => {
      frame = 0;
      const card = target?.closest<HTMLElement>(".spot");
      if (!card) return;
      const box = card.getBoundingClientRect();
      card.style.setProperty("--sx", `${x - box.left}px`);
      card.style.setProperty("--sy", `${y - box.top}px`);
    };
    // A fast mouse reports more often than the screen draws: keep the latest
    // position and write once a frame.
    const move = (e: PointerEvent) => {
      target = e.target as Element;
      x = e.clientX;
      y = e.clientY;
      if (!frame) frame = requestAnimationFrame(write);
    };
    el.addEventListener("pointermove", move);
    return () => {
      el.removeEventListener("pointermove", move);
      cancelAnimationFrame(frame);
    };
  }, []);
  return ref;
}

// No bounce: a count that overshoots shows numbers it never had.
const ROLL = { stiffness: 180, damping: 27 } as const;
const whole = (n: number) => Math.round(n).toLocaleString();

// A number that rolls to each new `value`. The spring writes the text itself,
// so a roll renders nothing. `format` is read as the value moves.
export function RollingNumber({
  value,
  format = whole,
}: {
  value: number;
  format?: (n: number) => string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const still = useReducedMotion();
  const rolled = useSpring(value, ROLL);
  // React is handed the first text for good. Given each new value it would
  // show the final number for a frame before the spring set off from the old
  // one.
  const [first] = useState(() => format(value));
  useMotionValueEvent(rolled, "change", (n) => {
    if (ref.current) ref.current.textContent = format(n);
  });
  useEffect(() => {
    if (still) rolled.jump(value);
    else rolled.set(value);
  }, [rolled, still, value]);
  return (
    <span ref={ref} className="tabular-nums">
      {first}
    </span>
  );
}

// Keyframes, so a tween in the shape of a spring: a real one has nowhere to
// go when it starts and ends on the same value.
const POP: Transition = {
  duration: 0.35,
  times: [0, 0.4, 1],
  ease: ["easeOut", "easeInOut"],
};

// One small bounce each time `on` turns true (a like, a pin, a copy). Nothing
// when it turns false and nothing on mount. inline-flex because a transform
// does not apply to a plain inline box.
export function Pop({ on, children }: { on: boolean; children: ReactNode }) {
  const still = useReducedMotion();
  return (
    <motion.span
      className="inline-flex"
      initial={false}
      animate={{ scale: on && !still ? [1, 1.25, 1] : 1 }}
      transition={POP}
    >
      {children}
    </motion.span>
  );
}

const STATUS_LABEL = { running: "Working", done: "Done", error: "Failed" } as const;
const STATUS_CLASS = {
  // The one thing here that keeps moving, and it is only mounted while
  // something is in flight.
  running: "shrink-0 animate-spin",
  done: "shrink-0 text-emerald-400",
  error: "shrink-0 text-rose-400",
} as const;

// The state of one action, beside its label. Drawn on lucide's 24 grid with
// lucide's stroke, so at the same `size` it matches the icons around it.
export function StatusRing({
  state,
  size = 16,
}: {
  state: "idle" | "running" | "done" | "error";
  size?: number;
}) {
  const still = useReducedMotion();
  if (state === "idle") return null;
  const draw = {
    initial: still ? false : { pathLength: 0 },
    animate: { pathLength: 1 },
    transition: { duration: 0.25, ease: "easeOut" },
  } as const;
  return (
    <svg
      role="status"
      aria-label={STATUS_LABEL[state]}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={STATUS_CLASS[state]}
    >
      {state === "running" ? (
        <>
          <circle cx="12" cy="12" r="9" opacity="0.25" />
          <path d="M12 3a9 9 0 0 1 9 9" />
        </>
      ) : (
        // Keyed: `initial` is read on mount, and done turning into error
        // would otherwise reuse the path and skip the draw.
        <motion.path
          key={state}
          d={state === "done" ? "M4 12l5 5L20 6" : "M6 6l12 12M18 6L6 18"}
          {...draw}
        />
      )}
    </svg>
  );
}
