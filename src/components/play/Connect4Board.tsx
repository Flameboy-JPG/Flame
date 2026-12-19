import { motion, useReducedMotion } from "motion/react";
import type { BoardProps } from "./boards";

const COLS = 7;
const ROWS = 6;

// The ring is what tells the seats apart on mono, where the two fills are nearly the same.
function discColor(seat: number): string {
  return seat === 0 ? "bg-(--accent)" : "bg-(--bright-text) ring-[3px] ring-inset ring-(--bg-4)";
}

export default function Connect4Board({ match, view, act }: BoardProps) {
  const still = useReducedMotion();
  const board = view.board as number[];
  const legal = new Set(view.legal as number[]);
  const line = new Set((view.line as number[] | null) ?? []);
  const turn = view.turn as number;
  const live = match.status === "active";
  const name = (seat: number) => match.seats[seat]?.name ?? "";

  return (
    <div className="flex w-full max-w-md flex-col gap-2">
      <p className="flex items-center justify-center gap-2 text-sm text-(--text)" aria-live="polite">
        {live && (
          <>
            <span className={`size-3 rounded-full ${discColor(turn)}`} aria-hidden="true" />
            {match.you === turn ? "Your turn" : `${name(turn)}'s turn`}
          </>
        )}
      </p>
      <div className="grid grid-cols-7 gap-1 rounded-xl border border-(--border-4) bg-(--bg-2) p-2">
        {Array.from({ length: COLS }, (_, c) => (
          <button
            key={c}
            type="button"
            disabled={!legal.has(c)}
            onClick={() => act(c)}
            aria-label={`Drop in column ${c + 1}`}
            className="flex flex-col gap-1 rounded-lg p-0.5 transition-colors hover:bg-(--bg-3) disabled:pointer-events-none"
          >
            {Array.from({ length: ROWS }, (_, r) => {
              const i = r * COLS + c;
              const v = board[i];
              return (
                <span key={r} className="aspect-square w-full overflow-hidden rounded-full bg-(--bg-4)">
                  {v > 0 && (
                    <motion.span
                      initial={still ? false : { y: -40 * (r + 1), opacity: 0 }}
                      animate={{ y: 0, opacity: 1 }}
                      transition={{ type: "spring", duration: 0.4, bounce: 0.2 }}
                      className={`block size-full rounded-full ${
                        line.has(i)
                          ? `${v === 1 ? "bg-(--accent)" : "bg-(--bright-text)"} ring-[3px] ring-inset ring-emerald-500`
                          : discColor(v - 1)
                      }`}
                    />
                  )}
                </span>
              );
            })}
          </button>
        ))}
      </div>
      <div className="flex justify-between text-xs text-(--text-muted)">
        {[0, 1].map((seat) => (
          <span key={seat} className="flex min-w-0 items-center gap-1.5">
            <span className={`size-2.5 shrink-0 rounded-full ${discColor(seat)}`} aria-hidden="true" />
            <span className="truncate">{name(seat)}</span>
          </span>
        ))}
      </div>
    </div>
  );
}
