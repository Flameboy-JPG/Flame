import { Fragment, useState, type ReactNode } from "react";
import { RotateCw, Shuffle, Trash2, X } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { BTN_PRIMARY, BTN_SECONDARY } from "../../lib/ui";
import type { BoardProps } from "./boards";

const SIZE = 10;
const LETTERS = "ABCDEFGHIJ";

/** One seat's side of the sea, as the server tells it: the other seat's shots at it, and
 * the ships it has sunk. `ships` is only there for its owner, or when the game is over. */
type Water = { hits: number[]; misses: number[]; sunk: number[][]; ships: number[][] | null; last: number | null };
type Last = { by: number; cell: number; hit: boolean; sunk: number | null } | null;
type Ship = { cell: number; across: boolean };
type Tap = { verb: string; cells: Set<number>; on: (cell: number) => void };
type Square = { cell: number; fill: string; mark: "hit" | "miss" | null; solid: boolean; fresh: boolean; ring: boolean; label: string; tap?: () => void };

const coord = (cell: number) => `${LETTERS[cell % SIZE]}${Math.floor(cell / SIZE) + 1}`;
const shipFill = (seat: number) => (seat === 0 ? "bg-(--accent)" : "bg-(--bright-text)");
// Every other ship is a shade lighter, so two ships side by side don't read as one.
const hullFill = (seat: number, ship: number) => (ship % 2 === 0 ? shipFill(seat) : seat === 0 ? "bg-(--accent)/60" : "bg-(--bright-text)/60");
const spans = (len: number, { cell, across }: Ship) => Array.from({ length: len }, (_, i) => cell + (across ? i : i * SIZE));
/** The server checks a layout again; this only decides whether a tap moves the draft. */
const fits = (len: number, ship: Ship, taken: Set<number>) =>
  (ship.across ? (ship.cell % SIZE) + len <= SIZE : Math.floor(ship.cell / SIZE) + len <= SIZE) && spans(len, ship).every((c) => !taken.has(c));

const SAY = { sunk: "sunk ship", hit: "hit", miss: "miss", ship: "ship", water: "open water" };

function squares(w: Water, owner: number, ring: Set<number>, tap?: Tap): Square[] {
  const ships = new Map<number, number>();
  w.ships?.forEach((list, i) => list.forEach((c) => ships.set(c, i)));
  const hits = new Set(w.hits);
  const misses = new Set(w.misses);
  const sunk = new Set(w.sunk.flat());
  return Array.from({ length: SIZE * SIZE }, (_, cell) => {
    const hit = hits.has(cell);
    const solid = ships.has(cell) || sunk.has(cell);
    const kind = hit ? (sunk.has(cell) ? "sunk" : "hit") : misses.has(cell) ? "miss" : ships.has(cell) ? "ship" : "water";
    const tappable = tap?.cells.has(cell) ?? false;
    let fill = "bg-(--bg-3)";
    if (hit) fill = solid ? "bg-rose-500" : "border border-rose-500/60 bg-rose-500/25";
    else if (ships.has(cell)) fill = hullFill(owner, ships.get(cell)!);
    else if (tappable) fill = "bg-(--bg-3) transition-colors hover:bg-(--bg-4)";
    return {
      cell,
      fill,
      mark: hit ? "hit" : misses.has(cell) ? "miss" : null,
      solid,
      fresh: cell === w.last,
      ring: ring.has(cell),
      label: tappable ? `${tap!.verb} ${coord(cell)}` : `${coord(cell)}: ${SAY[kind]}`,
      tap: tappable ? () => tap!.on(cell) : undefined,
    };
  });
}

function Sea({ cells, label, glow }: { cells: Square[]; label: string; glow: boolean }) {
  const still = useReducedMotion();
  return (
    <div
      role="group"
      aria-label={label}
      className={`grid grid-cols-[auto_repeat(10,minmax(0,1fr))] gap-0.5 rounded-xl border bg-(--bg-2) p-1.5 transition-colors ${glow ? "border-(--accent)" : "border-(--border-4)"}`}
    >
      <span />
      {[...LETTERS].map((l) => (
        <span key={l} className="text-center text-[10px] text-(--text-muted)" aria-hidden="true">
          {l}
        </span>
      ))}
      {Array.from({ length: SIZE }, (_, r) => (
        <Fragment key={r}>
          <span className="flex items-center justify-end pr-1 text-[10px] text-(--text-muted)" aria-hidden="true">
            {r + 1}
          </span>
          {cells.slice(r * SIZE, r * SIZE + SIZE).map((sq) => (
            <button
              key={sq.cell}
              type="button"
              disabled={!sq.tap}
              onClick={sq.tap}
              aria-label={sq.label}
              className={`flex aspect-square items-center justify-center rounded ${sq.fill} ${sq.ring ? "ring-2 ring-inset ring-(--accent)" : ""} disabled:pointer-events-none`}
            >
              {sq.mark && (
                <motion.span
                  initial={still || !sq.fresh ? false : { scale: 0.3, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  transition={{ type: "spring", duration: 0.35, bounce: 0.3 }}
                  className="flex items-center justify-center"
                >
                  {sq.mark === "hit" ? (
                    <X size={14} className={sq.solid ? "text-white" : "text-rose-400"} aria-hidden="true" />
                  ) : (
                    <span className="size-1.5 rounded-full bg-(--text-muted)" />
                  )}
                </motion.span>
              )}
            </button>
          ))}
        </Fragment>
      ))}
    </div>
  );
}

/** Every length in the fleet, with the sunk ones struck through. */
function Tally({ lengths, sunk }: { lengths: number[]; sunk: number[][] }) {
  const down = sunk.map((s) => s.length);
  return (
    <p className="flex shrink-0 items-center gap-1.5 text-[11px] text-(--text-muted)">
      {lengths.map((len, i) => {
        const at = down.indexOf(len);
        if (at >= 0) down.splice(at, 1);
        return (
          <span key={i} className={at >= 0 ? "line-through" : "font-semibold text-(--text)"}>
            {len}
            {at >= 0 && <span className="sr-only"> sunk</span>}
          </span>
        );
      })}
    </p>
  );
}

function Status({ lead, dot, note }: { lead: string; dot?: number | null; note?: string }) {
  return (
    <div className="flex flex-col items-center gap-0.5 text-center" aria-live="polite">
      {lead && (
        <p className="flex items-center justify-center gap-2 text-sm text-(--text)">
          {dot !== null && dot !== undefined && <span className={`size-3 rounded-full ${shipFill(dot)}`} aria-hidden="true" />}
          {lead}
        </p>
      )}
      {note && <p className="text-xs text-(--text-muted)">{note}</p>}
    </div>
  );
}

function Placement({ you, lengths, water, status, act }: { you: number; lengths: number[]; water: Water; status: ReactNode; act: BoardProps["act"] }) {
  const [draft, setDraft] = useState<(Ship | null)[]>(() => lengths.map(() => null));
  const [pick, setPick] = useState<number | null>(0);
  const [across, setAcross] = useState(true);
  const [note, setNote] = useState("");

  const taken = (skip: number | null) => new Set(draft.flatMap((s, i) => (s && i !== skip ? spans(lengths[i], s) : [])));
  const tap = (cell: number) => {
    if (pick === null) {
      const at = draft.findIndex((s, i) => s && spans(lengths[i], s).includes(cell));
      if (at >= 0) setPick(at);
      return;
    }
    const ship = { cell, across };
    if (!fits(lengths[pick], ship, taken(pick))) {
      setNote("That ship doesn't fit there");
      return;
    }
    const next = draft.map((s, i) => (i === pick ? ship : s));
    setDraft(next);
    setNote("");
    const free = next.findIndex((s) => !s);
    setPick(free >= 0 ? free : null);
  };

  const placed = draft.map((s, i) => (s ? spans(lengths[i], s) : []));
  const marked = new Set(pick !== null && draft[pick] ? spans(lengths[pick], draft[pick]) : []);
  const cells = squares({ ...water, ships: placed }, you, marked, {
    verb: "Place ship at",
    cells: new Set(Array.from({ length: SIZE * SIZE }, (_, c) => c)),
    on: tap,
  });
  const done = draft.every(Boolean);
  const button = `${BTN_SECONDARY} flex items-center gap-1.5`;

  return (
    <div className="flex w-full max-w-md flex-col gap-3">
      {status}
      <p className="text-center text-xs text-(--text-muted)">
        {pick === null
          ? "Tap a ship to move it, or get ready."
          : `Tap the grid to put the ${lengths[pick]}-long ship's first square there.`}
      </p>
      {note && <p className="text-center text-xs text-amber-400">{note}</p>}
      <Sea cells={cells} label="Your fleet" glow />
      <div role="group" aria-label="Your ships" className="flex flex-wrap items-start gap-2">
        {lengths.map((len, i) => (
          <button
            key={i}
            type="button"
            aria-pressed={pick === i}
            aria-label={`${len}-long ship${draft[i] ? ", placed" : ""}`}
            onClick={() => setPick(i)}
            className={`rounded-lg border bg-(--bg-2) p-2 transition-colors hover:bg-(--bg-3) ${pick === i ? "border-(--accent)" : "border-(--border-4)"}`}
          >
            <span className={`flex gap-0.5 ${across ? "flex-row" : "flex-col"}`}>
              {Array.from({ length: len }, (_, k) => (
                <span key={k} className={`size-3 rounded ${draft[i] ? "bg-(--text-muted)" : hullFill(you, i)}`} />
              ))}
            </span>
          </button>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => setAcross(!across)} aria-label={`Rotate (now ${across ? "across" : "down"})`} className={button}>
          <RotateCw size={14} />
          Rotate
        </button>
        <button
          type="button"
          onClick={() => {
            setDraft(lengths.map(() => null));
            setPick(0);
            setNote("");
          }}
          className={button}
        >
          <Trash2 size={14} />
          Clear
        </button>
        <button type="button" onClick={() => act({ t: "auto" })} className={button}>
          <Shuffle size={14} />
          Shuffle
        </button>
        <button type="button" disabled={!done} onClick={() => act({ t: "place", ships: draft })} className={`${BTN_PRIMARY} ml-auto`}>
          Ready
        </button>
      </div>
      <p className="text-[11px] text-(--text-muted)">Shuffle lays a random fleet and gets you ready straight away.</p>
    </div>
  );
}

function told(last: Last, you: number | null, name: (seat: number) => string): string {
  if (!last) return "";
  const mine = last.by === you;
  const whose = mine ? "their" : you === null ? `${name(1 - last.by)}'s` : "your";
  const what = last.sunk ? `sank ${whose} ${last.sunk}-long ship` : last.hit ? `hit ${whose} ship` : "missed";
  return `${mine ? "You" : name(last.by)} ${what} at ${coord(last.cell)}`;
}

export default function SeaBattleBoard({ match, view, act }: BoardProps) {
  const waters = view.waters as Water[];
  const lengths = view.lengths as number[];
  const ready = view.ready as boolean[];
  const aim = new Set((view.legal as { t: string; cell?: number }[]).flatMap((m) => (m.t === "shot" && m.cell !== undefined ? [m.cell] : [])));
  const turn = view.turn as number | null;
  const last = view.last as Last;
  const you = match.you;
  const live = match.status === "active";
  const name = (seat: number) => match.seats[seat]?.name ?? "";
  const placing = view.phase === "place" && live;

  let lead = "";
  if (live && placing) {
    if (you === null) lead = [0, 1].map((s) => `${name(s)} ${ready[s] ? "is ready" : "is placing"}`).join(", ");
    else lead = ready[you] ? `Fleet placed. Waiting for ${name(1 - you)}` : "Place your fleet";
  } else if (live && turn !== null) {
    lead = turn === you ? "Your turn: fire at their waters" : `${name(turn)}'s turn`;
  }
  const status = <Status lead={lead} dot={live && !placing ? turn : null} note={placing ? "" : told(last, you, name)} />;

  if (placing && you !== null && !ready[you]) return <Placement you={you} lengths={lengths} water={waters[you]} status={status} act={act} />;

  // The grid you fire into comes first, because it is the one a thumb needs; a spectator
  // sees seat 0 then seat 1.
  const order = you === null ? [0, 1] : [1 - you, you];
  const grids = placing ? order.filter((o) => o === you) : order;

  return (
    <div className="flex w-full max-w-md flex-col gap-3 lg:max-w-3xl">
      {status}
      <div className="flex flex-col gap-4 lg:flex-row">
        {grids.map((o) => {
          const w = waters[o];
          const target = aim.size > 0 && o === (you === null ? -1 : 1 - you);
          const ring = new Set(w.last === null ? [] : [w.last]);
          const cells = squares(w, o, ring, target ? { verb: "Fire at", cells: aim, on: (cell) => act({ t: "shot", cell }) } : undefined);
          const title = o === you ? "Your fleet" : `${name(o)}'s fleet`;
          return (
            <section key={o} className="flex min-w-0 flex-1 flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-(--bright-text)">
                  <span className={`size-2.5 shrink-0 rounded-full ${shipFill(o)}`} aria-hidden="true" />
                  <span className="truncate">{title}</span>
                </h3>
                {!placing && <Tally lengths={lengths} sunk={w.sunk} />}
              </div>
              <Sea cells={cells} label={title} glow={target} />
            </section>
          );
        })}
      </div>
    </div>
  );
}
