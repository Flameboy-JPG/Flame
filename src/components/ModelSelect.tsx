import { useEffect, useId, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Check, ChevronDown } from "lucide-react";
import { appRoot } from "../lib/app-root";
import { AI_MODELS, DEFAULT_AI_MODEL, type AiProvider } from "../lib/aiModels";
import { ACCENT_TAG } from "../lib/ui";

const PROVIDER_NAME: Record<AiProvider, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
};

// One path each on a 24-unit box, filled with currentColor so the marks take
// the theme's text color instead of brand colors no token could follow.
const PROVIDER_PATH: Record<AiProvider, string> = {
  openai:
    "M22.282 9.821a5.985 5.985 0 0 0-.516-4.911 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.182a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .511 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.073zM13.26 22.43a4.476 4.476 0 0 1-2.876-1.041l.141-.081 4.779-2.758a.795.795 0 0 0 .392-.681v-6.737l2.02 1.169a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494zM3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085 4.783 2.759a.771.771 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646zM2.34 7.896a4.485 4.485 0 0 1 2.366-1.973V11.6a.766.766 0 0 0 .388.677l5.815 3.354-2.02 1.169a.076.076 0 0 1-.071 0l-4.83-2.787A4.504 4.504 0 0 1 2.34 7.872zm16.597 3.855-5.833-3.387L15.119 7.2a.076.076 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667zm2.01-3.023-.141-.085-4.774-2.782a.776.776 0 0 0-.785 0L9.409 9.23V6.897a.066.066 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zM8.306 12.863l-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.376-3.453l-.142.08L8.704 5.46a.795.795 0 0 0-.393.681zm1.097-2.365 2.602-1.5 2.607 1.5v2.999l-2.597 1.5-2.607-1.5z",
  anthropic:
    "M17.304 3.541h-3.672l6.696 16.918H24Zm-10.608 0L0 20.459h3.744l1.37-3.553h7.005l1.369 3.553h3.744L10.536 3.541Zm-.371 10.223 2.291-5.946 2.292 5.946Z",
  google:
    "M11.04 19.32Q12 21.51 12 24q0-2.49.93-4.68.96-2.19 2.58-3.81t3.81-2.55Q21.51 12 24 12q-2.49 0-4.68-.93a12.3 12.3 0 0 1-3.81-2.58 12.3 12.3 0 0 1-2.58-3.81Q12 2.49 12 0q0 2.49-.96 4.68-.93 2.19-2.55 3.81a12.3 12.3 0 0 1-3.81 2.58Q2.49 12 0 12q2.49 0 4.68.96 2.19.93 3.81 2.55t2.55 3.81",
};

function ProviderLogo({ provider }: { provider: AiProvider }) {
  return (
    <svg viewBox="0 0 24 24" width={14} height={14} fill="currentColor" aria-hidden="true" className="shrink-0">
      <path d={PROVIDER_PATH[provider]} />
    </svg>
  );
}

const GLIDE = { type: "spring", duration: 0.35, bounce: 0.15 } as const;
const STILL = { duration: 0 } as const;

// The assistant's model picker, after React Bits' Glide Select: a chip that
// opens a list upward from its corner, with one highlight that glides to the
// row under the pointer or the arrow keys. Focus stays on the chip throughout
// (the rows are named by aria-activedescendant), so the keys keep working
// after a click. Its margins and paddings are `!`: the assistant page zeroes
// both on everything inside it with an unlayered rule, which beats any
// Tailwind utility of the same specificity.
export default function ModelSelect({
  value,
  onChange,
}: {
  value: string;
  onChange: (id: string) => void;
}) {
  const id = useId();
  const still = useReducedMotion();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  // Part of the highlight's layoutId, so a reopened list starts it on its row
  // instead of gliding it in from wherever the last one closed.
  const [opened, setOpened] = useState(0);
  const found = AI_MODELS.findIndex((m) => m.id === value);
  const selected = found < 0 ? AI_MODELS.findIndex((m) => m.id === DEFAULT_AI_MODEL) : found;
  const current = AI_MODELS[selected];
  const last = AI_MODELS.length - 1;

  const show = () => {
    setActive(selected);
    setOpened((n) => n + 1);
    setOpen(true);
    // Safari does not focus a clicked button, and the keys are read there.
    triggerRef.current?.focus({ preventScroll: true });
  };
  const pick = (i: number) => {
    setOpen(false);
    if (AI_MODELS[i].id !== value) onChange(AI_MODELS[i].id);
    triggerRef.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (!open) return;
    // On the app root, not document: the closed shadow root retargets e.target
    // to the host outside it, so every click would look like an outside one.
    const root = appRoot();
    const onDown = (e: Event) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onBlur = () => setOpen(false);
    root.addEventListener("pointerdown", onDown);
    window.addEventListener("blur", onBlur);
    return () => {
      root.removeEventListener("pointerdown", onDown);
      window.removeEventListener("blur", onBlur);
    };
  }, [open]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    const k = e.key;
    if (!open) {
      if (k === "ArrowDown" || k === "ArrowUp") {
        e.preventDefault();
        show();
      }
      return;
    }
    if (k === "ArrowDown" || k === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.min(last, Math.max(0, a + (k === "ArrowDown" ? 1 : -1))));
    } else if (k === "Home" || k === "End") {
      e.preventDefault();
      setActive(k === "Home" ? 0 : last);
    } else if (k === "Enter" || k === " ") {
      // Otherwise the button's own click toggles the list straight back open.
      e.preventDefault();
      pick(active);
    } else if (k === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    } else if (k === "Tab") {
      setOpen(false);
    }
  };

  // A two-line row, so not rounded-chip, which is a stadium at this height.
  // rounded-lg is remapped: 18px on Fern, concentric with the panel's 24px and
  // its padding, and a squarer step on Cherri wearing the same look.
  const rowRadius = __FERN__ ? "rounded-lg" : "rounded-md";

  return (
    <div ref={rootRef} className="relative flex shrink-0">
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-activedescendant={open ? `${id}-${active}` : undefined}
        aria-label={`Model: ${current.label}`}
        title={`Model: ${current.label}`}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKeyDown}
        // Firefox clicks a button on Space's keyup even when keydown was handled.
        onKeyUp={(e) => e.key === " " && e.preventDefault()}
        className={
          __FERN__
            ? "flex h-8 shrink-0 items-center gap-1.5 rounded-chip px-2.5! text-[13px] font-medium text-(--text) transition-[background-color,color,scale] hover:bg-(--bg-3) hover:text-(--bright-text) active:scale-95 aria-expanded:bg-(--bg-3) aria-expanded:text-(--bright-text)"
            : "flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2! text-xs font-medium text-(--text-muted) transition-colors hover:bg-(--bg-3) hover:text-(--bright-text) aria-expanded:bg-(--bg-3) aria-expanded:text-(--bright-text)"
        }
      >
        <ProviderLogo provider={current.provider} />
        {/* The logo alone below sm, where the composer has no room for both:
            the name is still in the label and the tooltip. */}
        <span className="whitespace-nowrap max-sm:hidden">{current.label}</span>
        <motion.span
          className="flex"
          animate={{ rotate: open ? 180 : 0 }}
          transition={still ? STILL : { duration: 0.2, ease: [0.2, 0, 0, 1] }}
        >
          <ChevronDown size={14} />
        </motion.span>
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, scale: still ? 1 : 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: still ? 1 : 0.95 }}
            transition={{ duration: 0.15, ease: [0.2, 0, 0, 1] }}
            // Keeps focus on the chip when a row is pressed.
            onMouseDown={(e) => e.preventDefault()}
            className={
              __FERN__
                ? "absolute right-0 bottom-full z-30 mb-4! w-64 max-w-[calc(100vw-2rem)] origin-bottom-right rounded-3xl border border-(--border-4) bg-(--bg-base)/90 p-1.5! shadow-[0_14px_32px_rgb(0_0_0/0.4)] backdrop-blur-xl"
                : "absolute right-0 bottom-full z-30 mb-4! w-60 max-w-[calc(100vw-2rem)] origin-bottom-right rounded-xl border border-(--border-4) bg-(--bg-1) p-1! shadow-2xl"
            }
          >
            <div id={`${id}-list`} role="listbox" aria-label="Model" className="flex flex-col gap-px">
              {AI_MODELS.map((m, i) => (
                <div
                  key={m.id}
                  id={`${id}-${i}`}
                  role="option"
                  aria-selected={i === selected}
                  onPointerEnter={() => setActive(i)}
                  onClick={() => pick(i)}
                  className={`relative flex cursor-pointer items-center gap-2.5 px-2! py-1.5! select-none ${rowRadius}`}
                >
                  {i === active && (
                    <motion.span
                      layoutId={`${id}-glide-${opened}`}
                      aria-hidden="true"
                      className={`absolute inset-0 bg-(--bg-3) ${rowRadius}`}
                      transition={still ? STILL : GLIDE}
                    />
                  )}
                  {/* z-10 on each part of the row: the highlight is an opaque fill, and
                      gliding down it passes over earlier rows, which it would
                      otherwise paint over (tree order) and blank on a fast sweep. */}
                  <span className="relative z-10 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-(--bg-2) text-(--bright-text)">
                    <ProviderLogo provider={m.provider} />
                  </span>
                  <span className="relative z-10 min-w-0 flex-1">
                    <span
                      className={`flex items-center gap-1.5 font-medium text-(--bright-text) ${__FERN__ ? "text-[13px]" : "text-xs"}`}
                    >
                      <span className="truncate">{m.label}</span>
                      {/* The recipe's padding again, `!` for the page's reset (above). */}
                      {m.id === DEFAULT_AI_MODEL && (
                        <span className={`shrink-0 ${ACCENT_TAG} ${__FERN__ ? "px-2! py-0.5!" : "px-1.5! py-0.5!"}`}>
                          Default
                        </span>
                      )}
                    </span>
                    <span className={`block truncate text-(--text-muted) ${__FERN__ ? "text-xs" : "text-[11px]"}`}>
                      {PROVIDER_NAME[m.provider]}
                    </span>
                  </span>
                  {i === selected && <Check size={14} className="relative z-10 shrink-0 text-(--accent)" />}
                </div>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
