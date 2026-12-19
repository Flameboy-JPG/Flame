import { useEffect, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { ArrowLeftRight, Ban, Flame, Layers, Leaf, RotateCcw, RotateCw, Star, Sun, type LucideIcon } from "lucide-react";
import { ACCENT_TAG, BTN_DANGER, BTN_PRIMARY, BTN_SECONDARY, btnDense } from "../../lib/ui";
import type { BoardProps } from "./boards";

// Faces are one number each, as the engine deals them: colour * 13 + rank for the four
// colours (rank 0-9 is the number, then Skip, Reverse, Draw 2), then the two wilds.
const SKIP = 10;
const REVERSE = 11;
const WILD = 52;
const WILD4 = 53;
const colorOf = (face: number) => (face < WILD ? Math.floor(face / 13) : -1);
const rankOf = (face: number) => (face < WILD ? face % 13 : face);

// A colour is told by its icon as well as its fill, so it reads without seeing colour.
const COLORS = ["a", "b", "c", "d"];
const FILL = ["bg-rose-500", "bg-emerald-500", "bg-amber-500", "bg-(--bright-text)"];
// --bright-text is black on the light theme, so the fourth colour's ink follows the page
// colour instead of text-black, which would vanish on it.
const INK = ["text-black", "text-black", "text-black", "text-(--bg)"];
const ICONS: LucideIcon[] = [Flame, Leaf, Sun, Star];
const COLOR_NAME = ["Flame", "Leaf", "Sun", "Star"];

type Move = { t: string; card?: number; color?: string; seat?: number };
type LogEvent = { seat: number; kind: string; face?: number; color?: number; target?: number; count?: number };

function cardName(face: number): string {
  if (face === WILD) return "Wild";
  if (face === WILD4) return "Wild Draw 4";
  const rank = rankOf(face);
  const what = rank < SKIP ? String(rank) : rank === SKIP ? "Skip" : rank === REVERSE ? "Reverse" : "Draw 2";
  return `${COLOR_NAME[colorOf(face)]} ${what}`;
}

function Glyph({ face, size, text }: { face: number; size: number; text: string }) {
  const rank = rankOf(face);
  if (rank === SKIP) return <Ban size={size} aria-hidden="true" />;
  if (rank === REVERSE) return <ArrowLeftRight size={size} aria-hidden="true" />;
  if (rank === WILD4) return <span className={`${text} font-bold leading-none`}>+4</span>;
  if (rank === WILD) return null;
  return <span className={`${text} font-bold leading-none`}>{rank === 12 ? "+2" : rank}</span>;
}

function CardFace({ face, big = false }: { face: number; big?: boolean }) {
  const color = colorOf(face);
  const size = big ? "h-28 w-20" : "h-20 w-14";
  const corner = big ? 16 : 12;
  if (color < 0)
    return (
      <span
        className={`flex shrink-0 flex-col items-center justify-between rounded-xl border border-(--text-muted)/50 bg-(--bg-4) p-1.5 text-(--bright-text) ${size}`}
      >
        <span className="flex h-3 w-full items-center text-[11px]">
          <Glyph face={face} size={corner} text="text-[11px]" />
        </span>
        <span className="grid grid-cols-2 gap-0.5" aria-hidden="true">
          {FILL.map((fill) => (
            <span key={fill} className={`rounded-sm ${fill} ${big ? "size-4" : "size-3"}`} />
          ))}
        </span>
        <span className="text-[10px] font-semibold uppercase leading-none">Wild</span>
      </span>
    );
  const Icon = ICONS[color];
  return (
    <span className={`flex shrink-0 flex-col items-center justify-between rounded-xl p-1.5 ${INK[color]} ${size} ${FILL[color]}`}>
      <span className="flex h-3 w-full items-center">
        <Glyph face={face} size={corner} text="text-[11px]" />
      </span>
      <Glyph face={face} size={big ? 32 : 22} text={big ? "text-3xl" : "text-xl"} />
      <span className="flex w-full justify-end">
        <Icon size={corner} aria-hidden="true" />
      </span>
    </span>
  );
}

/** Its own leaf: the window to catch someone closes on the browser's clock, since the
 * server only sends a fresh view when something happens. `ms` is the time left as of
 * this view; the parent keys it on the window, so a later one starts afresh. */
function CatchButton({ ms, name, onCatch }: { ms: number; name: string; onCatch: () => void }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), ms);
    return () => clearTimeout(timer);
  }, [ms]);
  if (late) return null;
  return (
    <button
      type="button"
      onClick={onCatch}
      aria-label={`Catch ${name}, who didn't call last card`}
      title={`Catch ${name}, who didn't call last card`}
      className={`${btnDense(BTN_DANGER)} shrink-0`}
    >
      Catch
    </button>
  );
}

export default function LastCardBoard({ match, view, act }: BoardProps) {
  const still = useReducedMotion();
  const [pick, setPick] = useState<{ card: number; pile: number } | null>(null);

  const hand = view.hand as number[];
  const counts = view.counts as number[];
  const called = view.called as boolean[];
  const gone = view.gone as boolean[];
  const catchMs = view.catchMs as number[];
  const catchId = view.catchId as number[];
  const log = view.log as LogEvent[];
  const legal = view.legal as Move[];
  const top = view.top as number;
  const color = view.color as number;
  const turn = view.turn as number;
  const dir = view.dir as number;
  const pile = view.pile as number;
  const deck = view.deck as number;
  const drawn = view.drawn as boolean;

  const live = match.status === "active";
  const you = match.you;
  const mine = live && you === turn;
  const name = (seat: number) => (seat === you ? "You" : (match.seats[seat]?.name ?? ""));
  const can = (t: string) => legal.some((m) => m.t === t);
  const playable = new Set(legal.filter((m) => m.t === "play").map((m) => m.card));
  const catching = new Set(legal.filter((m) => m.t === "catch").map((m) => m.seat));
  // A pick left over from a turn that has moved on (the clock ran out) is not shown again.
  const picked = pick && pick.pile === pile && legal.some((m) => m.t === "play" && m.card === pick.card && m.color) ? pick : null;
  const NowIcon = ICONS[color];

  // Next to play first, so the row reads in the direction the table is going.
  const n = counts.length;
  const others =
    you === null
      ? Array.from({ length: n }, (_, i) => i)
      : Array.from({ length: n - 1 }, (_, k) => (((you + dir * (k + 1)) % n) + n) % n);
  const order = hand
    .map((face, card) => ({ face, card }))
    .sort((a, b) => {
      const ca = colorOf(a.face) < 0 ? 4 : colorOf(a.face);
      const cb = colorOf(b.face) < 0 ? 4 : colorOf(b.face);
      return ca - cb || rankOf(a.face) - rankOf(b.face);
    });

  const tapCard = (card: number, face: number) => {
    if (face >= WILD) setPick({ card, pile });
    else {
      const move = legal.find((m) => m.t === "play" && m.card === card);
      if (move) act(move);
    }
  };

  const sentence = (e: LogEvent) => {
    const who = name(e.seat);
    switch (e.kind) {
      case "play":
        return `${who} played ${cardName(e.face ?? 0)}${(e.face ?? 0) >= WILD ? `, now ${COLOR_NAME[e.color ?? 0]}` : ""}`;
      case "draw":
        return `${who} drew ${e.count === 1 ? "a card" : `${e.count} cards`}`;
      case "pass":
        return `${who} passed`;
      case "call":
        return `${who} called Last card!`;
      case "catch":
        return `${who} caught ${e.target === you ? "you" : name(e.target ?? 0)} without a call, +${e.count}`;
      default:
        return `${who} left`;
    }
  };

  return (
    <div className="flex w-full max-w-md flex-col gap-3">
      <div aria-live="polite" className="flex min-h-9 flex-col items-center justify-center gap-0.5">
        {live && (
          <>
            <p className="flex items-center gap-2 text-sm text-(--text)">
              {mine ? "Your turn" : `${name(turn)}'s turn`}
              <span className="flex items-center gap-1 text-[11px] text-(--text-muted)">
                {dir === 1 ? <RotateCw size={12} aria-hidden="true" /> : <RotateCcw size={12} aria-hidden="true" />}
                {dir === 1 ? "Clockwise" : "Counter-clockwise"}
              </span>
            </p>
            {mine && (
              <p className="text-xs text-(--text-muted)">
                {drawn ? "Play the card you drew if it fits, or pass" : can("pass") ? "Nothing left to draw. Play or pass" : "Match the colour or number, or draw"}
              </p>
            )}
          </>
        )}
      </div>

      <div className="flex flex-wrap gap-1.5">
        {others.map((seat) => (
          <div
            key={seat}
            className={`flex min-w-0 items-center gap-1.5 rounded-lg border bg-(--bg-2) px-2 py-1 text-xs ${live && turn === seat ? "border-(--border-2)" : "border-(--border-4)"} ${gone[seat] ? "opacity-50" : ""}`}
          >
            <span className="max-w-24 truncate text-(--bright-text)">{name(seat)}</span>
            {gone[seat] ? (
              <span className="shrink-0 text-[11px] text-(--text-muted)">left</span>
            ) : (
              <span className="flex shrink-0 items-center gap-1 text-(--text-muted)" aria-label={`${counts[seat]} cards`} title={`${counts[seat]} cards`}>
                <Layers size={12} aria-hidden="true" />
                <span className="font-semibold tabular-nums text-(--bright-text)">{counts[seat]}</span>
              </span>
            )}
            {called[seat] && counts[seat] === 1 && <span className={`${ACCENT_TAG} shrink-0`}>Last card!</span>}
            {catching.has(seat) && (
              <CatchButton key={catchId[seat]} ms={catchMs[seat]} name={name(seat)} onCatch={() => act({ t: "catch", seat })} />
            )}
          </div>
        ))}
      </div>

      <div className="flex items-center justify-center gap-4 rounded-xl border border-(--border-4) bg-(--bg-2) p-3">
        <button
          type="button"
          disabled={!can("draw")}
          onClick={() => act({ t: "draw" })}
          aria-label={`Draw a card, ${deck} left in the deck`}
          title={`Draw a card, ${deck} left in the deck`}
          className="flex h-28 w-20 shrink-0 flex-col items-center justify-center gap-1 rounded-xl border border-(--border-4) bg-(--bg-3) text-(--text) transition-colors hover:bg-(--bg-4) disabled:opacity-50 disabled:pointer-events-none"
        >
          <Layers size={20} aria-hidden="true" />
          <span className="text-xs font-semibold">Draw</span>
          <span className="text-[11px] tabular-nums text-(--text-muted)">{deck}</span>
        </button>
        <div className="flex flex-col items-center gap-1.5">
          <motion.div
            key={`${top}-${pile}`}
            initial={still ? false : { scale: 0.8, opacity: 0, y: -12 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            transition={{ type: "spring", duration: 0.4, bounce: 0.2 }}
            role="img"
            aria-label={`Top card: ${cardName(top)}`}
          >
            <CardFace face={top} big />
          </motion.div>
          <span className="flex items-center gap-1.5 text-[11px] text-(--text-muted)">
            <span className={`flex size-4 items-center justify-center rounded-full ${INK[color]} ${FILL[color]}`} aria-hidden="true">
              <NowIcon size={10} />
            </span>
            Play {COLOR_NAME[color]}
          </span>
        </div>
      </div>

      <div className="flex min-h-9 flex-wrap items-center justify-center gap-2">
        {can("call") && (
          <button type="button" onClick={() => act({ t: "call" })} className={BTN_PRIMARY}>
            Last card!
          </button>
        )}
        {can("pass") && (
          <button type="button" onClick={() => act({ t: "pass" })} className={BTN_SECONDARY}>
            Pass
          </button>
        )}
      </div>

      {picked && (
        <div role="group" aria-label="Pick a colour for your wild" className="flex flex-col items-center gap-1.5">
          <p className="text-xs text-(--text-muted)">Pick a colour</p>
          <div className="grid w-full grid-cols-4 gap-1.5">
            {COLORS.map((c, i) => {
              const Icon = ICONS[i];
              return (
                <button
                  key={c}
                  type="button"
                  onClick={() => {
                    setPick(null);
                    act({ t: "play", card: picked.card, color: c });
                  }}
                  aria-label={`Name ${COLOR_NAME[i]}`}
                  title={`Name ${COLOR_NAME[i]}`}
                  className={`flex h-14 flex-col items-center justify-center gap-1 rounded-xl text-[11px] font-semibold transition hover:brightness-110 ${INK[i]} ${FILL[i]}`}
                >
                  <Icon size={16} aria-hidden="true" />
                  {COLOR_NAME[i]}
                </button>
              );
            })}
          </div>
          <button type="button" onClick={() => setPick(null)} className={btnDense(BTN_SECONDARY)}>
            Cancel
          </button>
        </div>
      )}

      {you !== null && (
        <section aria-label="Your hand" className="flex flex-col gap-1.5">
          <h3 className="text-[11px] text-(--text-muted)">Your hand, {hand.length === 1 ? "1 card" : `${hand.length} cards`}</h3>
          <div className="flex max-w-full gap-2 overflow-x-auto rounded-xl border border-(--border-4) bg-(--bg-2) p-2">
            {order.map(({ face, card }) => {
              const ok = playable.has(card);
              return (
                <button
                  key={card}
                  type="button"
                  disabled={!ok}
                  onClick={() => tapCard(card, face)}
                  aria-label={ok ? `Play ${cardName(face)}` : cardName(face)}
                  title={cardName(face)}
                  className={`shrink-0 rounded-xl disabled:pointer-events-none ${ok ? "ring-2 ring-(--accent) ring-offset-2 ring-offset-(--bg-2)" : mine ? "opacity-50" : ""}`}
                >
                  <CardFace face={face} />
                </button>
              );
            })}
            {!hand.length && <p className="p-2 text-xs text-(--text-muted)">No cards</p>}
          </div>
        </section>
      )}

      {log.length > 0 && (
        <ul className="flex flex-col gap-0.5 text-[11px] text-(--text-muted)">
          {log.slice(-3).map((e, i) => (
            <li key={i} className="truncate">
              {sentence(e)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
