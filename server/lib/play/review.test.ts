import { describe, expect, test } from "bun:test";
import { GAME_CAP, SUSPECT_SCORE, gameFacts, gameScore, readPosition, riskScore, sideNumbers, sumNumbers, type PlyFacts, type PositionRead, type SideNumbers } from "./review";

// Copied from Stockfish's real output, the one shape this has to read.
const REAL = [
  "info string Available processors: 0-13",
  "info depth 2 seldepth 6 multipv 1 score cp -29 nodes 422 nps 422000 hashfull 0 tbhits 0 time 1 pv d7d6 f1b5 b8c6",
  "info depth 6 seldepth 8 multipv 1 score cp -34 nodes 3938 nps 787600 hashfull 0 tbhits 0 time 5 pv b8c6 b1c3 g8f6",
  "info depth 6 seldepth 8 multipv 2 score cp -50 nodes 3938 nps 787600 hashfull 0 tbhits 0 time 5 pv d7d5 f3e5 f8d6",
  "info depth 6 seldepth 7 multipv 3 score cp -53 nodes 3938 nps 787600 hashfull 0 tbhits 0 time 5 pv d7d6 d2d4 e5d4",
  "info depth 18 currmove g8f6 currmovenumber 2",
  "info depth 18 seldepth 25 multipv 1 score cp 40 lowerbound nodes 200000 nps 900000 hashfull 10 tbhits 0 time 200 pv g8f6",
  "info depth 18 seldepth 25 multipv 1 score cp -20 nodes 300000 nps 900000 hashfull 10 tbhits 0 time 300 pv g8f6 f3e5",
  "info depth 18 seldepth 22 multipv 2 score cp -28 nodes 300000 nps 900000 hashfull 10 tbhits 0 time 300 pv b8c6 f1b5",
  "info depth 17 seldepth 22 multipv 3 score mate 4 nodes 300000 nps 900000 hashfull 10 tbhits 0 time 300 pv d7d6 d2d4",
  "bestmove g8f6 ponder f3e5",
];

describe("readPosition", () => {
  test("keeps each line's last word, ignoring bounds and seldepth", () => {
    expect(readPosition(REAL)).toEqual({
      lines: [
        { move: "g8f6", cp: -20 },
        { move: "b8c6", cp: -28 },
        { move: "d7d6", cp: 1000 },
      ],
      shallow: "b8c6",
      cp: -20,
    });
  });

  test("a mated side has no line, and the score of the game being over", () => {
    expect(readPosition(["info depth 0 score mate 0", "bestmove (none)"])).toEqual({ lines: [], shallow: null, cp: -1000 });
  });

  test("stalemate is level", () => {
    expect(readPosition(["info depth 0 score cp 0", "bestmove (none)"])).toEqual({ lines: [], shallow: null, cp: 0 });
  });

  test("being mated soon is as bad as it gets, whichever mate it is", () => {
    const read = readPosition(["info depth 9 multipv 1 score mate -3 pv a1a2", "bestmove a1a2"]);
    expect(read.cp).toBe(-1000);
  });

  test("a score past the cap is held at it", () => {
    expect(readPosition(["info depth 9 multipv 1 score cp 4000 pv a1a2", "bestmove a1a2"]).cp).toBe(1000);
  });
});

const pos = (lines: [string, number][], shallow: string | null = lines[0]?.[0] ?? null): PositionRead => ({
  lines: lines.map(([move, cp]) => ({ move, cp })),
  shallow,
  cp: lines[0]?.[1] ?? 0,
});

describe("gameFacts", () => {
  test("gives white the even moves and black the odd ones", () => {
    const { white, black } = gameFacts([pos([["a", 10], ["b", 0]]), pos([["c", -10], ["d", -20]]), pos([["e", 5], ["f", 0]])], ["a", "d"]);
    expect(white.map((p) => p.r)).toEqual([1]);
    expect(black.map((p) => p.r)).toEqual([2]);
  });

  test("a move on the engine's list is scored from that line", () => {
    const { white } = gameFacts([pos([["a", 50], ["b", 20]]), pos([["c", 999]])], ["b"]);
    expect(white[0]).toEqual({ r: 2, l: 30, b: 50, g: 30, h: false });
  });

  test("a move off the list is scored from the position it led to, seen from the other side", () => {
    const { white } = gameFacts([pos([["a", 50], ["b", 20], ["c", 10]]), pos([["x", 150]])], ["z"]);
    expect(white[0]).toEqual({ r: 0, l: 200, b: 50, g: 30, h: false });
  });

  test("playing the top move loses nothing, whatever the next search thinks", () => {
    const { white } = gameFacts([pos([["a", 50], ["b", 20]]), pos([["x", 300]])], ["a"]);
    expect(white[0].l).toBe(0);
  });

  test("one awful move can only cost so much", () => {
    const { white } = gameFacts([pos([["a", 900], ["b", 800], ["c", 700]]), pos([["x", 900]])], ["z"]);
    expect(white[0].l).toBe(500);
  });

  test("the move that mates loses nothing, read from the game being over", () => {
    const mated: PositionRead = { lines: [], shallow: null, cp: -1000 };
    const { white } = gameFacts([pos([["a", 1000], ["b", 200], ["c", 100]]), mated], ["a"]);
    expect(white[0]).toEqual({ r: 1, l: 0, b: 1000, g: 800, h: false });
  });

  test("a quick search picking something else is what marks a move hard", () => {
    const { white } = gameFacts([pos([["a", 80], ["b", 20]], "b"), pos([["c", 0]])], ["a"]);
    expect(white[0].h).toBe(true);
  });
});

/** The opening moves to get past, then what's being tested. */
const afterOpening = (...plies: PlyFacts[]): PlyFacts[] => [...Array.from({ length: 4 }, () => ply({})), ...plies];
const ply = (over: Partial<PlyFacts>): PlyFacts => ({ r: 1, l: 0, b: 20, g: 10, h: false, ...over });

describe("sideNumbers", () => {
  test("leaves out the opening", () => {
    expect(sideNumbers(Array.from({ length: 4 }, () => ply({}))).counted).toBe(0);
    expect(sideNumbers(afterOpening(ply({}))).counted).toBe(1);
  });

  test("leaves out a move with no choice", () => {
    expect(sideNumbers(afterOpening(ply({ g: null }))).counted).toBe(0);
  });

  test("leaves out a forced mate, on either side, but not a big lead", () => {
    expect(sideNumbers(afterOpening(ply({ b: 1000 }), ply({ b: -1000 }))).counted).toBe(0);
    expect(sideNumbers(afterOpening(ply({ b: 800 }), ply({ b: -800 }))).counted).toBe(2);
  });

  test("leaves out a free piece, but not a big gap a quick search can't see", () => {
    expect(sideNumbers(afterOpening(ply({ g: 300 }))).counted).toBe(0);
    expect(sideNumbers(afterOpening(ply({ g: 300, h: true }))).hardSeen).toBe(1);
  });

  test("two moves about as good aren't hard, even when a quick search picks the other", () => {
    const n = sideNumbers(afterOpening(ply({ g: 19, h: true })));
    expect([n.counted, n.hardSeen]).toEqual([1, 0]);
  });

  test("sorts each move by what it lost, one bucket each", () => {
    const n = sideNumbers(afterOpening(ply({ l: 10 }), ply({ r: 2, l: 11 }), ply({ r: 2, l: 49 }), ply({ r: 3, l: 50 }), ply({ r: 0, l: 199 }), ply({ r: 0, l: 200 })));
    expect([n.counted, n.near, n.slips, n.blunders]).toEqual([6, 1, 2, 1]);
  });

  test("counts matches, near matches, loss and hard moves", () => {
    const n = sideNumbers(afterOpening(ply({}), ply({ r: 3, l: 40 }), ply({ r: 0, l: 260 }), ply({ h: true, g: 60 }), ply({ r: 2, l: 30, h: true, g: 60 })));
    expect(n).toEqual({ counted: 5, near: 2, slips: 0, t1: 2, t3: 4, acpl: 66, hardSeen: 2, hardHit: 1, blunders: 1 });
  });

  test("no counted moves is an average of nothing, not NaN", () => {
    expect(sideNumbers([]).acpl).toBe(0);
  });
});

const numbers = (over: Partial<SideNumbers>): SideNumbers => ({ counted: 0, near: 0, slips: 0, t1: 0, t3: 0, acpl: 0, hardSeen: 0, hardHit: 0, blunders: 0, ...over });
/** Measured from engine games: 86% of moves near the best, none losing much. */
const engineLike = numbers({ counted: 12, near: 10, t1: 8, t3: 12, acpl: 4 });
/** Measured from the stand-in club player: about half near, a fifth slips, some blunders. */
const humanLike = numbers({ counted: 18, near: 10, slips: 4, t1: 7, t3: 13, acpl: 50, blunders: 1 });

describe("the score", () => {
  test("an engine-like game counts up and a human one down", () => {
    expect(gameScore(engineLike)).toBeGreaterThan(0);
    expect(gameScore(humanLike)).toBeLessThan(0);
  });

  test("an engine isn't punished for a different move of the same value", () => {
    // What a score built on the top move got wrong: this game scored negative, with almost no loss.
    const offTop = numbers({ counted: 20, near: 18, t1: 11, t3: 20, acpl: 3 });
    expect(gameScore(offTop)).toBeGreaterThan(0);
  });

  test("a game with nothing counted changes nothing", () => {
    expect(gameScore(numbers({}))).toBe(0);
  });

  test("engine-like games compound", () => {
    const one = riskScore([engineLike]);
    expect(one).toBeGreaterThan(0);
    expect(riskScore([engineLike, engineLike, engineLike])).toBe(one * 3);
  });

  test("a run of engine-like games gets over the line, and a person's doesn't", () => {
    expect(riskScore(Array.from({ length: 5 }, () => engineLike))).toBeGreaterThanOrEqual(SUSPECT_SCORE);
    expect(riskScore(Array.from({ length: 300 }, () => humanLike))).toBe(0);
  });

  test("no single game can move it past the cap, either way", () => {
    const huge = numbers({ counted: 100, near: 100, t1: 100, t3: 100 });
    const awful = numbers({ counted: 100, blunders: 50 });
    expect(gameScore(huge)).toBe(GAME_CAP);
    expect(gameScore(awful)).toBe(-GAME_CAP);
    expect(riskScore([huge])).toBe(GAME_CAP);
    expect(GAME_CAP).toBeLessThan(SUSPECT_SCORE);
  });

  test("clean games pay it down", () => {
    const up = riskScore([engineLike, engineLike, engineLike]);
    expect(riskScore([engineLike, engineLike, engineLike, humanLike])).toBeLessThan(up);
  });

  test("it can't go below zero, so honest games can't hide a later switch", () => {
    const honest = Array.from({ length: 200 }, () => humanLike);
    expect(riskScore(honest)).toBe(0);
    expect(riskScore([...honest, engineLike])).toBe(riskScore([engineLike]));
  });

  test("the order matters: the same games end lower when the clean ones come last", () => {
    expect(riskScore([humanLike, engineLike])).toBeGreaterThan(riskScore([engineLike, humanLike]));
  });
});

test("adding games up weights the average by moves, not by games", () => {
  const total = sumNumbers([numbers({ counted: 30, near: 20, slips: 2, t1: 20, t3: 25, acpl: 10, hardSeen: 3, hardHit: 2 }), numbers({ counted: 10, near: 4, slips: 1, t1: 5, t3: 6, acpl: 50, blunders: 1 })]);
  expect(total).toEqual({ games: 2, counted: 40, near: 24, slips: 3, t1: 25, t3: 31, acpl: 20, hardSeen: 3, hardHit: 2, blunders: 1 });
  expect(sumNumbers([]).acpl).toBe(0);
});
