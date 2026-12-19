import { startTransition, useOptimistic, useState, type ReactNode } from "react";
import { Dices, ExternalLink, RotateCw, Search, Trophy, X } from "lucide-react";
import { Link } from "react-router-dom";
import { motion, useReducedMotion, type Variants } from "motion/react";
import {
  BTN_ICON,
  BTN_PRIMARY,
  BTN_SECONDARY,
  FERN_CHIP,
  FERN_CHIP_ON,
  FERN_PAGE_TITLE,
  FERN_PAGE_WIDE,
  FERN_SEARCH,
  btnDense,
} from "../lib/ui";
import ElasticSlider from "../components/ElasticSlider";
import { useSpotlight } from "./Fx";

// The second arrangement of the games page: a search pill, a segmented pill
// for the three views, the sources as chips and one grid.
// src/pages/Games.tsx keeps the state, every request and the cards; this file
// only places what it is handed.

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

// The picked chip fades to the accent where it stands. A highlight used to
// slide to it from the last one, but picking a source redraws every card and
// changes the chips' widths: the highlight froze halfway, on top of another
// chip's label, then chased a target that had moved.
// The accent is a layer of its own and only its opacity changes, which the
// compositor carries on with while the page is busy mounting cards. A colour
// transition is drawn by the page itself: it stopped a third of the way and
// sat there. The text flips at once for the same reason: held mid-fade it is
// grey on the accent.
// The ring is drawn inside the chip because the row scrolls, and a scrolling
// row cuts off anything drawn outside its chips.
const CHIP_RING =
  "relative focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-current";
const CHIP = `${FERN_CHIP.replace("transition-colors", "transition-[background-color]")} ${CHIP_RING}`;
const CHIP_ON = `${FERN_CHIP_ON.replace("bg-(--accent)", "bg-(--bg-2)")} ${CHIP_RING}`;
const CHIP_FILL = "absolute inset-0 rounded-full bg-(--accent) transition-opacity";
const CHIP_ROW = "flex items-center gap-2 overflow-x-auto scrollbar-none";
const PILL = btnDense(BTN_SECONDARY);

/** One item of a pill or chip group, its state already worked out. */
export interface Chip {
  id: string;
  label: string;
  count?: number;
  on: boolean;
  /** Shown but not pickable. */
  off?: boolean;
  pick: () => void;
}

interface Props {
  /** Playables is open to this person, so its link shows. */
  playOpen: boolean;
  search: string;
  onSearch: (q: string) => void;
  /** Null while there is nothing to pick from. */
  onRandom: (() => void) | null;
  /** A notice above everything but the search, or null. */
  notice: ReactNode;
  /** Browse, Recents and Favorites, in that order. */
  views: Chip[];
  sources: Chip[];
  /** The arcade's consoles; null on every other source. */
  systems: Chip[] | null;
  /** The emulator's own controls; null on every other source. `input` is the
   * hidden file field `pick` opens. */
  rom: { input: ReactNode; busy: boolean; pick: () => void; find: () => void } | null;
  note: string | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  /** The cards, or null when there are none and `empty` says why. */
  cards: ReactNode;
  empty: string;
  /** Null unless the source is served in pages and has more than one. */
  paging: { page: number; total: number; busy: boolean; go: (page: number) => void } | null;
}

// A label and its count.
function Face({ chip, on }: { chip: Chip; on: boolean }) {
  const still = useReducedMotion();
  // The last count stays in its box while the box closes. Emptied at once,
  // the chip snapped shut and every chip after it jumped.
  const [count, setCount] = useState(chip.count);
  if (chip.count !== undefined && chip.count !== count) setCount(chip.count);
  const open = chip.count !== undefined;
  return (
    <>
      {/* Both weights of the label, one on the other: a chip is always as
          wide as its bold label, so picking it moves nothing. */}
      <span className="relative grid justify-items-center">
        <span aria-hidden="true" className="invisible col-start-1 row-start-1 font-semibold">
          {chip.label}
        </span>
        <span className="col-start-1 row-start-1">{chip.label}</span>
      </span>
      {/* The margin takes back the chip's gap while there is no count. A shut
          box still holds the last one, which nobody should be read. */}
      <motion.span
        aria-hidden={!open}
        initial={false}
        animate={{ width: open ? "auto" : 0, marginLeft: open ? 0 : -6, opacity: open ? 1 : 0 }}
        transition={still ? { duration: 0 } : { duration: 0.3, ease: [0.2, 0, 0, 1] }}
        className={`relative overflow-hidden text-[11px] font-normal tabular-nums ${on ? "text-black/60" : "text-(--text-muted)"}`}
      >
        {count}
      </motion.span>
    </>
  );
}

function Chips({ chips }: { chips: Chip[] }) {
  // As in ElasticSlider: the pick shows at once and reaches the page as a
  // transition. The page redraws every card on a pick, and the chip would
  // otherwise only answer once that was done.
  const [shown, setShown] = useOptimistic(chips.find((chip) => chip.on)?.id);
  return chips.map((chip) => {
    const on = chip.id === shown;
    return (
      <button
        key={chip.id}
        type="button"
        aria-pressed={on}
        onClick={() =>
          startTransition(() => {
            setShown(chip.id);
            chip.pick();
          })
        }
        className={on ? CHIP_ON : CHIP}
      >
        <span aria-hidden="true" className={`${CHIP_FILL} ${on ? "opacity-100" : "opacity-0"}`} />
        <Face chip={chip} on={on} />
      </button>
    );
  });
}

export default function GamesLayout({
  playOpen,
  search,
  onSearch,
  onRandom,
  notice,
  views,
  sources,
  systems,
  rom,
  note,
  loading,
  error,
  onRetry,
  cards,
  empty,
  paging,
}: Props) {
  const grid = useSpotlight<HTMLDivElement>();
  const still = useReducedMotion();

  return (
    <motion.div
      variants={PAGE}
      initial={still ? false : "hidden"}
      animate="shown"
      className={`${FERN_PAGE_WIDE} text-(--text)`}
    >
      <motion.div variants={BLOCK} className="flex items-center justify-between gap-3">
        <h1 className={FERN_PAGE_TITLE}>Games</h1>
        <span className="flex items-center gap-2">
          {playOpen && (
            <Link to="/p" className={`${btnDense(BTN_SECONDARY)} flex items-center gap-1.5`}>
              <Dices size={14} />
              Playables
            </Link>
          )}
          <Link to="/leaderboard" className={`${btnDense(BTN_SECONDARY)} flex items-center gap-1.5`}>
            <Trophy size={14} />
            Leaderboards
          </Link>
        </span>
      </motion.div>

      <motion.label variants={BLOCK} className={FERN_SEARCH}>
        <Search size={16} className="shrink-0" />
        <input
          type="text"
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          placeholder="Search games"
          aria-label="Search games"
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="search"
          className="h-full min-w-0 flex-1 bg-transparent text-[13px] text-(--bright-text) outline-none placeholder:text-(--text-muted)"
        />
        {search && (
          <button
            type="button"
            onClick={() => onSearch("")}
            aria-label="Clear search"
            title="Clear search"
            className={BTN_ICON}
          >
            <X size={16} />
          </button>
        )}
        {/* -mr-3 against the pill's px-4: the button ends 4px from the pill's
            edge, the gap it already has above and below. */}
        <button
          type="button"
          onClick={onRandom ?? undefined}
          disabled={!onRandom}
          aria-label="Random game"
          title="Play a random game from the current view"
          className={`${BTN_ICON} -mr-3 disabled:pointer-events-none disabled:opacity-50`}
        >
          <Dices size={16} />
        </button>
      </motion.label>

      {notice && <motion.div variants={BLOCK}>{notice}</motion.div>}

      <motion.div variants={BLOCK}>
        <ElasticSlider
          options={views.map((view) => ({
            id: view.id,
            label: view.label,
            count: view.count,
            disabled: view.off,
          }))}
          value={views.find((view) => view.on)?.id ?? null}
          onChange={(id) => views.find((view) => view.id === id)?.pick()}
          label="View"
        />
      </motion.div>

      {/* The emulator's controls stay outside the scrolling row: at its far
          end they would be scrolled out of sight on a phone, ten chips away
          from the one that brought them up. Below sm they drop under it. */}
      <motion.div
        variants={BLOCK}
        className="flex items-center gap-2 max-sm:flex-col max-sm:items-stretch"
      >
        {/* On a phone the row runs out to the edge of the page, so the chips
            scroll off the screen and not into the page's padding. */}
        <div className={`${CHIP_ROW} min-w-0 flex-1 max-sm:-mx-6 max-sm:px-6`}>
          <Chips chips={sources} />
        </div>
        {rom && (
          <div className="flex shrink-0 items-center gap-2">
            {rom.input}
            <button
              type="button"
              onClick={rom.find}
              className={`${PILL} flex items-center gap-1.5`}
            >
              Looking for ROMs?
              <ExternalLink size={14} />
            </button>
            <button
              type="button"
              onClick={rom.pick}
              disabled={rom.busy}
              className={btnDense(BTN_PRIMARY)}
            >
              {rom.busy ? "Uploading…" : "Upload ROM"}
            </button>
          </div>
        )}
      </motion.div>

      {systems && (
        <motion.div variants={BLOCK} className={`${CHIP_ROW} -mx-6 px-6`}>
          <Chips chips={systems} />
        </motion.div>
      )}

      {note && <p className="px-1 text-xs text-(--text-muted)">{note}</p>}

      {/* Always mounted, with the skeleton and the empty and failed lines
          inside it: the spotlight finds its element once, on the first
          render. One block of the page's entrance, however many cards. */}
      <motion.div
        variants={BLOCK}
        ref={grid}
        className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6"
      >
        {loading ? (
          Array.from({ length: 12 }, (_, i) => (
            <div key={i} className="aspect-square animate-pulse rounded-3xl bg-(--bg-2)" />
          ))
        ) : error ? (
          <div
            role="alert"
            className="col-span-full flex flex-col items-center gap-3 py-16 text-[13px] text-rose-400"
          >
            {error}
            <button
              type="button"
              onClick={onRetry}
              className={`${PILL} flex items-center gap-1.5`}
            >
              <RotateCw size={14} />
              Retry
            </button>
          </div>
        ) : (
          (cards ?? (
            <p className="col-span-full py-16 text-center text-[13px] text-(--text-muted)">
              {empty}
            </p>
          ))
        )}
      </motion.div>

      {paging && (
        <div className="flex items-center justify-center gap-2">
          <button
            type="button"
            onClick={() => paging.go(paging.page - 1)}
            disabled={paging.busy || paging.page <= 1}
            className={PILL}
          >
            Previous
          </button>
          <span className="px-2 text-xs tabular-nums text-(--text-muted)">
            Page {paging.page} of {paging.total}
          </span>
          <button
            type="button"
            onClick={() => paging.go(paging.page + 1)}
            disabled={paging.busy || paging.page >= paging.total}
            className={PILL}
          >
            Next
          </button>
        </div>
      )}
    </motion.div>
  );
}
