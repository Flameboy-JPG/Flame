import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bomb, Flag } from "lucide-react";
import { timeText } from "../../lib/playGames";
import { BTN_PRIMARY, BTN_SECONDARY, btnDense } from "../../lib/ui";
import type { BoardProps } from "./boards";

const HIDDEN = -1;
const FLAG = -2;
const MINE = -3;

const NUMBER = [
  "",
  "text-(--accent)",
  "text-emerald-400",
  "text-rose-400",
  "text-amber-400",
  "text-(--bright-text)",
  "text-(--text)",
  "text-(--bright-text)",
  "text-(--text)",
];

type CellProps = {
  i: number;
  v: number;
  cols: number;
  on: boolean;
  hit: boolean;
  onTap: (i: number, v: number) => void;
  onFlag: (i: number, v: number) => void;
};

// A click redraws only the cells whose value changed: the handlers are stable and the rest are numbers.
const Cell = memo(function Cell({ i, v, cols, on, hit, onTap, onFlag }: CellProps) {
  const hidden = v === HIDDEN || v === FLAG;
  const where = `Row ${Math.floor(i / cols) + 1}, column ${(i % cols) + 1}`;
  const what = v === HIDDEN ? "hidden" : v === FLAG ? "flagged" : v === MINE ? "mine" : v === 0 ? "empty" : `${v} ${v === 1 ? "mine" : "mines"} nearby`;
  const surface = hit ? "bg-rose-500/25" : hidden ? "border border-(--border-2) bg-(--bg-3) hover:bg-(--bg-4)" : "bg-(--bg-1)";
  return (
    <button
      type="button"
      disabled={!on}
      aria-label={`${where}, ${what}`}
      onClick={() => onTap(i, v)}
      onContextMenu={(e) => {
        e.preventDefault();
        onFlag(i, v);
      }}
      className={`flex aspect-square w-full touch-manipulation items-center justify-center rounded-md text-xs font-bold tabular-nums transition-colors disabled:pointer-events-none ${surface} ${v > 0 ? NUMBER[v] : ""}`}
    >
      {v === FLAG ? <Flag size={14} className="text-(--accent)" /> : v === MINE ? <Bomb size={14} className="text-rose-400" /> : v > 0 ? v : null}
    </button>
  );
});

/** Its own leaf: a tick in the board would redraw every cell ten times a second. */
function Stopwatch({ startedAt, at, elapsed }: { startedAt: number | null; at: number; elapsed: number | null }) {
  const [ms, setMs] = useState(0);
  useEffect(() => {
    if (startedAt === null || elapsed !== null) return;
    // `at` is the server's clock when this view was made; this device's may be minutes off.
    const skew = at - Date.now();
    const timer = setInterval(() => {
      if (!document.hidden) setMs(Date.now() + skew - startedAt);
    }, 100);
    return () => clearInterval(timer);
  }, [startedAt, at, elapsed]);
  const text = elapsed !== null ? timeText(elapsed) : timeText(startedAt === null ? 0 : ms).slice(0, -1);
  return (
    <span role="timer" aria-label="Time" className="text-sm font-semibold tabular-nums text-(--bright-text)">
      {text}
    </span>
  );
}

type Progress = { seat: number; open: number; out: boolean };

export default function MinesweeperBoard({ match, view, act }: BoardProps) {
  const cols = view.cols as number;
  const safe = view.safe as number;
  const cells = view.cells as number[] | null;
  const flags = view.flags as number | null;
  const startedAt = view.startedAt as number | null;
  const elapsed = view.elapsed as number | null;
  const boom = view.boom as number | null;
  const out = view.out as boolean;
  const others = view.others as Progress[];
  const you = match.you;
  const race = match.seats.length > 1;
  const over = match.status !== "active";
  const live = you !== null && !over && !out;
  const name = (seat: number) => match.seats[seat]?.name ?? "";

  // iOS sends no contextmenu on a long-press, so touch flags through this toggle.
  const [flagMode, setFlagMode] = useState(false);
  const modeRef = useRef(false);
  const actRef = useRef(act);
  useEffect(() => {
    modeRef.current = flagMode;
    actRef.current = act;
  });

  const onTap = useCallback((i: number, v: number) => {
    if (v === HIDDEN || v === FLAG) {
      if (modeRef.current) actRef.current({ flag: i });
      else if (v === HIDDEN) actRef.current(i);
    } else actRef.current(i);
  }, []);
  const onFlag = useCallback((i: number, v: number) => {
    if (v === HIDDEN || v === FLAG) actRef.current({ flag: i });
  }, []);

  const legal = useMemo(() => new Set(view.legal as number[]), [view.legal]);

  const mine = you !== null && view.open !== null ? { seat: you, open: view.open as number, out } : null;
  const rows = [...others, ...(mine ? [mine] : [])].sort((a, b) => a.seat - b.seat);

  let headline: string;
  if (you === null) headline = over ? "Game over" : race ? "Watching the race" : "Watching a solo run";
  else if (over) {
    const cleared = (view.open as number) === safe;
    headline = cleared
      ? race || elapsed === null
        ? "You cleared the board"
        : `Cleared in ${timeText(elapsed)}`
      : boom !== null
        ? "You hit a mine"
        : out
          ? "You took too long"
          : "Game over";
  } else if (out) headline = boom !== null ? "You hit a mine and you're out of this round" : "You took too long and you're out of this round";
  else if (race) headline = "Race to clear the board";
  else headline = startedAt === null ? "Your clock starts on your first move" : "Clear every safe cell";

  const wide = cols > 9;

  return (
    <div className={`flex w-full min-w-0 flex-col gap-3 ${wide ? "max-w-5xl" : "max-w-md"}`}>
      <p className="text-center text-sm text-(--text)" aria-live="polite">
        {headline}
      </p>

      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex min-w-12 items-center gap-1.5 text-sm font-semibold tabular-nums text-(--bright-text)" aria-label="Flags left">
          <Flag size={16} aria-hidden="true" />
          {flags ?? (view.mineCount as number)}
        </span>
        <Stopwatch startedAt={startedAt} at={view.at as number} elapsed={elapsed} />
        {live ? (
          <button
            type="button"
            aria-pressed={flagMode}
            onClick={() => setFlagMode((f) => !f)}
            className={`${btnDense(flagMode ? BTN_PRIMARY : BTN_SECONDARY)} inline-flex shrink-0 touch-manipulation items-center gap-1.5 whitespace-nowrap`}
          >
            <Flag size={14} aria-hidden="true" />
            {flagMode ? "Flagging" : "Flag mode"}
          </button>
        ) : (
          <span className="min-w-12" />
        )}
      </div>

      {cells ? (
        <div className="w-full overflow-auto rounded-xl border border-(--border-4) bg-(--bg-2) p-2">
          <div className="grid select-none gap-0.5" style={{ gridTemplateColumns: `repeat(${cols}, minmax(28px, 1fr))` }}>
            {cells.map((v, i) => (
              <Cell
                key={i}
                i={i}
                v={v}
                cols={cols}
                on={live && (v === HIDDEN ? legal.has(i) : v === FLAG || v > 0)}
                hit={i === boom}
                onTap={onTap}
                onFlag={onFlag}
              />
            ))}
          </div>
        </div>
      ) : (
        <p className="rounded-xl border border-(--border-4) bg-(--bg-2) p-3 text-center text-xs text-(--text-muted)">
          The boards stay hidden until the race ends.
        </p>
      )}

      {race && (
        <ul className="flex flex-col gap-1.5">
          {rows.map((r) => {
            const pct = Math.floor((100 * r.open) / safe);
            const label = r.seat === you ? "You" : name(r.seat);
            return (
              <li key={r.seat} className="flex items-center gap-2 text-[11px]">
                <span className={`w-24 shrink-0 truncate ${r.seat === you ? "text-(--bright-text)" : "text-(--text)"}`}>{label}</span>
                <span
                  role="progressbar"
                  aria-label={`${label} progress`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={pct}
                  className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-(--bg-3)"
                >
                  <span className={`block h-full rounded-full ${r.out ? "bg-rose-500" : "bg-(--accent)"}`} style={{ width: `${pct}%` }} />
                </span>
                <span className={`w-8 shrink-0 text-right tabular-nums ${r.out ? "text-rose-400" : "text-(--text-muted)"}`}>{r.out ? "Out" : `${pct}%`}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
