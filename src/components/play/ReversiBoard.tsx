import { motion, useReducedMotion } from "motion/react";
import type { BoardProps } from "./boards";

const SIZE = 8;

// The ring is what tells the seats apart on mono, where the two fills are nearly the same.
function discColor(seat: number): string {
  return seat === 0 ? "bg-(--accent)" : "bg-(--bright-text) ring-[3px] ring-inset ring-(--bg-4)";
}

export default function ReversiBoard({ match, view, act }: BoardProps) {
  const still = useReducedMotion();
  const board = view.board as number[];
  const legal = new Set(view.legal as number[]);
  const flipped = new Set(view.flipped as number[]);
  const counts = view.counts as number[];
  const last = view.last as number | null;
  const passed = view.passed as number | null;
  const turn = view.turn as number;
  const live = match.status === "active";
  const name = (seat: number) => match.seats[seat]?.name ?? "";

  return (
    <div className="flex w-full max-w-md flex-col gap-2">
      <div aria-live="polite" className="flex min-h-9 flex-col items-center justify-center gap-0.5">
        {live && (
          <>
            <p className="flex items-center gap-2 text-sm text-(--text)">
              <span className={`size-3 rounded-full ${discColor(turn)}`} aria-hidden="true" />
              {match.you === turn ? "Your turn" : `${name(turn)}'s turn`}
            </p>
            {passed !== null && <p className="text-xs text-(--text-muted)">{passed === match.you ? "You" : name(passed)} had to pass</p>}
          </>
        )}
      </div>
      <div className="grid grid-cols-8 gap-0.5 rounded-xl border border-(--border-4) bg-(--bg-2) p-1">
        {board.map((v, i) => {
          const r = Math.floor(i / SIZE);
          const c = i % SIZE;
          const open = legal.has(i);
          return (
            <button
              key={i}
              type="button"
              disabled={!open}
              onClick={() => act(i)}
              aria-label={open ? `Play row ${r + 1}, column ${c + 1}` : `Row ${r + 1}, column ${c + 1}, ${v ? `${name(v - 1)}'s disc` : "empty"}`}
              className="flex aspect-square items-center justify-center rounded-md bg-(--bg-3) transition-colors hover:bg-(--bg-4) disabled:pointer-events-none"
            >
              {v > 0 && (
                <motion.span
                  key={v}
                  initial={still ? false : i === last ? { scale: 0.3, opacity: 0 } : flipped.has(i) ? { scaleX: 0.1 } : false}
                  animate={{ scale: 1, scaleX: 1, opacity: 1 }}
                  transition={{ type: "spring", duration: 0.4, bounce: 0.2 }}
                  className={`flex size-4/5 items-center justify-center rounded-full ${discColor(v - 1)}`}
                >
                  {i === last && <span className="size-1.5 rounded-full bg-black/40" aria-hidden="true" />}
                </motion.span>
              )}
              {open && <span className="size-2 rounded-full bg-(--text-muted)/60" aria-hidden="true" />}
            </button>
          );
        })}
      </div>
      <div className="flex justify-between gap-2 text-xs text-(--text-muted)">
        {[0, 1].map((seat) => (
          <span key={seat} className="flex min-w-0 items-center gap-1.5">
            <span className={`size-2.5 shrink-0 rounded-full ${discColor(seat)}`} aria-hidden="true" />
            <span className="truncate">{name(seat)}</span>
            <span className="shrink-0 font-semibold text-(--bright-text) tabular-nums">{counts[seat]}</span>
          </span>
        ))}
      </div>
    </div>
  );
}
