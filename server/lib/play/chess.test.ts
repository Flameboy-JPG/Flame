import { describe, expect, test } from "bun:test";
import { applyMove, chess, legalMoves, parseFen, replayMoves, stateFromFen, type ChessState, type Position } from "./chess";
import { fuzzEngine, seeded } from "./harness";
import type { Step } from "./types";

const rng = () => 0;

const sq = (name: string) => "abcdefgh".indexOf(name[0]) + (8 - Number(name[1])) * 8;
const mv = (uci: string) => ({ from: sq(uci.slice(0, 2)), to: sq(uci.slice(2, 4)), ...(uci[4] ? { promo: uci[4] } : {}) });

function play(state: ChessState, moves: string[], at = 1): Step<ChessState> {
  let step: Step<ChessState> = { state, deadlineAt: null };
  moves.forEach((uci, i) => {
    if (step.result) throw new Error(`game ended before ${uci}: ${step.state.why}`);
    const next = chess.act(step.state, step.state.turn, mv(uci), rng, at + i);
    if (typeof next === "string") throw new Error(`${uci}: ${next}`);
    step = next;
  });
  return step;
}

const fromFen = (fen: string) => stateFromFen(fen);
const fromStart = () => chess.start(2, rng, 0, {}).state;
/** A position with both first moves behind it, so the clocks are running. */
const clocked = (fen: string, now = 0): ChessState => ({ ...stateFromFen(fen, now), moves: ["e4", "e5"] });
const lastMove = (step: Step<ChessState>) => step.state.moves.at(-1);
const refusal = (s: ChessState, uci: string) => chess.act(s, s.turn, mv(uci), rng, 1);

function perft(p: Position, depth: number): number {
  const moves = legalMoves(p);
  if (depth === 1) return moves.length;
  let total = 0;
  for (const m of moves) total += perft(applyMove(p, m), depth - 1);
  return total;
}

describe("perft matches the published totals", () => {
  const cases: [string, string, number[]][] = [
    ["start", "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", [20, 400, 8_902, 197_281]],
    ["kiwipete", "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1", [48, 2_039, 97_862]],
    ["position 3", "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1", [14, 191, 2_812, 43_238]],
    ["position 4", "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1", [6, 264, 9_467]],
    ["position 5", "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8", [44, 1_486, 62_379]],
  ];
  for (const [name, fen, totals] of cases)
    test(name, () => {
      expect(totals.map((_, i) => perft(parseFen(fen), i + 1))).toEqual(totals);
    }, 20_000);
});

test("scholar's mate wins for the seat playing white, and says so", () => {
  const step = play(fromStart(), ["e2e4", "e7e5", "f1c4", "b8c6", "d1h5", "g8f6", "h5f7"]);
  expect(step.result).toEqual({ places: [1, 2] });
  expect(step.deadlineAt).toBeNull();
  const view = chess.view(step.state, 0, 2);
  expect(view.over).toBe("Checkmate");
  expect(view.moves).toEqual(["e4", "e5", "Bc4", "Nc6", "Qh5", "Nf6", "Qxf7#"]);
  expect(view.check).toBe(sq("e8"));
  expect(view.last).toEqual({ from: sq("h5"), to: sq("f7") });
  expect(view.legal).toEqual([]);
});

test("colours come from the coin toss and white moves first", () => {
  const seatOne = chess.start(2, () => 1, 0, {}).state;
  expect(seatOne.white).toBe(1);
  expect(seatOne.turn).toBe(1);
  expect(chess.view(seatOne, 0, 0).color).toEqual(["b", "w"]);
  expect(chess.view(fromStart(), 0, 0).color).toEqual(["w", "b"]);
});

test("the view draws the board and only the mover gets moves", () => {
  const s = fromStart();
  const view = chess.view(s, 0, 0);
  const board = view.board as (string | null)[];
  expect(board).toHaveLength(64);
  expect(board[sq("e1")]).toBe("wK");
  expect(board[sq("d8")]).toBe("bQ");
  expect(board[sq("e4")]).toBeNull();
  expect(view.turn).toBe(0);
  expect(view.check).toBeNull();
  expect(view.last).toBeNull();
  expect(view.over).toBeNull();
  expect(view.legal).toHaveLength(20);
  expect(chess.view(s, 1, 0).legal).toEqual([]);
  expect(chess.view(s, null, 0).legal).toEqual([]);
});

describe("refusals", () => {
  test("someone else's turn, junk, an illegal move, a finished game", () => {
    const s = fromStart();
    expect(chess.act(s, 1, mv("e7e5"), rng, 1)).toBe("It's not your turn");
    for (const junk of [null, undefined, 3, "e2e4", [], [[]], {}, { from: "e2", to: "e4" }, { from: 52 }, { from: 52, to: 36, promo: "q" }, { from: 1e9, to: -1 }])
      expect(chess.act(s, 0, junk, rng, 1)).toBe("That isn't a legal move");
    expect(refusal(s, "e2e5")).toBe("That isn't a legal move");
    const over = play(s, ["e2e4", "e7e5", "f1c4", "b8c6", "d1h5", "g8f6", "h5f7"]);
    expect(chess.act(over.state, over.state.turn, mv("e8e7"), rng, 9)).toBe("This game is over");
  });

  test("a pinned piece can't move off the pin, and check has to be answered", () => {
    const pinned = fromFen("4r2k/8/8/8/8/8/4N3/4K3 w - - 0 1");
    expect(refusal(pinned, "e2c3")).toBe("That isn't a legal move");
    const checked = fromFen("4r2k/8/8/8/8/8/P7/4K3 w - - 0 1");
    expect(refusal(checked, "a2a3")).toBe("That isn't a legal move");
    expect(play(checked, ["e1d1"]).state.moves).toEqual(["Kd1"]);
  });
});

test("stalemate is a draw", () => {
  const step = play(fromFen("7k/8/5K2/6Q1/8/8/8/8 w - - 0 1"), ["g5g6"]);
  expect(step.result).toEqual({ places: [1, 1] });
  expect(step.state.why).toBe("Stalemate");
  expect(lastMove(step)).toBe("Qg6");
});

describe("en passant", () => {
  const fen = "4k3/3p4/8/4P3/8/8/8/4K3 b - - 0 1";

  test("takes the pawn, the move right after the double push", () => {
    const step = play(fromFen(fen), ["d7d5", "e5d6"]);
    expect(lastMove(step)).toBe("exd6");
    const board = chess.view(step.state, 0, 0).board as (string | null)[];
    expect(board[sq("d5")]).toBeNull();
    expect(board[sq("d6")]).toBe("wP");
    expect(step.state.half).toBe(0);
  });

  test("is gone a move later", () => {
    const waited = play(fromFen(fen), ["d7d5", "e1e2", "e8e7"]);
    expect(refusal(waited.state, "e5d6")).toBe("That isn't a legal move");
  });

  test("isn't there after a single push", () => {
    const pushed = play(fromFen("4k3/8/3p4/4P3/8/8/8/4K3 b - - 0 1"), ["d6d5"]);
    expect(refusal(pushed.state, "e5d6")).toBe("That isn't a legal move");
  });

  test("is refused when taking would uncover a check along the rank", () => {
    const s = play(fromFen("7k/3p4/8/K3P2r/8/8/8/8 b - - 0 1"), ["d7d5"]);
    expect(refusal(s.state, "e5d6")).toBe("That isn't a legal move");
  });
});

describe("castling", () => {
  const both = (black: string) => `4k3/8/8/${black}/8/8/8/R3K2R w KQ - 0 1`;

  test("both sides, with the rook going over and the names right", () => {
    const short = play(fromFen(both("8")), ["e1g1"]);
    expect(lastMove(short)).toBe("O-O");
    const board = chess.view(short.state, 0, 0).board as (string | null)[];
    expect(board[sq("f1")]).toBe("wR");
    expect(board[sq("g1")]).toBe("wK");
    expect(board[sq("h1")]).toBeNull();
    const long = play(fromFen(both("8")), ["e1c1"]);
    expect(lastMove(long)).toBe("O-O-O");
    expect((chess.view(long.state, 0, 0).board as (string | null)[])[sq("d1")]).toBe("wR");
    expect(lastMove(play(fromFen("r3k3/8/8/8/8/8/8/4K3 b q - 0 1"), ["e8c8"]))).toBe("O-O-O");
    expect(lastMove(play(fromFen("4k2r/8/8/8/8/8/8/4K3 b k - 0 1"), ["e8g8"]))).toBe("O-O");
  });

  test("not out of check", () => {
    const s = fromFen(both("4r3"));
    expect(refusal(s, "e1g1")).toBe("That isn't a legal move");
    expect(refusal(s, "e1c1")).toBe("That isn't a legal move");
  });

  test("not through check, but the other way is fine", () => {
    const s = fromFen(both("5r2"));
    expect(refusal(s, "e1g1")).toBe("That isn't a legal move");
    expect(lastMove(play(s, ["e1c1"]))).toBe("O-O-O");
  });

  test("not into check", () => {
    expect(refusal(fromFen(both("6r1")), "e1g1")).toBe("That isn't a legal move");
    expect(refusal(fromFen(both("2r5")), "e1c1")).toBe("That isn't a legal move");
  });

  test("the rook may cross an attacked b1", () => {
    expect(lastMove(play(fromFen(both("1r6")), ["e1c1"]))).toBe("O-O-O");
  });

  test("not over a piece", () => {
    expect(refusal(fromFen("4k3/8/8/8/8/8/8/RN2K2R w KQ - 0 1"), "e1c1")).toBe("That isn't a legal move");
    expect(refusal(fromFen("4k3/8/8/8/8/8/8/R3KN1R w KQ - 0 1"), "e1g1")).toBe("That isn't a legal move");
  });

  test("not once the king or that rook has moved, even back again", () => {
    const king = play(fromFen(both("8")), ["e1e2", "e8e7", "e2e1", "e7e8"]);
    expect(refusal(king.state, "e1g1")).toBe("That isn't a legal move");
    expect(refusal(king.state, "e1c1")).toBe("That isn't a legal move");
    const rook = play(fromFen(both("8")), ["h1h2", "e8e7", "h2h1", "e7e8"]);
    expect(refusal(rook.state, "e1g1")).toBe("That isn't a legal move");
    expect(lastMove(play(rook.state, ["e1c1"]))).toBe("O-O-O");
  });

  test("not once that rook has been captured", () => {
    const s = play(fromFen("4k3/8/8/8/8/6n1/8/R3K2R b KQ - 0 1"), ["g3h1", "a1a2", "h1g3"]);
    expect(s.state.castle).toBe(0);
  });
});

describe("insufficient material ends the game", () => {
  const drawn: [string, string][] = [
    ["K v K", "4k3/8/8/8/8/8/4p3/4K3 w - - 0 1"],
    ["K+B v K", "4k3/8/8/8/8/8/4p3/3BK3 w - - 0 1"],
    ["K+N v K", "4k3/8/8/8/8/8/4p3/1N2K3 w - - 0 1"],
    ["K+B v K+B on the same colour", "4kb2/8/8/8/8/8/4p3/2B1K3 w - - 0 1"],
  ];
  for (const [name, fen] of drawn)
    test(name, () => {
      const step = play(fromFen(fen), ["e1e2"]);
      expect(step.result).toEqual({ places: [1, 1] });
      expect(step.state.why).toBe("Draw by insufficient material");
    });

  const playable: [string, string][] = [
    ["K+B v K+B on opposite colours", "2bk4/8/8/8/8/8/4p3/2B1K3 w - - 0 1"],
    ["K+N v K+N", "3kn3/8/8/8/8/8/4p3/1N2K3 w - - 0 1"],
    ["K+N v K+B", "3kb3/8/8/8/8/8/4p3/1N2K3 w - - 0 1"],
    ["K+B+N v K", "4k3/8/8/8/8/8/4p3/1N1BK3 w - - 0 1"],
    ["K+P v K", "4k3/8/8/8/8/P7/4p3/4K3 w - - 0 1"],
  ];
  for (const [name, fen] of playable)
    test(`but not ${name}`, () => {
      expect(play(fromFen(fen), ["e1e2"]).result).toBeUndefined();
    });
});

describe("threefold repetition", () => {
  const shuffle = ["g1f3", "g8f6", "f3g1", "f6g8"];

  test("draws on the third time, counting the start, and not before", () => {
    const seven = play(fromStart(), [...shuffle, ...shuffle.slice(0, 3)]);
    expect(seven.result).toBeUndefined();
    const eight = play(seven.state, [shuffle[3]]);
    expect(eight.result).toEqual({ places: [1, 1] });
    expect(eight.state.why).toBe("Draw by repetition");
  });

  test("the same squares with different castling rights is a different position", () => {
    const fen = "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1";
    const rooks = ["h1g1", "h8g8", "g1h1", "g8h8"];
    // Ignoring the rights, the rooks going home would already be a third time here.
    expect(play(fromFen(fen), [...rooks, ...rooks]).result).toBeUndefined();
    expect(play(fromFen(fen), [...rooks, ...rooks, "h1g1", "h8g8"]).state.why).toBe("Draw by repetition");
  });

  const kings = ["e8e7", "e1d1", "e7e8", "d1e1"];

  test("a double push with no pawn able to take counts as the same position", () => {
    const step = play(fromFen("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"), ["e2e4", ...kings, ...kings]);
    expect(step.state.why).toBe("Draw by repetition");
  });

  test("a double push a pawn could really take is a different position", () => {
    const fen = "4k3/8/8/8/3p4/8/4P3/4K3 w - - 0 1";
    expect(play(fromFen(fen), ["e2e4", ...kings, ...kings]).result).toBeUndefined();
    expect(play(fromFen(fen), ["e2e4", ...kings, ...kings, kings[0]]).state.why).toBe("Draw by repetition");
  });
});

describe("fifty moves", () => {
  test("the hundredth quiet halfmove draws", () => {
    const step = play(fromFen("4k3/8/8/8/8/8/R7/4K3 w - - 99 60"), ["a2a3"]);
    expect(step.result).toEqual({ places: [1, 1] });
    expect(step.state.why).toBe("Draw by the fifty-move rule");
  });

  test("one short of it plays on", () => {
    expect(play(fromFen("4k3/8/8/8/8/8/R7/4K3 w - - 98 60"), ["a2a3"]).result).toBeUndefined();
  });

  test("a pawn move or a capture starts it again", () => {
    expect(play(fromFen("4k3/8/8/8/8/8/P7/R3K3 w - - 99 60"), ["a2a3"]).state.half).toBe(0);
    expect(play(fromFen("4k3/8/8/8/8/r7/8/R3K2Q w - - 99 60"), ["a1a3"]).state.half).toBe(0);
  });

  test("mate on the hundredth still wins", () => {
    const step = play(fromFen("6k1/5ppp/8/8/8/8/8/R3K3 w - - 99 60"), ["a1a8"]);
    expect(step.state.why).toBe("Checkmate");
    expect(lastMove(step)).toBe("Ra8#");
  });
});

describe("promotion", () => {
  const fen = "7k/4P3/8/8/8/8/8/K7 w - - 0 1";

  test("offers one entry per piece", () => {
    const entries = (chess.view(fromFen(fen), 0, 0).legal as { from: number; to: number; promo?: string }[]).filter((m) => m.from === sq("e7"));
    expect(entries.map((m) => m.promo)).toEqual(["q", "r", "b", "n"]);
  });

  test("names each choice", () => {
    expect(["q", "r", "b", "n"].map((p) => lastMove(play(fromFen(fen), [`e7e8${p}`])))).toEqual(["e8=Q+", "e8=R+", "e8=B", "e8=N"]);
    expect(lastMove(play(fromFen("3r3k/4P3/8/8/8/8/8/K7 w - - 0 1"), ["e7d8q"]))).toBe("exd8=Q+");
  });

  test("puts the chosen piece on the board", () => {
    const step = play(fromFen(fen), ["e7e8n"]);
    expect((chess.view(step.state, 0, 0).board as (string | null)[])[sq("e8")]).toBe("wN");
    const black = play(fromFen("k7/8/8/8/8/8/4p3/7K b - - 0 1"), ["e2e1r"]);
    expect((chess.view(black.state, 0, 0).board as (string | null)[])[sq("e1")]).toBe("bR");
    expect(lastMove(black)).toBe("e1=R+");
  });

  test("needs a choice, and a real one", () => {
    const s = fromFen(fen);
    expect(refusal(s, "e7e8")).toBe("Choose a piece to promote to");
    expect(refusal(s, "e7e8k")).toBe("Choose a piece to promote to");
    expect(chess.act(s, 0, { from: sq("e7"), to: sq("e8"), promo: 1 }, rng, 1)).toBe("Choose a piece to promote to");
  });
});

describe("move names", () => {
  test("plain moves, captures, check and mate", () => {
    const moves = play(fromStart(), ["g1f3", "d7d5", "e2e4", "d5e4", "f3e5", "d8d2"]).state.moves;
    expect(moves).toEqual(["Nf3", "d5", "e4", "dxe4", "Ne5", "Qxd2+"]);
    expect(lastMove(play(fromFen("6k1/8/6K1/8/8/8/8/7Q w - - 0 1"), ["h1h7"]))).toBe("Qh7+");
    expect(lastMove(play(fromFen("6k1/8/6K1/8/8/8/8/7Q w - - 0 1"), ["h1a8"]))).toBe("Qa8#");
  });

  test("two pieces that could go there are told apart by file", () => {
    const fen = "4k3/8/8/8/8/8/8/1N2KN2 w - - 0 1";
    expect(lastMove(play(fromFen(fen), ["b1d2"]))).toBe("Nbd2");
    expect(lastMove(play(fromFen(fen), ["f1d2"]))).toBe("Nfd2");
  });

  test("by rank when they share a file", () => {
    const fen = "4k3/8/8/R7/8/8/8/R3K3 w - - 0 1";
    expect(lastMove(play(fromFen(fen), ["a1a3"]))).toBe("R1a3");
    expect(lastMove(play(fromFen(fen), ["a5a3"]))).toBe("R5a3");
  });

  test("by square when neither is enough", () => {
    expect(lastMove(play(fromFen("1k6/8/8/8/4Q2Q/8/8/K6Q w - - 0 1"), ["h4e1"]))).toBe("Qh4e1");
  });

  test("a capture keeps the file in front of the x", () => {
    expect(lastMove(play(fromFen("4k3/8/8/8/8/8/3r4/1N2KN2 w - - 0 1"), ["b1d2"]))).toBe("Nbxd2");
  });

  test("a pinned twin doesn't count", () => {
    expect(lastMove(play(fromFen("k3r3/8/8/8/8/8/4N3/1N2K3 w - - 0 1"), ["b1c3"]))).toBe("Nc3");
  });
});

describe("clocks", () => {
  const started = (board?: string) => chess.start(2, rng, 1000, board ? { board } : {});

  test("the board is the minutes per side, five when missing", () => {
    expect(started().state.clocks).toEqual([300_000, 300_000]);
    expect(started("3").state.clocks).toEqual([180_000, 180_000]);
    expect(started("5").state.clocks).toEqual([300_000, 300_000]);
    expect(started("10").state.clocks).toEqual([600_000, 600_000]);
    expect(started("constructor").state.clocks).toEqual([300_000, 300_000]);
  });

  test("both first moves are free, then the deadline is the mover's clock", () => {
    const first = started();
    expect(first.deadlineAt).toBe(61_000);
    const white = chess.act(first.state, 0, mv("e2e4"), rng, 50_000);
    if (typeof white === "string") throw new Error(white);
    expect(white.state.clocks).toEqual([300_000, 300_000]);
    expect(white.deadlineAt).toBe(110_000);
    const black = chess.act(white.state, 1, mv("e7e5"), rng, 100_000);
    if (typeof black === "string") throw new Error(black);
    expect(black.state.clocks).toEqual([300_000, 300_000]);
    expect(black.deadlineAt).toBe(400_000);
  });

  test("a move charges the mover and nobody else", () => {
    const s = clocked("4k3/8/8/8/8/8/8/R3K3 w - - 0 1", 1000);
    const a = chess.act(s, 0, mv("a1a2"), rng, 11_000);
    if (typeof a === "string") throw new Error(a);
    expect(a.state.clocks).toEqual([290_000, 300_000]);
    expect(a.deadlineAt).toBe(311_000);
    const b = chess.act(a.state, 1, mv("e8e7"), rng, 14_000);
    if (typeof b === "string") throw new Error(b);
    expect(b.state.clocks).toEqual([290_000, 297_000]);
    expect(b.deadlineAt).toBe(304_000);
  });

  test("the view counts the mover down from now, stops at nothing, and stops offering moves", () => {
    const s = clocked("4k3/8/8/8/8/8/8/R3K3 w - - 0 1", 1000);
    expect(chess.view(s, 0, 6000).clocks).toEqual([295_000, 300_000]);
    expect(chess.view(s, 0, 300_999).legal).not.toEqual([]);
    expect(chess.view(s, 0, 301_000).legal).toEqual([]);
    expect(chess.view(s, 0, 999_999).clocks).toEqual([0, 300_000]);
  });

  test("the view leaves the clocks alone during the free moves", () => {
    expect(chess.view(started().state, 0, 40_000).clocks).toEqual([300_000, 300_000]);
  });

  test("a move at or past the deadline is refused", () => {
    const s = clocked("4k3/8/8/8/8/8/8/R3K3 w - - 0 1", 1000);
    expect(chess.act(s, 0, mv("a1a2"), rng, 301_000)).toBe("Your time ran out");
    expect(typeof chess.act(s, 0, mv("a1a2"), rng, 300_999)).toBe("object");
    expect(chess.act(started().state, 0, mv("e2e4"), rng, 61_000)).toBe("Your time ran out");
  });

  test("a flag fall loses, for whichever seat it is", () => {
    const white = chess.tick(clocked("4k2q/8/8/8/8/8/8/R3K3 w - - 0 1"), rng, 300_000);
    expect(white.result).toEqual({ places: [2, 1] });
    expect(white.state.why).toBe("Out of time");
    expect(white.deadlineAt).toBeNull();
    expect(chess.view(white.state, 0, 300_000).clocks).toEqual([0, 300_000]);
    const black = chess.tick(clocked("4k2q/8/8/8/8/8/8/R3K3 b - - 0 1"), rng, 300_000);
    expect(black.result).toEqual({ places: [1, 2] });
  });

  test("a flag fall against a lone king or one minor piece is a draw", () => {
    for (const fen of ["4k3/8/8/8/8/8/8/Q3K3 w - - 0 1", "4kn2/8/8/8/8/8/8/Q3K3 w - - 0 1", "4kb2/8/8/8/8/8/8/Q3K3 w - - 0 1"]) {
      const step = chess.tick(clocked(fen), rng, 300_000);
      expect(step.result).toEqual({ places: [1, 1] });
      expect(step.state.why).toBe("Out of time, but the other side can't mate");
    }
  });

  test("the lone king flagging still loses to mating material", () => {
    expect(chess.tick(clocked("4k3/8/8/8/8/8/8/Q3K3 b - - 0 1"), rng, 300_000).result).toEqual({ places: [1, 2] });
    expect(chess.tick(clocked("4kpp1/8/8/8/8/8/8/4K3 w - - 0 1"), rng, 300_000).result).toEqual({ places: [2, 1] });
  });

  test("an unplayed first move aborts with no winner, for either colour", () => {
    const first = chess.tick(fromStart(), rng, 60_000);
    expect(first.result).toEqual({ places: [1, 1], aborted: true });
    expect(first.state.why).toMatch(/^Aborted/);
    const replied = play(fromStart(), ["e2e4"]);
    expect(chess.tick(replied.state, rng, 60_000).result).toEqual({ places: [1, 1], aborted: true });
    const both = play(fromStart(), ["e2e4", "e7e5"]);
    expect(chess.tick(both.state, rng, 300_000).result).toEqual({ places: [2, 1] });
  });
});

describe("resignation", () => {
  test("leaving hands the other seat the win, on either side's turn", () => {
    const s = play(fromStart(), ["e2e4", "e7e5"]).state;
    expect(chess.drop(s, 0, rng, 5).result).toEqual({ places: [2, 1] });
    expect(chess.drop(s, 1, rng, 5).result).toEqual({ places: [1, 2] });
    expect(chess.drop(s, 1, rng, 5).state.why).toBe("Resignation");
    expect(chess.drop(fromStart(), 0, rng, 5).result).toEqual({ places: [2, 1] });
  });

  test("a second leave, or a clock after the end, changes nothing", () => {
    const gone = chess.drop(fromStart(), 0, rng, 5);
    const again = chess.drop(gone.state, 1, rng, 6);
    expect(again.result).toEqual({ places: [2, 1] });
    expect(again.state).toEqual(gone.state);
    expect(chess.tick(gone.state, rng, 7).result).toEqual({ places: [2, 1] });
  });
});

test("the longest random games stay under 30 KB of state", () => {
  let biggest = 0;
  let longest = 0;
  for (let game = 1; game <= 40; game++) {
    const random = seeded(game * 31);
    let step = chess.start(2, random, 0, {});
    let now = 0;
    while (!step.result) {
      now += 1;
      const legal = chess.view(step.state, step.state.turn, now).legal;
      const next = chess.act(step.state, step.state.turn, legal[random(legal.length)], random, now);
      if (typeof next === "string") throw new Error(next);
      step = next;
    }
    biggest = Math.max(biggest, JSON.stringify(step.state).length);
    longest = Math.max(longest, step.state.moves.length);
  }
  expect(longest).toBeGreaterThan(300);
  expect(biggest).toBeLessThan(30_000);
}, 20_000);

test("random games always end", () => {
  fuzzEngine(chess, { boards: ["5"], games: 300 });
}, 30_000);

test("a move's time is recorded, lined up with the moves, and never shown to a player", () => {
  const start = chess.start(2, rng, 1000, {}).state;
  const first = chess.act(start, start.turn, mv("e2e4"), rng, 1500);
  if (typeof first === "string") throw new Error(first);
  const second = chess.act(first.state, first.state.turn, mv("e7e5"), rng, 4000);
  if (typeof second === "string") throw new Error(second);
  expect(second.state.spent).toEqual([500, 2500]);
  expect(chess.view(second.state, 0, 4000)).not.toHaveProperty("spent");
});

test("a game already running with no times carries on from where it is", () => {
  const old = fromStart();
  delete old.spent;
  const step = chess.act(old, old.turn, mv("e2e4"), rng, 700);
  if (typeof step === "string") throw new Error(step);
  expect(step.state.spent).toEqual([700]);
});

describe("replayMoves", () => {
  const roundTrip = (ucis: string[], fen?: string) => {
    const state = fen ? stateFromFen(fen) : fromStart();
    const { state: played } = play(state, ucis);
    expect(replayMoves(played.moves, fen)).toEqual(ucis);
  };

  test("gets back the moves of an ordinary game, ending in mate", () => {
    roundTrip(["e2e4", "e7e5", "f1c4", "b8c6", "d1h5", "g8f6", "h5f7"]);
  });

  test("gets back castling on both sides", () => {
    roundTrip(["e1g1", "e8c8"], "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1");
  });

  test("gets back an en passant capture", () => {
    roundTrip(["e2e4", "a7a6", "e4e5", "d7d5", "e5d6"]);
  });

  test("gets back a promotion, and which piece it was", () => {
    roundTrip(["a7a8n"], "8/P6k/8/8/8/8/8/K7 w - - 0 1");
    roundTrip(["a7a8q"], "8/P6k/8/8/8/8/8/K7 w - - 0 1");
  });

  test("tells apart two pieces that can reach the same square", () => {
    roundTrip(["a1d1"], "4k3/8/8/8/8/8/8/R3K2R w - - 0 1");
    roundTrip(["h1f1"], "4k3/8/8/8/8/8/8/R3K2R w - - 0 1");
  });

  test("refuses a record that doesn't fit, rather than guessing", () => {
    expect(replayMoves(["e4", "Ke5"])).toBeNull();
    expect(replayMoves(["Nonsense"])).toBeNull();
  });

  test("an empty game is no moves", () => {
    expect(replayMoves([])).toEqual([]);
  });
});

test("an abort is marked, so it refunds without moving a rating", () => {
  const { state, deadlineAt } = chess.start(2, () => 0, 0, { board: "5" });
  const out = chess.tick(state, () => 0, deadlineAt ?? 0);
  expect(out.result).toEqual({ places: [1, 1], aborted: true });
});
