// Reads a ranked chess game for signs of an engine, and adds the games up into a score.
// Pure: Stockfish's output goes in and numbers come out, so all of it runs in tests with no
// binary, and nothing here can block the chat thread by accident. The plan and the reasoning
// are in docs/chess-fair-play-plan-2026-11-02.md.

/** Fixed nodes, not a time limit: a busy box must not change the numbers, or an appeal
 * couldn't get the same answer by running the game again. */
export const REVIEW_NODES = 300_000;
export const REVIEW_LINES = 3;
/** A game shorter than this says nothing about either player. */
export const REVIEW_MIN_PLIES = 20;

/** Mate scores become this, so a mate in 3 and a mate in 30 don't look 27 apart. */
const CP_CAP = 1000;
/** One awful move can't swamp a whole game's average. */
const MAX_LOSS_CP = 500;
/** What a quick search picks, compared with the full one to find the hard moves. */
const SHALLOW_DEPTH = 6;
/** There's no opening book, so each side's first moves stand in for one. Everyone plays them. */
const OPENING_MOVES = 4;
/** Only a forced mate, or a score at the cap, counts as decided. Anything tighter throws out
 * most of a cheater's moves, because at this level games tilt early: measured, 600 left an
 * engine 4 to 7 moves a game and this leaves it about 11. */
const DECIDED_CP = 999;
/** A move this far ahead that a quick search already sees is a recapture or a hung queen. */
const OBVIOUS_GAP_CP = 300;
/** Below this two moves are about as good, so missing the top one isn't missing anything. */
const HARD_GAP_CP = 20;
/** Within this of the best line a move is as good as it, given how noisy a search is. */
const NEAR_CP = 10;
const SLIP_CP = 50;
const BLUNDER_CP = 200;

// What each move lost decides the score. Matching the top move doesn't, though it's what you'd
// reach for: an engine on other settings often picks a different move of the same value, and
// scoring that as a miss left a pure engine at zero. Hard moves separate players too (an engine
// found 73%, a club player 40%), but a game has only one or two, so they're evidence for staff
// and not part of this.
//
// ponytail: fitted to engine games against stand-in weak players, not real people (see the plan,
// docs/chess-fair-play-plan-2026-11-02.md). Each is roughly ln(P(engine) / P(club)), times 10.
// Phase 2 refits them on real human games. Until then all they do is order staff's list.
const WEIGHTS = { near: 5, mid: -3, slip: -30, blunder: -50 };
/** Moves in a game aren't independent, so one great game can't get anyone near a verdict. */
export const GAME_CAP = 60;
/** ponytail: above where the stand-in club player peaked over 300-game histories (99th
 * percentile 74). An engine reached it in a median of 4 games. Phase 2 sets the real one. */
export const SUSPECT_SCORE = 100;

export type EngineLine = { move: string; cp: number };
/** One position as Stockfish saw it, from the side to move. `cp` is the best line's score,
 * or the score of the game being over when no move is left. */
export type PositionRead = { lines: EngineLine[]; shallow: string | null; cp: number };
/** One move, short keys because a row keeps one per move. r: its rank among the engine's
 * lines, 0 if outside them. l: centipawns lost. b: the best line's score. g: the gap to the
 * second best, null with no second move. h: a quick search picked something else. */
export type PlyFacts = { r: number; l: number; b: number; g: number | null; h: boolean };
/** near: within NEAR_CP of the best line. slips: lost SLIP_CP up to BLUNDER_CP. */
export type SideNumbers = { counted: number; near: number; slips: number; t1: number; t3: number; acpl: number; hardSeen: number; hardHit: number; blunders: number };

const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n));

function toCp(kind: string, value: number): number {
  if (kind === "cp") return clamp(value, -CP_CAP, CP_CAP);
  // "mate 0" is the side to move already being mated.
  return value > 0 ? CP_CAP : -CP_CAP;
}

/** Stockfish's output for one `go`, up to and including its bestmove line. */
export function readPosition(output: string[]): PositionRead {
  const lines: EngineLine[] = [];
  let shallow: string | null = null;
  let over = 0;
  for (const text of output) {
    if (!text.startsWith("info ")) continue;
    // `\b` so seldepth doesn't read as depth. A bound is a search still being widened, and
    // what it says is about to be replaced.
    const m = /\bdepth (\d+)\b.*?\bscore (cp|mate) (-?\d+)( lowerbound| upperbound)?/.exec(text);
    if (!m || m[4]) continue;
    const cp = toCp(m[2], Number(m[3]));
    const move = /\bpv (\S+)/.exec(text)?.[1];
    if (!move) {
      over = cp;
      continue;
    }
    const rank = Number(/\bmultipv (\d+)/.exec(text)?.[1] ?? 1) - 1;
    lines[rank] = { move, cp };
    if (rank === 0 && Number(m[1]) <= SHALLOW_DEPTH) shallow = move;
  }
  const held = lines.filter(Boolean);
  return { lines: held, shallow, cp: held[0]?.cp ?? over };
}

function factsOf(at: PositionRead, next: PositionRead, played: string): PlyFacts {
  const best = at.lines[0];
  if (!best) return { r: 0, l: 0, b: at.cp, g: null, h: false };
  const r = at.lines.findIndex((l) => l.move === played) + 1;
  // Its own line when it has one, since both scores come from the same search. Otherwise what
  // the next position says, which is the same score seen from the other side of the board.
  const after = r ? at.lines[r - 1].cp : -next.cp;
  return {
    r,
    l: r === 1 ? 0 : clamp(best.cp - after, 0, MAX_LOSS_CP),
    b: best.cp,
    g: at.lines[1] ? best.cp - at.lines[1].cp : null,
    h: at.shallow !== null && at.shallow !== best.move,
  };
}

/** `positions` is every position of the game including the last, so one more than `moves`.
 * Returns white's moves and black's, each in order. */
export function gameFacts(positions: PositionRead[], moves: string[]): { white: PlyFacts[]; black: PlyFacts[] } {
  const white: PlyFacts[] = [];
  const black: PlyFacts[] = [];
  moves.forEach((move, i) => (i % 2 ? black : white).push(factsOf(positions[i], positions[i + 1], move)));
  return { white, black };
}

/** One side's moves, in order, with the ones that say nothing left out. */
export function sideNumbers(plies: PlyFacts[]): SideNumbers {
  const n: SideNumbers = { counted: 0, near: 0, slips: 0, t1: 0, t3: 0, acpl: 0, hardSeen: 0, hardHit: 0, blunders: 0 };
  let lost = 0;
  plies.forEach((p, k) => {
    if (k < OPENING_MOVES || p.g === null || Math.abs(p.b) > DECIDED_CP) return;
    if (p.g >= OBVIOUS_GAP_CP && !p.h) return;
    n.counted++;
    lost += p.l;
    if (p.r === 1) n.t1++;
    if (p.r >= 1) n.t3++;
    if (p.l <= NEAR_CP) n.near++;
    else if (p.l >= BLUNDER_CP) n.blunders++;
    else if (p.l >= SLIP_CP) n.slips++;
    if (p.h && p.g >= HARD_GAP_CP) {
      n.hardSeen++;
      if (p.r === 1) n.hardHit++;
    }
  });
  n.acpl = n.counted ? Math.round(lost / n.counted) : 0;
  return n;
}

export function gameScore(n: SideNumbers): number {
  const mid = n.counted - n.near - n.slips - n.blunders;
  const raw = n.near * WEIGHTS.near + mid * WEIGHTS.mid + n.slips * WEIGHTS.slip + n.blunders * WEIGHTS.blunder;
  return clamp(raw, -GAME_CAP, GAME_CAP);
}

/** Oldest game first. Engine-like games stack and clean ones pay it down. The floor is what
 * stops banked credit: 200 honest games can't hide someone who switches an engine on tomorrow.
 * A plain total would be wrong the other way, reaching any line if a person played enough. */
export function riskScore(games: SideNumbers[]): number {
  return games.reduce((score, n) => Math.max(0, score + gameScore(n)), 0);
}

/** A person's games as one set of numbers, for staff to read beside the score. */
export function sumNumbers(games: SideNumbers[]): SideNumbers & { games: number } {
  const total = { games: games.length, counted: 0, near: 0, slips: 0, t1: 0, t3: 0, acpl: 0, hardSeen: 0, hardHit: 0, blunders: 0 };
  let lost = 0;
  for (const n of games) {
    total.counted += n.counted;
    total.near += n.near;
    total.slips += n.slips;
    total.t1 += n.t1;
    total.t3 += n.t3;
    total.hardSeen += n.hardSeen;
    total.hardHit += n.hardHit;
    total.blunders += n.blunders;
    lost += n.acpl * n.counted;
  }
  total.acpl = total.counted ? Math.round(lost / total.counted) : 0;
  return total;
}
