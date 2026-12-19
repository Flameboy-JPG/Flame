import { startTransition, useOptimistic, useState } from "react";
import { motion } from "motion/react";

export interface SliderOption<T extends string> {
  id: T;
  label: string;
  /** A number shown after the label. */
  count?: number;
  /** Shown, but not pickable. */
  disabled?: boolean;
}

// The column count and the thumb's width for two, three and four options.
// Whole literals, because Tailwind finds its classes by scanning source text.
const COLUMNS: Record<number, readonly [grid: string, thumb: string]> = {
  2: ["grid-cols-2", "w-1/2"],
  3: ["grid-cols-3", "w-1/3"],
  4: ["grid-cols-4", "w-1/4"],
};

/**
 * A segmented choice of two to four options whose thumb springs to the picked
 * one and can be dragged there. Cherri's skin is the markup the profile page's
 * activity row had before this was a component, class for class.
 */
export default function ElasticSlider<T extends string>({
  options,
  value,
  onChange,
  locked = false,
  label,
}: {
  options: readonly SliderOption<T>[];
  /** null while the answer is not known yet: dimmed, and nothing can be picked. */
  value: T | null;
  onChange: (id: T) => void;
  /** Input is ignored (a save is in flight); nothing about how it looks changes. */
  locked?: boolean;
  /** The control's accessible name. */
  label: string;
}) {
  // Where the pointer holds the thumb, in slots from the left. null = not held.
  const [drag, setDrag] = useState<number | null>(null);
  const [grid, thumb] = COLUMNS[options.length] ?? COLUMNS[3];

  const slotAt = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const slot = ((e.clientX - r.left) / r.width) * options.length - 0.5;
    return Math.min(options.length - 1, Math.max(0, slot));
  };
  // What the thumb shows. A pick lands here at once and reaches the page as a
  // transition: a page that redraws a great deal on a pick (the games grid)
  // held the main thread for the whole redraw, and the thumb's spring froze
  // where it was and then jumped.
  const [shown, setShown] = useOptimistic(value);
  const pick = (i: number) => {
    const option = options[i];
    if (!option || option.disabled) return;
    startTransition(() => {
      setShown(option.id);
      onChange(option.id);
    });
  };
  // The cubic is the stickiness: the thumb hangs back near a stop and rushes
  // the midpoint, so it never looks parked between two options.
  const at = options.findIndex((o) => o.id === shown);
  const pos =
    drag == null
      ? Math.max(0, at)
      : Math.round(drag) + 4 * (drag - Math.round(drag)) ** 3;

  return (
    <div
      // Named on Fern only, so Cherri's markup stays what the profile row
      // had. The arrow keys below add no attribute, so both sites get them.
      {...(__FERN__ ? { role: "group", "aria-label": label } : null)}
      onPointerDown={(e) => {
        if (e.button !== 0 || locked) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        setDrag(slotAt(e));
      }}
      onPointerMove={(e) => {
        if (drag != null) setDrag(slotAt(e));
      }}
      onPointerUp={(e) => {
        if (drag == null) return;
        setDrag(null);
        pick(Math.round(slotAt(e)));
      }}
      onPointerCancel={() => setDrag(null)}
      onKeyDown={(e) => {
        const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (!step || at < 0 || locked) return;
        let i = at + step;
        while (options[i]?.disabled) i += step;
        if (!options[i]) return;
        e.preventDefault();
        pick(i);
        e.currentTarget.querySelectorAll("button")[i]?.focus();
      }}
      className={
        __FERN__
          ? `h-10 touch-pan-y select-none rounded-pill bg-(--bg-3) p-1 ${
              value == null ? "pointer-events-none opacity-50" : ""
            }`
          : `h-9 touch-pan-y select-none rounded-xl border border-(--border-4) bg-(--bg-1) p-0.5 ${
              value == null ? "pointer-events-none opacity-50" : ""
            }`
      }
    >
      <div className={`relative grid h-full ${grid}`}>
        {value != null && (
          <motion.div
            className={
              __FERN__
                ? `absolute inset-y-0 left-0 ${thumb} rounded-chip bg-(--accent)`
                : `absolute inset-y-0 left-0 ${thumb} rounded-lg bg-(--accent)`
            }
            initial={false}
            animate={{ x: `${pos * 100}%` }}
            transition={{ type: "spring", stiffness: 600, damping: 40 }}
          />
        )}
        {options.map((option, i) => {
          const on = value != null && i === Math.round(pos);
          return (
            <button
              key={option.id}
              onClick={() => pick(i)}
              disabled={value == null || option.disabled}
              aria-pressed={shown === option.id}
              className={
                __FERN__
                  ? `relative flex min-w-0 items-center justify-center gap-1.5 rounded-chip px-2 text-[13px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 ${
                      on ? "text-black" : "text-(--text) hover:text-(--bright-text)"
                    }`
                  : `relative rounded-lg text-xs font-medium transition-colors ${
                      on ? "text-black" : "text-(--text) hover:text-(--bright-text)"
                    }`
              }
            >
              {option.count === undefined ? (
                option.label
              ) : (
                <>
                  <span className="truncate">{option.label}</span>
                  <span
                    className={`text-[11px] font-normal tabular-nums ${on ? "text-black/60" : "text-(--text-muted)"}`}
                  >
                    {option.count}
                  </span>
                </>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
