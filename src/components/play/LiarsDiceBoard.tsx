import { useState } from "react";
import { Minus, Plus } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { BTN_DANGER, BTN_PRIMARY, BTN_SECONDARY, CARD, btnCta } from "../../lib/ui";
import type { BoardProps } from "./boards";

type Bid = { qty: number; face: number; by: number };
type BidMove = { t: "bid"; qty: number; face: number };
type Move = BidMove | { t: "liar" } | { t: "next" };
type Reveal = { caller: number; loser: number; total: number; dice: number[][]; next: number | null };

const PIPS = [[], [4], [0, 8], [0, 4, 8], [0, 2, 6, 8], [0, 2, 4, 6, 8], [0, 2, 3, 5, 6, 8]];
const FACE = ["", "one", "two", "three", "four", "five", "six"];
const plural = (face: number, n: number) => (n === 1 ? FACE[face] : face === 6 ? "sixes" : `${FACE[face]}s`);

function Die({ face, className = "" }: { face: number; className?: string }) {
  return (
    // An svg because % padding reads the parent's width, which squashed the pips out of a small die in a row.
    <span aria-hidden="true" className={`block shrink-0 rounded-lg bg-(--bright-text) text-(--bg) ${className}`}>
      <svg viewBox="0 0 24 24" fill="currentColor" className="size-full">
        {PIPS[face].map((i) => (
          <circle key={i} cx={6 + (i % 3) * 6} cy={6 + Math.floor(i / 3) * 6} r={2.2} />
        ))}
      </svg>
    </span>
  );
}

function Picker({ bids, total, call, act }: { bids: BidMove[]; total: number; call: boolean; act: (input: unknown) => void }) {
  const faces = [2, 3, 4, 5, 6].filter((f) => bids.some((b) => b.face === f));
  const low = (f: number) => Math.min(...bids.filter((b) => b.face === f).map((b) => b.qty));
  const first = bids.reduce((a, b) => (b.qty < a.qty || (b.qty === a.qty && b.face < a.face) ? b : a), bids[0] ?? { t: "bid", qty: 1, face: 2 });
  const [pick, setPick] = useState({ qty: first.qty, face: first.face });
  const face = pick.face;
  // The legal list only names a few quantities per face; the stepper reaches the rest.
  const qty = bids.length ? Math.min(Math.max(pick.qty, low(face)), total) : 0;

  return (
    <div className={`${CARD} flex flex-col gap-3`}>
      {bids.length > 0 && (
        <>
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-(--text-muted)">How many</span>
            <div className="flex items-center gap-3">
              <button
                type="button"
                disabled={qty <= low(face)}
                onClick={() => setPick({ face, qty: qty - 1 })}
                aria-label="Fewer dice"
                title="Fewer dice"
                className={`${BTN_SECONDARY} flex items-center justify-center`}
              >
                <Minus size={16} />
              </button>
              <span className="min-w-8 text-center text-xl font-bold text-(--bright-text)">{qty}</span>
              <button
                type="button"
                disabled={qty >= total}
                onClick={() => setPick({ face, qty: qty + 1 })}
                aria-label="More dice"
                title="More dice"
                className={`${BTN_SECONDARY} flex items-center justify-center`}
              >
                <Plus size={16} />
              </button>
            </div>
          </div>
          <div role="group" aria-label="Face to bid on" className="grid grid-cols-5 gap-2">
            {[2, 3, 4, 5, 6].map((f) => (
              <button
                key={f}
                type="button"
                disabled={!faces.includes(f)}
                aria-pressed={f === face}
                aria-label={plural(f, 2)}
                title={plural(f, 2)}
                onClick={() => setPick({ face: f, qty })}
                className={`aspect-square rounded-xl p-0.5 ring-2 transition-colors disabled:opacity-50 disabled:pointer-events-none ${f === face ? "ring-(--accent)" : "ring-transparent hover:ring-(--border-2)"}`}
              >
                <Die face={f} className="size-full" />
              </button>
            ))}
          </div>
        </>
      )}
      <div className="flex gap-2">
        {call && (
          <button type="button" onClick={() => act({ t: "liar" })} className={`${btnCta(BTN_DANGER)} flex-1`}>
            Call liar
          </button>
        )}
        {bids.length > 0 && (
          <button type="button" onClick={() => act({ t: "bid", qty, face })} className={`${btnCta(BTN_PRIMARY)} flex-1`}>
            Bid {qty} {plural(face, qty)}
          </button>
        )}
      </div>
    </div>
  );
}

export default function LiarsDiceBoard({ match, view, act }: BoardProps) {
  const still = useReducedMotion();
  const counts = view.counts as number[];
  const turn = view.turn as number | null;
  const bid = view.bid as Bid | null;
  const mine = view.mine as number[] | null;
  const reveal = view.reveal as Reveal | null;
  const round = view.round as number;
  const legal = view.legal as Move[];
  const live = match.status === "active";
  const you = match.you;

  const name = (seat: number) => match.seats[seat]?.name ?? "";
  const who = (seat: number, cap = false) => (seat === you ? (cap ? "You" : "you") : name(seat));
  const verb = (seat: number, you1: string, they: string) => (seat === you ? you1 : they);
  // Ones are wild, so they count whatever face was bid.
  const counted = (d: number) => bid !== null && (d === bid.face || d === 1);

  let status = "";
  if (reveal && bid) {
    status = `${who(reveal.caller, true)} called liar on ${bid.by === you ? "your" : `${name(bid.by)}'s`} bid of ${bid.qty} ${plural(bid.face, bid.qty)}. ${reveal.total} counted, ones included, so ${who(reveal.loser)} ${verb(reveal.loser, "lose", "loses")} a die.`;
    if (!counts[reveal.loser]) status += ` ${who(reveal.loser, true)} ${verb(reveal.loser, "are", "is")} out.`;
    if (live && reveal.next !== null) status += ` ${who(reveal.next, true)} ${verb(reveal.next, "start", "starts")} the next round.`;
  } else if (live && turn !== null) {
    const out = you !== null && !counts[you] ? "You're out. " : "";
    status = turn === you ? (bid ? "Your turn: raise the bid or call liar" : "Your turn: open the bidding") : `${out}${name(turn)}'s turn`;
  }

  const bids = legal.filter((m): m is BidMove => m.t === "bid");
  const canCall = legal.some((m) => m.t === "liar");
  const canNext = legal.some((m) => m.t === "next");

  return (
    <div className="flex w-full max-w-md flex-col gap-3">
      <p className="text-center text-sm text-(--text)" aria-live="polite">
        {status}
      </p>

      <div className={`${CARD} flex items-center justify-between gap-3`}>
        <div className="min-w-0">
          <p className="text-[10px] uppercase tracking-wide text-(--text-muted)">Current bid</p>
          <p className="truncate text-xs text-(--text)">{bid ? `by ${who(bid.by)}` : "No bid yet"}</p>
        </div>
        {bid && (
          <div className="flex shrink-0 items-center gap-2" role="img" aria-label={`${bid.qty} ${plural(bid.face, bid.qty)}`}>
            <span className="text-xl font-bold text-(--bright-text)">{bid.qty}</span>
            <span className="text-sm text-(--text-muted)">×</span>
            <Die face={bid.face} className="size-9" />
          </div>
        )}
      </div>

      <ul className={`${CARD} flex flex-col gap-1`} aria-label="Dice on the table">
        {counts.map((c, seat) => {
          const shown = reveal ? reveal.dice[seat] : null;
          const lost = reveal?.loser === seat;
          return (
            <li key={seat} className={`flex items-center gap-2 rounded-lg px-1.5 py-1 ${turn === seat ? "bg-(--bg-3)" : ""}`}>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs text-(--bright-text)">{name(seat)}</span>
                <span className="block text-[11px] text-(--text-muted)">
                  {c ? `${c} ${c === 1 ? "die" : "dice"}` : "Out"}
                  {lost && <span className="text-rose-400">{c ? " · lost one" : " · lost the last"}</span>}
                </span>
              </span>
              <span
                className="flex shrink-0 gap-1.5"
                role="img"
                aria-label={shown ? `${name(seat)}'s dice: ${shown.map((d) => FACE[d]).join(", ") || "none"}` : `${c} hidden ${c === 1 ? "die" : "dice"}`}
              >
                {shown
                  ? shown.map((d, i) => <Die key={i} face={d} className={`size-7 ${counted(d) ? "ring-2 ring-emerald-500" : "opacity-40"}`} />)
                  : Array.from({ length: c }, (_, i) => <span key={i} aria-hidden="true" className="size-7 rounded-lg border border-(--border-4) bg-(--bg-4)" />)}
              </span>
            </li>
          );
        })}
      </ul>

      {mine && mine.length > 0 && (
        <div className={CARD}>
          <p className="mb-2 text-[10px] uppercase tracking-wide text-(--text-muted)">Your dice</p>
          <div className="flex justify-center gap-2" role="img" aria-label={`Your dice: ${mine.map((d) => FACE[d]).join(", ")}`}>
            {[...mine]
              .sort((a, b) => a - b)
              .map((d, i) => (
                <motion.span
                  key={`${round}-${i}`}
                  initial={still ? false : { scale: 0.6, opacity: 0, rotate: -20 }}
                  animate={{ scale: 1, opacity: 1, rotate: 0 }}
                  transition={{ type: "spring", duration: 0.4, bounce: 0.25, delay: i * 0.04 }}
                  className="size-12"
                >
                  <Die face={d} className={`size-full ${reveal && !counted(d) ? "opacity-40" : ""} ${reveal && counted(d) ? "ring-2 ring-emerald-500" : ""}`} />
                </motion.span>
              ))}
          </div>
        </div>
      )}

      {canNext && (
        <button type="button" onClick={() => act({ t: "next" })} className={btnCta(BTN_SECONDARY)}>
          Next round
        </button>
      )}
      {live && reveal && !canNext && you !== null && counts[you] > 0 && <p className="text-center text-xs text-(--text-muted)">Waiting for the others</p>}
      {(bids.length > 0 || canCall) && <Picker key={`${round}:${bid?.qty}:${bid?.face}`} bids={bids} total={counts.reduce((a, b) => a + b, 0)} call={canCall} act={act} />}
    </div>
  );
}
