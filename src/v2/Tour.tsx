// The first-run tour as a numbered stepper: the steps sit in a track with a
// pill that slides to the current one, a finished step becomes a tick that
// draws itself, and the text slides across while the card eases to its new
// height. Onboarding (src/components/Onboarding.tsx) owns what the steps say,
// when the tour opens and what finishing it means; this is only how it looks.
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { animate, motion, useMotionValue, useReducedMotion } from "motion/react";
import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import { BTN_PRIMARY, BTN_SECONDARY, MODAL_PANEL } from "../lib/ui";
import { Glide } from "./Fx";

const SPRING = { type: "spring", duration: 0.45, bounce: 0.18 } as const;
// How far the text travels as it comes and goes.
const SLIDE_PX = 36;

export interface TourStep {
  icon: ReactNode;
  /** One word for the track. */
  short: string;
  title: string;
  body: string;
  cta?: { label: string; href: string };
  /** The link is the step's whole point: it takes the accent button. */
  ctaPrimary?: boolean;
}

export default function Tour({
  steps,
  step,
  setStep,
  finish,
  go,
}: {
  steps: TourStep[];
  step: number;
  setStep: (step: number) => void;
  finish: () => void;
  go: (href: string) => void;
}) {
  const still = useReducedMotion();

  // The step on show, the one sliding away until it has gone, and which way
  // things are moving. Moved while rendering, so no frame draws the new step
  // without its direction.
  const [view, setView] = useState({ step, prev: null as number | null, dir: 1, id: 0 });
  if (view.step !== step)
    setView({ step, prev: view.step, dir: step > view.step ? 1 : -1, id: view.id + 1 });

  // The card's height follows the text on a spring. The step coming in is in
  // the flow and the one leaving is not, so by the time this runs the box has
  // already jumped to its new height: it is put back to the old one and
  // eased from there, then handed back to the layout.
  const pane = useRef<HTMLDivElement>(null);
  const settled = useRef(0);
  const height = useMotionValue<number | string>("auto");
  useLayoutEffect(() => {
    const to = pane.current?.offsetHeight ?? 0;
    const from = settled.current;
    settled.current = to;
    if (!from || still || Math.abs(from - to) < 1) return;
    height.set(from);
    const run = animate(height, to, { ...SPRING, onComplete: () => height.set("auto") });
    return () => run.stop();
  }, [view.id, height, still]);

  const s = steps[step];
  const last = step === steps.length - 1;
  const text = (i: number) => (
    <>
      <div className="mb-4 flex size-9 items-center justify-center rounded-pill bg-(--bg-3)">
        {steps[i].icon}
      </div>
      <h2 className="text-lg font-semibold tracking-tight text-(--bright-text)">{steps[i].title}</h2>
      <p className="mt-1.5 text-[13px] leading-relaxed text-(--text)">{steps[i].body}</p>
    </>
  );

  return (
    <motion.div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/30 p-4 backdrop-blur-sm"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onClick={finish}
    >
      <motion.div
        role="dialog"
        aria-label="Welcome tour"
        onClick={(e) => e.stopPropagation()}
        initial={{ opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.96 }}
        transition={{ duration: 0.15 }}
        className={`${MODAL_PANEL} p-6`}
      >
        <div className="flex items-center gap-3">
          <div className="flex min-w-0 flex-1 gap-1 rounded-pill bg-(--bg-2) p-1">
            {steps.map((x, i) => {
              const on = i === step;
              const done = i < step;
              return (
                <button
                  key={x.short}
                  type="button"
                  onClick={() => setStep(i)}
                  aria-label={`Step ${i + 1}: ${x.short}`}
                  aria-current={on ? "step" : undefined}
                  // The current step is the wide one, with its name. The
                  // others are a number each, so five fit a phone.
                  className={`relative flex h-8 min-w-0 items-center justify-center gap-1.5 rounded-chip px-1.5 text-[13px] font-semibold outline-none transition-colors focus-visible:ring-2 focus-visible:ring-(--bright-text)/40 ${
                    on
                      ? "flex-[2.4] text-black"
                      : "flex-1 text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text)"
                  }`}
                >
                  {on && <Glide id="tour-step" />}
                  <span
                    className={`relative z-10 flex size-5 shrink-0 items-center justify-center rounded-md text-[11px] tabular-nums ${
                      on
                        ? "bg-black/15"
                        : done
                          ? "bg-(--accent) text-black"
                          : "ring-1 ring-inset ring-(--bright-text)/20"
                    }`}
                  >
                    {done ? (
                      <Check
                        size={12}
                        strokeWidth={3}
                        className="[&_path]:animate-[tickDraw_360ms_cubic-bezier(0.22,1,0.36,1)] [&_path]:[stroke-dasharray:24] motion-reduce:[&_path]:animate-none"
                      />
                    ) : (
                      i + 1
                    )}
                  </span>
                  {on && <span className="relative z-10 truncate">{x.short}</span>}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={finish}
            className="shrink-0 text-[13px] text-(--text-muted) transition-colors hover:text-(--bright-text)"
          >
            Skip
          </button>
        </div>

        {/* -mx-6 px-6: the text slides out to the card's edge, not to an
            invisible wall where the padding starts. */}
        <motion.div style={{ height }} className="relative -mx-6 overflow-hidden px-6" aria-live="polite">
          {view.prev !== null && (
            <motion.div
              // The key the step had while it was the one on show, so this is
              // that same element on its way out, not a copy fading from full.
              key={view.id - 1}
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-6 top-0 py-6"
              animate={{ opacity: 0, x: still ? 0 : -view.dir * SLIDE_PX }}
              transition={{ duration: 0.2, ease: [0.4, 0, 1, 1] }}
              onAnimationComplete={() => {
                const id = view.id;
                setView((v) => (v.id === id ? { ...v, prev: null } : v));
              }}
            >
              {text(view.prev)}
            </motion.div>
          )}
          <motion.div
            key={view.id}
            ref={pane}
            className="py-6"
            initial={view.id === 0 ? false : { opacity: 0, x: still ? 0 : view.dir * SLIDE_PX }}
            animate={{ opacity: 1, x: 0 }}
            // It fades in a beat late, once the old text has mostly gone:
            // two paragraphs at full strength on top of each other read as a
            // glitch, however briefly.
            transition={{ x: SPRING, opacity: { duration: 0.28, delay: 0.09 } }}
          >
            {text(view.step)}
          </motion.div>
        </motion.div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setStep(step - 1)}
            // Kept in the row on the first step so the others do not move.
            className={`${BTN_SECONDARY} flex items-center gap-1.5 pl-3 ${step === 0 ? "invisible" : ""}`}
          >
            <ArrowLeft size={14} />
            Back
          </button>
          <div className="flex items-center gap-2">
            {s.cta && !s.ctaPrimary && (
              <button
                type="button"
                onClick={() => {
                  finish();
                  go(s.cta!.href);
                }}
                className={BTN_SECONDARY}
              >
                {s.cta.label}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                if (s.cta && s.ctaPrimary) {
                  finish();
                  go(s.cta.href);
                } else if (last) finish();
                else setStep(step + 1);
              }}
              className={`${BTN_PRIMARY} flex items-center gap-1.5`}
            >
              {s.cta && s.ctaPrimary ? s.cta.label : last ? "Get started" : "Next"}
              {last && !s.ctaPrimary ? <Check size={14} /> : <ArrowRight size={14} />}
            </button>
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}
