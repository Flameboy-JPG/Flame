import type { Engine, Result, Step } from "./types";

// Hand-written because the repo adds no dependency without the owner's say. The perft
// totals in chess.test.ts are what vouch for the move generator, so a change here that
// keeps them exact is safe and one that doesn't is wrong.

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const MINUTE_MS = 60_000;
/** Neither side's first move costs clock time, but it can't be sat on for ever either. */
const FIRST_MOVE_MS = 60_000;
const FIFTY_MOVES = 100;
const PROMOTIONS = ["q", "r", "b", "n"];
const FILES = "abcdefgh";

export type ChessMove = { from: number; to: number; promo?: string };

/** One position, as the rules read it. Square 0 is a8 and 63 is h1, the order a FEN is
 * written in. `board` holds a FEN letter or "." per square. */
export type Position = {
  board: string[];
  white: boolean;
  /** K = 1, Q = 2, k = 4, q = 8. */
  castle: number;
  /** The square a pawn just skipped, or -1. */
  ep: number;
  half: number;
};

export type ChessState = {
  /** Position.board, joined. */
  board: string;
  /** The seat to move. */
  turn: number;
  /** The seat playing white. */
  white: number;
  castle: number;
  ep: number;
  half: number;
  /** Each seat's remaining ms as of `movedAt`. */
  clocks: [number, number];
  /** When the last move landed: the mover's time counts from here. */
  movedAt: number;
  moves: string[];
  /** Ms each move took, lined up with `moves`, for the fair play review. Measured here so a
   * client can't shade it. Absent on a game started before this was added. */
  spent?: number[];
  last: { from: number; to: number } | null;
  /** How often each position has come up since the last pawn move or capture. Nothing
   * older can recur, so this never holds more than the fifty-move rule allows. */
  seen: Record<string, number>;
  why?: string;
  places?: Result["places"];
};

const SQUARES = Array.from({ length: 64 }, (_, i) => i);
const ORTHOGONAL = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const DIAGONAL = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const JUMPS = [[1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]];

function walk(sq: number, [df, dr]: number[], limit: number): number[] {
  const out: number[] = [];
  let f = (sq & 7) + df;
  let r = (sq >> 3) + dr;
  while (out.length < limit && f >= 0 && f < 8 && r >= 0 && r < 8) {
    out.push(r * 8 + f);
    f += df;
    r += dr;
  }
  return out;
}

const raysFrom = (dirs: number[][]) => SQUARES.map((sq) => dirs.map((d) => walk(sq, d, 7)));
const stepsFrom = (dirs: number[][]) => SQUARES.map((sq) => dirs.flatMap((d) => walk(sq, d, 1)));
const ROOK_RAYS = raysFrom(ORTHOGONAL);
const BISHOP_RAYS = raysFrom(DIAGONAL);
const KNIGHT_STEPS = stepsFrom(JUMPS);
const KING_STEPS = stepsFrom([...ORTHOGONAL, ...DIAGONAL]);

/** ANDed in for both ends of every move, which covers a king or rook leaving home and a
 * rook being captured there. */
const KEEP_RIGHTS = SQUARES.map((sq) => ({ 63: 14, 56: 13, 60: 12, 7: 11, 0: 7, 4: 3 } as Record<number, number>)[sq] ?? 15);

const WHITE_CASTLES = [
  { right: 1, from: 60, to: 62, empty: [61, 62], safe: [60, 61, 62] },
  { right: 2, from: 60, to: 58, empty: [59, 58, 57], safe: [60, 59, 58] },
];
const BLACK_CASTLES = [
  { right: 4, from: 4, to: 6, empty: [5, 6], safe: [4, 5, 6] },
  { right: 8, from: 4, to: 2, empty: [3, 2, 1], safe: [4, 3, 2] },
];

const isWhite = (c: string) => c >= "A" && c <= "Z";
const isBlack = (c: string) => c >= "a" && c <= "z";
const squareName = (sq: number) => `${FILES[sq & 7]}${8 - (sq >> 3)}`;

function isAttacked(b: string[], sq: number, byWhite: boolean): boolean {
  const pawnAt = sq + (byWhite ? 8 : -8);
  const pawn = byWhite ? "P" : "p";
  if ((sq & 7) > 0 && b[pawnAt - 1] === pawn) return true;
  if ((sq & 7) < 7 && b[pawnAt + 1] === pawn) return true;
  const knight = byWhite ? "N" : "n";
  for (const t of KNIGHT_STEPS[sq]) if (b[t] === knight) return true;
  const king = byWhite ? "K" : "k";
  for (const t of KING_STEPS[sq]) if (b[t] === king) return true;
  const queen = byWhite ? "Q" : "q";
  const rook = byWhite ? "R" : "r";
  for (const ray of ROOK_RAYS[sq])
    for (const t of ray) {
      if (b[t] === ".") continue;
      if (b[t] === rook || b[t] === queen) return true;
      break;
    }
  const bishop = byWhite ? "B" : "b";
  for (const ray of BISHOP_RAYS[sq])
    for (const t of ray) {
      if (b[t] === ".") continue;
      if (b[t] === bishop || b[t] === queen) return true;
      break;
    }
  return false;
}

/** Whether the side to move in `p` is in check. */
function inCheck(p: Position): boolean {
  return isAttacked(p.board, p.board.indexOf(p.white ? "K" : "k"), !p.white);
}

export function applyMove(p: Position, m: ChessMove): Position {
  const b = p.board.slice();
  const piece = b[m.from];
  const isPawn = piece === "P" || piece === "p";
  const captured = b[m.to] !== "." || (isPawn && m.to === p.ep);
  if (isPawn && m.to === p.ep) b[m.to + (p.white ? 8 : -8)] = ".";
  b[m.to] = m.promo ? (p.white ? m.promo.toUpperCase() : m.promo) : piece;
  b[m.from] = ".";
  if ((piece === "K" || piece === "k") && Math.abs(m.to - m.from) === 2) {
    const [rookFrom, rookTo] = m.to > m.from ? [m.to + 1, m.to - 1] : [m.to - 2, m.to + 1];
    b[rookTo] = b[rookFrom];
    b[rookFrom] = ".";
  }
  return {
    board: b,
    white: !p.white,
    castle: p.castle & KEEP_RIGHTS[m.from] & KEEP_RIGHTS[m.to],
    ep: isPawn && Math.abs(m.to - m.from) === 16 ? (m.from + m.to) / 2 : -1,
    half: isPawn || captured ? 0 : p.half + 1,
  };
}

function pseudoMoves(p: Position): ChessMove[] {
  const { board: b, white } = p;
  const mine = white ? isWhite : isBlack;
  const theirs = white ? isBlack : isWhite;
  const out: ChessMove[] = [];
  const forward = white ? -8 : 8;
  const homeRow = white ? 6 : 1;
  const lastRow = white ? 0 : 7;

  const pawnTo = (from: number, to: number) => {
    if (to >> 3 === lastRow) for (const promo of PROMOTIONS) out.push({ from, to, promo });
    else out.push({ from, to });
  };
  const slide = (from: number, rays: number[][]) => {
    for (const ray of rays)
      for (const to of ray) {
        if (b[to] === ".") {
          out.push({ from, to });
          continue;
        }
        if (theirs(b[to])) out.push({ from, to });
        break;
      }
  };
  const step = (from: number, targets: number[]) => {
    for (const to of targets) if (!mine(b[to])) out.push({ from, to });
  };

  for (let sq = 0; sq < 64; sq++) {
    const c = b[sq];
    if (!mine(c)) continue;
    switch (c.toLowerCase()) {
      case "p": {
        const one = sq + forward;
        if (b[one] === ".") {
          pawnTo(sq, one);
          if (sq >> 3 === homeRow && b[one + forward] === ".") out.push({ from: sq, to: one + forward });
        }
        if ((sq & 7) > 0 && (theirs(b[one - 1]) || one - 1 === p.ep)) pawnTo(sq, one - 1);
        if ((sq & 7) < 7 && (theirs(b[one + 1]) || one + 1 === p.ep)) pawnTo(sq, one + 1);
        break;
      }
      case "n":
        step(sq, KNIGHT_STEPS[sq]);
        break;
      case "b":
        slide(sq, BISHOP_RAYS[sq]);
        break;
      case "r":
        slide(sq, ROOK_RAYS[sq]);
        break;
      case "q":
        slide(sq, ROOK_RAYS[sq]);
        slide(sq, BISHOP_RAYS[sq]);
        break;
      case "k":
        step(sq, KING_STEPS[sq]);
        for (const c of white ? WHITE_CASTLES : BLACK_CASTLES)
          if (p.castle & c.right && c.empty.every((t) => b[t] === ".") && c.safe.every((t) => !isAttacked(b, t, !white)))
            out.push({ from: c.from, to: c.to });
        break;
    }
  }
  return out;
}

export function legalMoves(p: Position): ChessMove[] {
  const king = p.white ? "K" : "k";
  return pseudoMoves(p).filter((m) => {
    const b = applyMove(p, m).board;
    return !isAttacked(b, b.indexOf(king), !p.white);
  });
}

/** K, or K and one minor piece: never enough on its own. */
function sideCannotMate(board: string[], white: boolean): boolean {
  const side = white ? isWhite : isBlack;
  const pieces = board.filter(side).map((c) => c.toUpperCase());
  return pieces.length <= 2 && pieces.every((c) => c === "K" || c === "B" || c === "N");
}

function insufficientMaterial(board: string[]): boolean {
  if (!sideCannotMate(board, true) || !sideCannotMate(board, false)) return false;
  const minors = SQUARES.filter((sq) => board[sq] !== "." && board[sq] !== "K" && board[sq] !== "k");
  if (minors.length < 2) return true;
  const shade = (sq: number) => ((sq >> 3) + (sq & 7)) % 2;
  return minors.every((sq) => board[sq].toUpperCase() === "B") && shade(minors[0]) === shade(minors[1]);
}

/** Repetition is about what can be played, so a skipped square only counts when a pawn
 * could really take on it: after a plain double push with no such pawn, the position
 * is the same as it later comes back to. */
function positionKey(p: Position, legal: ChessMove[]): string {
  const canTake = p.ep >= 0 && legal.some((m) => m.to === p.ep && p.board[m.from].toLowerCase() === "p");
  return `${p.board.join("").replace(/\.+/g, (run) => String(run.length))} ${p.white ? "w" : "b"} ${p.castle} ${canTake ? p.ep : "-"}`;
}

function sanOf(p: Position, m: ChessMove, legal: ChessMove[], check: boolean, mate: boolean): string {
  const c = p.board[m.from];
  const piece = c.toUpperCase();
  const suffix = mate ? "#" : check ? "+" : "";
  if (piece === "K" && Math.abs(m.to - m.from) === 2) return (m.to > m.from ? "O-O" : "O-O-O") + suffix;
  const to = squareName(m.to);
  if (piece === "P") {
    const takes = (m.to & 7) !== (m.from & 7);
    return `${takes ? `${FILES[m.from & 7]}x` : ""}${to}${m.promo ? `=${m.promo.toUpperCase()}` : ""}${suffix}`;
  }
  // From legal moves, not pseudo-legal: a pinned twin doesn't need telling apart.
  const twins = legal.filter((o) => o.to === m.to && o.from !== m.from && p.board[o.from] === c);
  const from = squareName(m.from);
  let which = "";
  if (twins.length) {
    if (!twins.some((o) => (o.from & 7) === (m.from & 7))) which = from[0];
    else if (!twins.some((o) => o.from >> 3 === m.from >> 3)) which = from[1];
    else which = from;
  }
  return `${piece}${which}${p.board[m.to] !== "." ? "x" : ""}${to}${suffix}`;
}

export function parseFen(fen: string): Position {
  const [placement, side, castling, ep, half] = fen.split(" ");
  return {
    board: placement.replace(/\//g, "").replace(/\d/g, (n) => ".".repeat(Number(n))).split(""),
    white: side === "w",
    castle: [..."KQkq"].reduce((bits, c, i) => (castling.includes(c) ? bits | (1 << i) : bits), 0),
    ep: ep === "-" ? -1 : (8 - Number(ep[1])) * 8 + FILES.indexOf(ep[0]),
    half: Number(half) || 0,
  };
}

/** A game's SAN record as UCI moves, the form Stockfish reads. Null if a move doesn't fit,
 * which means the record didn't come from a game played by these rules. */
export function replayMoves(sans: string[], fen = START_FEN): string[] | null {
  let p = parseFen(fen);
  const out: string[] = [];
  for (const san of sans) {
    const legal = legalMoves(p);
    // Without its check suffix, so telling a check from a mate doesn't need a search per move.
    const plain = san.replace(/[+#]$/, "");
    const move = legal.find((m) => sanOf(p, m, legal, false, false) === plain);
    if (!move) return null;
    out.push(`${squareName(move.from)}${squareName(move.to)}${move.promo ?? ""}`);
    p = applyMove(p, move);
  }
  return out;
}

export function stateFromFen(fen: string, now = 0, white = 0, clockMs = 5 * MINUTE_MS): ChessState {
  const p = parseFen(fen);
  return {
    board: p.board.join(""),
    turn: p.white ? white : 1 - white,
    white,
    castle: p.castle,
    ep: p.ep,
    half: p.half,
    clocks: [clockMs, clockMs],
    movedAt: now,
    moves: [],
    spent: [],
    last: null,
    seen: { [positionKey(p, legalMoves(p))]: 1 },
  };
}

const positionOf = (s: ChessState): Position => ({
  board: s.board.split(""),
  white: s.turn === s.white,
  castle: s.castle,
  ep: s.ep,
  half: s.half,
});

const clocksRunning = (s: ChessState) => s.moves.length >= 2;
const deadlineOf = (s: ChessState) => s.movedAt + (clocksRunning(s) ? s.clocks[s.turn] : FIRST_MOVE_MS);

function clocksAt(s: ChessState, now: number): [number, number] {
  const clocks: [number, number] = [...s.clocks];
  if (clocksRunning(s)) clocks[s.turn] = Math.max(0, clocks[s.turn] - Math.max(0, now - s.movedAt));
  return clocks;
}

const winnerIs = (seat: number): Result["places"] => (seat === 0 ? [1, 2] : [2, 1]);

function finish(s: ChessState, why: string, places: Result["places"]): Step<ChessState> {
  return { state: { ...s, why, places }, deadlineAt: null, result: { places } };
}

function finished(s: ChessState): Step<ChessState> {
  return { state: s, deadlineAt: null, result: { places: s.places! } };
}

function play(s: ChessState, p: Position, legal: ChessMove[], m: ChessMove, now: number): Step<ChessState> {
  const next = applyMove(p, m);
  const replies = legalMoves(next);
  const check = inCheck(next);
  const key = positionKey(next, replies);
  const seen = next.half === 0 ? {} : { ...s.seen };
  seen[key] = (seen[key] ?? 0) + 1;
  const moved: ChessState = {
    ...s,
    board: next.board.join(""),
    turn: 1 - s.turn,
    castle: next.castle,
    ep: next.ep,
    half: next.half,
    clocks: clocksAt(s, now),
    movedAt: now,
    moves: [...s.moves, sanOf(p, m, legal, check, check && !replies.length)],
    spent: [...(s.spent ?? []), Math.max(0, now - s.movedAt)],
    last: { from: m.from, to: m.to },
    seen,
  };
  // Mate first: one delivered on the fiftieth move still counts.
  if (!replies.length) return check ? finish(moved, "Checkmate", winnerIs(s.turn)) : finish(moved, "Stalemate", [1, 1]);
  if (insufficientMaterial(next.board)) return finish(moved, "Draw by insufficient material", [1, 1]);
  if (seen[key] >= 3) return finish(moved, "Draw by repetition", [1, 1]);
  if (next.half >= FIFTY_MOVES) return finish(moved, "Draw by the fifty-move rule", [1, 1]);
  return { state: moved, deadlineAt: deadlineOf(moved) };
}

export const chess: Engine<ChessState> = {
  seats: [2, 2],

  start(_n, rng, now, opts) {
    const minutes = opts.board === "3" ? 3 : opts.board === "10" ? 10 : 5;
    const state = stateFromFen(START_FEN, now, rng(2), minutes * MINUTE_MS);
    return { state, deadlineAt: deadlineOf(state) };
  },

  act(s, seat, input, _rng, now) {
    if (s.why) return "This game is over";
    if (seat !== s.turn) return "It's not your turn";
    if (now >= deadlineOf(s)) return "Your time ran out";
    const p = positionOf(s);
    const legal = legalMoves(p);
    // Junk needs no checks of its own: anything but a real move matches nothing in `legal`.
    const { from, to, promo } = (input ?? {}) as Partial<ChessMove>;
    const move = legal.find((m) => m.from === from && m.to === to && m.promo === (promo ?? undefined));
    if (!move) return legal.some((m) => m.from === from && m.to === to && m.promo) ? "Choose a piece to promote to" : "That isn't a legal move";
    return play(s, p, legal, move, now);
  },

  tick(s) {
    if (s.why) return finished(s);
    // Refunds any stake like a tie, but moves nobody's rating: no game was played.
    if (!clocksRunning(s)) return { ...finish(s, "Aborted: a first move wasn't played", [1, 1]), result: { places: [1, 1], aborted: true } };
    const opponent = 1 - s.turn;
    const clocks: [number, number] = [...s.clocks];
    clocks[s.turn] = 0;
    const flagged = { ...s, clocks };
    if (sideCannotMate(positionOf(s).board, opponent === s.white)) return finish(flagged, "Out of time, but the other side can't mate", [1, 1]);
    return finish(flagged, "Out of time", winnerIs(opponent));
  },

  drop(s, seat, _rng, now) {
    if (s.why) return finished(s);
    return finish({ ...s, clocks: clocksAt(s, now) }, "Resignation", winnerIs(1 - seat));
  },

  view(s, seat, now) {
    const p = positionOf(s);
    return {
      board: p.board.map((c) => (c === "." ? null : `${isWhite(c) ? "w" : "b"}${c.toUpperCase()}`)),
      turn: s.turn,
      color: [s.white === 0 ? "w" : "b", s.white === 1 ? "w" : "b"],
      clocks: s.why ? s.clocks : clocksAt(s, now),
      check: inCheck(p) ? p.board.indexOf(p.white ? "K" : "k") : null,
      last: s.last,
      moves: s.moves,
      over: s.why ?? null,
      legal: !s.why && seat === s.turn && now < deadlineOf(s) ? legalMoves(p) : [],
    };
  },
};
