import type { ReactNode } from "react";
import { motion, useReducedMotion, type Variants } from "motion/react";
import { FERN_CHIP, FERN_CHIP_ON, FERN_PAGE_TITLE, FERN_PAGE_WIDE } from "../lib/ui";
import { Glide, useSpotlight } from "./Fx";

// The look's arrangement of the tools page: a title, category chips and one
// grid of cards. src/pages/Tools.tsx keeps the tools themselves and the dialog
// a card opens; this file only draws what it is handed.

const PAGE: Variants = {
  hidden: { opacity: 0, y: -10 },
  shown: {
    opacity: 1,
    y: 0,
    transition: {
      duration: 0.45,
      ease: [0.2, 0, 0, 1],
      staggerChildren: 0.065,
      delayChildren: 0.03,
    },
  },
};

const BLOCK: Variants = {
  hidden: { opacity: 0, y: -6 },
  shown: { opacity: 1, y: 0, transition: { duration: 0.32, ease: [0.2, 0, 0, 1] } },
};

// The selected chip is filled by the Glide inside it. Painting the accent on
// the chip as well would fill the new one at once and leave nothing to slide.
const CHIP_ON = `${FERN_CHIP_ON.replace("bg-(--accent) ", "")} relative`;

// Fern lights a card under the pointer. Cherri outlines its cards instead, as
// it does everywhere: the glow was not wanted there, and a card of --bg-2 with
// neither is hard to tell from the page.
const CARD_EDGE = __FERN_BRAND__ ? "spot" : "border border-(--border-4)";

interface Props<F extends string, T extends string> {
  filters: readonly { id: F; label: string; count: number }[];
  filter: F;
  onFilter: (id: F) => void;
  tools: readonly { id: T; name: string; description: string; icon: ReactNode }[];
  onOpen: (id: T) => void;
}

export default function ToolsLayout<F extends string, T extends string>({
  filters,
  filter,
  onFilter,
  tools,
  onOpen,
}: Props<F, T>) {
  const still = useReducedMotion();
  const grid = useSpotlight<HTMLDivElement>();

  return (
    <div className="h-full overflow-y-auto overflow-x-hidden bg-(--bg) text-(--text)">
      <motion.div
        variants={PAGE}
        initial={still ? false : "hidden"}
        animate="shown"
        className={FERN_PAGE_WIDE}
      >
        <motion.header variants={BLOCK}>
          <h1 className={FERN_PAGE_TITLE}>Tools</h1>
          <p className="mt-1 text-[13px] text-(--text-muted)">
            Handy utilities for developers and creators
          </p>
        </motion.header>

        <motion.div variants={BLOCK} className="flex flex-wrap items-center gap-2">
          {filters.map(({ id, label, count }) => {
            const on = filter === id;
            return (
              <button
                key={id}
                type="button"
                aria-pressed={on}
                onClick={() => onFilter(id)}
                className={on ? CHIP_ON : FERN_CHIP}
              >
                {on && <Glide id="tools-filter" />}
                <span className="relative z-10">{label}</span>
                <span
                  className={`relative z-10 text-[11px] ${on ? "text-black/60" : "text-(--text-muted)"}`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </motion.div>

        <motion.div
          variants={BLOCK}
          ref={grid}
          className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
        >
          {tools.map((tool) => (
            <button
              key={tool.id}
              type="button"
              onClick={() => onOpen(tool.id)}
              className={`${CARD_EDGE} group flex flex-col items-start rounded-3xl bg-(--bg-2) p-4 text-left transition-[background-color,scale] hover:bg-(--bg-3) active:scale-[0.98]`}
            >
              <span className="mb-3 flex size-10 items-center justify-center rounded-pill bg-(--bg-3) text-(--accent) transition-colors group-hover:bg-(--bg-4)">
                {tool.icon}
              </span>
              <span className="text-sm font-semibold text-(--bright-text)">{tool.name}</span>
              <span className="mt-1 text-xs text-(--text-muted)">{tool.description}</span>
            </button>
          ))}
        </motion.div>
      </motion.div>
    </div>
  );
}
