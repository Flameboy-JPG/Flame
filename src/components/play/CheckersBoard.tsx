import { useState } from "react";
import { Crown } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import type { BoardProps } from "./boards";

type Move = { from: number; to: number };

// The engine's codes: 1 and 2 are seat 0's and seat 1's men, 3 and 4 their kings.
const owner = (p: number) => (p - 1) % 2;
const squareName = (i: number) => `${"abcdefgh"[i & 7]}${8 - (i >> 3)}`;

// The ring is what tells the seats apart on mono, where the two fills are nearly the same.
function discColor(seat: number): string {
  return seat === 0 ? "bg-(--accent)" : "bg-(--bright-text) ring-[3px] ring-inset ring-(--bg-4)";
}

export default function CheckersBoard({ match, view, act }: BoardProps) {
  const still = useReducedMotion();
  const [picked, setPicked] = useState<number | null>(null);
  const board = view.board as number[];
  const legal = view.legal as Move[];
  const turn = view.turn as number;
  const chain = view.chain as number | null;
  const last = view.last as [number, number] | null;
  const drawIn = view.drawIn as number;
  const live = match.status === "active";
  const name = (seat: number) => match.seats[seat]?.name ?? "";

  const movable = new Set(legal.map((m) => m.from));
  const from = chain !== null && movable.has(chain) ? chain : picked !== null && movable.has(picked) ? picked : null;
  const targets = new Set(legal.filter((m) => m.from === from).map((m) => m.to));
  // Each player sees their own pieces at the bottom.
  const squares = Array.from({ length: 64 }, (_, i) => (match.you === 1 ? 63 - i : i));

  const press = (i: number) => {
    if (from !== null && targets.has(i)) {
      setPicked(null);
      act({ from, to: i });
    } else if (movable.has(i)) setPicked(picked === i ? null : i);
  };

  const label = (i: number) => {
    const sq = squareName(i);
    if (targets.has(i)) return `Move to ${sq}`;
    if (movable.has(i)) return `${from === i ? "Deselect" : "Select"} piece on ${sq}`;
    const p = board[i];
    return p ? `${sq}, ${name(owner(p))}'s ${p > 2 ? "king" : "piece"}` : `${sq}, empty`;
  };

  return (
    <div className="flex w-full max-w-md flex-col gap-2">
      <p className="flex items-center justify-center gap-2 text-sm text-(--text)" aria-live="polite">
        {live && (
          <>
            <span className={`size-3 rounded-full ${discColor(turn)}`} aria-hidden="true" />
            {match.you === turn
              ? chain !== null
                ? "Your turn, keep jumping"
                : view.mustCapture
                  ? "Your turn, you have to capture"
                  : "Your turn"
              : `${name(turn)}'s turn`}
          </>
        )}
      </p>
      <div className="grid grid-cols-8 overflow-hidden rounded-xl border border-(--border-4) bg-(--bg-1)">
        {squares.map((i) => {
          if (((i >> 3) + (i & 7)) % 2 === 0) return <span key={i} className="aspect-square" aria-hidden="true" />;
          const p = board[i];
          const lit = last?.includes(i);
          return (
            <button
              key={i}
              type="button"
              disabled={!movable.has(i) && !targets.has(i)}
              onClick={() => press(i)}
              aria-label={label(i)}
              className={`flex aspect-square items-center justify-center transition-colors hover:bg-(--bg-3) disabled:pointer-events-none ${lit ? "bg-(--bg-3)" : "bg-(--bg-4)"} ${
                from === i ? "ring-2 ring-inset ring-(--bright-text)" : movable.has(i) ? "ring-2 ring-inset ring-emerald-500" : ""
              }`}
            >
              {p > 0 && (
                <motion.span
                  initial={still || i !== last?.[1] ? false : { scale: 0.6 }}
                  animate={{ scale: 1 }}
                  transition={{ type: "spring", duration: 0.3, bounce: 0.2 }}
                  className={`flex aspect-square w-[78%] items-center justify-center rounded-full ${discColor(owner(p))}`}
                >
                  {p > 2 && <Crown size={16} className="text-black" aria-hidden="true" />}
                </motion.span>
              )}
              {targets.has(i) && <span className="aspect-square w-1/4 rounded-full bg-emerald-500" aria-hidden="true" />}
            </button>
          );
        })}
      </div>
      {live && drawIn <= 20 && (
        <p className="text-center text-[11px] text-(--text-muted)">
          Draw in {drawIn} moves unless someone captures or moves a man
        </p>
      )}
      <div className="flex justify-between text-xs text-(--text-muted)">
        {[0, 1].map((seat) => (
          <span key={seat} className="flex min-w-0 items-center gap-1.5">
            <span className={`size-2.5 shrink-0 rounded-full ${discColor(seat)}`} aria-hidden="true" />
            <span className="truncate">{name(seat)}</span>
            <span className="shrink-0">{board.filter((p) => p > 0 && owner(p) === seat).length} left</span>
          </span>
        ))}
      </div>
    </div>
  );
}
