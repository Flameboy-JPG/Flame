// A button that is held, not clicked: the fill runs across it for as long as
// it is pressed and the action happens when it gets to the end. It stands in
// for a "are you sure?" dialog where the dialog had nothing to add: the
// button already says what it does, and a slip of the hand is a tap, which
// does nothing. After React Bits' HoldButton, built on this app's tokens with
// none of its code.
//
// The caller gives the size and shape in `className` (a height, padding and a
// radius); the two tones are the rest. Let go early, slide off it, or lose
// the window, and the fill runs back.
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  animate,
  motion,
  useMotionTemplate,
  useMotionValue,
  useTransform,
  type AnimationPlaybackControls,
} from "motion/react";

// How far outside the button a held pointer may wander before it counts as
// having left.
const SLACK_PX = 10;
// The fill's pace: a soft start and a soft landing, close enough to even that
// the hold still feels as long as it is.
const HOLD_EASE = [0.45, 0.05, 0.55, 0.95] as const;
// How long the done label stays before the button is ready again.
const DONE_MS = 1200;

const TONE = {
  // A resting pill a step up from the card it sits on, filling with the accent.
  accent: { rest: "bg-(--bg-3) text-(--bright-text)", fill: "bg-(--accent) text-black" },
  danger: { rest: "bg-rose-500/15 text-rose-400", fill: "bg-rose-500 text-white" },
} as const;

export default function Hold({
  children,
  doneLabel,
  onHold,
  holdMs = 1000,
  tone = "accent",
  disabled = false,
  className = "",
}: {
  children: ReactNode;
  /** Shown for a moment once the hold completes. The label itself when left out. */
  doneLabel?: ReactNode;
  /** Called once, when the fill reaches the end. */
  onHold: () => void;
  holdMs?: number;
  tone?: keyof typeof TONE;
  disabled?: boolean;
  className?: string;
}) {
  const [phase, setPhase] = useState<"idle" | "holding" | "done">("idle");
  // The same thing, readable from a callback made on an earlier render.
  const at = useRef(phase);
  const move = (next: typeof phase) => {
    at.current = next;
    setPhase(next);
  };

  // 0 to 1, driven outside React: a render per frame of a held button would
  // be a render of the card or the page it sits in.
  const p = useMotionValue(0);
  const cut = useTransform(p, (v) => `${(1 - v) * 100}%`);
  const clipPath = useMotionTemplate`inset(0 ${cut} 0 0)`;
  const run = useRef<AnimationPlaybackControls | null>(null);
  const again = useRef(0);
  const pointer = useRef<number | null>(null);
  const hint = useId();
  const seconds = Math.round(holdMs / 100) / 10;

  const back = () => {
    run.current?.stop();
    run.current = animate(p, 0, { duration: 0.2, ease: [0.23, 1, 0.32, 1] });
  };
  const start = () => {
    if (disabled || at.current !== "idle") return false;
    move("holding");
    run.current?.stop();
    run.current = animate(p, 1, {
      // From wherever the fill had run back to, in the share of the time
      // that is left. Eased a little at both ends: at a dead constant speed
      // the fill read as a progress bar, not as something being pushed.
      duration: (holdMs / 1000) * (1 - p.get()),
      ease: HOLD_EASE,
      onComplete: () => {
        if (at.current !== "holding") return;
        move("done");
        onHold();
        again.current = window.setTimeout(() => {
          move("idle");
          back();
        }, DONE_MS);
      },
    });
    return true;
  };
  const cancel = () => {
    if (at.current !== "holding") return;
    move("idle");
    back();
  };

  // A held button whose window loses focus never hears the release.
  useEffect(() => {
    if (phase !== "holding") return;
    const onHidden = () => {
      if (document.hidden) cancel();
    };
    window.addEventListener("blur", cancel);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      window.removeEventListener("blur", cancel);
      document.removeEventListener("visibilitychange", onHidden);
    };
    // cancel reads refs only, so the one made on this render is as good as any.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  useEffect(
    () => () => {
      run.current?.stop();
      clearTimeout(again.current);
    },
    [],
  );

  const labels = (
    <>
      <span
        className={`col-start-1 row-start-1 flex items-center gap-1.5 whitespace-nowrap transition-[opacity,filter] duration-200 motion-reduce:blur-none ${
          phase === "done" ? "opacity-0 blur-[2px]" : ""
        }`}
      >
        {children}
      </span>
      <span
        className={`col-start-1 row-start-1 flex items-center gap-1.5 whitespace-nowrap transition-[opacity,filter] duration-200 motion-reduce:blur-none ${
          phase === "done" ? "" : "opacity-0 blur-[2px]"
        }`}
      >
        {doneLabel ?? children}
      </span>
    </>
  );

  return (
    <button
      type="button"
      disabled={disabled}
      aria-describedby={hint}
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary || pointer.current !== null) return;
        if (!start()) return;
        pointer.current = e.pointerId;
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (e.pointerId !== pointer.current) return;
        const r = e.currentTarget.getBoundingClientRect();
        const off =
          e.clientX < r.left - SLACK_PX ||
          e.clientX > r.right + SLACK_PX ||
          e.clientY < r.top - SLACK_PX ||
          e.clientY > r.bottom + SLACK_PX;
        if (!off) return;
        pointer.current = null;
        cancel();
      }}
      onPointerUp={(e) => {
        if (e.pointerId !== pointer.current) return;
        pointer.current = null;
        cancel();
      }}
      onPointerCancel={() => {
        pointer.current = null;
        cancel();
      }}
      onLostPointerCapture={() => {
        pointer.current = null;
        cancel();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") return cancel();
        if (e.key !== " " && e.key !== "Enter") return;
        e.preventDefault();
        if (!e.repeat) start();
      }}
      onKeyUp={(e) => {
        if (e.key !== " " && e.key !== "Enter") return;
        e.preventDefault();
        if (pointer.current === null) cancel();
      }}
      // A long press on a phone would otherwise raise the system menu.
      onContextMenu={(e) => e.preventDefault()}
      className={`relative isolate inline-grid shrink-0 touch-manipulation place-items-center overflow-hidden outline-none select-none [-webkit-touch-callout:none] transition-[scale] focus-visible:ring-2 focus-visible:ring-(--bright-text)/40 disabled:pointer-events-none disabled:opacity-50 ${
        phase === "holding" ? "scale-[0.97]" : ""
      } ${TONE[tone].rest} ${className}`}
    >
      <span className="grid place-items-center">{labels}</span>
      {/* The same label again in the fill's colours, cut off where the fill
          ends: the letters change colour as the edge crosses them. */}
      <motion.span
        aria-hidden="true"
        style={{ clipPath }}
        className={`absolute inset-0 grid place-items-center ${TONE[tone].fill}`}
      >
        {labels}
      </motion.span>
      <span id={hint} className="sr-only">
        {`Press and hold for ${seconds} second${seconds === 1 ? "" : "s"} to confirm`}
      </span>
    </button>
  );
}
