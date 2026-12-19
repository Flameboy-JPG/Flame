import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { motion } from "motion/react";
import {
  ArrowDown,
  ArrowUp,
  Bomb,
  Circle,
  CircleDot,
  Club,
  Coins,
  Crown,
  Diamond,
  Dices,
  Disc3,
  Flag,
  Gem,
  Grid3x3,
  Hand,
  HandFist,
  Heart,
  LayoutGrid,
  Rocket,
  Scissors,
  SkipForward,
  Spade,
  Swords,
  Target,
  Triangle,
  X,
  type LucideIcon,
} from "lucide-react";
import { useVisiblePoll } from "../hooks/useVisiblePoll";
import { BTN_DANGER, BTN_PRIMARY, btnDense } from "../lib/ui";

type Game =
  | "blackjack"
  | "mines"
  | "crash"
  | "dice"
  | "limbo"
  | "roulette"
  | "plinko"
  | "hilo"
  | "keno"
  | "c4"
  | "ttt"
  | "rps"
  | "duel"
  | "ms";

interface Player {
  id: string;
  name: string;
}

interface Bettor extends Player {
  bet: number;
  auto?: number;
  cash?: number;
  payout?: number;
}

/** The public card view the server writes to messages.casino_json. One flat
 * shape; each game reads only its own optional fields. */
interface CasinoView {
  game: Game;
  status: string;
  ownerId: string;
  ownerName: string;
  bet: number;
  payMult?: number;
  payout?: number;
  at: number;
  deadlineAt?: number;
  players?: [Player, Player | null];
  pot?: number;
  turn?: 1 | 2;
  winner?: 0 | 1 | 2;
  line?: number[];
  board?: number[];
  player?: string[];
  dealer?: string[];
  pTotal?: number;
  dTotal?: number;
  canDouble?: boolean;
  revealed?: number[];
  mines?: number[];
  hit?: number;
  mineCount?: number;
  mult?: number;
  next?: number;
  bettingEndsAt?: number;
  startedAt?: number;
  growth?: number;
  /** [from, kept] bands from the server; see TAX_BANDS in server/lib/casino.ts. */
  tax?: [number, number][];
  bettors?: Bettor[];
  crashAt?: number;
  dir?: "over" | "under";
  target?: number;
  roll?: number;
  chance?: number;
  result?: number;
  pick?: string;
  pocket?: number;
  color?: "red" | "black" | "green";
  rows?: number;
  risk?: string;
  path?: number[] | number;
  slot?: number;
  table?: number[];
  round?: number;
  score?: [number, number];
  locked?: [boolean, boolean];
  last?: { picks: [string, string]; winner: 0 | 1 | 2 };
  coin?: string;
  cards?: string[];
  bets?: number;
  hi?: { mult: number; chance: number };
  lo?: { mult: number; chance: number };
  lost?: boolean;
  picks?: number[];
  drawn?: number[];
  hits?: number;
  cols?: number;
  safe?: number;
  start?: number;
  progress?: [number, number];
  endsAt?: number;
  boards?: [number[], number[]];
  end?: "clear" | "boom" | "idle" | "time";
  boom?: { slot: 1 | 2; cell: number };
}

/** A minesweeper player's own board. Only ever in the reply to their own request,
 * never in the broadcast card, since both seats race on the same mines. */
interface MsPrivate {
  slot: 1 | 2;
  cells: number[];
  flags: number;
  idleAt?: number;
}

type ActReply = { casinoJson: string; view?: MsPrivate };
type Act = (action: string, extra?: { index?: number; pick?: string }) => Promise<ActReply | null>;

interface GameProps {
  v: CasinoView;
  meId: string | null | undefined;
  busy: boolean;
  act: Act;
  messageId: number;
  authHeaders: Record<string, string>;
}

const GAMES: Record<Game, [string, LucideIcon]> = {
  blackjack: ["Blackjack", Spade],
  mines: ["Mines", Bomb],
  crash: ["Crash", Rocket],
  dice: ["Dice", Dices],
  limbo: ["Limbo", Target],
  roulette: ["Roulette", Disc3],
  plinko: ["Plinko", Triangle],
  hilo: ["Hi-lo", ArrowUp],
  keno: ["Keno", LayoutGrid],
  c4: ["Connect 4", CircleDot],
  ttt: ["Tic-tac-toe", Grid3x3],
  rps: ["Rock Paper Scissors", Scissors],
  duel: ["Coinflip duel", Swords],
  ms: ["Minesweeper", Flag],
};

const ONE_V_ONE = new Set<Game>(["c4", "ttt", "rps", "duel", "ms"]);

// The secondary recipe a step up the ladder: the card is --bg-2, so the page
// version would be the card's own color.
const BTN =
  "h-8 px-3 rounded-lg bg-(--bg-3) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--bg-4) transition-colors disabled:opacity-50 disabled:pointer-events-none";
const PRIMARY = btnDense(BTN_PRIMARY);
const DANGER = btnDense(BTN_DANGER);

function parse(json: string): CasinoView | null {
  try {
    const v = JSON.parse(json) as CasinoView;
    return v && Object.hasOwn(GAMES, v.game) ? v : null;
  } catch {
    return null;
  }
}

/** Rounded down, never up: payouts floor, so showing 2.78× for a 2.775× bet
 * would advertise more than it pays. The epsilon absorbs float noise like
 * 2.775 * 1000 = 2774.9999999999995. */
const floorTo = (m: number, places: number) =>
  Math.floor(m * 10 ** places + 1e-9) / 10 ** places;

const fmtX = (m: number) => `${floorTo(m, 3)}×`;

const crashMult = (startedAt: number, growth: number, now: number) =>
  Math.min(1000, Math.exp(growth * Math.max(0, now - startedAt)));

/** Mirrors taxedMult() in server/lib/casino.ts, so the live cash-out figure is what lands. */
const taxedMult = (m: number, bands: [number, number][]) => {
  let out = bands.length ? Math.min(m, bands[0][0]) : m;
  bands.forEach(([from, kept], i) => {
    const to = bands[i + 1]?.[0] ?? Infinity;
    if (m > from) out += (Math.min(m, to) - from) * kept;
  });
  return out;
};

function Amount({ n }: { n: number }) {
  return (
    <span className="inline-flex items-center gap-1 tabular-nums">
      <Coins size={12} className="text-(--accent)" />
      {n.toLocaleString()}
    </span>
  );
}

/** Net result for the owner. The words carry the meaning; colour only backs
 * them up. */
function Outcome({ net }: { net: number }) {
  if (net > 0)
    return <span className="font-semibold text-emerald-400">Won +{net.toLocaleString()}</span>;
  if (net < 0)
    return <span className="font-semibold text-rose-400">Lost −{(-net).toLocaleString()}</span>;
  return <span className="font-semibold text-(--text-muted)">Push</span>;
}

function Cell({
  onClick,
  disabled,
  className,
  label,
  children,
}: {
  onClick?: () => void;
  disabled?: boolean;
  className: string;
  label?: string;
  children?: ReactNode;
}) {
  if (!onClick) return <div className={className}>{children}</div>;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className={`${className} cursor-pointer hover:bg-(--bg-4) transition-colors disabled:opacity-50 disabled:pointer-events-none`}
    >
      {children}
    </button>
  );
}

/** Seconds left until `to`, written straight to the DOM so the tick never
 * re-renders the card, let alone the message row. */
function Countdown({ to }: { to: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const write = () => {
    if (ref.current)
      ref.current.textContent = `${Math.max(0, Math.ceil((to - Date.now()) / 1000))}s`;
  };
  useLayoutEffect(write);
  useVisiblePoll(write, 250, ref);
  return <span ref={ref} className="tabular-nums" />;
}

function Footer({ children }: { children: ReactNode }) {
  return (
    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-(--text-muted)">
      {children}
    </div>
  );
}

export default function CasinoCard({
  json,
  messageId,
  meId,
  authHeaders,
}: {
  json: string;
  messageId: number;
  meId: string | null | undefined;
  authHeaders: Record<string, string>;
}) {
  // Our own action's reply, held only while the prop is still the version it
  // answered. A newer broadcast changes the prop and wins without a rev
  // counter.
  const [local, setLocal] = useState<{ base: string; json: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const v = parse(local && local.base === json ? local.json : json);
  if (!v) return null;

  const act: Act = async (action, extra) => {
    const base = json;
    setBusy(true);
    setError("");
    let reply: ActReply | null = null;
    try {
      const res = await fetch(`/api/casino/messages/${messageId}/action`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...extra }),
      });
      const body = (await res.json().catch(() => null)) as {
        casinoJson?: string;
        view?: MsPrivate;
        error?: string;
      } | null;
      if (!res.ok || typeof body?.casinoJson !== "string")
        throw new Error(body?.error || "That didn't go through");
      setLocal({ base, json: body.casinoJson });
      reply = { casinoJson: body.casinoJson, view: body.view };
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't go through");
    } finally {
      setBusy(false);
    }
    return reply;
  };

  const [title, Icon] = GAMES[v.game];
  const props: GameProps = { v, meId, busy, act, messageId, authHeaders };
  const versus = ONE_V_ONE.has(v.game);
  const [p1, p2] = v.players ?? [null, null];

  return (
    <div className="mt-1 w-full max-w-sm rounded-xl border border-(--border-4) bg-(--bg-2) p-3">
      <div className="flex items-center gap-2">
        <Icon size={14} className="shrink-0 text-(--accent)" />
        <span className="shrink-0 text-sm font-semibold text-(--bright-text)">{title}</span>
        <span className="min-w-0 flex-1 truncate text-[11px] text-(--text-muted)">
          {versus
            ? `@${p1?.name ?? v.ownerName} vs ${p2 ? `@${p2.name}` : "anyone"}`
            : `@${v.ownerName}`}
        </span>
        <span className="shrink-0 text-xs text-(--bright-text)">
          <Amount n={v.bet} />
        </span>
      </div>

      {v.game === "blackjack" && <Blackjack {...props} />}
      {v.game === "mines" && <Mines {...props} />}
      {v.game === "crash" && <Crash {...props} />}
      {v.game === "dice" && <DiceGame {...props} />}
      {v.game === "limbo" && <Limbo {...props} />}
      {v.game === "roulette" && <Roulette {...props} />}
      {v.game === "plinko" && <Plinko {...props} />}
      {v.game === "hilo" && <HiLo {...props} />}
      {v.game === "keno" && <Keno {...props} />}
      {v.game === "ms" && <Minesweeper {...props} />}
      {v.game === "c4" && <ConnectFour {...props} />}
      {v.game === "ttt" && <TicTacToe {...props} />}
      {v.game === "rps" && <Rps {...props} />}
      {v.game === "duel" && <Duel {...props} />}
      {versus && <MatchStatus {...props} />}

      {error && <p className="mt-1.5 text-[11px] text-rose-400">{error}</p>}
    </div>
  );
}

// --- solo games ------------------------------------------------------------

const ownerPlaying = ({ v, meId }: GameProps) =>
  !!meId && meId === v.ownerId && v.status === "playing";

/** Net for an instant or finished solo game. */
const soloNet = (v: CasinoView) => (v.payout ?? 0) - v.bet;

const SUITS: Record<string, [LucideIcon, boolean]> = {
  S: [Spade, false],
  H: [Heart, true],
  D: [Diamond, true],
  C: [Club, false],
  "♠": [Spade, false],
  "♥": [Heart, true],
  "♦": [Diamond, true],
  "♣": [Club, false],
};

function Face({ card }: { card: string }) {
  const base = "inline-flex h-12 w-9 shrink-0 flex-col items-center justify-center gap-0.5 rounded-md";
  if (card === "?")
    return (
      <span
        aria-label="Hidden card"
        className={`${base} border border-(--accent)/40 bg-(--accent)/15`}
      />
    );
  const suit = SUITS[card.slice(-1).toUpperCase()];
  const rank = suit ? card.slice(0, -1) : card;
  const [SuitIcon, red] = suit ?? [null, false];
  return (
    <span
      className={`${base} bg-(--bg-3) text-sm font-semibold ${
        red ? "text-rose-400" : "text-(--bright-text)"
      }`}
    >
      {rank === "T" ? "10" : rank}
      {SuitIcon && <SuitIcon size={12} fill="currentColor" />}
    </span>
  );
}

function BjHand({ label, cards, total }: { label: string; cards: string[]; total?: number }) {
  return (
    <div className="mt-2">
      <p className="mb-1 flex items-center justify-between text-[10px] uppercase tracking-wide text-(--text-muted)">
        <span>{label}</span>
        <span className="tabular-nums text-(--bright-text)">{total ?? "?"}</span>
      </p>
      <div className="flex flex-wrap gap-1">
        {cards.map((c, i) => (
          <Face key={i} card={c} />
        ))}
      </div>
    </div>
  );
}

function Blackjack(p: GameProps) {
  const { v, busy, act } = p;
  const mine = ownerPlaying(p);
  return (
    <>
      <BjHand label="Dealer" cards={v.dealer ?? []} total={v.dTotal} />
      <BjHand label={`@${v.ownerName}`} cards={v.player ?? []} total={v.pTotal} />
      {mine && (
        <div className="mt-2 flex gap-2">
          <button type="button" disabled={busy} onClick={() => act("hit")} className={PRIMARY}>
            Hit
          </button>
          <button type="button" disabled={busy} onClick={() => act("stand")} className={BTN}>
            Stand
          </button>
          {v.canDouble && (
            <button type="button" disabled={busy} onClick={() => act("double")} className={BTN}>
              Double
            </button>
          )}
        </div>
      )}
      <Footer>
        {v.status === "playing" && v.payMult != null && <span>Win pays {fmtX(v.payMult)}</span>}
        {v.status === "done" && <Outcome net={soloNet(v)} />}
      </Footer>
    </>
  );
}

function Mines(p: GameProps) {
  const { v, busy, act } = p;
  const mine = ownerPlaying(p);
  const revealed = new Set(v.revealed ?? []);
  const mines = new Set(v.mines ?? []);
  return (
    <>
      <div className="mt-2 grid w-fit grid-cols-5 gap-1">
        {Array.from({ length: 25 }, (_, i) => {
          const safe = revealed.has(i);
          const bomb = mines.has(i) || v.hit === i;
          return (
            <Cell
              key={i}
              onClick={mine && !safe ? () => act("reveal", { index: i }) : undefined}
              disabled={busy}
              label={`Tile ${i + 1}`}
              className={`flex h-9 w-9 items-center justify-center rounded-lg ${
                v.hit === i ? "bg-rose-500/25" : "bg-(--bg-3)"
              }`}
            >
              {safe ? (
                <Gem size={16} className="text-emerald-400" />
              ) : bomb ? (
                <Bomb size={16} className="text-rose-400" />
              ) : null}
            </Cell>
          );
        })}
      </div>
      <Footer>
        {/* Before the first safe tile there is nothing to cash out, and the
            0.9× "current" multiplier would read like a payout on offer. */}
        <span>
          {v.mineCount ?? "?"} mines ·{" "}
          {revealed.size === 0 && v.status === "playing" ? (
            <>first tile pays {fmtX(v.next ?? 1)}</>
          ) : (
            <>
              {fmtX(v.mult ?? 1)}
              {v.status === "playing" && v.next != null && <> · next {fmtX(v.next)}</>}
            </>
          )}
        </span>
        {mine ? (
          revealed.size > 0 && (
            <button type="button" disabled={busy} onClick={() => act("cashout")} className={PRIMARY}>
              Cash out {Math.floor(v.bet * (v.mult ?? 1)).toLocaleString()}
            </button>
          )
        ) : (
          v.status === "done" && <Outcome net={soloNet(v)} />
        )}
      </Footer>
    </>
  );
}

function Crash({ v, meId, busy, act }: GameProps) {
  const startedAt = v.startedAt ?? 0;
  const growth = v.growth ?? 0;
  const endsAt = v.bettingEndsAt ?? 0;
  const busted = v.crashAt != null || v.status === "busted" || v.status === "void";
  // Betting ends on a timestamp, not a broadcast, so the card flips itself.
  const [live, setLive] = useState(() => Date.now() >= endsAt);
  useEffect(() => {
    if (live) return;
    const t = setTimeout(() => setLive(true), Math.max(0, endsAt - Date.now()));
    return () => clearTimeout(t);
  }, [live, endsAt]);

  const bettors = v.bettors ?? [];
  const me = bettors.find((b) => b.id === meId);
  const running = live && !busted;
  const canCash = running && !!me && me.cash == null;
  const myBet = canCash ? me.bet : 0;
  const myAuto = me?.auto;
  // A string, because every card frame parses a fresh array and would restart the loop.
  const taxKey = JSON.stringify(v.tax ?? []);
  const multRef = useRef<HTMLSpanElement>(null);
  const payRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!running) return;
    const tax = JSON.parse(taxKey) as [number, number][];
    let raf = 0;
    let last = 0;
    const frame = (t: number) => {
      raf = requestAnimationFrame(frame);
      // ~20fps is plenty for a number. A hidden shell tab is display:none
      // but still gets rAF, so nothing is written while nobody can see it.
      if (t - last < 50) return;
      const el = multRef.current;
      if (!el || document.visibilityState !== "visible" || !el.offsetParent) return;
      last = t;
      const m = crashMult(startedAt, growth, Date.now());
      el.textContent = `${floorTo(m, 2).toFixed(2)}×`;
      if (payRef.current && myBet)
        payRef.current.textContent = Math.floor(
          myBet * taxedMult(Math.min(m, myAuto ?? Infinity), tax) + 1e-9,
        ).toLocaleString();
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [running, startedAt, growth, myBet, myAuto, taxKey]);

  // Tolerates crashAt as either the point or the bust timestamp.

  return (
    <>
      <div className="mt-2 flex h-14 items-center justify-center rounded-lg bg-(--bg-3)">
        {v.status === "void" ? (
          <span className="text-sm text-(--text-muted)">Round void · bets refunded</span>
        ) : busted ? (
          <span className="text-2xl font-bold tabular-nums text-rose-400">
            {v.crashAt != null ? `Crashed at ${v.crashAt.toFixed(2)}×` : "Crashed"}
          </span>
        ) : live ? (
          <span ref={multRef} className="text-2xl font-bold tabular-nums text-(--bright-text)">
            1.00×
          </span>
        ) : (
          <span className="text-sm text-(--text)">
            Starts in <Countdown to={endsAt} />
          </span>
        )}
      </div>
      <ul className="mt-2 space-y-0.5">
        {bettors.slice(0, 6).map((b) => (
          <li key={b.id} className="flex items-center gap-2 text-[11px]">
            <span className="min-w-0 flex-1 truncate text-(--text)">@{b.name}</span>
            {b.auto != null && <span className="text-(--text-muted)">auto {fmtX(b.auto)}</span>}
            <span className="text-(--bright-text)">
              <Amount n={b.bet} />
            </span>
            {b.cash != null ? (
              <span className="text-emerald-400">
                {fmtX(b.cash)} +{((b.payout ?? 0) - b.bet).toLocaleString()}
              </span>
            ) : busted && v.status !== "void" ? (
              <span className="text-rose-400">lost</span>
            ) : null}
          </li>
        ))}
        {bettors.length > 6 && (
          <li className="text-[11px] text-(--text-muted)">+{bettors.length - 6} more</li>
        )}
      </ul>
      <Footer>
        <span>{!live && !busted && "Type /crash <bet> [auto] to join"}</span>
        {canCash && (
          <button type="button" disabled={busy} onClick={() => act("cashout")} className={PRIMARY}>
            Cash out <span ref={payRef}>{me.bet.toLocaleString()}</span>
          </button>
        )}
      </Footer>
    </>
  );
}

function DiceGame({ v }: GameProps) {
  const t = v.target ?? 50;
  const r = v.roll ?? 0;
  return (
    <>
      <div className="mt-2 text-center text-2xl font-bold tabular-nums text-(--bright-text)">
        {r.toFixed(2)}
      </div>
      <div className="relative mt-2 h-2 rounded-full bg-rose-500/30">
        <div
          className="absolute inset-y-0 rounded-full bg-emerald-500/60"
          style={v.dir === "under" ? { left: 0, width: `${t}%` } : { left: `${t}%`, right: 0 }}
        />
        <div
          className="absolute -top-1 h-4 w-0.5 -translate-x-1/2 bg-(--bright-text)"
          style={{ left: `${r}%` }}
        />
      </div>
      <Footer>
        <span>
          Roll {v.dir ?? "over"} {t.toFixed(2)}
          {v.chance != null && <> · {v.chance}% chance</>}
          {v.payMult != null && <> · pays {fmtX(v.payMult)}</>}
        </span>
        <Outcome net={soloNet(v)} />
      </Footer>
    </>
  );
}

function Limbo({ v }: GameProps) {
  const result = v.result ?? 1;
  const won = result >= (v.target ?? Infinity);
  return (
    <>
      <div
        className={`mt-2 text-center text-2xl font-bold tabular-nums ${
          won ? "text-emerald-400" : "text-rose-400"
        }`}
      >
        {result.toFixed(2)}×
      </div>
      <Footer>
        <span>
          Target {fmtX(v.target ?? 1)}
          {v.chance != null && <> · {v.chance}% chance</>}
        </span>
        <Outcome net={soloNet(v)} />
      </Footer>
    </>
  );
}

const POCKET: Record<string, string> = {
  red: "bg-rose-500 text-white",
  black: "bg-(--bg-4) text-(--bright-text) border border-(--border-2)",
  green: "bg-emerald-500 text-black",
};

function Roulette({ v }: GameProps) {
  const color = v.color ?? "green";
  return (
    <>
      <div className="mt-2 flex items-center justify-center gap-2">
        <span
          className={`flex h-12 w-12 items-center justify-center rounded-full text-base font-bold tabular-nums ${POCKET[color]}`}
        >
          {v.pocket ?? 0}
        </span>
        <span className="text-xs capitalize text-(--text)">{color}</span>
      </div>
      <Footer>
        <span>
          Bet {v.pick ?? "?"}
          {v.payMult != null && <> · pays {fmtX(v.payMult)}</>}
        </span>
        <Outcome net={soloNet(v)} />
      </Footer>
    </>
  );
}

const PEG = 20;
const ROW_GAP = 18;
const TOP = 8;

function Plinko({ v }: GameProps) {
  const rows = v.rows ?? 12;
  const bits = typeof v.path === "number" ? v.path : 0;
  const dirs = Array.isArray(v.path)
    ? v.path
    : Array.from({ length: rows }, (_, r) => (bits >> r) & 1);
  const w = (rows + 2) * PEG;
  const h = TOP + rows * ROW_GAP;
  const xs = [w / 2];
  const ys = [TOP - 5];
  let rights = 0;
  for (let r = 0; r < rows; r++) {
    rights += dirs[r] ? 1 : 0;
    xs.push(w / 2 + (rights - (r + 1) / 2) * PEG);
    ys.push(r + 1 < rows ? TOP + (r + 1) * ROW_GAP - 5 : h - 5);
  }
  const slot = v.slot ?? rights;
  // Only a card that just arrived drops the ball; a reload or scrollback shows
  // where it landed instead of replaying every drop on screen.
  const [fresh] = useState(() => Date.now() - v.at < 10_000);
  const [landed, setLanded] = useState(!fresh);
  const table = v.table ?? [];

  return (
    <>
      <svg viewBox={`0 0 ${w} ${h}`} className="mt-2 w-full" aria-hidden="true">
        <g className="text-(--text-muted)" fill="currentColor">
          {Array.from({ length: rows }, (_, r) =>
            Array.from({ length: r + 3 }, (_, j) => (
              <circle
                key={`${r}-${j}`}
                cx={w / 2 + (j - 1 - r / 2) * PEG}
                cy={TOP + r * ROW_GAP}
                r={2}
              />
            )),
          )}
        </g>
        <g className="text-(--accent)" fill="currentColor">
          {fresh ? (
            <motion.circle
              r={5}
              initial={{ cx: xs[0], cy: ys[0] }}
              animate={{ cx: xs, cy: ys }}
              transition={{ duration: rows * 0.12, ease: "linear" }}
              onAnimationComplete={() => setLanded(true)}
            />
          ) : (
            <circle r={5} cx={xs[rows]} cy={ys[rows]} />
          )}
        </g>
      </svg>
      <div
        className="grid gap-px"
        style={{
          gridTemplateColumns: `repeat(${rows + 1}, minmax(0, 1fr))`,
          paddingInline: `${50 / (rows + 2)}%`,
        }}
      >
        {Array.from({ length: rows + 1 }, (_, k) => (
          <span
            key={k}
            className={`rounded-md py-0.5 text-center text-[10px] font-medium leading-none tabular-nums ${
              landed && k === slot ? "bg-(--accent) text-black" : "bg-(--bg-3) text-(--text-muted)"
            }`}
          >
            {table[k] != null ? floorTo(table[k], table[k] >= 10 ? 0 : 2) : ""}
          </span>
        ))}
      </div>
      <Footer>
        <span className="capitalize">
          {v.risk ?? "med"} risk{landed && v.mult != null && <> · {fmtX(v.mult)}</>}
        </span>
        {landed && <Outcome net={soloNet(v)} />}
      </Footer>
    </>
  );
}

function HiLo(p: GameProps) {
  const { v, busy, act } = p;
  const mine = ownerPlaying(p);
  const cards = v.cards ?? [];
  const bets = v.bets ?? 0;
  // A chain can run to 52 cards; the last few are the ones that matter.
  const from = Math.max(0, cards.length - 7);
  return (
    <>
      <div className="mt-2 flex flex-wrap items-center gap-1">
        {from > 0 && <span className="text-[11px] text-(--text-muted)">+{from}</span>}
        {cards.slice(from).map((c, i) => {
          const last = from + i === cards.length - 1;
          return (
            <span
              key={from + i}
              className={`inline-flex rounded-md ${
                last ? `ring-2 ${v.lost ? "ring-rose-400" : "ring-(--accent)"}` : "opacity-70"
              }`}
            >
              <Face card={c} />
            </span>
          );
        })}
      </div>
      {mine && (
        <div className="mt-2 flex flex-wrap gap-2">
          {(["hi", "lo"] as const).map((dir) => {
            const odds = v[dir];
            if (!odds) return null;
            const Arrow = dir === "hi" ? ArrowUp : ArrowDown;
            return (
              <button
                key={dir}
                type="button"
                disabled={busy}
                onClick={() => act(dir === "hi" ? "higher" : "lower")}
                className={`${BTN} inline-flex items-center gap-1.5`}
              >
                <Arrow size={14} />
                {dir === "hi" ? "Higher" : "Lower"}
                <span className="tabular-nums text-(--text-muted)">
                  {fmtX(odds.mult)} · {odds.chance}%
                </span>
              </button>
            );
          })}
          <button
            type="button"
            disabled={busy}
            onClick={() => act("skip")}
            className={`${BTN} inline-flex items-center gap-1.5`}
          >
            <SkipForward size={14} />
            Skip
          </button>
        </div>
      )}
      <Footer>
        <span>
          {v.status === "playing"
            ? bets > 0
              ? `Cash-out value ${fmtX(v.mult ?? 0)}`
              : "The same rank wins either way"
            : v.lost
              ? "Wrong call"
              : bets > 0
                ? `Cashed out at ${fmtX(v.payMult ?? v.mult ?? 0)}`
                : "Stake returned"}
        </span>
        {mine ? (
          bets > 0 && (
            <button type="button" disabled={busy} onClick={() => act("cashout")} className={PRIMARY}>
              Cash out {Math.floor(v.bet * (v.mult ?? 0)).toLocaleString()}
            </button>
          )
        ) : (
          v.status === "done" && <Outcome net={soloNet(v)} />
        )}
      </Footer>
    </>
  );
}

function Keno({ v }: GameProps) {
  const picks = new Set(v.picks ?? []);
  const drawn = new Set(v.drawn ?? []);
  const table = v.table ?? [];
  const hits = v.hits ?? 0;
  return (
    <>
      <div className="mt-2 grid w-full max-w-72 grid-cols-8 gap-1">
        {Array.from({ length: 40 }, (_, i) => {
          const n = i + 1;
          const picked = picks.has(n);
          const hit = drawn.has(n);
          return (
            <span
              key={n}
              className={`flex aspect-square items-center justify-center rounded-md text-[11px] font-semibold tabular-nums ${
                picked && hit
                  ? "bg-(--accent) text-black"
                  : hit
                    ? "bg-(--bg-4) text-(--bright-text)"
                    : picked
                      ? "border border-(--accent) text-(--accent)"
                      : "bg-(--bg-3) text-(--text-muted)"
              }`}
            >
              {n}
            </span>
          );
        })}
      </div>
      <div
        className="mt-2 grid w-full max-w-72 gap-px"
        style={{ gridTemplateColumns: `repeat(${Math.max(1, table.length)}, minmax(0, 1fr))` }}
      >
        {table.map((m, k) => (
          <span
            key={k}
            aria-label={`${k} hits pays ${floorTo(m, 2)}×`}
            className={`rounded-md py-0.5 text-center text-[10px] font-medium leading-none tabular-nums ${
              k === hits ? "bg-(--accent) text-black" : "bg-(--bg-3) text-(--text-muted)"
            }`}
          >
            {floorTo(m, m >= 10 ? 0 : 2)}
          </span>
        ))}
      </div>
      <Footer>
        <span>
          {picks.size} picks · {hits} {hits === 1 ? "hit" : "hits"}
          {v.mult != null && <> · {fmtX(v.mult)}</>}
        </span>
        <Outcome net={soloNet(v)} />
      </Footer>
    </>
  );
}

// --- 1v1 games ---------------------------------------------------------------

const myTurn = ({ v, meId }: GameProps) =>
  !!meId && v.status === "playing" && v.players?.[(v.turn ?? 1) - 1]?.id === meId;

// Which mark is whose: the header only lists names, and a disc colour on its own
// says nothing about who it belongs to.
function Legend({ v, marks }: { v: CasinoView; marks: [ReactNode, ReactNode] }) {
  return (
    <div className="mt-2 flex items-center gap-3 text-[11px] text-(--text-muted)">
      {marks.map((mark, i) => (
        <span key={i} className="inline-flex items-center gap-1">
          {mark}@{v.players?.[i]?.name ?? "anyone"}
        </span>
      ))}
    </div>
  );
}

function ConnectFour(p: GameProps) {
  const { v, busy, act } = p;
  const board = v.board ?? Array<number>(42).fill(0);
  const line = new Set(v.line ?? []);
  const canDrop = myTurn(p);
  return (
    <>
    <Legend
      v={v}
      marks={[
        <span className="h-3 w-3 rounded-full bg-(--accent)" />,
        <span className="h-3 w-3 rounded-full border-2 border-(--bright-text)" />,
      ]}
    />
    <div
      className={`mt-2 grid w-fit grid-cols-7 gap-1 rounded-lg bg-(--bg-3) p-1.5 ${
        v.status === "challenge" ? "opacity-50" : ""
      }`}
    >
      {board.map((c, i) => {
        const col = i % 7;
        return (
          <Cell
            key={i}
            onClick={canDrop && board[col] === 0 ? () => act("drop", { index: col }) : undefined}
            disabled={busy}
            label={`Drop in column ${col + 1}`}
            className="flex h-8 w-8 items-center justify-center rounded-full p-0.5"
          >
            <span
              className={`h-full w-full rounded-full ${
                c === 1
                  ? "bg-(--accent)"
                  : c === 2
                    ? "border-4 border-(--bright-text) bg-(--bg-1)"
                    : "bg-(--bg-1)"
              } ${line.has(i) ? "ring-2 ring-emerald-400" : ""}`}
            />
          </Cell>
        );
      })}
    </div>
    </>
  );
}

function TicTacToe(p: GameProps) {
  const { v, busy, act } = p;
  const board = v.board ?? Array<number>(9).fill(0);
  const line = new Set(v.line ?? []);
  const canMove = myTurn(p);
  return (
    <>
    <Legend
      v={v}
      marks={[<X size={12} className="text-(--accent)" />, <Circle size={12} className="text-(--bright-text)" />]}
    />
    <div
      className={`mt-2 grid w-40 grid-cols-3 gap-1 ${
        v.status === "challenge" ? "opacity-50" : ""
      }`}
    >
      {board.map((c, i) => (
        <Cell
          key={i}
          onClick={canMove && c === 0 ? () => act("move", { index: i }) : undefined}
          disabled={busy}
          label={`Cell ${i + 1}`}
          className={`flex aspect-square items-center justify-center rounded-lg bg-(--bg-3) ${
            line.has(i) ? "ring-2 ring-emerald-400" : ""
          }`}
        >
          {c === 1 ? (
            <X size={20} className="text-(--accent)" />
          ) : c === 2 ? (
            <Circle size={18} className="text-(--bright-text)" />
          ) : null}
        </Cell>
      ))}
    </div>
    </>
  );
}

const RPS: Array<[string, LucideIcon, string]> = [
  ["rock", HandFist, "Rock"],
  ["paper", Hand, "Paper"],
  ["scissors", Scissors, "Scissors"],
];

function RpsPick({ pick }: { pick: string }) {
  const found = RPS.find(([k]) => k === pick);
  if (!found) return <span>{pick}</span>;
  const [, PickIcon, label] = found;
  return (
    <span className="inline-flex items-center gap-1">
      <PickIcon size={12} />
      {label}
    </span>
  );
}

function Rps({ v, meId, busy, act }: GameProps) {
  const players = v.players ?? [null, null];
  const score = v.score ?? [0, 0];
  const locked = v.locked ?? [false, false];
  const seat = players.findIndex((pl) => !!meId && pl?.id === meId);
  const canPick = v.status === "playing" && seat >= 0 && !locked[seat];
  if (v.status === "challenge") return null;
  return (
    <>
      <div className="mt-2 grid grid-cols-[1fr_auto_1fr] items-center gap-2 rounded-lg bg-(--bg-3) p-2">
        {[0, 1].map((s) => (
          <div key={s} className={`min-w-0 ${s === 1 ? "order-3 text-right" : ""}`}>
            <p className="truncate text-xs font-medium text-(--bright-text)">
              @{players[s]?.name ?? "?"}
            </p>
            {v.status === "playing" && (
              <p className="text-[11px] text-(--text-muted)">
                {locked[s] ? "Locked in" : "Choosing…"}
              </p>
            )}
          </div>
        ))}
        <span className="order-2 text-base font-bold tabular-nums text-(--bright-text)">
          {score[0]} – {score[1]}
        </span>
      </div>
      {v.last && (
        <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-(--text-muted)">
          Last round: <RpsPick pick={v.last.picks[0]} /> vs <RpsPick pick={v.last.picks[1]} />
        </p>
      )}
      {canPick && (
        <div className="mt-2 flex gap-2">
          {RPS.map(([key, PickIcon, label]) => (
            <button
              key={key}
              type="button"
              disabled={busy}
              onClick={() => act("pick", { pick: key })}
              className={`${BTN} inline-flex items-center gap-1.5`}
            >
              <PickIcon size={14} />
              {label}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

function Duel({ v }: GameProps) {
  if (v.status !== "done" || !v.coin) return null;
  return (
    <div className="mt-2 flex h-12 items-center justify-center rounded-lg bg-(--bg-3) text-sm font-semibold capitalize text-(--bright-text)">
      {v.coin}
    </div>
  );
}

const MS_HIDDEN = -1;
const MS_FLAG = -2;
const MS_MINE = -3;
const MS_NUMBER = [
  "",
  "text-(--accent)",
  "text-emerald-400",
  "text-rose-400",
  "text-amber-400",
  "text-amber-400",
  "text-amber-400",
  "text-amber-400",
  "text-amber-400",
];

function Minesweeper(p: GameProps) {
  const { v, meId, busy, act, messageId, authHeaders } = p;
  const players = v.players ?? [null, null];
  const seat = players.findIndex((pl) => !!meId && pl?.id === meId);
  const playing = v.status === "playing";
  const [mine, setMine] = useState<MsPrivate | null>(null);
  // iOS sends no contextmenu on a long-press, so touch flags through this toggle.
  const [flagMode, setFlagMode] = useState(false);

  // The broadcast card carries progress only. Our own board comes from our own
  // replies, or from here after a reload or when someone accepts our challenge.
  const needView = playing && seat >= 0 && !mine;
  useEffect(() => {
    if (!needView) return;
    let live = true;
    fetch(`/api/casino/messages/${messageId}/view`, { headers: authHeaders })
      .then((r) => (r.ok ? r.json() : null))
      .then((b: { view?: MsPrivate } | null) => {
        if (live && b?.view) setMine(b.view);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [needView, messageId, authHeaders]);

  const safe = v.safe ?? 71;
  if (!v.progress)
    return (
      <p className="mt-2 text-xs text-(--text)">
        {v.cols ?? 9}×{v.cols ?? 9} · {v.mineCount ?? 10} mines · both players race on the same board
      </p>
    );

  const done = v.status === "done";
  const shown = seat >= 0 ? seat : v.winner ? v.winner - 1 : 0;
  const cells = done ? v.boards?.[shown] : seat >= 0 ? mine?.cells : undefined;
  const cols = v.cols ?? 9;

  const send = (action: "reveal" | "flag", index: number) => {
    if (busy) return;
    void act(action, { index }).then((r) => {
      if (r?.view) setMine(r.view);
    });
  };

  const winner = v.winner ? players[v.winner - 1] : null;
  const loser = v.winner ? players[2 - v.winner] : null;
  const endText =
    v.end === "clear"
      ? `@${winner?.name ?? "?"} cleared the board`
      : v.end === "boom"
        ? `@${players[(v.boom?.slot ?? 1) - 1]?.name ?? "?"} hit a mine`
        : v.end === "time"
          ? "Time's up · most cleared wins"
          : v.end === "idle"
            ? loser
              ? `@${loser.name} stopped playing`
              : "Both stopped playing"
            : "";

  return (
    <>
      <div className="mt-2 space-y-1">
        {players.map((pl, s) => {
          const pct = Math.floor((100 * (v.progress?.[s] ?? 0)) / safe);
          return (
            <div key={s} className="flex items-center gap-2 text-[11px]">
              <span className="w-20 shrink-0 truncate text-(--text)">
                {s === seat ? "You" : `@${pl?.name ?? "?"}`}
              </span>
              <span className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-(--bg-3)">
                <span className="block h-full rounded-full bg-(--accent)" style={{ width: `${pct}%` }} />
              </span>
              <span className="w-8 shrink-0 text-right tabular-nums text-(--bright-text)">{pct}%</span>
            </div>
          );
        })}
      </div>

      {cells ? (
        <div className="mt-2 grid w-full max-w-72 grid-cols-9 gap-0.5">
          {cells.map((c, i) => {
            const hidden = c === MS_HIDDEN || c === MS_FLAG;
            const canFlag = playing && seat >= 0 && hidden;
            const canReveal = playing && seat >= 0 && (c === MS_HIDDEN || c > 0);
            const tap = flagMode ? (canFlag ? "flag" : c > 0 ? "reveal" : null) : canReveal ? "reveal" : null;
            const base = `flex aspect-square items-center justify-center rounded-md text-xs font-bold tabular-nums ${
              v.boom?.cell === i && v.boom.slot - 1 === shown
                ? "bg-rose-500/25"
                : hidden
                  ? // One step up from the card is too close to it on the dark themes to
                    // tell which cells are still closed; the outline carries it.
                    "bg-(--bg-4) border border-(--border-2)"
                  : "bg-(--bg-1)"
            } ${c > 0 ? MS_NUMBER[c] : ""}`;
            const face =
              c === MS_FLAG ? (
                <Flag size={12} className="text-(--accent)" />
              ) : c === MS_MINE ? (
                <Bomb size={12} className="text-rose-400" />
              ) : c > 0 ? (
                c
              ) : null;
            if (!tap && !canFlag) return <span key={i} className={base}>{face}</span>;
            const label = `Row ${Math.floor(i / cols) + 1}, column ${(i % cols) + 1}`;
            return (
              <button
                key={i}
                type="button"
                aria-label={label}
                title={label}
                onClick={() => tap && send(tap, i)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  if (canFlag) send("flag", i);
                }}
                className={`${base} cursor-pointer hover:bg-(--bg-3) hover:border-(--accent) transition-colors`}
              >
                {face}
              </button>
            );
          })}
        </div>
      ) : (
        <p className="mt-2 text-[11px] text-(--text-muted)">
          {seat >= 0 ? "Loading your board…" : "The boards stay hidden until the race ends."}
        </p>
      )}

      {playing && seat >= 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-(--text-muted)">
          <button
            type="button"
            aria-pressed={flagMode}
            onClick={() => setFlagMode((f) => !f)}
            className={`${flagMode ? PRIMARY : BTN} inline-flex items-center gap-1.5`}
          >
            <Flag size={14} />
            {flagMode ? "Flagging" : "Flag mode"}
          </button>
          <span className="tabular-nums">
            {mine?.flags ?? 0}/{v.mineCount ?? 10} flagged
          </span>
          {mine?.idleAt != null && (
            <span>
              · move within <Countdown to={mine.idleAt} />
            </span>
          )}
        </div>
      )}
      {done && endText && <p className="mt-2 text-[11px] text-(--text-muted)">{endText}</p>}
    </>
  );
}

/** Accept / Decline / Cancel, shared by every 1v1 game. */
function Challenge({ v, meId, busy, act }: GameProps) {
  const [p1, p2] = v.players ?? [null, null];
  const challenger = !!meId && p1?.id === meId;
  const canAccept = !!meId && !challenger && (!p2 || p2.id === meId);
  const canDecline = !!meId && p2?.id === meId;
  return (
    <>
      <Footer>
        <span>
          {p2 ? `@${p2.name} has been challenged` : "Open challenge · anyone can accept"}
          {v.pot != null && <> · winner gets {v.pot.toLocaleString()}</>}
          {v.deadlineAt != null && (
            <>
              {" · expires in "}
              <Countdown to={v.deadlineAt} />
            </>
          )}
        </span>
      </Footer>
      {(canAccept || canDecline || challenger) && (
        <div className="mt-2 flex gap-2">
          {canAccept && (
            <button type="button" disabled={busy} onClick={() => act("accept")} className={PRIMARY}>
              Accept for {v.bet.toLocaleString()}
            </button>
          )}
          {canDecline && (
            <button type="button" disabled={busy} onClick={() => act("decline")} className={DANGER}>
              Decline
            </button>
          )}
          {challenger && (
            <button type="button" disabled={busy} onClick={() => act("cancel")} className={BTN}>
              Cancel
            </button>
          )}
        </div>
      )}
    </>
  );
}

const ENDED: Record<string, string> = {
  declined: "Declined · stake refunded",
  cancelled: "Cancelled · stake refunded",
  expired: "Expired · stake refunded",
};

function MatchStatus(p: GameProps) {
  const { v, meId } = p;
  if (v.status === "challenge") return <Challenge {...p} />;
  if (v.status === "playing") {
    const onTurn = v.game === "rps" ? null : v.players?.[(v.turn ?? 1) - 1];
    return (
      <Footer>
        <span>
          {v.game === "ms" ? (
            <>
              First to clear wins
              {v.endsAt != null && (
                <>
                  {" · ends in "}
                  <Countdown to={v.endsAt} />
                </>
              )}
            </>
          ) : v.game === "rps"
            ? `Round ${v.round ?? 1} · best of 3`
            : onTurn?.id === meId
              ? "Your turn"
              : `@${onTurn?.name ?? "?"}'s turn`}
          {v.deadlineAt != null && (
            <>
              {" · "}
              <Countdown to={v.deadlineAt} />
            </>
          )}
        </span>
      </Footer>
    );
  }
  if (v.status === "done") {
    const winner = v.winner ? v.players?.[v.winner - 1] : null;
    return (
      <Footer>
        {winner ? (
          <span className="inline-flex items-center gap-1 font-semibold text-emerald-400">
            <Crown size={12} />@{winner.name} wins
          </span>
        ) : (
          <span className="font-semibold text-(--text-muted)">Draw · stakes refunded less the rake</span>
        )}
        {v.payout != null && (
          <span className="text-(--bright-text)">
            <Amount n={v.payout} />
            {!winner && " each"}
          </span>
        )}
      </Footer>
    );
  }
  return (
    <Footer>
      <span>{ENDED[v.status] ?? v.status}</span>
    </Footer>
  );
}
