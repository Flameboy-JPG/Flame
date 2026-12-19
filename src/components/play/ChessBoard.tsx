import { useEffect, useRef, useState } from "react";
import { clockText } from "../../lib/play";
import { BTN_SECONDARY, btnDense } from "../../lib/ui";
import type { BoardProps } from "./boards";

type Move = { from: number; to: number; promo?: string };

const GLYPHS: Record<string, string> = {
  wK: "♔",
  wQ: "♕",
  wR: "♖",
  wB: "♗",
  wN: "♘",
  wP: "♙",
  bK: "♚",
  bQ: "♛",
  bR: "♜",
  bB: "♝",
  bN: "♞",
  bP: "♟",
};
const PIECE_NAMES: Record<string, string> = { K: "king", Q: "queen", R: "rook", B: "bishop", N: "knight", P: "pawn" };
const PROMOTIONS = [
  { promo: "q", label: "Queen" },
  { promo: "r", label: "Rook" },
  { promo: "b", label: "Bishop" },
  { promo: "n", label: "Knight" },
];
const FILES = "abcdefgh";

const colorDot = (color: string) => (color === "w" ? "bg-(--bright-text)" : "bg-(--accent)");

/** Its own leaf: a tick in the board would redraw all 64 squares. The parent keys it on
 * the server's reading, so each new reading starts it afresh. */
function SeatClock({ ms, running }: { ms: number; running: boolean }) {
  const [start] = useState(() => Date.now());
  const [now, setNow] = useState(start);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      if (!document.hidden) setNow(Date.now());
    }, 500);
    return () => clearInterval(timer);
  }, [running]);
  const left = running ? ms - (now - start) : ms;
  const tone = !running ? "text-(--text-muted)" : left < 10_000 ? "text-rose-400" : "text-(--bright-text)";
  return <span className={`shrink-0 text-sm font-semibold tabular-nums ${tone}`}>{clockText(left)}</span>;
}

function MoveList({ moves }: { moves: string[] }) {
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [moves.length]);
  return (
    <section ref={box} aria-label="Moves" className="grid h-24 auto-rows-min grid-cols-[2rem_1fr_1fr] gap-x-2 overflow-y-auto rounded-xl border border-(--border-4) bg-(--bg-2) p-2 text-xs">
      {!moves.length && <p className="col-span-3 text-(--text-muted)">No moves yet</p>}
      {moves.map((move, i) => (
        <span key={i} className="contents">
          {i % 2 === 0 && <span className="text-(--text-muted) tabular-nums">{i / 2 + 1}.</span>}
          <span className="truncate text-(--text)">{move}</span>
        </span>
      ))}
    </section>
  );
}

export default function ChessBoard({ match, view, act }: BoardProps) {
  const [selected, setSelected] = useState<number | null>(null);
  const [promotingTo, setPromotingTo] = useState<number | null>(null);

  const board = view.board as (string | null)[];
  const legal = view.legal as Move[];
  const turn = view.turn as number;
  const color = view.color as string[];
  const clocks = view.clocks as number[];
  const check = view.check as number | null;
  const last = view.last as { from: number; to: number } | null;
  const moves = view.moves as string[];
  const over = view.over as string | null;
  const live = match.status === "active" && !over;
  const name = (seat: number) => match.seats[seat]?.name ?? "";

  const myColor = match.you === null ? "w" : color[match.you];
  const bottomSeat = color.indexOf(myColor);
  const squares = Array.from({ length: 64 }, (_, i) => (myColor === "b" ? 63 - i : i));

  // A selection doesn't outlive the moves it came from: the clock can run out under it.
  const picked = selected !== null && legal.some((m) => m.from === selected) ? selected : null;
  const targets = legal.filter((m) => m.from === picked);
  const promoting = targets.filter((m) => m.to === promotingTo && m.promo);

  const tap = (sq: number) => {
    const here = targets.filter((m) => m.to === sq);
    setPromotingTo(here.length > 1 ? sq : null);
    if (here.length > 1) return;
    if (here.length === 1) {
      setSelected(null);
      act(here[0]);
      return;
    }
    setSelected(sq === picked ? null : sq);
  };

  const status = over ?? (live ? `${match.you === turn ? "Your turn" : `${name(turn)}'s turn`}${check !== null ? ", in check" : ""}` : "");

  const seatRow = (seat: number) => {
    const running = live && moves.length >= 2 && turn === seat;
    return (
      <div className="flex items-center gap-1.5 text-xs text-(--text)">
        <span className={`size-2.5 shrink-0 rounded-full ${colorDot(color[seat])}`} aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{name(seat)}</span>
        <SeatClock key={`${clocks[seat]}:${running}`} ms={clocks[seat]} running={running} />
      </div>
    );
  };

  return (
    <div className="flex w-full max-w-md flex-col gap-2">
      <p className="flex items-center justify-center gap-2 text-sm text-(--text)" aria-live="polite">
        {live && <span className={`size-3 rounded-full ${colorDot(color[turn])}`} aria-hidden="true" />}
        {status}
      </p>
      {live && moves.length < 2 && <p className="text-center text-[11px] text-(--text-muted)">The clocks start after each side's first move</p>}
      {seatRow(1 - bottomSeat)}
      <div className="relative">
        <div className="grid aspect-square w-full grid-cols-8 grid-rows-8 overflow-hidden rounded-xl border border-(--border-4)">
          {squares.map((sq, i) => {
            const piece = board[sq];
            const squareName = `${FILES[sq & 7]}${8 - (sq >> 3)}`;
            const target = targets.some((m) => m.to === sq);
            const movable = legal.some((m) => m.from === sq);
            const highlight =
              sq === picked ? "bg-(--accent)/40" : sq === check ? "bg-rose-500/40" : sq === last?.from || sq === last?.to ? "bg-(--accent)/20" : "";
            const pieceName = piece ? `${piece[0] === "w" ? "white" : "black"} ${PIECE_NAMES[piece[1]]}` : "empty";
            return (
              <button
                key={sq}
                type="button"
                disabled={!target && !movable}
                onClick={() => tap(sq)}
                aria-label={`${squareName}, ${pieceName}${target ? ", move here" : sq === picked ? ", selected" : ""}`}
                className={`relative flex min-h-0 min-w-0 items-center justify-center transition-colors hover:bg-(--bg-4) disabled:pointer-events-none ${((sq >> 3) + (sq & 7)) % 2 === 0 ? "bg-(--bg-3)" : "bg-(--bg-1)"}`}
              >
                {highlight && <span className={`absolute inset-0 ${highlight}`} aria-hidden="true" />}
                {i % 8 === 0 && <span className="absolute top-0.5 left-0.5 text-[10px] leading-none text-(--text-muted)" aria-hidden="true">{8 - (sq >> 3)}</span>}
                {i >= 56 && <span className="absolute right-0.5 bottom-0.5 text-[10px] leading-none text-(--text-muted)" aria-hidden="true">{FILES[sq & 7]}</span>}
                {piece && (
                  // U+FE0E and the class both ask for text: ♟ alone is an emoji on phones, and not every browser has font-variant-emoji.
                  <span className={`relative text-3xl leading-none [font-variant-emoji:text] sm:text-4xl ${piece[0] === "w" ? "text-(--bright-text)" : "text-(--accent)"}`} aria-hidden="true">
                    {`${GLYPHS[piece]}︎`}
                  </span>
                )}
                {target && !piece && <span className="relative size-1/4 rounded-full bg-(--accent)" aria-hidden="true" />}
                {target && piece && <span className="absolute inset-0 ring-2 ring-(--accent) ring-inset" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
        {promoting.length > 0 && (
          <div role="group" aria-label="Promote to" className="absolute inset-x-0 top-1/2 mx-auto flex w-fit max-w-full -translate-y-1/2 gap-1 rounded-xl border border-(--border-4) bg-(--bg-1) p-2 shadow-2xl">
            {PROMOTIONS.map(({ promo, label }) => (
              <button
                key={promo}
                type="button"
                onClick={() => {
                  setSelected(null);
                  setPromotingTo(null);
                  act(promoting.find((m) => m.promo === promo));
                }}
                className={btnDense(BTN_SECONDARY)}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>
      {seatRow(bottomSeat)}
      <MoveList moves={moves} />
    </div>
  );
}
