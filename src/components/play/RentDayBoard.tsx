import { useEffect, useRef, useState } from "react";
import { Lock, Volume2, VolumeX, X } from "lucide-react";
import { AnimatePresence, motion, useAnimate, useReducedMotion } from "motion/react";
import flagAu from "../../assets/flags/au.svg";
import flagCa from "../../assets/flags/ca.svg";
import flagEs from "../../assets/flags/es.svg";
import flagJp from "../../assets/flags/jp.svg";
import flagKr from "../../assets/flags/kr.svg";
import flagMx from "../../assets/flags/mx.svg";
import flagPt from "../../assets/flags/pt.svg";
import flagUs from "../../assets/flags/us.svg";
import artAirport from "../../assets/rentday/airport.svg";
import artGo from "../../assets/rentday/go.svg";
import artHotel from "../../assets/rentday/hotel.svg";
import artHouse from "../../assets/rentday/house.svg";
import artLucky from "../../assets/rentday/lucky.svg";
import artPower from "../../assets/rentday/power.svg";
import artPrison from "../../assets/rentday/prison.svg";
import artStart from "../../assets/rentday/start.svg";
import artTax from "../../assets/rentday/tax.svg";
import artVacation from "../../assets/rentday/vacation.svg";
import artWater from "../../assets/rentday/water.svg";
import { safeAvatarUrl } from "../../lib/artwork";
import { confirmDialog } from "../../lib/dialog";
import { clockText, type PlaySeat, type PlayView } from "../../lib/play";
import { playSound, setSoundOn, soundOn, soundsFor, type SoundState } from "../../lib/playSounds";
import { ACCENT_TAG, BTN_DANGER, BTN_ICON, BTN_PRIMARY, BTN_SECONDARY, CARD, FIELD_LABEL, INPUT, MENU_ROW, btnCta, btnDense } from "../../lib/ui";
import type { BoardProps } from "./boards";

type Square = { name: string; kind: string; country?: number; price?: number; house?: number; rents?: number[]; fee?: number };
type Country = { name: string; flag: string };
type Deal = { cash: number; squares: number[] };
type Offer = { to: number; give: Deal; get: Deal; at: number };
type Auction = { square: number; high: number; bidder: number; passed: boolean[]; at: number };
type Debt = { seat: number; to: number; amount: number; at: number };
type Move = { t: string; city?: number; square?: number; amount?: number; cost?: number; gain?: number; from?: number; to?: number; give?: Deal; get?: Deal };
type Side = "top" | "right" | "bottom" | "left";

// The board is drawn once at this size and scaled as a whole, so its proportions are the same on
// every screen. Sizes on the board are in these units, which is why it has its own text sizes.
const BOARD_PX = 840;
const CORNER_PX = 108;
const TILE_PX = (BOARD_PX - CORNER_PX * 2) / 9;
/** Below this scale a name would be unreadable, so tiles swap it for a bigger price and flag. */
const SMALL_SCALE = 0.55;
// Important because the font setting swaps the family across the whole app.
const NAME_FONT = "font-[family-name:'Yanone_Kaffeesatz','Arial_Narrow',sans-serif]!";

const SIDE = 10;
const RING = SIDE * 4;
/** Further than the dice can take you, so it's a jump (off to Prison, say) and not a walk. */
const MAX_WALK = 12;
// A roll plays out in order, as the server's answer arrives all at once: the dice land, the
// token walks, and only then do the money and the buttons change.
const DICE_MS = 750;
const WALK_MS = 350;
const CARD_MS = 4000;
const GLOW_S = 2.5;
const EASE = [0.1, 0, 0, 1] as const;
const LAND = [0.16, 1, 0.3, 1] as const;
const SPRING = { type: "spring", duration: 0.45, bounce: 0.18 } as const;

// The second is hollow because on the mono theme the accent and the bright text are both near-white.
const SEAT_FILL = ["bg-(--accent) text-black", "bg-(--bg-4) text-(--bright-text) ring-1 ring-inset ring-(--bright-text)", "bg-emerald-500 text-black", "bg-amber-500 text-black", "bg-rose-500 text-black", "bg-(--text-muted) text-black"];
const SEAT_TEXT = ["text-black", "text-(--bright-text)", "text-black", "text-black", "text-black", "text-black"];
// The second is dashed for the same reason, and a ring can't dash.
const SEAT_EDGE = ["ring-2 ring-inset ring-(--accent)", "outline-2 -outline-offset-2 outline-dashed outline-(--bright-text)", "ring-2 ring-inset ring-emerald-500", "ring-2 ring-inset ring-amber-500", "ring-2 ring-inset ring-rose-500", "ring-2 ring-inset ring-(--text-muted)"];
// A picture's ring in the same colours, because owned tiles are marked in them.
const SEAT_RING = ["ring-2 ring-(--accent)", "outline-2 outline-dashed outline-(--bright-text)", "ring-2 ring-emerald-500", "ring-2 ring-amber-500", "ring-2 ring-rose-500", "ring-2 ring-(--text-muted)"];

// Bundled, so a filtered network that blocks the CDN still gets its flags. `tint` is the flag's own
// colours, not theme colours, shown until the wash below is ready or if it can't be made.
const FLAGS: Record<string, { src: string; tint: [string, string] }> = {
  pt: { src: flagPt, tint: ["#046a38", "#da291c"] },
  mx: { src: flagMx, tint: ["#006847", "#ce1126"] },
  es: { src: flagEs, tint: ["#aa151b", "#f1bf00"] },
  ca: { src: flagCa, tint: ["#d80621", "#7a0a18"] },
  kr: { src: flagKr, tint: ["#cd2e3a", "#0047a0"] },
  au: { src: flagAu, tint: ["#00247d", "#cf142b"] },
  jp: { src: flagJp, tint: ["#bc002d", "#6e0a22"] },
  us: { src: flagUs, tint: ["#3c3b6e", "#b22234"] },
};

const WASH_PX = 8;
const washes = new Map<string, string>();

/** A flag drawn tiny and stretched back up, which reads as a soft blur of its colours. A real blur
 * on every tile is a compositor layer each, and that's what makes Chromebooks stutter. */
function makeWash(flag: string, done: () => void): void {
  const image = new Image();
  image.onload = () => {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = WASH_PX;
      // Past the round flag's transparent corners.
      canvas.getContext("2d")?.drawImage(image, -2, -2, WASH_PX + 4, WASH_PX + 4);
      washes.set(flag, canvas.toDataURL());
      done();
    } catch {
      // A browser that won't read its own canvas keeps the gradient.
    }
  };
  image.src = FLAGS[flag]?.src ?? "";
}

const SQUARE_ART: Record<string, string> = {
  start: artStart,
  airport: artAirport,
  lucky: artLucky,
  tax: artTax,
  prison: artPrison,
  goprison: artGo,
  vacation: artVacation,
};
const artOf = (q: Square) => (q.kind === "company" ? (q.name.startsWith("Water") ? artWater : artPower) : SQUARE_ART[q.kind]);

const SQUARE_HELP: Record<string, string> = {
  start: "Collect $200 when you pass or land here.",
  airport: "Rent is $25, $50, $100 or $200, by how many airports the owner holds.",
  company: "Rent is 5 times the dice, or 12 times if the owner holds both.",
  lucky: "Draw a card: it could go either way.",
  prison: "Nothing happens if you land here. If you're sent here, it takes doubles, $50 or a Pardon to leave.",
  goprison: "Go straight to Prison, without collecting at Start.",
  vacation: "Taxes, card fines and Prison fees pile up in a pot. Land here and it's all yours.",
};
const BUILT_NAME = ["", "1 house", "2 houses", "3 houses", "4 houses", "a hotel"];
const RENT_NAME = ["Rent", "1 house", "2 houses", "3 houses", "4 houses", "Hotel"];

// Each tile runs from its outer edge in, so all that differs between sides is the direction.
const TILE_FLOW: Record<Side, string> = { top: "flex-col", right: "flex-row-reverse", bottom: "flex-col-reverse", left: "flex-row" };
const TILE_TEXT: Record<Side, string> = { top: "", right: "[writing-mode:vertical-rl] rotate-180", bottom: "", left: "[writing-mode:vertical-rl]" };
const STRIP: Record<Side, string> = { top: "h-[30px] w-full", right: "h-full w-[30px]", bottom: "h-[30px] w-full", left: "h-full w-[30px]" };
const FLAG_ROOM: Record<Side, string> = { top: "pb-[17px]", right: "pl-[17px]", bottom: "pt-[17px]", left: "pr-[17px]" };
const FLAG_EDGE: Record<Side, string> = {
  top: "bottom-0 left-1/2 -translate-x-1/2 translate-y-1/2",
  right: "left-0 top-1/2 -translate-x-1/2 -translate-y-1/2",
  bottom: "top-0 left-1/2 -translate-x-1/2 -translate-y-1/2",
  left: "right-0 top-1/2 translate-x-1/2 -translate-y-1/2",
};

const PIP_LO = 0.26;
const PIP_MID = 0.5;
const PIP_HI = 0.74;
const PIPS: [number, number][][] = [
  [[PIP_MID, PIP_MID]],
  [[PIP_LO, PIP_LO], [PIP_HI, PIP_HI]],
  [[PIP_LO, PIP_LO], [PIP_MID, PIP_MID], [PIP_HI, PIP_HI]],
  [[PIP_LO, PIP_LO], [PIP_HI, PIP_LO], [PIP_LO, PIP_HI], [PIP_HI, PIP_HI]],
  [[PIP_LO, PIP_LO], [PIP_HI, PIP_LO], [PIP_MID, PIP_MID], [PIP_LO, PIP_HI], [PIP_HI, PIP_HI]],
  [[PIP_LO, PIP_LO], [PIP_HI, PIP_LO], [PIP_LO, PIP_MID], [PIP_HI, PIP_MID], [PIP_LO, PIP_HI], [PIP_HI, PIP_HI]],
];
// A cube seen from above, as three faces in a 100 unit box. Each transform maps a unit square onto
// a face, so a pip is a plain circle that comes out the right shape for that face.
const DIE_TOP = "matrix(37 21 -37 21 50 9)";
const DIE_LEFT = "matrix(37 21 0 41 13 30)";
const DIE_RIGHT = "matrix(37 -21 0 41 50 51)";
// What shows on the left and right when a value is on top. Opposite faces add to seven.
const DIE_SIDES: Record<number, [number, number]> = { 1: [2, 3], 2: [3, 1], 3: [1, 2], 4: [2, 1], 5: [1, 3], 6: [3, 2] };
const IDLE_DICE: [number, number] = [5, 3];
const FLICK_MS = 70;

const money = (n: number) => (n < 0 ? `-$${-n}` : `$${n}`);
const shortMoney = (n: number) => (n >= 1000 ? `$${Number((n / 1000).toFixed(1))}k` : `$${n}`);

const assetSquare = (m: Move) => m.city ?? m.square;

/** Clockwise from the top left, with a corner every ten squares. */
function ringCell(i: number): { row: number; col: number } {
  if (i <= SIDE) return { row: 0, col: i };
  if (i <= SIDE * 2) return { row: i - SIDE, col: SIDE };
  if (i <= SIDE * 3) return { row: SIDE, col: SIDE * 3 - i };
  return { row: SIDE * 4 - i, col: 0 };
}

const sideOf = (i: number): Side => (i < SIDE ? "top" : i < SIDE * 2 ? "right" : i < SIDE * 3 ? "bottom" : "left");

/** Where a grid track's middle is, in board units. */
const trackMiddle = (track: number) => (track === 0 ? CORNER_PX / 2 : track === SIDE ? BOARD_PX - CORNER_PX / 2 : CORNER_PX + (track - 0.5) * TILE_PX);

function walkPath(from: number, to: number): number[] {
  const steps = (to - from + RING) % RING;
  if (steps > MAX_WALK) return [from, to];
  return Array.from({ length: steps + 1 }, (_, n) => (from + n) % RING);
}

/** Its own leaf: a countdown that ticks in the board would redraw every square twice a second. */
function Countdown({ at, className = "" }: { at: number; className?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) setNow(Date.now());
    }, 500);
    return () => clearInterval(timer);
  }, []);
  const left = at - now;
  return <span className={`font-semibold tabular-nums ${left < 10_000 ? "text-rose-400" : "text-(--bright-text)"} ${className}`}>{clockText(left)}</span>;
}

/** Their picture, or for a guest, who has none, an initial on their seat's colour. */
function SeatFace({ seat, who, className }: { seat: number; who: PlaySeat | undefined; className: string }) {
  return (
    <span aria-hidden="true" className={`flex shrink-0 items-center justify-center overflow-hidden rounded-full font-bold leading-none ${who?.username ? "bg-(--bg-3)" : SEAT_FILL[seat]} ${SEAT_RING[seat]} ${className}`}>
      {who?.username ? <img src={safeAvatarUrl(who.pfp)} alt="" draggable={false} className="size-full object-cover" /> : who?.name.slice(0, 1)}
    </span>
  );
}

function SquareIcon({ q, size }: { q: Square; size: number }) {
  const art = artOf(q);
  return art ? <img src={art} alt="" aria-hidden="true" draggable={false} width={size} height={size} className="block shrink-0" /> : null;
}

function FlagDot({ flag, className }: { flag: string; className: string }) {
  return <img src={FLAGS[flag]?.src} alt="" aria-hidden="true" draggable={false} className={`block shrink-0 rounded-full ${className}`} />;
}

function DiePips({ value, transform, fill }: { value: number; transform: string; fill: string }) {
  return (
    <g transform={transform} fill={fill}>
      {PIPS[value - 1].map(([u, v]) => (
        <circle key={`${u}:${v}`} cx={u} cy={v} r={0.105} />
      ))}
    </g>
  );
}

/** Ivory on every theme: a die is an object on the table, so its colours aren't theme tokens. */
function DieArt({ value }: { value: number }) {
  const [left, right] = DIE_SIDES[value];
  return (
    <svg viewBox="0 0 100 100" aria-hidden="true" className="block size-full overflow-visible">
      <defs>
        <linearGradient id="rentday-die-top" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="1" stopColor="#efeef3" />
        </linearGradient>
        <linearGradient id="rentday-die-left" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#e6e5ec" />
          <stop offset="1" stopColor="#c6c4d0" />
        </linearGradient>
        <linearGradient id="rentday-die-right" x1="1" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#d6d4de" />
          <stop offset="1" stopColor="#adaab9" />
        </linearGradient>
      </defs>
      <path d="M50 9 87 30V71L50 92 13 71V30Z" fill="#9f9cab" stroke="#9f9cab" strokeWidth={10} strokeLinejoin="round" />
      <path d="M13 30 50 51V92L13 71Z" fill="url(#rentday-die-left)" stroke="url(#rentday-die-left)" strokeWidth={6} strokeLinejoin="round" />
      <path d="M50 51 87 30V71L50 92Z" fill="url(#rentday-die-right)" stroke="url(#rentday-die-right)" strokeWidth={6} strokeLinejoin="round" />
      <path d="M50 9 87 30 50 51 13 30Z" fill="url(#rentday-die-top)" stroke="url(#rentday-die-top)" strokeWidth={7} strokeLinejoin="round" />
      <path d="M13 30.5 50 51.5 87 30.5M50 51.5V92" fill="none" stroke="#ffffff" strokeOpacity={0.55} strokeWidth={1.1} strokeLinecap="round" />
      <DiePips value={value} transform={DIE_TOP} fill="#2b2733" />
      <DiePips value={left} transform={DIE_LEFT} fill="#4a4656" />
      <DiePips value={right} transform={DIE_RIGHT} fill="#3f3b4a" />
    </svg>
  );
}

function Die({ face, rolls, spin, still, doubles }: { face: number; rolls: number; spin: number; still: boolean | null; doubles: boolean }) {
  const [shown, setShown] = useState(face);
  const [body, animateBody] = useAnimate<HTMLDivElement>();
  const [floor, animateFloor] = useAnimate<HTMLDivElement>();
  const seen = useRef(rolls);
  useEffect(() => {
    const rolled = rolls !== seen.current;
    seen.current = rolls;
    if (!rolled || still) {
      setShown(face);
      return;
    }
    const seconds = DICE_MS / 1000;
    const times = [0, 0.42, 0.68, 0.84, 1];
    void animateBody(
      body.current,
      { y: ["0%", "-105%", "0%", "-26%", "0%"], rotate: [0, spin], scaleX: [1, 0.96, 1.07, 0.98, 1], scaleY: [1, 1.04, 0.92, 1.02, 1] },
      { y: { duration: seconds, times, ease: ["easeOut", "easeIn", "easeOut", "easeIn"] }, rotate: { duration: seconds * 0.8, ease: LAND }, scaleX: { duration: seconds, times }, scaleY: { duration: seconds, times } },
    );
    void animateFloor(floor.current, { opacity: [1, 0.3, 1, 0.75, 1], scale: [1, 0.55, 1, 0.85, 1] }, { duration: seconds, times });
    const flick = setInterval(() => setShown(1 + Math.floor(Math.random() * 6)), FLICK_MS);
    const land = setTimeout(() => {
      clearInterval(flick);
      setShown(face);
    }, DICE_MS * 0.62);
    return () => {
      clearInterval(flick);
      clearTimeout(land);
      setShown(face);
    };
  }, [rolls, face, spin, still, body, floor, animateBody, animateFloor]);
  return (
    <div className="relative size-(--die)">
      <div ref={floor} aria-hidden="true" className={`absolute inset-x-[8%] -bottom-[7%] h-[20%] rounded-[50%] ${doubles ? "bg-(--accent)/55" : "bg-black/45"}`} />
      <div ref={body} className="relative size-full">
        <DieArt value={shown} />
      </div>
    </div>
  );
}

/** `slot` of `count` is its place among the tokens on this square. That offset is on an inner
 * element, so someone landing beside a token that's still walking doesn't restart its walk. */
function Token({ seat, who, at, slot, count, active, traced, still }: { seat: number; who: PlaySeat | undefined; at: number; slot: number; count: number; active: boolean; traced: boolean; still: boolean | null }) {
  const [walk, setWalk] = useState({ at, path: [at] });
  if (walk.at !== at) setWalk({ at, path: walkPath(walk.at, at) });
  const { path } = walk;
  // Fanned along the tile's long side, tighter the more there are.
  const gap = count > 4 ? 8 : 18;
  const fan = (slot - (count - 1) / 2) * gap;
  const across = sideOf(at) === "top" || sideOf(at) === "bottom";
  return (
    <motion.span
      initial={false}
      animate={{ x: path.map((sq) => trackMiddle(ringCell(sq).col) - 17), y: path.map((sq) => trackMiddle(ringCell(sq).row) - 17) }}
      transition={still ? { duration: 0 } : { duration: WALK_MS / 1000, ease: EASE }}
      className={`absolute top-0 left-0 size-[34px] ${active || traced ? "z-10" : ""}`}
    >
      <motion.span
        initial={false}
        animate={{ x: across ? 0 : fan, y: across ? fan : 0, scale: traced ? 1.5 : active ? 1.2 : 1 }}
        transition={still ? { duration: 0 } : SPRING}
        className="relative block size-full rounded-full shadow-[0_3px_8px_rgb(0_0_0/0.55)]"
      >
        {active && !still && (
          <motion.span
            aria-hidden="true"
            animate={{ scale: [1, 1.55], opacity: [0.55, 0] }}
            transition={{ duration: 1.2, repeat: Infinity, ease: "easeOut" }}
            className={`absolute inset-0 rounded-full ${SEAT_RING[seat]}`}
          />
        )}
        <SeatFace seat={seat} who={who} className="size-full text-[15px]" />
      </motion.span>
    </motion.span>
  );
}

function StripLabel({ side, built, mortgaged, chip, owned, seat, small, corner }: { side: Side; built: number; mortgaged: boolean; chip: string | null; owned: boolean; seat: number; small: boolean; corner: boolean }) {
  const size = small ? "text-[24px]" : "text-[14px]";
  return (
    <span className={`relative z-10 flex items-center gap-[3px] leading-none font-semibold tabular-nums ${size} ${corner ? "" : TILE_TEXT[side]} ${owned ? SEAT_TEXT[seat] : "rounded-[5px] bg-(--bright-text)/12 px-[5px] py-[3px] text-(--bright-text)"}`}>
      {mortgaged ? (
        <Lock size={small ? 24 : 15} />
      ) : (
        <>
          {built > 0 && !small && (
            <>
              <img src={built === 5 ? artHotel : artHouse} alt="" aria-hidden="true" draggable={false} width={15} height={15} />
              {built < 5 && <span>{built}</span>}
            </>
          )}
          {chip}
        </>
      )}
    </span>
  );
}

function SquareCell({
  q,
  i,
  flag,
  chip,
  owner,
  built,
  mortgaged,
  ownerName,
  picked,
  dim,
  glow,
  small,
  onPick,
}: {
  q: Square;
  i: number;
  flag: string | null;
  chip: string | null;
  owner: number;
  built: number;
  mortgaged: boolean;
  ownerName: string;
  picked: boolean;
  dim: boolean;
  glow: boolean;
  small: boolean;
  onPick: (i: number) => void;
}) {
  const { row, col } = ringCell(i);
  const side = sideOf(i);
  const corner = i % SIDE === 0;
  const owned = owner >= 0;
  const label = [q.name, ownerName && `owned by ${ownerName}`, chip && !mortgaged && (ownerName ? `rent ${chip}` : chip), built > 0 && BUILT_NAME[built], mortgaged && "mortgaged"].filter(Boolean).join(", ");
  const nameSize = q.name.length > 10 ? "text-[15px]" : q.name.length > 8 ? "text-[17px]" : "text-[19px]";
  const wash = flag ? washes.get(flag) : undefined;
  return (
    <button
      type="button"
      onClick={() => onPick(i)}
      aria-label={label}
      aria-pressed={picked}
      style={{ gridRow: row + 1, gridColumn: col + 1 }}
      className={`group relative flex min-h-0 min-w-0 items-center rounded-[9px] bg-linear-to-br from-(--bg-3) to-(--bg-2) transition-opacity ${corner ? "flex-col justify-center gap-[5px]" : TILE_FLOW[side]} ${dim ? "opacity-35" : mortgaged ? "opacity-55" : ""} ${picked ? SEAT_EDGE[0] : ""}`}
    >
      {flag && (
        <span aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]">
          {wash ? (
            <img src={wash} alt="" draggable={false} className="size-full object-cover opacity-30" />
          ) : (
            <span className="block size-full opacity-25" style={{ backgroundImage: `linear-gradient(135deg, ${FLAGS[flag]?.tint[0]}, ${FLAGS[flag]?.tint[1]})` }} />
          )}
        </span>
      )}
      <span aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-[inherit] bg-(--bright-text) opacity-0 transition-opacity group-hover:opacity-5" />

      {corner ? (
        <>
          {q.kind === "prison" && (
            <span aria-hidden="true" className="absolute inset-0 overflow-hidden rounded-[inherit] opacity-30 [background-image:repeating-linear-gradient(90deg,var(--text-muted)_0_5px,transparent_5px_19px)]" />
          )}
          <span className="relative">
            <SquareIcon q={q} size={small ? 76 : 54} />
          </span>
          {!small && <span className={`relative leading-none text-(--bright-text) text-[21px] ${NAME_FONT}`}>{q.name}</span>}
          {chip && <StripLabel side={side} built={0} mortgaged={false} chip={chip} owned={false} seat={0} small={small} corner />}
        </>
      ) : (
        <>
          {chip && (
            <span className={`relative flex shrink-0 items-center justify-center overflow-hidden ${STRIP[side]} ${side === "top" ? "rounded-t-[9px]" : side === "bottom" ? "rounded-b-[9px]" : side === "left" ? "rounded-l-[9px]" : "rounded-r-[9px]"}`}>
              {owned && !mortgaged && (
                <motion.span key={owner} aria-hidden="true" initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ duration: 0.3, ease: "easeOut" }} className={`absolute top-1/2 left-1/2 size-[100px] -translate-x-1/2 -translate-y-1/2 rounded-full ${SEAT_FILL[owner]}`} />
              )}
              <StripLabel side={side} built={built} mortgaged={mortgaged} chip={chip} owned={owned && !mortgaged} seat={owner} small={small} corner={false} />
            </span>
          )}
          <span className={`relative flex min-h-0 min-w-0 flex-1 items-center justify-center self-stretch overflow-hidden ${flag ? FLAG_ROOM[side] : `gap-[3px] ${side === "left" || side === "right" ? "flex-row" : "flex-col"}`}`}>
            {!flag && <SquareIcon q={q} size={small ? 44 : 30} />}
            {!small && (
              <span className={`max-h-full max-w-full text-center leading-[0.95] text-(--bright-text) [text-shadow:0_1px_2px_rgb(0_0_0/0.35)] ${flag ? nameSize : "text-[15px]"} ${NAME_FONT} ${TILE_TEXT[side]}`}>{q.name}</span>
            )}
          </span>
          {flag && <FlagDot flag={flag} className={`absolute z-10 shadow-[0_2px_5px_rgb(0_0_0/0.45)] ${small ? "size-[46px]" : "size-[34px]"} ${FLAG_EDGE[side]}`} />}
        </>
      )}
      {glow && owned && (
        <motion.span aria-hidden="true" initial={{ opacity: 0 }} animate={{ opacity: [0, 1, 1, 0] }} transition={{ duration: GLOW_S, times: [0, 0.1, 0.7, 1] }} className={`pointer-events-none absolute inset-0 z-20 rounded-[inherit] ${SEAT_EDGE[owner]}`} />
      )}
    </button>
  );
}

/** The board's natural size against the space it's been given. */
function useBoardScale() {
  const frame = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const measure = () => setScale(el.clientWidth / BOARD_PX);
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  return { frame, scale };
}

/** Holds a roll's result back until its dice have landed and its token has walked, so the money and
 * the buttons don't change before the player has seen why. A hidden tab or reduced motion skips it. */
function usePacedView(view: PlayView, still: boolean | null): PlayView {
  const [shown, setShown] = useState(view);
  const latest = useRef(view);
  const busy = useRef(false);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => {
    latest.current = view;
    if (busy.current) return;
    if (!((view.rolls as number) > (shown.rolls as number)) || still || document.hidden) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setShown(view);
      return;
    }
    busy.current = true;
    // No buttons while it plays out: the moves on offer are from before the roll.
    setShown({ ...shown, dice: view.dice, rolls: view.rolls, legal: [] });
    timers.current.push(
      setTimeout(() => {
        setShown((now) => ({ ...now, pos: latest.current.pos }));
        timers.current.push(
          setTimeout(() => {
            busy.current = false;
            setShown(latest.current);
          }, WALK_MS),
        );
      }, DICE_MS),
    );
  }, [view, shown, still]);
  useEffect(() => {
    const running = timers;
    return () => running.current.forEach(clearTimeout);
  }, []);
  return shown;
}

/** Cash with what just changed floating off it, in its own leaf so only this row redraws. */
function CashAmount({ value }: { value: number }) {
  const [bubbles, setBubbles] = useState<{ id: number; delta: number }[]>([]);
  const before = useRef(value);
  const next = useRef(0);
  useEffect(() => {
    const delta = value - before.current;
    before.current = value;
    if (!delta) return;
    const id = next.current++;
    setBubbles((now) => [...now, { id, delta }]);
    const timer = setTimeout(() => setBubbles((now) => now.filter((b) => b.id !== id)), 1800);
    return () => clearTimeout(timer);
  }, [value]);
  return (
    <span className="relative shrink-0 text-sm font-semibold text-(--bright-text) tabular-nums">
      {money(value)}
      <AnimatePresence>
        {bubbles.map((b) => (
          <motion.span
            key={b.id}
            aria-hidden="true"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: [0, 1, 1, 0], y: -22 }}
            transition={{ duration: 1.8, times: [0, 0.1, 0.7, 1], ease: "easeOut" }}
            className={`pointer-events-none absolute right-0 bottom-full text-xs font-bold whitespace-nowrap ${b.delta > 0 ? "text-emerald-400" : "text-rose-400"}`}
          >
            {b.delta > 0 ? "+" : "-"}${Math.abs(b.delta)}
          </motion.span>
        ))}
      </AnimatePresence>
    </span>
  );
}

const CONFETTI_MS = 3200;
const CONFETTI_COLOURS = ["#fb7185", "#34d399", "#fbbf24", "#f8fafc"];

/** A short burst for a win. Drawn on a canvas so it costs nothing once it's finished. */
function Confetti() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx) return;
    el.width = el.clientWidth;
    el.height = el.clientHeight;
    const bits = Array.from({ length: 90 }, () => ({
      x: el.width / 2,
      y: el.height * 0.45,
      vx: (Math.random() - 0.5) * 11,
      vy: -3 - Math.random() * 9,
      size: 4 + Math.random() * 5,
      spin: Math.random() * 6,
      colour: CONFETTI_COLOURS[Math.floor(Math.random() * CONFETTI_COLOURS.length)],
    }));
    const start = performance.now();
    let frame = 0;
    const draw = (now: number) => {
      const age = now - start;
      ctx.clearRect(0, 0, el.width, el.height);
      ctx.globalAlpha = Math.max(0, 1 - age / CONFETTI_MS);
      for (const b of bits) {
        b.x += b.vx;
        b.y += b.vy;
        b.vy += 0.22;
        b.vx *= 0.99;
        b.spin += 0.2;
        ctx.fillStyle = b.colour;
        ctx.fillRect(b.x, b.y, b.size, b.size * Math.abs(Math.cos(b.spin)));
      }
      if (age < CONFETTI_MS) frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, []);
  return <canvas ref={canvas} aria-hidden="true" className="pointer-events-none absolute inset-0 z-30 size-full" />;
}

function assetLabel(m: Move): string {
  if (m.t === "build") return `Build (-$${m.cost})`;
  if (m.t === "sell") return `Sell a building (+$${m.gain})`;
  if (m.t === "mortgage") return `Mortgage (+$${m.gain})`;
  return `Lift mortgage (-$${m.cost})`;
}

const isAsset = (m: Move) => m.t === "build" || m.t === "sell" || m.t === "mortgage" || m.t === "unmortgage";

function SquareDetail({
  q,
  country,
  ownerName,
  rentNow,
  built,
  mortgaged,
  pot,
  moves,
  act,
  onClose,
}: {
  q: Square;
  country: Country | null;
  ownerName: string;
  rentNow: number | null;
  built: number;
  mortgaged: boolean;
  pot: number;
  moves: Move[];
  act: (input: unknown) => void;
  onClose: (() => void) | null;
}) {
  const owned = q.price !== undefined;
  return (
    <section aria-label={q.name} className={`${CARD} flex flex-col gap-2`}>
      <div className="flex items-start gap-2">
        {country ? (
          <FlagDot flag={country.flag} className="mt-0.5 size-5" />
        ) : (
          <span className="mt-0.5 shrink-0">
            <SquareIcon q={q} size={18} />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <h3 className="flex flex-wrap items-center gap-1.5 text-base font-semibold text-(--bright-text)">
            {q.name}
            {mortgaged && <span className={ACCENT_TAG}>Mortgaged</span>}
          </h3>
          {country && <p className="text-xs text-(--text-muted)">{country.name}</p>}
        </div>
        {onClose && (
          <button type="button" onClick={onClose} aria-label="Close" title="Close" className={BTN_ICON}>
            <X size={16} />
          </button>
        )}
      </div>

      {q.kind === "tax" ? (
        <p className="text-xs text-(--text)">Pay {money(q.fee ?? 0)} into the Vacation pot.</p>
      ) : (
        SQUARE_HELP[q.kind] && <p className="text-xs text-(--text)">{SQUARE_HELP[q.kind]}</p>
      )}
      {q.kind === "vacation" && pot > 0 && (
        <p className="text-xs text-(--text)">
          The pot is at <span className="font-semibold text-(--bright-text)">{money(pot)}</span>.
        </p>
      )}

      {owned && (
        <p className="text-xs text-(--text)">
          Price <span className="font-semibold text-(--bright-text)">{money(q.price!)}</span>
          {" · "}
          {ownerName ? `Owned by ${ownerName}` : "Owned by the bank"}
          {built > 0 && ` · ${BUILT_NAME[built]}`}
          {rentNow !== null && (
            <>
              {" · Rent now "}
              <span className="font-semibold text-(--bright-text)">{money(rentNow)}</span>
            </>
          )}
        </p>
      )}

      {q.rents && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-xs">
          {q.rents.map((rent, step) => (
            <div key={step} className={`flex justify-between gap-1 ${built === step && built > 0 ? "font-semibold text-(--bright-text)" : "text-(--text-muted)"}`}>
              <dt className="whitespace-nowrap">{RENT_NAME[step]}</dt>
              <dd className="text-(--text)">{money(rent)}</dd>
            </div>
          ))}
        </dl>
      )}
      {q.house !== undefined && <p className="text-xs text-(--text-muted)">The whole country doubles the rent. Buildings cost {money(q.house)} each.</p>}

      {moves.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {moves.map((m) => (
            <button key={m.t} type="button" onClick={() => act(m)} className={btnDense(BTN_SECONDARY)}>
              {assetLabel(m)}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function dealText(deal: Deal, squares: Square[]): string {
  const parts = [...(deal.cash ? [money(deal.cash)] : []), ...deal.squares.map((sq) => squares[sq].name)];
  return parts.length ? parts.join(", ") : "nothing";
}

function OfferCard({
  from,
  offer,
  squares,
  name,
  moves,
  paused,
  act,
}: {
  from: number;
  offer: Offer;
  squares: Square[];
  name: (seat: number) => string;
  moves: Move[];
  /** An auction or debt holds every deal up for now, whether or not it still works. */
  paused: boolean;
  act: (input: unknown) => void;
}) {
  const accept = moves.find((m) => m.t === "accept" && m.from === from);
  const decline = moves.find((m) => m.t === "decline" && m.from === from);
  const withdraw = moves.find((m) => m.t === "withdraw");
  return (
    <div className={`${CARD} flex flex-col gap-2`}>
      <div className="flex items-center justify-between gap-2">
        <p className="min-w-0 truncate text-xs font-semibold text-(--bright-text)">
          {name(from)} offers {name(offer.to)}
        </p>
        <Countdown at={offer.at} className="shrink-0 text-xs" />
      </div>
      <p className="text-xs text-(--text)">
        <span className="text-(--text-muted)">{name(from)} gives </span>
        {dealText(offer.give, squares)}
      </p>
      <p className="text-xs text-(--text)">
        <span className="text-(--text-muted)">{name(offer.to)} gives </span>
        {dealText(offer.get, squares)}
      </p>
      {decline && !accept && !paused && <p className="text-[11px] text-(--text-muted)">This deal can't go through as it stands.</p>}
      {(accept || decline || withdraw) && (
        <div className="flex flex-wrap gap-2">
          {accept && (
            <button type="button" onClick={() => act(accept)} className={btnDense(BTN_PRIMARY)}>
              Accept
            </button>
          )}
          {decline && (
            <button type="button" onClick={() => act(decline)} className={btnDense(BTN_SECONDARY)}>
              Decline
            </button>
          )}
          {withdraw && (
            <button type="button" onClick={() => act(withdraw)} className={btnDense(BTN_SECONDARY)}>
              Withdraw
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function SquareChips({ list, picked, squares, toggle }: { list: number[]; picked: number[]; squares: Square[]; toggle: (sq: number) => void }) {
  if (!list.length) return <p className="text-[11px] text-(--text-muted)">Nothing to trade here.</p>;
  return (
    <div className="flex flex-wrap gap-1">
      {list.map((sq) => {
        const on = picked.includes(sq);
        return (
          <button
            key={sq}
            type="button"
            aria-pressed={on}
            onClick={() => toggle(sq)}
            className={`min-h-8 rounded-full px-2.5 py-1 text-[11px] transition-colors ${on ? "bg-(--accent) font-semibold text-black" : "bg-(--bg-3) text-(--text) hover:bg-(--bg-4) hover:text-(--bright-text)"}`}
          >
            {squares[sq].name}
          </button>
        );
      })}
    </div>
  );
}

const cashValue = (text: string) => Math.max(0, Math.floor(Number(text) || 0));

/** Keeps its own typing here, so a keystroke doesn't redraw the board. It stays mounted
 * through an auction or debt, so one starting mid-deal doesn't wipe what's been typed. */
function TradeForm({
  me,
  others,
  tradable,
  owner,
  squares,
  name,
  paused,
  act,
}: {
  me: number;
  others: number[];
  tradable: number[];
  owner: number[];
  squares: Square[];
  name: (seat: number) => string;
  paused: boolean;
  act: (input: unknown) => void;
}) {
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState<number | null>(null);
  const [give, setGive] = useState<number[]>([]);
  const [get, setGet] = useState<number[]>([]);
  const [giveCash, setGiveCash] = useState("");
  const [getCash, setGetCash] = useState("");

  if (!open) {
    return (
      <button type="button" disabled={paused} onClick={() => setOpen(true)} className={`${BTN_SECONDARY} w-full`}>
        Offer a trade
      </button>
    );
  }

  const target = to !== null && others.includes(to) ? to : null;
  const flip = (list: number[], sq: number) => (list.includes(sq) ? list.filter((x) => x !== sq) : [...list, sq]);
  // A square can leave someone's hands while the form is open; only what still fits is sent.
  const giving = give.filter((sq) => owner[sq] === me && tradable.includes(sq));
  const getting = get.filter((sq) => owner[sq] === target && tradable.includes(sq));
  const empty = !giving.length && !getting.length && !cashValue(giveCash) && !cashValue(getCash);

  const send = () => {
    act({ t: "offer", to: target, give: { cash: cashValue(giveCash), squares: giving }, get: { cash: cashValue(getCash), squares: getting } });
    setGive([]);
    setGet([]);
    setGiveCash("");
    setGetCash("");
    setTo(null);
    setOpen(false);
  };

  return (
    <section aria-label="Offer a trade" className={`${CARD} flex flex-col gap-3`}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-(--bright-text)">Offer a trade</h3>
        <button type="button" onClick={() => setOpen(false)} aria-label="Close the trade form" title="Close the trade form" className={BTN_ICON}>
          <X size={16} />
        </button>
      </div>
      <div>
        <span className={FIELD_LABEL}>With</span>
        <div className="flex flex-wrap gap-1">
          {others.map((seat) => (
            <button
              key={seat}
              type="button"
              aria-pressed={target === seat}
              onClick={() => {
                setTo(seat);
                setGet([]);
              }}
              className={`min-h-8 rounded-full px-2.5 py-1 text-[11px] transition-colors ${target === seat ? "bg-(--accent) font-semibold text-black" : "bg-(--bg-3) text-(--text) hover:bg-(--bg-4) hover:text-(--bright-text)"}`}
            >
              {name(seat)}
            </button>
          ))}
        </div>
      </div>
      {target !== null && (
        <>
          <div className="flex flex-col gap-1.5">
            <label className={FIELD_LABEL} htmlFor="rentday-give-cash">
              You give
            </label>
            <input
              id="rentday-give-cash"
              type="number"
              inputMode="numeric"
              min={0}
              placeholder="Cash"
              value={giveCash}
              onChange={(e) => setGiveCash(e.target.value)}
              className={INPUT}
            />
            <SquareChips list={tradable.filter((sq) => owner[sq] === me)} picked={giving} squares={squares} toggle={(sq) => setGive(flip(giving, sq))} />
          </div>
          <div className="flex flex-col gap-1.5">
            <label className={FIELD_LABEL} htmlFor="rentday-get-cash">
              You get
            </label>
            <input
              id="rentday-get-cash"
              type="number"
              inputMode="numeric"
              min={0}
              placeholder="Cash"
              value={getCash}
              onChange={(e) => setGetCash(e.target.value)}
              className={INPUT}
            />
            <SquareChips list={tradable.filter((sq) => owner[sq] === target)} picked={getting} squares={squares} toggle={(sq) => setGet(flip(getting, sq))} />
          </div>
          <button type="button" disabled={empty || paused} onClick={send} className={BTN_PRIMARY}>
            Send offer
          </button>
        </>
      )}
    </section>
  );
}

function YourPlaces({
  mine,
  squares,
  countries,
  rent,
  built,
  mortgaged,
  onPick,
}: {
  mine: number[];
  squares: Square[];
  countries: Country[];
  rent: (number | null)[];
  built: number[];
  mortgaged: boolean[];
  onPick: (sq: number) => void;
}) {
  const groups = new Map<string, number[]>();
  for (const sq of mine) {
    const q = squares[sq];
    const group = q.country !== undefined ? countries[q.country].name : q.kind === "airport" ? "Airports" : "Companies";
    groups.set(group, [...(groups.get(group) ?? []), sq]);
  }
  return (
    <section aria-label="Your places" className={`${CARD} flex flex-col gap-2`}>
      <h3 className="text-sm font-semibold text-(--bright-text)">Your places</h3>
      {[...groups].map(([group, list]) => (
        <div key={group}>
          <h4 className={FIELD_LABEL}>{group}</h4>
          {list.map((sq) => {
            const q = squares[sq];
            const due = rent[sq];
            return (
              <button key={sq} type="button" onClick={() => onPick(sq)} className={MENU_ROW}>
                {q.country !== undefined ? (
                  <FlagDot flag={countries[q.country].flag} className="size-3.5" />
                ) : (
                  <span className="shrink-0">
                    <SquareIcon q={q} size={14} />
                  </span>
                )}
                <span className="min-w-0 flex-1 truncate text-left">{q.name}</span>
                <span className="shrink-0 text-[11px] tabular-nums text-(--text-muted)">
                  {mortgaged[sq] ? "Mortgaged" : [built[sq] > 0 && BUILT_NAME[built[sq]], due !== null && money(due)].filter(Boolean).join(" · ")}
                </span>
              </button>
            );
          })}
        </div>
      ))}
    </section>
  );
}

export default function RentDayBoard({ match, view: liveView, act, lobby }: BoardProps) {
  const still = useReducedMotion();
  const view = usePacedView(liveView, still);
  const { frame, scale } = useBoardScale();
  const [picked, setPicked] = useState<number | null>(null);
  const [traced, setTraced] = useState<number | null>(null);
  const [glowing, setGlowing] = useState<number[]>([]);
  const [card, setCard] = useState<string | null>(null);
  const [sound, setSound] = useState(soundOn);
  const [party, setParty] = useState(false);
  const [, setWashed] = useState(0);
  const detail = useRef<HTMLDivElement>(null);

  const squares = view.squares as Square[];
  const countries = view.countries as Country[];
  const turn = view.turn as number;
  const turns = view.turns as number;
  const phase = view.phase as "roll" | "buy" | "done";
  const dice = view.dice as [number, number] | null;
  const rolls = view.rolls as number;
  const capAt = view.capAt as number;
  const turnAt = view.turnAt as number;
  const cash = view.cash as number[];
  const worth = view.worth as number[];
  const pos = view.pos as number[];
  const held = view.held as number[];
  const outAt = view.outAt as number[];
  const owner = view.owner as number[];
  const built = view.built as number[];
  const mortgaged = view.mortgaged as boolean[];
  const rent = view.rent as (number | null)[];
  const pot = view.pot as number;
  const pass = view.pass as number;
  const auction = view.auction as Auction | null;
  const debt = view.debt as Debt | null;
  const offers = view.offers as (Offer | null)[];
  const tradable = view.tradable as number[];
  const log = view.log as string[];
  const moves = view.legal as Move[];

  const me = match.you;
  const waiting = match.status === "lobby";
  const live = match.status === "active";
  const over = match.status === "done";
  const small = scale > 0 && scale < SMALL_SCALE;
  const name = (seat: number) => match.seats[seat]?.name ?? `Player ${seat + 1}`;
  const ownerName = (sq: number) => (owner[sq] >= 0 ? name(owner[sq]) : "");
  const line = (text: string) => text.replace(/\{(\d)\}/g, (_, seat: string) => name(Number(seat)));
  const seats = cash.map((_, seat) => seat);
  const find = (t: string) => moves.find((m) => m.t === t);
  const won = over && me !== null && match.result?.places[me] === 1;
  const lost = over && me !== null && !won;

  // The name font, loaded here and only with the letters the board uses.
  useEffect(() => {
    const letters = [...new Set(squares.map((q) => q.name).join(""))].join("");
    const id = "rentday-name-font";
    if (document.getElementById(id)) return;
    const link = document.createElement("link");
    link.id = id;
    link.rel = "stylesheet";
    link.href = `https://fonts.googleapis.com/css2?family=Yanone+Kaffeesatz:wght@400&display=swap&text=${encodeURIComponent(letters)}`;
    document.head.appendChild(link);
  }, [squares]);

  useEffect(() => {
    for (const { flag } of countries) if (!washes.has(flag)) makeWash(flag, () => setWashed((n) => n + 1));
  }, [countries]);

  const heard = useRef<SoundState>(view as unknown as SoundState);
  const cardSeen = useRef(log.at(-1));
  useEffect(() => {
    const now = view as unknown as SoundState;
    for (const name of soundsFor(heard.current, now, me)) playSound(name);
    heard.current = now;
    const newest = log.at(-1);
    if (newest === cardSeen.current) return;
    cardSeen.current = newest;
    const drew = newest?.split(" drew: ")[1];
    if (!drew) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCard(drew);
    const timer = setTimeout(() => setCard(null), CARD_MS);
    return () => clearTimeout(timer);
  }, [view, me, log]);

  // Who holds each whole country, to light it up as it's completed.
  const holdings = countries.map((_, c) => {
    const cities = squares.flatMap((q, sq) => (q.country === c ? [sq] : []));
    return owner[cities[0]] >= 0 && cities.every((sq) => owner[sq] === owner[cities[0]]) ? owner[cities[0]] : -1;
  });
  const holdingsKey = holdings.join();
  const heldBefore = useRef(holdingsKey);
  useEffect(() => {
    const before = heldBefore.current.split(",").map(Number);
    heldBefore.current = holdingsKey;
    const fresh = holdingsKey.split(",").flatMap((h, c) => (Number(h) >= 0 && Number(h) !== before[c] ? [c] : []));
    if (!fresh.length) return;
    setGlowing(fresh);
    const timer = setTimeout(() => setGlowing([]), GLOW_S * 1000);
    return () => clearTimeout(timer);
  }, [holdingsKey]);

  const ended = useRef(over);
  useEffect(() => {
    if (!over || ended.current) return;
    ended.current = true;
    if (won) {
      playSound("win");
      // Only as it ends: reopening a finished game shouldn't set it off again.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setParty(true);
    } else if (lost) playSound("lose");
  }, [over, won, lost]);

  const chipFor = (sq: number): string | null => {
    const q = squares[sq];
    if (mortgaged[sq]) return "M";
    if (owner[sq] < 0) {
      if (q.kind === "vacation") return pot > 0 ? shortMoney(pot) : null;
      const cost = q.price ?? q.fee;
      return cost === undefined ? null : shortMoney(cost);
    }
    const due = rent[sq];
    if (due !== null) return shortMoney(due);
    // A company's rent rides on the dice, so the server has no figure for it.
    return `${squares.filter((c, at) => c.kind === "company" && owner[at] === owner[sq]).length === 2 ? 12 : 5}x`;
  };

  const forSale = auction ? auction.square : live && phase === "buy" ? pos[turn] : null;
  const shown = picked ?? forSale;
  const shownMoves = shown === null ? [] : moves.filter((m) => isAsset(m) && assetSquare(m) === shown);
  const assetMoves = moves.filter(isAsset);
  const bids = moves.filter((m) => m.t === "bid");
  // The one waiting on you first: it's on a clock.
  const deals = offers.flatMap((offer, from) => (offer ? [{ offer, from }] : [])).sort((a, b) => Number(b.offer.to === me) - Number(a.offer.to === me));
  const mine = me === null ? [] : squares.flatMap((_, sq) => (owner[sq] === me ? [sq] : []));

  const turnLine = !live
    ? "Game over"
    : auction
      ? `Auction: ${squares[auction.square].name}`
      : debt
        ? `${debt.seat === me ? "You owe" : `${name(debt.seat)} owes`} ${money(debt.amount)}`
        : me === turn
          ? "Your turn"
          : `${name(turn)} is playing`;
  const clockAt = !live ? 0 : auction ? auction.at : debt ? debt.at : turnAt;
  const hasActions = !auction && !debt && (find("roll") || find("buy") || find("auction") || find("end"));

  // The detail is at the top of the panel and the list that opens it at the bottom.
  useEffect(() => {
    if (picked !== null) detail.current?.scrollIntoView({ block: "nearest", behavior: still ? "auto" : "smooth" });
  }, [picked, still]);

  const goBankrupt = async () => {
    const ok = await confirmDialog({
      message: debt && debt.to >= 0 ? `${name(debt.to)} gets your cash, up to what you owe, and everything else goes back to the bank. You're out of the game.` : "Everything you hold goes back to the bank, and you're out of the game.",
      danger: true,
    });
    if (ok) act({ t: "bankrupt" });
  };

  const toggleSound = () => {
    setSoundOn(!sound);
    setSound(!sound);
  };

  return (
    // The container is a wrapper because an element can't query itself.
    <div className="@container/room my-auto w-full">
      <div className="flex w-full flex-col items-center gap-3 @3xl/room:flex-row @3xl/room:items-start @3xl/room:justify-center">
        {/* 100cqh is the room's own height, so the whole board is on screen without guessing at the shell
            around it. It never draws above its natural size: on a big screen the room zooms as a whole. */}
        <div className="w-full max-w-[min(100%,100cqh,840px)] min-w-0 @3xl/room:w-[min(100cqh,840px)]">
          <div ref={frame} className="@container/board relative aspect-square w-full">
            {party && !still && <Confetti />}
            <div
              className="absolute top-0 left-0 grid origin-top-left gap-[2px]"
              style={{
                width: BOARD_PX,
                height: BOARD_PX,
                transform: `scale(${scale})`,
                gridTemplateColumns: `${CORNER_PX}px repeat(9, 1fr) ${CORNER_PX}px`,
                gridTemplateRows: `${CORNER_PX}px repeat(9, 1fr) ${CORNER_PX}px`,
              }}
            >
              {squares.map((q, i) => (
                <SquareCell
                  key={i}
                  q={q}
                  i={i}
                  flag={q.country !== undefined ? countries[q.country].flag : null}
                  chip={chipFor(i)}
                  owner={owner[i]}
                  built={built[i]}
                  mortgaged={mortgaged[i]}
                  ownerName={ownerName(i)}
                  picked={shown === i}
                  dim={traced !== null && owner[i] !== traced}
                  glow={q.country !== undefined && glowing.includes(q.country)}
                  small={small}
                  onPick={(sq) => setPicked((now) => (now === sq ? null : sq))}
                />
              ))}
              <div className="pointer-events-none absolute inset-0 z-20" aria-hidden="true">
                {seats.map((seat) => {
                  if (outAt[seat] >= 0) return null;
                  const here = seats.filter((other) => outAt[other] < 0 && pos[other] === pos[seat]);
                  return <Token key={seat} seat={seat} who={match.seats[seat]} at={pos[seat]} slot={here.indexOf(seat)} count={here.length} active={live && seat === turn} traced={traced === seat} still={still} />;
                })}
              </div>
            </div>

            {/* Not scaled with the board: these stay big enough to read and press on a phone. */}
            <div className="absolute inset-[15.5%] z-10 flex flex-col overflow-y-auto text-center">
              {/* An auto margin, not justify-center, which would cut the top off when it overflows. */}
              <div className="my-auto flex w-full flex-col items-center gap-2 @md/board:gap-3">
                {live && clockAt > 0 && (
                  <span className="rounded-full bg-(--bg-3) px-3 py-0.5 text-xs @md/board:text-sm">
                    <Countdown at={clockAt} />
                  </span>
                )}

                <div role="img" aria-label={dice ? `Last roll: ${dice[0]} and ${dice[1]}` : "Dice"} className="flex items-center justify-center gap-[2.5cqw] pt-[calc(var(--die)*0.3)] pb-[calc(var(--die)*0.2)] [--die:max(3rem,12.5cqw)]">
                  {(dice ?? IDLE_DICE).map((face, i) => (
                    <Die key={i} face={face} rolls={rolls} spin={i ? -720 : 720} still={still} doubles={!!dice && dice[0] === dice[1]} />
                  ))}
                </div>

                <div className="flex w-full min-w-0 flex-col items-center gap-2 @md/board:gap-3">
                {lobby ? (
                  <div className="w-full min-w-0">{lobby}</div>
                ) : (
                  <>
                    <AnimatePresence mode="wait" initial={false}>
                      <motion.p
                        key={turnLine}
                        aria-live="polite"
                        initial={still ? false : { opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={still ? undefined : { opacity: 0, y: -6 }}
                        transition={{ duration: 0.16 }}
                        className="flex min-w-0 items-center gap-2 text-base font-semibold text-(--bright-text) @md/board:text-xl"
                      >
                        {live && !auction && !debt && <SeatFace seat={turn} who={match.seats[turn]} className="size-6 text-[11px] @md/board:size-7" />}
                        {turnLine}
                      </motion.p>
                    </AnimatePresence>

                    <AnimatePresence>
                      {card && (
                        <motion.div
                          initial={still ? false : { opacity: 0, y: 14, scale: 0.96 }}
                          animate={{ opacity: 1, y: 0, scale: 1 }}
                          exit={still ? undefined : { opacity: 0, y: 8 }}
                          transition={SPRING}
                          className="flex max-w-sm items-center gap-2 rounded-xl border border-(--accent)/40 bg-(--bg-3) px-3 py-2 text-left text-xs text-(--bright-text)"
                        >
                          <img src={artLucky} alt="" aria-hidden="true" width={20} height={20} className="shrink-0" />
                          {card}
                        </motion.div>
                      )}
                    </AnimatePresence>

                    {auction && live && (
                      <section aria-label="Auction" className="flex flex-col items-center gap-2">
                        <p className="text-sm text-(--text)">{auction.bidder >= 0 ? <>High bid <span className="font-semibold text-(--bright-text)">{money(auction.high)}</span> from {auction.bidder === me ? "you" : name(auction.bidder)}</> : "No bids yet. Bidding starts at $10."}</p>
                        {(bids.length > 0 || find("pass")) && (
                          <div className="flex flex-wrap justify-center gap-1.5">
                            {bids.map((m) => (
                              <button key={m.amount} type="button" onClick={() => act(m)} className={BTN_PRIMARY}>
                                Bid {money(m.amount ?? 0)}
                              </button>
                            ))}
                            {find("pass") && (
                              <button type="button" onClick={() => act(find("pass"))} className={BTN_SECONDARY}>
                                Pass
                              </button>
                            )}
                          </div>
                        )}
                      </section>
                    )}

                    {debt?.seat === me &&
                      live &&
                      (find("settle") ? (
                        <button type="button" onClick={() => act(find("settle"))} className={btnCta(BTN_PRIMARY)}>
                          Pay {money(debt.amount)}
                        </button>
                      ) : (
                        <p className="text-sm text-(--text)">Sell or mortgage to raise the rest.</p>
                      ))}

                    {hasActions && (
                      <motion.div initial={still ? false : { opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} transition={SPRING} className="flex flex-col items-center gap-2">
                        {me !== null && held[me] >= 0 && phase === "roll" && <p className="text-sm text-(--text)">You're in Prison. Roll doubles to walk out.</p>}
                        <div className="flex flex-wrap justify-center gap-2">
                          {find("roll") && (
                            <button type="button" onClick={() => act(find("roll"))} className={`${btnCta(BTN_PRIMARY)} shadow-lg shadow-(--accent)/25`}>
                              Roll the dice
                            </button>
                          )}
                          {find("pay") && (
                            <button type="button" onClick={() => act(find("pay"))} className={btnCta(BTN_SECONDARY)}>
                              Pay {money(find("pay")?.cost ?? 0)} to leave
                            </button>
                          )}
                          {find("card") && (
                            <button type="button" onClick={() => act(find("card"))} className={btnCta(BTN_SECONDARY)}>
                              Use your Pardon
                            </button>
                          )}
                          {find("buy") && (
                            <button type="button" onClick={() => act(find("buy"))} className={`${btnCta(BTN_PRIMARY)} shadow-lg shadow-(--accent)/25`}>
                              Buy for {money(squares[pos[turn]].price ?? 0)}
                            </button>
                          )}
                          {find("auction") && (
                            <button type="button" onClick={() => act(find("auction"))} className={btnCta(BTN_SECONDARY)}>
                              Pass it up
                            </button>
                          )}
                          {find("end") && (
                            <button type="button" onClick={() => act(find("end"))} className={btnCta(BTN_PRIMARY)}>
                              End turn
                            </button>
                          )}
                        </div>
                        {assetMoves.length > 0 && <p className="hidden text-[11px] text-(--text-muted) @md/board:block">Tap a square to build, sell or mortgage.</p>}
                      </motion.div>
                    )}

                    <div className="flex w-full flex-col gap-0.5">
                      {/* The card on show already says this, and on a phone there's no room to say it twice. */}
                      {log.slice(-3).filter((text) => !card || !text.endsWith(card)).map((text, i, recent) => {
                        const newest = i === recent.length - 1;
                        return (
                          <p key={`${log.length - recent.length + i}:${text}`} className={`leading-tight ${newest ? "text-xs text-(--text)" : "hidden text-[11px] text-(--text-muted) opacity-70 @md/board:block"}`}>
                            {line(text)}
                          </p>
                        );
                      })}
                    </div>

                    {live && capAt > 0 && (
                      <p className="text-[11px] text-(--text-muted)">
                        Turn {turns} · <Countdown at={capAt} /> left
                      </p>
                    )}
                  </>
                )}
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="flex w-full max-w-xl min-w-0 flex-col gap-3 @3xl/room:max-h-[100cqh] @3xl/room:w-72 @3xl/room:max-w-none @3xl/room:shrink-0 @3xl/room:overflow-y-auto">
          {!waiting && (
            <section aria-label="Players" className={`${CARD} flex flex-col gap-1`}>
              <div className="flex items-center justify-between gap-2">
                <h3 className={FIELD_LABEL}>Players</h3>
                <button type="button" onClick={toggleSound} aria-label={sound ? "Mute the game" : "Unmute the game"} title={sound ? "Mute the game" : "Unmute the game"} className={BTN_ICON}>
                  {sound ? <Volume2 size={16} /> : <VolumeX size={16} />}
                </button>
              </div>
              {seats.map((seat) => (
                <div
                  key={seat}
                  onPointerEnter={(e) => e.pointerType === "mouse" && setTraced(seat)}
                  onPointerLeave={() => setTraced(null)}
                  className={`relative flex items-center gap-2 rounded-lg px-2 py-1.5 ${outAt[seat] >= 0 ? "opacity-50" : ""}`}
                >
                  {live && !auction && !debt && seat === turn && <motion.span layoutId="rentday-turn" aria-hidden="true" transition={still ? { duration: 0 } : SPRING} className="absolute inset-0 rounded-lg bg-(--bg-3)" />}
                  <SeatFace seat={seat} who={match.seats[seat]} className="relative size-8 text-xs" />
                  <span className="relative min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-(--bright-text)">
                      {name(seat)}
                      {seat === me && <span className="font-normal text-(--text-muted)"> (you)</span>}
                    </span>
                    <span className="flex flex-wrap items-center gap-1 text-[11px] text-(--text-muted)">
                      {outAt[seat] >= 0 ? "Out" : `Worth ${money(worth[seat])}`}
                      {held[seat] >= 0 && <span className={ACCENT_TAG}>Prison</span>}
                      {pass === seat && <span className={ACCENT_TAG}>Pardon</span>}
                    </span>
                  </span>
                  <span className="relative">
                    <CashAmount value={cash[seat]} />
                  </span>
                </div>
              ))}
            </section>
          )}

          {shown !== null && (
            <div ref={detail} className="scroll-mt-2">
              <SquareDetail
                q={squares[shown]}
                country={squares[shown].country !== undefined ? countries[squares[shown].country!] : null}
                ownerName={ownerName(shown)}
                rentNow={rent[shown]}
                built={built[shown]}
                mortgaged={mortgaged[shown]}
                pot={pot}
                moves={shownMoves}
                act={act}
                onClose={picked !== null ? () => setPicked(null) : null}
              />
            </div>
          )}
          {shown === null && waiting && <p className="text-center text-[11px] text-(--text-muted)">Tap a square to see what it does.</p>}

          {debt && live && (
            <section aria-label="Debt" className={`${CARD} flex flex-col gap-2`}>
              <div className="flex items-center justify-between gap-2">
                <h3 className="min-w-0 truncate text-sm font-semibold text-(--bright-text)">
                  {debt.seat === me ? "You owe" : `${name(debt.seat)} owes`} {money(debt.amount)} to {debt.to >= 0 ? (debt.to === me ? "you" : name(debt.to)) : "the bank"}
                </h3>
                <Countdown at={debt.at} className="shrink-0 text-xs" />
              </div>
              {debt.seat === me && (
                <>
                  <p className="text-xs text-(--text)">You have {money(cash[debt.seat])}. Sell buildings or mortgage to raise the rest.</p>
                  {assetMoves.length > 0 && (
                    <div className="flex flex-col gap-1">
                      {assetMoves.map((m) => (
                        <button key={`${m.t}:${assetSquare(m)}`} type="button" onClick={() => act(m)} className={`${btnDense(BTN_SECONDARY)} text-left`}>
                          {squares[assetSquare(m) as number].name}: {assetLabel(m)}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2">
                    {find("settle") && (
                      <button type="button" onClick={() => act(find("settle"))} className={BTN_PRIMARY}>
                        Pay {money(debt.amount)}
                      </button>
                    )}
                    {find("bankrupt") && (
                      <button type="button" onClick={() => void goBankrupt()} className={BTN_DANGER}>
                        Go bankrupt
                      </button>
                    )}
                  </div>
                </>
              )}
            </section>
          )}

          {deals.map(({ offer, from }) => (
            <OfferCard key={from} from={from} offer={offer} squares={squares} name={name} moves={moves} paused={Boolean(auction || debt)} act={act} />
          ))}

          {live && me !== null && outAt[me] < 0 && (
            <TradeForm
              me={me}
              others={seats.filter((seat) => seat !== me && outAt[seat] < 0)}
              tradable={tradable}
              owner={owner}
              squares={squares}
              name={name}
              paused={Boolean(auction || debt || offers[me])}
              act={act}
            />
          )}

          {mine.length > 0 && !waiting && <YourPlaces mine={mine} squares={squares} countries={countries} rent={rent} built={built} mortgaged={mortgaged} onPick={setPicked} />}
        </div>
      </div>
    </div>
  );
}
