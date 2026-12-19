import { useState, type PointerEvent, type ReactNode } from "react";
import {
  motion,
  useReducedMotion,
  useSpring,
  useTransform,
  type MotionValue,
} from "motion/react";
import { GAP, PITCH, grownBy, restSpans, rowShift } from "./dockMath";

// After React Bits' Dock and the macOS one: an icon grows as the pointer nears
// it. Everything is drawn from two values, so every icon and the row's shift
// agree on each frame: where the pointer is, followed closely, and how far in
// the magnification is, which eases in on entering and out on leaving.
// Distances are taken from where slots sit at rest, not where they are drawn,
// or the growth would feed back into itself. The slot's width spreads the row
// (dockMath.ts has why it is a bell over the whole strip); the icon is scaled
// into it from the bottom, so its height never moves the page. Mouse only: a touch has no hover to follow, so a phone gets the icons
// at rest, wrapped onto two rows rather than a strip that hides half of them.

const EASE = { visualDuration: 0.25, bounce: 0 };
// Critically damped and short: smooths the steps between mouse reports
// without trailing the pointer.
const FOLLOW = { visualDuration: 0.1, bounce: 0 };

export type DockEntry =
  | {
      key: string;
      label: string;
      icon: ReactNode;
      onClick: () => void;
      /** Drawn over the icon and grown with it, like a remove badge. */
      extra?: ReactNode;
    }
  | { key: string; separator: true };

function DockItem({
  entry,
  span: [from, to],
  at,
  amount,
}: {
  entry: DockEntry;
  span: [number, number];
  at: MotionValue<number>;
  amount: MotionValue<number>;
}) {
  const width = useTransform([at, amount], ([a, m]: number[]) => to - from + grownBy(from, to, a, m));
  const scale = useTransform(width, (w) => w / (to - from));
  if ("separator" in entry) {
    return (
      <motion.div style={{ width }} className="flex h-11 shrink-0 items-center justify-center max-sm:hidden">
        <div className="h-7 w-px bg-(--border-2)" />
      </motion.div>
    );
  }
  return (
    // The tooltip goes on the slot, which is never scaled: on the icon it
    // would grow with it.
    <motion.div style={{ width }} data-tip={entry.label} className="tip flex h-11 shrink-0 justify-center">
      <motion.div style={{ scale }} className="relative size-11 shrink-0 origin-bottom">
        <button
          type="button"
          onClick={entry.onClick}
          aria-label={entry.label}
          className="flex size-full items-center justify-center rounded-full bg-(--bg-3) text-(--bright-text) transition-[background-color,scale] hover:bg-(--bg-4) active:scale-90"
        >
          {entry.icon}
        </button>
        {entry.extra}
      </motion.div>
    </motion.div>
  );
}

export default function Dock({ items }: { items: DockEntry[] }) {
  const at = useSpring(0, FOLLOW);
  const amount = useSpring(0, EASE);
  const [over, setOver] = useState(false);
  const reduceMotion = useReducedMotion();

  const spans = restSpans(items.map((entry) => ("separator" in entry ? 1 + GAP : PITCH)));
  const row: [number, number] = [spans[0]?.[0] ?? 0, spans.at(-1)?.[1] ?? 0];
  const x = useTransform([at, amount], ([a, m]: number[]) => rowShift(a, m, row));

  // Less the shift, the box is where the row is laid out, and the row is
  // centred in its column, so that centre holds still as it grows.
  const pointerAt = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return e.clientX - (box.left + box.width / 2 - x.get());
  };
  const follows = (e: PointerEvent) => !reduceMotion && e.pointerType === "mouse";

  return (
    <motion.div
      onPointerEnter={(e) => {
        if (!follows(e)) return;
        // Straight to the pointer: easing in from wherever it last left
        // would sweep across the row.
        at.jump(pointerAt(e));
        amount.set(1);
        setOver(true);
      }}
      onPointerMove={(e) => follows(e) && at.set(pointerAt(e))}
      onPointerLeave={() => {
        amount.set(0);
        setOver(false);
      }}
      style={{ x }}
      // While grown, the band above the pill counts as the dock: the icons
      // stand up out of it, and without the band the pointer along their tops
      // would leave between two of them, shrink them, and come back in.
      className={`relative flex h-15${over ? " before:absolute before:inset-x-0 before:bottom-full before:h-6 before:content-['']" : ""} max-w-full items-end rounded-pill bg-(--bg-2)/80 px-1 py-2 shadow-[0_1px_3px_rgb(0_0_0/0.6)] max-sm:h-auto max-sm:flex-wrap max-sm:justify-center max-sm:gap-y-2 max-sm:rounded-[30px]`}
    >
      {items.map((entry, i) => (
        <DockItem key={entry.key} entry={entry} span={spans[i]} at={at} amount={amount} />
      ))}
    </motion.div>
  );
}
