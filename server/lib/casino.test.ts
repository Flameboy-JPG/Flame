import { describe, expect, test } from "bun:test";
import {
  CHALLENGE_MS,
  MAX_PAYOUT,
  PLINKO,
  PLINKO_P,
  RPS_TURN_MS,
  RTP,
  SOLO_IDLE_MS,
  TURN_MS,
  actStep,
  cardJson,
  crashBustDelay,
  crashCardJson,
  crashMultAt,
  crashPoint,
  diceWins,
  limboResult,
  minesMult,
  parseCasinoCommand,
  pay,
  rouletteCovers,
  rouletteMult,
  crashBustAt,
  crashSettle,
  startStep,
  taxedMult,
  HILO_MAX_CARDS,
  KENO,
  KENO_MAX_PICKS,
  KENO_QUICK,
  hiloChance,
  hiloFair,
  hiloRank,
  hiloWins,
  kenoP,
  msDeadline,
  playerView,
  type ActInput,
  type CasinoCommand,
  type CasinoRow,
  type HiloState,
  type KenoState,
  type Rng,
  type Step,
  type StepResult,
  type User,
} from "./casino";
import { summarizeStats } from "./casinoStats";
import {
  MS_CELLS,
  MS_FLAG,
  MS_MAX_MS,
  MS_MAX_OPENING,
  MS_MINE,
  MS_MINES,
  MS_SAFE,
  msStart,
  neighbors,
  type MsState,
} from "./minesweeper";

const alice: User = { id: "u1", username: "alice" };
const bob: User = { id: "u2", username: "bob" };
const carol: User = { id: "u3", username: "carol" };

/** Returns the given values in order, whatever n is asked for. */
const seq = (...values: number[]): Rng => () => {
  if (!values.length) throw new Error("rng exhausted");
  return values.shift()!;
};

function ok(r: StepResult): Step {
  if ("error" in r) throw new Error(r.error);
  return r;
}
function cmd(text: string): CasinoCommand {
  const c = parseCasinoCommand(text);
  if ("error" in c) throw new Error(c.error);
  return c;
}

/** A row the way the route would persist it, advanced step by step. */
class Game {
  row: CasinoRow;
  last: Step;
  constructor(text: string, owner: User, public rng: Rng = seq(), target: User | null = null) {
    const c = cmd(text);
    this.last = ok(startStep(c, owner, 0, target, rng));
    this.row = { game: c.game, status: this.last.status, stake: c.stake, userId: owner.id, opponentId: null, state: this.last.state, deadlineAt: this.last.deadlineAt };
  }
  try(actor: User | null, input: ActInput, rng: Rng = this.rng, now = 1) {
    return actStep(this.row, actor, input, now, rng);
  }
  act(actor: User | null, input: ActInput, rng: Rng = this.rng, now = 1) {
    const s = ok(this.try(actor, input, rng, now));
    this.row = { ...this.row, status: s.status, state: s.state, deadlineAt: s.deadlineAt, opponentId: s.opponentId ?? this.row.opponentId };
    this.last = s;
    return s;
  }
  view() {
    return cardJson(this.row);
  }
}

describe("parseCasinoCommand", () => {
  test("every command parses", () => {
    expect(cmd("/bj 10")).toEqual({ game: "blackjack", stake: 10 });
    expect(cmd("/mines 50")).toEqual({ game: "mines", stake: 50, mines: 3 });
    expect(cmd("/mines 50 24")).toEqual({ game: "mines", stake: 50, mines: 24 });
    expect(cmd("/crash 100")).toEqual({ game: "crash", stake: 100 });
    expect(cmd("/crash 100 2.5")).toEqual({ game: "crash", stake: 100, auto: 2.5 });
    expect(cmd("/crash 100 3x")).toEqual({ game: "crash", stake: 100, auto: 3 });
    expect(cmd("/dice 10 under 49.5")).toEqual({ game: "dice", stake: 10, dir: "under", target: 49.5 });
    expect(cmd("/DICE 10 OVER 50")).toEqual({ game: "dice", stake: 10, dir: "over", target: 50 });
    expect(cmd("/limbo 10 1.01")).toEqual({ game: "limbo", stake: 10, target: 1.01 });
    expect(cmd("/limbo 10 1000")).toEqual({ game: "limbo", stake: 10, target: 1000 });
    expect(cmd("/plinko 10")).toEqual({ game: "plinko", stake: 10, risk: "med" });
    expect(cmd("/plinko 10 low")).toEqual({ game: "plinko", stake: 10, risk: "low" });
    expect(cmd("/plinko 10 HIGH")).toEqual({ game: "plinko", stake: 10, risk: "high" });
    expect(cmd("/plinko 10 medium")).toEqual({ game: "plinko", stake: 10, risk: "med" });
    expect(cmd("/roulette 10 red")).toEqual({ game: "roulette", stake: 10, pick: "red" });
    for (const g of ["c4", "ttt", "rps", "duel"]) {
      expect(cmd(`/${g} 25`)).toEqual({ game: g, stake: 25 } as CasinoCommand);
      expect(cmd(`/${g} @bob 25`)).toEqual({ game: g, stake: 25, target: "bob" } as CasinoCommand);
      expect(cmd(`/${g} 25 @bob`)).toEqual({ game: g, stake: 25, target: "bob" } as CasinoCommand);
    }
  });

  test("every roulette pick", () => {
    const named = ["red", "black", "odd", "even", "low", "high", "1-12", "13-24", "25-36", "col1", "col2", "col3"];
    for (const p of named) expect(cmd(`/roulette 10 ${p}`)).toMatchObject({ pick: p });
    for (let n = 0; n <= 36; n++) expect(cmd(`/roulette 10 ${n}`)).toMatchObject({ pick: String(n) });
    expect(cmd("/roulette 10 07")).toMatchObject({ pick: "7" });
    for (const bad of ["37", "00x", "green", "1-18", "col4", "-1"]) expect(parseCasinoCommand(`/roulette 10 ${bad}`)).toHaveProperty("error");
  });

  test("bet limits", () => {
    expect(cmd("/bj 10")).toMatchObject({ stake: 10 });
    expect(cmd("/bj 5000")).toMatchObject({ stake: 5000 });
    for (const bad of ["9", "5001", "10.5", "1e3", "abc", "-10", "0x10"]) expect(parseCasinoCommand(`/bj ${bad}`)).toHaveProperty("error");
    expect(parseCasinoCommand("/bj 9")).toEqual({ error: "The minimum bet is 10 coins" });
    expect(parseCasinoCommand("/bj 5001")).toEqual({ error: "The maximum bet is 5,000 coins" });
  });

  test("bad input", () => {
    const bad = [
      "", "bj 10", "/blackjack 10", "/bj", "/bj 10 20", "/mines 10 0", "/mines 10 25", "/mines 10 x",
      "/crash 10 1", "/crash 10 1.001", "/crash 10 1000.01", "/crash 10 1.234",
      "/dice 10", "/dice 10 over", "/dice 10 sideways 50", "/dice 10 under 0.99", "/dice 10 under 90.01",
      "/dice 10 over 99", "/dice 10 over 9.98", "/dice 10 under 49.555", "/dice 10 under 101",
      "/limbo 10", "/limbo 10 1", "/limbo 10 1000.01", "/plinko 10 extreme", "/roulette 10",
      "/c4", "/c4 @bob", "/c4 @ 10", "/c4 @bob @carol 10", "/c4 @bo-b 10", "/c4 10 20",
      `/bj 10 ${"x".repeat(100)}`,
    ];
    for (const t of bad) expect(parseCasinoCommand(t)).toHaveProperty("error");
  });

  test("dice win chance clamps to [1%, 90%]", () => {
    expect(cmd("/dice 10 under 1")).toMatchObject({ target: 1 });
    expect(cmd("/dice 10 under 90")).toMatchObject({ target: 90 });
    expect(cmd("/dice 10 over 98.99")).toMatchObject({ target: 98.99 });
    expect(cmd("/dice 10 over 9.99")).toMatchObject({ target: 9.99 });
    expect(diceWins("over", 98.99)).toBe(100);
    expect(diceWins("over", 9.99)).toBe(9000);
  });
});

test("pay floors and caps", () => {
  expect(pay(15, 2 * RTP)).toBe(27);
  expect(pay(10, 1.85)).toBe(18);
  expect(pay(10, 0.0999)).toBe(0);
  expect(pay(100, 1.0227)).toBe(102);
  expect(pay(10000, 1000)).toBe(MAX_PAYOUT);
});

test("multipliers above 10x are taxed in bands", () => {
  expect(taxedMult(1.5)).toBe(1.5);
  expect(taxedMult(10)).toBe(10);
  expect(taxedMult(100)).toBeCloseTo(86.5, 9);
  expect(pay(5000, 33.3)).toBe(149025);
  expect(pay(5000, 60)).toBe(262500);
  expect(pay(5000, 1000)).toBe(3582500);
  // Banded, so a higher multiplier never pays less.
  for (let m = 1; m < 2000; m += 0.37) expect(taxedMult(m + 0.37)).toBeGreaterThan(taxedMult(m));
});

describe("exact RTP", () => {
  test("dice: all 10,000 rolls", () => {
    const cases: [string, number][] = [["under", 1], ["under", 2.5], ["under", 49.5], ["under", 50], ["under", 90], ["over", 9.99], ["over", 33.33], ["over", 50], ["over", 98.99]];
    for (const [dir, target] of cases) {
      const p = diceWins(dir as "over" | "under", target) / 10000;
      let wins = 0;
      let paid = 0;
      for (let r = 0; r < 10000; r++) {
        const s = ok(startStep(cmd(`/dice 100 ${dir} ${target}`), alice, 0, null, seq(r)));
        if (s.payouts.length) {
          wins++;
          paid += s.payouts[0].amount;
          expect(s.payouts[0].amount).toBe(pay(100, RTP / p));
        }
      }
      expect(wins / 10000).toBe(p);
      expect(paid / 100 / 10000).toBeLessThanOrEqual(RTP);
      expect(paid / 100 / 10000).toBeGreaterThan(taxedMult(RTP / p) * p - 0.01);
    }
  });

  test("roulette: every pick over 37 pockets", () => {
    const picks = ["red", "black", "odd", "even", "low", "high", "1-12", "13-24", "25-36", "col1", "col2", "col3", ...Array.from({ length: 37 }, (_, n) => String(n))];
    for (const pick of picks) {
      let covered = 0;
      for (let pocket = 0; pocket < 37; pocket++) {
        const s = ok(startStep(cmd(`/roulette 1000 ${pick}`), alice, 0, null, seq(pocket)));
        expect(s.payouts.length > 0).toBe(rouletteCovers(pick, pocket));
        if (s.payouts.length) {
          covered++;
          expect(s.payouts[0].amount).toBe(pay(1000, rouletteMult(pick)));
        }
      }
      expect((covered / 37) * rouletteMult(pick)).toBeCloseTo(RTP, 12);
    }
    expect(cardJson({ game: "roulette", status: "settled", stake: 10, userId: "u1", opponentId: null, state: ok(startStep(cmd("/roulette 10 0"), alice, 0, null, seq(0))).state })).toMatchObject({ pocket: 0, color: "green", payMult: 29.8, payout: 298 });
  });

  test("plinko: tables sum to RTP and floored payouts never exceed it", () => {
    for (const risk of ["low", "med", "high"] as const) {
      expect(Math.abs(PLINKO[risk].reduce((s, m, i) => s + m * PLINKO_P[i], 0) - RTP)).toBeLessThan(1e-9);
      let paid = 0;
      for (let bits = 0; bits < 4096; bits++) {
        const s = ok(startStep(cmd(`/plinko 100 ${risk}`), alice, 0, null, seq(bits)));
        paid += s.payouts[0]?.amount ?? 0;
        if (bits === 0b101) {
          const v = cardJson({ game: "plinko", status: s.status, stake: 100, userId: "u1", opponentId: null, state: s.state });
          expect(v).toMatchObject({ rows: 12, risk, slot: 2, path: [1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0] });
          expect((v.table as number[]).length).toBe(13);
        }
      }
      expect(paid / 100 / 4096).toBeLessThanOrEqual(RTP);
    }
  });

  test("mines: every mine count and stopping point", () => {
    const C = (n: number, k: number) => {
      let r = 1;
      for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
      return r;
    };
    for (let m = 1; m <= 24; m++)
      for (let k = 1; k <= 25 - m; k++) expect((C(25 - m, k) / C(25, k)) * minesMult(m, k)).toBeCloseTo(RTP, 9);
  });

  test("limbo / crash boundaries", () => {
    for (const T of [1.01, 2, 10, 100]) {
      const r = 1 - RTP / T;
      expect(limboResult(r + 1e-9)).toBeGreaterThanOrEqual(T);
      expect(limboResult(r - 1e-9)).toBeLessThan(T);
    }
    expect(limboResult(0)).toBe(0.9);
    expect(crashPoint(0)).toBe(1);
    expect(crashPoint(1 - 1e-12)).toBe(1000);
    expect(crashMultAt(0)).toBe(1);
    expect(crashMultAt(-50)).toBe(1);
    expect(crashBustDelay(1)).toBe(0);
    expect(crashMultAt(crashBustDelay(2) - 1)).toBeLessThan(2);
    expect(crashMultAt(crashBustDelay(2) + 1)).toBe(2);
    expect(Math.round(crashBustDelay(2))).toBe(11552);

    const top = 2 ** 24 - 1;
    const win = ok(startStep(cmd("/limbo 100 1000"), alice, 0, null, seq(top, top)));
    expect(win.payouts).toEqual([{ userId: "u1", amount: 71650, kind: "pay" }]);
    const lose = ok(startStep(cmd("/limbo 100 1.01"), alice, 0, null, seq(0, 0)));
    expect(lose.payouts).toEqual([]);
    expect(lose.debit).toEqual({ userId: "u1", amount: 100 });
  });
});

/** Starts a 1v1 that alice offers and bob accepts, with `first` (1|2) to move. */
function versus(game: string, first: 1 | 2 = 1) {
  const g = new Game(`/${game} 100`, alice);
  g.act(bob, { action: "accept" }, seq(first - 1));
  return g;
}

describe("connect 4", () => {
  const play = (cols: number[]) => {
    const g = versus("c4");
    for (const [n, col] of cols.entries()) {
      expect(g.row.status).toBe("active");
      g.act(n % 2 ? bob : alice, { action: "drop", index: col });
    }
    return g;
  };

  test("vertical", () => {
    const g = play([0, 1, 0, 1, 0, 1, 0]);
    expect(g.last.winnerId).toBe("u1");
    expect(g.view()).toMatchObject({ status: "done", winner: 1, line: [14, 21, 28, 35] });
    expect(g.last.payouts).toEqual([{ userId: "u1", amount: 180, kind: "pay" }]);
  });
  test("horizontal", () => {
    expect(play([0, 0, 1, 1, 2, 2, 3]).view()).toMatchObject({ winner: 1, line: [35, 36, 37, 38] });
  });
  test("diagonal /", () => {
    expect(play([0, 1, 1, 2, 3, 2, 2, 3, 6, 3, 3]).view()).toMatchObject({ winner: 1, line: [17, 23, 29, 35] });
  });
  test("diagonal \\", () => {
    expect(play([6, 5, 5, 4, 3, 4, 4, 3, 0, 3, 3]).view()).toMatchObject({ winner: 1, line: [17, 25, 33, 41] });
  });
  test("full board is a draw", () => {
    const g = play([0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 4, 2, 2, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3, 4, 4, 4, 4, 4, 5, 5, 5, 5, 5, 6, 6, 6, 6, 6, 6, 5]);
    expect(g.view()).toMatchObject({ status: "done", winner: 0 });
    expect(g.last.winnerId).toBeNull();
    expect(g.last.payouts).toEqual([
      { userId: "u1", amount: 90, kind: "refund" },
      { userId: "u2", amount: 90, kind: "refund" },
    ]);
  });
  test("turn order, full columns and spectators", () => {
    const g = versus("c4", 2);
    expect(g.view()).toMatchObject({ status: "playing", turn: 2, pot: 180 });
    expect(g.try(alice, { action: "drop", index: 0 })).toEqual({ error: "It's not your turn" });
    expect(g.try(carol, { action: "drop", index: 0 })).toEqual({ error: "You're not in this game" });
    expect(g.try(bob, { action: "move", index: 0 })).toHaveProperty("error");
    expect(g.try(bob, { action: "drop", index: 7 })).toHaveProperty("error");
    for (let i = 0; i < 6; i++) g.act(i % 2 ? alice : bob, { action: "drop", index: 3 });
    expect(g.try(bob, { action: "drop", index: 3 })).toEqual({ error: "That column is full" });
    expect(g.row.deadlineAt).toBe(1 + TURN_MS);
  });
});

describe("tic-tac-toe", () => {
  test("all 8 lines", () => {
    const lines = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
    for (const line of lines) {
      const g = versus("ttt");
      const other = [0, 1, 2, 3, 4, 5, 6, 7, 8].filter((c) => !line.includes(c));
      g.act(alice, { action: "move", index: line[0] });
      g.act(bob, { action: "move", index: other[0] });
      g.act(alice, { action: "move", index: line[1] });
      g.act(bob, { action: "move", index: other[1] });
      g.act(alice, { action: "move", index: line[2] });
      expect(g.view()).toMatchObject({ status: "done", winner: 1, line });
    }
  });
  test("draw and taken cells", () => {
    const g = versus("ttt");
    const moves = [0, 1, 2, 4, 3, 5, 7, 6, 8];
    for (const [n, cell] of moves.entries()) {
      if (n === 1) expect(g.try(bob, { action: "move", index: 0 })).toEqual({ error: "That spot is taken" });
      g.act(n % 2 ? bob : alice, { action: "move", index: cell });
    }
    expect(g.view()).toMatchObject({ status: "done", winner: 0, board: [1, 2, 1, 1, 2, 2, 2, 1, 1] });
  });
});

describe("rock paper scissors", () => {
  test("ties replay, first to 2 wins, picks stay hidden until revealed", () => {
    const g = versus("rps");
    g.act(alice, { action: "pick", pick: "rock" });
    expect(g.try(alice, { action: "pick", pick: "paper" })).toEqual({ error: "You already picked this round" });
    const view = g.view();
    expect(view).toMatchObject({ round: 1, locked: [true, false], score: [0, 0] });
    expect(JSON.stringify(view)).not.toContain("rock");
    expect(JSON.stringify(g.row.state)).toContain("rock");
    g.act(bob, { action: "pick", pick: "rock" });
    expect(g.view()).toMatchObject({ round: 2, score: [0, 0], locked: [false, false], last: { picks: ["rock", "rock"], winner: 0 } });
    g.act(bob, { action: "pick", pick: "paper" });
    g.act(alice, { action: "pick", pick: "rock" });
    expect(g.view()).toMatchObject({ score: [0, 1], last: { winner: 2 } });
    g.act(alice, { action: "pick", pick: "scissors" });
    g.act(bob, { action: "pick", pick: "paper" });
    expect(g.row.status).toBe("active");
    g.act(alice, { action: "pick", pick: "paper" });
    g.act(bob, { action: "pick", pick: "scissors" });
    expect(g.view()).toMatchObject({ status: "done", winner: 2, score: [1, 2], round: 4 });
    expect(g.last.payouts).toEqual([{ userId: "u2", amount: 180, kind: "pay" }]);
  });
  test("one pick keeps the round clock; nine rounds cap at a draw", () => {
    const g = versus("rps");
    expect(g.row.deadlineAt).toBe(1 + RPS_TURN_MS);
    g.act(alice, { action: "pick", pick: "rock" }, seq(), 5000);
    expect(g.row.deadlineAt).toBe(1 + RPS_TURN_MS);
    g.act(bob, { action: "pick", pick: "scissors" }, seq(), 6000);
    expect(g.row.deadlineAt).toBe(6000 + RPS_TURN_MS);
    g.act(alice, { action: "pick", pick: "rock" });
    g.act(bob, { action: "pick", pick: "paper" });
    for (let i = 0; i < 7; i++) {
      g.act(alice, { action: "pick", pick: "rock" });
      g.act(bob, { action: "pick", pick: "rock" });
    }
    expect(g.view()).toMatchObject({ status: "done", winner: 0, round: 9, score: [1, 1] });
    expect(g.last.payouts.map((p) => p.amount)).toEqual([90, 90]);
    expect(g.try(bob, { action: "pick", pick: "rock" })).toEqual({ error: "This game is already over" });
  });
});

describe("challenges", () => {
  test("open challenge: anyone but the challenger accepts and escrows", () => {
    const g = new Game("/c4 100", alice);
    expect(g.last).toMatchObject({ status: "open", deadlineAt: CHALLENGE_MS, debit: { userId: "u1", amount: 100 } });
    expect(g.view()).toMatchObject({ status: "challenge", players: [{ id: "u1", name: "alice" }, null], board: Array(42).fill(0) });
    expect(g.try(alice, { action: "accept" })).toEqual({ error: "You can't accept your own challenge" });
    expect(g.try(bob, { action: "decline" })).toHaveProperty("error");
    expect(g.try(bob, { action: "cancel" })).toEqual({ error: "Only the challenger can cancel" });
    const s = g.act(carol, { action: "accept" }, seq(0));
    expect(s).toMatchObject({ status: "active", opponentId: "u3", debit: { userId: "u3", amount: 100 }, deadlineAt: 1 + TURN_MS });
    expect(g.view()).toMatchObject({ players: [{ id: "u1" }, { id: "u3", name: "carol" }], turn: 1 });
  });
  test("targeted challenge: only the target accepts or declines", () => {
    const g = new Game("/ttt @bob 100", alice, seq(), bob);
    expect(g.view()).toMatchObject({ status: "challenge", players: [{ id: "u1" }, { id: "u2", name: "bob" }] });
    expect(g.try(carol, { action: "accept" })).toEqual({ error: "This challenge is for someone else" });
    expect(g.try(carol, { action: "decline" })).toHaveProperty("error");
    const s = g.act(bob, { action: "decline" });
    expect(s.payouts).toEqual([{ userId: "u1", amount: 100, kind: "refund" }]);
    expect(g.view()).toMatchObject({ status: "declined", payout: 100 });
  });
  test("cancel refunds in full", () => {
    const g = new Game("/rps 100", alice);
    expect(g.act(alice, { action: "cancel" }).payouts).toEqual([{ userId: "u1", amount: 100, kind: "refund" }]);
    expect(g.view().status).toBe("cancelled");
  });
  test("target must resolve and can't be yourself", () => {
    expect(startStep(cmd("/c4 @ghost 100"), alice, 0, null)).toEqual({ error: "Couldn't find @ghost" });
    expect(startStep(cmd("/c4 @alice 100"), alice, 0, alice)).toEqual({ error: "You can't challenge yourself" });
  });
  test("duel settles on accept", () => {
    const g = new Game("/duel 100", alice);
    const s = g.act(bob, { action: "accept" }, seq(1));
    expect(s).toMatchObject({ status: "settled", winnerId: "u2", debit: { userId: "u2", amount: 100 }, opponentId: "u2" });
    expect(s.payouts).toEqual([{ userId: "u2", amount: 180, kind: "pay" }]);
    expect(g.view()).toMatchObject({ status: "done", winner: 2, coin: "tails", payout: 180, payMult: 1.8 });
  });
});

describe("timeouts", () => {
  const t = (g: Game) => g.act(null, { action: "timeout" }, g.rng, 10 ** 9);

  test("a client can't send timeout and the sweeper can't act as a player", () => {
    const g = new Game("/c4 100", alice);
    expect(g.try(alice, { action: "timeout" })).toHaveProperty("error");
    expect(g.try(null, { action: "accept" })).toHaveProperty("error");
  });
  test("open challenge expires with a full refund", () => {
    const g = new Game("/duel 100", alice);
    expect(t(g)).toMatchObject({ status: "void", payouts: [{ userId: "u1", amount: 100, kind: "refund" }] });
    expect(g.view().status).toBe("expired");
  });
  test("c4 / ttt: the player on turn forfeits", () => {
    const c4 = versus("c4", 2);
    expect(t(c4)).toMatchObject({ status: "settled", winnerId: "u1", payouts: [{ userId: "u1", amount: 180, kind: "pay" }] });
    const ttt = versus("ttt", 1);
    ttt.act(alice, { action: "move", index: 4 });
    expect(t(ttt)).toMatchObject({ winnerId: "u1" });
    expect(t(versus("ttt", 1))).toMatchObject({ winnerId: "u2" });
  });
  test("rps: whoever hasn't picked forfeits; nobody picked is a draw", () => {
    const one = versus("rps");
    one.act(bob, { action: "pick", pick: "rock" });
    expect(t(one)).toMatchObject({ winnerId: "u2", payouts: [{ userId: "u2", amount: 180, kind: "pay" }] });
    expect(JSON.stringify(one.view())).not.toContain("rock");
    const none = versus("rps");
    expect(t(none)).toMatchObject({ winnerId: null, payouts: [{ userId: "u1", amount: 90, kind: "refund" }, { userId: "u2", amount: 90, kind: "refund" }] });
  });
  test("blackjack auto-stands and the dealer plays", () => {
    // player 10+7, dealer 10 up / 6 hole, dealer draws a 5 -> 21
    const g = new Game("/bj 100", alice, seq(9, 6, 9, 5, 4));
    expect(g.row.status).toBe("active");
    const s = t(g);
    expect(s).toMatchObject({ status: "settled", payouts: [] });
    expect(g.view()).toMatchObject({ status: "done", pTotal: 17, dTotal: 21, dealer: ["10S", "6S", "5S"], payout: 0 });
  });
  test("mines cashes out after a reveal, refunds before one", () => {
    const fresh = new Game("/mines 100 1", alice, seq(...Array(24).fill(0)));
    expect(t(fresh)).toMatchObject({ status: "settled", payouts: [{ userId: "u1", amount: 100, kind: "refund" }] });
    const played = new Game("/mines 100 1", alice, seq(...Array(24).fill(0)));
    const mine = (played.row.state as { mines: number[] }).mines[0];
    played.act(alice, { action: "reveal", index: mine === 0 ? 1 : 0 });
    expect(t(played)).toMatchObject({ status: "settled", payouts: [{ userId: "u1", amount: pay(100, minesMult(1, 1)), kind: "pay" }] });
  });
  test("orphaned crash bet is refunded", () => {
    const g = new Game("/crash 100 2", alice);
    expect(g.last).toMatchObject({ status: "active", deadlineAt: null, debit: { userId: "u1", amount: 100 } });
    expect(g.try(alice, { action: "cashout" })).toHaveProperty("error");
    expect(t(g)).toMatchObject({ status: "void", payouts: [{ userId: "u1", amount: 100, kind: "refund" }] });
  });
});

describe("mines", () => {
  test("reveal, cash out, owner only, and no mine positions while live", () => {
    const g = new Game("/mines 100 3", alice, seq(...Array(24).fill(0)));
    const mines = (g.row.state as { mines: number[] }).mines;
    expect(mines.length).toBe(3);
    expect(g.last.deadlineAt).toBe(SOLO_IDLE_MS);
    expect(g.try(alice, { action: "cashout" })).toEqual({ error: "Reveal a tile before cashing out" });
    expect(g.try(bob, { action: "reveal", index: 0 })).toEqual({ error: "This isn't your game" });
    const safe = [...Array(25).keys()].filter((i) => !mines.includes(i));
    g.act(alice, { action: "reveal", index: safe[0] });
    expect(g.try(alice, { action: "reveal", index: safe[0] })).toEqual({ error: "Pick a hidden tile" });
    expect(g.try(alice, { action: "reveal", index: 25 })).toEqual({ error: "Pick a hidden tile" });
    const view = g.view();
    expect(view).toMatchObject({ status: "playing", revealed: [safe[0]], mineCount: 3, mult: 1.02, next: 1.16 });
    expect(view).not.toHaveProperty("mines");
    expect(JSON.stringify(view)).not.toContain('"mines":');
    const s = g.act(alice, { action: "cashout" });
    expect(s.payouts).toEqual([{ userId: "u1", amount: 102, kind: "pay" }]);
    expect(g.view()).toMatchObject({ status: "done", mines, payout: 102, payMult: 1.02 });
  });
  test("hitting a mine loses; clearing the board auto-cashes", () => {
    const boom = new Game("/mines 100 24", alice, seq(...Array(24).fill(0)));
    const safe = [...Array(25).keys()].find((i) => !(boom.row.state as { mines: number[] }).mines.includes(i))!;
    const mine = (boom.row.state as { mines: number[] }).mines[0];
    expect(boom.act(alice, { action: "reveal", index: mine })).toMatchObject({ status: "settled", payouts: [] });
    expect(boom.view()).toMatchObject({ hit: mine, payout: 0 });
    const clear = new Game("/mines 100 24", alice, seq(...Array(24).fill(0)));
    expect(clear.act(alice, { action: "reveal", index: safe })).toMatchObject({ status: "settled", payouts: [{ amount: 2062 }] });
  });
  test("max payout auto-cashes", () => {
    const g = new Game("/mines 5000 10", alice, seq(...Array(24).fill(0)));
    const safe = [...Array(25).keys()].filter((i) => !(g.row.state as { mines: number[] }).mines.includes(i));
    let s = g.last;
    for (const i of safe) {
      s = g.act(alice, { action: "reveal", index: i });
      if (s.status === "settled") break;
    }
    expect(s.payouts[0].amount).toBe(MAX_PAYOUT);
    expect((g.row.state as { revealed: number[] }).revealed.length).toBeLessThan(15);
  });
});

describe("blackjack through the engine", () => {
  test("hole card stays hidden while playing; double debits again", () => {
    // player 5+6, dealer 9 up / Q hole; double draws a K -> 21, dealer 19
    const g = new Game("/bj 100", alice, seq(4, 5, 8, 11, 12));
    const view = g.view();
    expect(view).toMatchObject({ status: "playing", player: ["5S", "6S"], dealer: ["9S", "?"], pTotal: 11, canDouble: true });
    expect(JSON.stringify(view)).not.toContain("QS");
    expect(g.try(bob, { action: "hit" })).toEqual({ error: "This isn't your game" });
    const s = g.act(alice, { action: "double" });
    expect(s).toMatchObject({ status: "settled", debit: { userId: "u1", amount: 100 }, payouts: [{ userId: "u1", amount: 364, kind: "pay" }] });
    expect(g.view()).toMatchObject({ bet: 200, dealer: ["9S", "QS"], dTotal: 19, pTotal: 21, payMult: 1.82 });
  });
  test("a natural settles at start", () => {
    const s = ok(startStep(cmd("/bj 100"), alice, 0, null, seq(0, 12, 8, 7)));
    expect(s).toMatchObject({ status: "settled", debit: { userId: "u1", amount: 100 }, payouts: [{ amount: 223 }] });
  });
});

test("payMult is the offered win multiplier from the first frame", () => {
  const view = (text: string, rng: Rng) => {
    const c = cmd(text);
    const s = ok(startStep(c, alice, 0, null, rng));
    return cardJson({ game: c.game, status: s.status, stake: c.stake, userId: "u1", opponentId: null, state: s.state, deadlineAt: s.deadlineAt });
  };
  expect(view("/bj 100", seq(4, 5, 8, 11))).toMatchObject({ status: "playing", payMult: 1.82 });
  expect(view("/dice 100 under 49.5", seq(9999))).toMatchObject({ payout: 0, payMult: 1.81, chance: 49.5 });
  expect(view("/limbo 100 3.5", seq(0, 0))).toMatchObject({ payout: 0, payMult: 3.5 });
  expect(view("/roulette 100 red", seq(0))).toMatchObject({ payout: 0, payMult: 1.85 });
  expect(view("/roulette 100 1-12", seq(0))).toMatchObject({ payMult: 2.77 });
  expect(view("/c4 100", seq())).toMatchObject({ status: "challenge", pot: 180, payMult: 1.8 });
  expect(view("/mines 100", seq(...Array(24).fill(0)))).not.toHaveProperty("payMult");
});

test("crashSettle", () => {
  const r = { bettingEndsAt: 10_000, crashPoint: 3 };
  const at2 = 10_000 + crashBustDelay(2);
  const bust = crashBustAt(r);
  expect(crashSettle(r, 2, 5_000)).toBeNull();
  expect(crashSettle(r, undefined, 5_000, true)).toBeNull();
  expect(crashSettle(r, 2, at2 - 5)).toBeNull();
  expect(crashSettle(r, undefined, at2 - 5, true)).toBe(1.99);
  expect(crashSettle(r, 2, at2 + 5)).toBe(2);
  expect(crashSettle(r, 2, at2 + 5000, true)).toBe(2);
  expect(crashSettle(r, undefined, at2 + 5)).toBeNull();
  expect(crashSettle(r, undefined, at2 + 5, true)).toBe(2);
  expect(crashSettle(r, 3, bust)).toBe(3);
  expect(crashSettle(r, 3.01, bust)).toBe(0);
  expect(crashSettle(r, undefined, bust)).toBe(0);
  expect(crashSettle(r, undefined, bust, true)).toBe(0);
  expect(crashSettle({ bettingEndsAt: 10_000, crashPoint: 1 }, undefined, 10_000, true)).toBe(0);
  for (const a of [1.01, 2, 10, 100, 1000]) {
    expect(crashPoint(1 - RTP / a + 1e-9)).toBeGreaterThanOrEqual(a);
    expect(crashPoint(1 - RTP / a - 1e-9)).toBeLessThan(a);
  }
});

describe("crash card", () => {
  const round = { ownerId: "u1", ownerName: "alice", at: 0, bettingEndsAt: 10_000, crashPoint: 7.77, bettors: [{ id: "u1", name: "alice", bet: 100, auto: 2 }] };
  test("crash point only appears after the bust", () => {
    const bust = 10_000 + crashBustDelay(7.77);
    expect(crashCardJson(round, 5_000)).toMatchObject({ status: "betting", bet: 100, startedAt: 10_000 });
    expect(crashCardJson(round, bust - 1)).toMatchObject({ status: "running" });
    for (const now of [5_000, bust - 1]) expect(JSON.stringify(crashCardJson(round, now))).not.toContain("7.77");
    expect(crashCardJson(round, bust)).toMatchObject({ status: "busted", crashAt: 7.77 });
    expect(crashCardJson({ ...round, void: true }, 0)).toMatchObject({ status: "void" });
  });
});

// ---------------------------------------------------------------- hi-lo, keno, minesweeper

/** A seeded stand-in for crypto.randomInt, for games that draw many values. */
const lcg = (seed: number): Rng => {
  let x = seed >>> 0;
  return (n) => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return x % n;
  };
};

describe("new commands parse", () => {
  test("ms, hilo, keno", () => {
    expect(cmd("/ms 100")).toEqual({ game: "ms", stake: 100 });
    expect(cmd("/minesweeper @bob 100")).toEqual({ game: "ms", stake: 100, target: "bob" });
    expect(cmd("/hilo 50")).toEqual({ game: "hilo", stake: 50 });
    expect(cmd("/keno 50")).toEqual({ game: "keno", stake: 50 });
    expect(cmd("/keno 50 12,3,40")).toEqual({ game: "keno", stake: 50, picks: [3, 12, 40] });
    expect(cmd("/keno 50 12 3, 40")).toEqual({ game: "keno", stake: 50, picks: [3, 12, 40] });
    expect(cmd("/keno 50 1,2,3,4,5,6,7,8,9,10")).toMatchObject({ picks: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] });
    for (const bad of ["/ms", "/ms @bob", "/hilo", "/hilo 50 hi", "/keno", "/keno 9", "/keno 50 0", "/keno 50 41", "/keno 50 3,3", "/keno 50 1,2,3,4,5,6,7,8,9,10,11", "/keno 50 x"])
      expect(parseCasinoCommand(bad)).toHaveProperty("error");
  });
});

describe("hi-lo", () => {
  test("every guess is fair before the edge: sum of P(next) * won / P(win) is 1", () => {
    for (let from = 1; from <= 13; from++)
      for (const dir of ["hi", "lo"] as const) {
        let ev = 0;
        for (let to = 1; to <= 13; to++) if (hiloWins(from, to, dir)) ev += 1 / 13 / hiloChance(from, dir);
        expect(ev).toBeCloseTo(1, 12);
      }
  });

  test("exact RTP over every 3-card path of a two-guess strategy", () => {
    // Guess the likelier side twice, then cash out. Card n (0-12) of seq is rank n + 1.
    let total = 0;
    let paths = 0;
    for (let a = 0; a < 13; a++)
      for (let b = 0; b < 13; b++)
        for (let c = 0; c < 13; c++) {
          const g = new Game("/hilo 100", alice, seq(a, b, c));
          for (let k = 0; k < 2 && g.row.status === "active"; k++) {
            const s = g.row.state as HiloState;
            const r = hiloRank(s.cards[s.cards.length - 1]);
            const hi = hiloChance(r, "hi");
            const lo = hiloChance(r, "lo");
            g.act(alice, { action: hi < 1 && (hi >= lo || lo === 1) ? "higher" : "lower" });
          }
          if (g.row.status === "active") g.act(alice, { action: "cashout" });
          const s = g.row.state as HiloState;
          total += s.lost ? 0 : RTP * hiloFair(s.cards, s.guesses);
          paths++;
        }
    expect(total / paths).toBeCloseTo(RTP, 12);
  });

  test("guess, skip, cash out, lose, and the card", () => {
    const g = new Game("/hilo 100", alice, seq(6)); // 7S
    expect(g.last).toMatchObject({ status: "active", deadlineAt: SOLO_IDLE_MS, debit: { userId: "u1", amount: 100 } });
    expect(g.view()).toMatchObject({ status: "playing", cards: ["7S"], bets: 0, hi: { chance: 53.84, mult: 1.67 }, lo: { chance: 53.84, mult: 1.67 } });
    expect(g.try(alice, { action: "cashout" })).toEqual({ error: "Make a guess before cashing out" });
    expect(g.try(bob, { action: "higher" })).toEqual({ error: "This isn't your game" });
    expect(g.try(alice, { action: "sideways" })).toEqual({ error: "Unknown action" });
    g.act(alice, { action: "skip" }, seq(0)); // AS
    expect(g.view()).toMatchObject({ cards: ["7S", "AS"], bets: 0, mult: 0.9 });
    expect(g.view()).not.toHaveProperty("hi");
    expect(g.try(alice, { action: "higher" }, seq(3))).toEqual({ error: "That guess can't lose, skip instead" });
    g.act(alice, { action: "lower" }, seq(13)); // AH: the same rank wins
    expect(g.view()).toMatchObject({ bets: 1, mult: 11.44 });
    const s = g.act(alice, { action: "cashout" });
    expect(s.payouts).toEqual([{ userId: "u1", amount: pay(100, RTP * 13), kind: "pay" }]);
    expect(g.view()).toMatchObject({ status: "done", payMult: 11.44, payout: 1144 });

    const lose = new Game("/hilo 100", alice, seq(9)); // 10S
    expect(lose.act(alice, { action: "higher" }, seq(8))).toMatchObject({ status: "settled", payouts: [] });
    expect(lose.view()).toMatchObject({ status: "done", lost: true, payout: 0, cards: ["10S", "9S"] });
  });

  test("timeouts, the payout cap and the card cap", () => {
    const t = (g: Game) => g.act(null, { action: "timeout" }, g.rng, 10 ** 9);
    expect(t(new Game("/hilo 100", alice, seq(6)))).toMatchObject({ payouts: [{ amount: 100, kind: "refund" }] });
    const played = new Game("/hilo 100", alice, seq(6));
    played.act(alice, { action: "higher" }, seq(12));
    expect(t(played)).toMatchObject({ payouts: [{ amount: pay(100, (RTP * 13) / 7), kind: "pay" }] });

    // From a K, "lower or same" is a sure thing and is refused; aces on "lower" from a
    // 2 pay 6.5x a time, so a run of them hits the cap.
    const capped = new Game("/hilo 5000", alice, seq(1)); // 2S
    let s = capped.last;
    while (s.status === "active") {
      s = capped.act(alice, { action: "lower" }, seq(0)); // AS
      if (s.status === "active") s = capped.act(alice, { action: "skip" }, seq(1)); // back to a 2
    }
    expect(s.payouts[0].amount).toBe(MAX_PAYOUT);

    const skips = new Game("/hilo 100", alice, seq(6));
    s = skips.last;
    while (s.status === "active") s = skips.act(alice, { action: "skip" }, seq(6));
    expect((skips.row.state as HiloState).cards.length).toBe(HILO_MAX_CARDS);
    expect(s.payouts).toEqual([{ userId: "u1", amount: 100, kind: "refund" }]);
  });
});

describe("keno", () => {
  test("tables sum to RTP for every pick count", () => {
    for (let k = 1; k <= KENO_MAX_PICKS; k++) {
      let p = 0;
      let ev = 0;
      for (let h = 0; h <= k; h++) {
        p += kenoP(k, h);
        ev += kenoP(k, h) * KENO[k][h];
      }
      expect(p).toBeCloseTo(1, 12);
      expect(ev).toBeCloseTo(RTP, 12);
      expect(KENO[k].length).toBe(k + 1);
    }
  });

  test("draws 10 of 40, pays the table, quick picks 5", () => {
    for (let seed = 0; seed < 50; seed++) {
      const s = ok(startStep(cmd("/keno 100 1,2,3,4,5,6"), alice, 0, null, lcg(seed)));
      const st = s.state as KenoState;
      expect(new Set(st.drawn).size).toBe(10);
      expect(st.drawn.every((n) => n >= 1 && n <= 40)).toBe(true);
      const hits = st.picks.filter((n) => st.drawn.includes(n)).length;
      expect(s.payouts[0]?.amount ?? 0).toBe(pay(100, KENO[6][hits]));
      const v = cardJson({ game: "keno", status: s.status, stake: 100, userId: "u1", opponentId: null, state: s.state });
      expect(v).toMatchObject({ status: "done", picks: [1, 2, 3, 4, 5, 6], hits, table: KENO[6].map((m) => Math.floor(taxedMult(m) * 100 + 1e-6) / 100) });
    }
    const quick = ok(startStep(cmd("/keno 100"), alice, 0, null, lcg(7))).state as KenoState;
    expect(quick.picks.length).toBe(KENO_QUICK);
    expect(new Set(quick.picks).size).toBe(KENO_QUICK);
  });
});

describe("minesweeper", () => {
  /** alice challenges, bob accepts at t=1 on a board from `seed`. */
  const race = (seed = 1) => {
    const g = new Game("/ms 100", alice);
    g.act(bob, { action: "accept" }, lcg(seed));
    return g;
  };
  const ms = (g: Game) => (g.row.state as { ms: MsState }).ms;
  const hiddenSafe = (g: Game, slot: 1 | 2) => {
    const m = ms(g);
    const open = new Set(m.seats[slot - 1].open);
    return [...Array(MS_CELLS).keys()].filter((i) => !open.has(i) && !m.mines.includes(i));
  };

  test("both seats get the same board and the same safe opening", () => {
    for (let seed = 0; seed < 200; seed++) {
      const m = msStart(lcg(seed), 0);
      expect(m.mines.length).toBe(MS_MINES);
      expect(new Set(m.mines).size).toBe(MS_MINES);
      for (const i of [m.start, ...neighbors(m.start)]) expect(m.mines).not.toContain(i);
      expect(m.seats[0].open).toEqual(m.seats[1].open);
      expect(m.seats[0].open).toContain(m.start);
      expect(m.seats[0].open.length).toBeLessThanOrEqual(MS_MAX_OPENING);
      expect(m.seats[0].open.some((i) => m.mines.includes(i))).toBe(false);
    }
  });

  test("mine positions and the other seat's board never reach a client while live", () => {
    const g = race();
    expect(g.last).toMatchObject({ status: "active", opponentId: "u2", debit: { userId: "u2", amount: 100 }, deadlineAt: 1 + TURN_MS });
    g.act(alice, { action: "reveal", index: hiddenSafe(g, 1)[0] }, seq(), 2);
    const m = ms(g);
    const card = g.view();
    expect(card).toMatchObject({ status: "playing", cols: 9, mineCount: 10, safe: 71, start: m.start, pot: 180 });
    expect(card.progress).toEqual([m.seats[0].open.length, m.seats[1].open.length]);
    expect(card).not.toHaveProperty("mines");
    expect(card).not.toHaveProperty("boards");
    const json = JSON.stringify(card);
    expect(json).not.toContain(JSON.stringify(m.mines));
    expect(json).not.toContain(JSON.stringify(m.seats[0].open));

    const mineView = playerView(g.row, alice.id)!;
    expect(mineView).toMatchObject({ slot: 1, idleAt: 2 + TURN_MS });
    const cells = mineView.cells as number[];
    expect(cells).not.toContain(MS_MINE);
    expect(cells.filter((c) => c >= 0).length).toBe(m.seats[0].open.length);
    // Bob's view shows only his own (still the opening) cells.
    const bobCells = playerView(g.row, bob.id)!.cells as number[];
    expect(bobCells.filter((c) => c >= 0).length).toBe(m.seats[1].open.length);
    expect(m.seats[1].open.length).toBeLessThan(m.seats[0].open.length);
    expect(playerView(g.row, carol.id)).toBeNull();
    expect(playerView({ ...g.row, game: "c4" }, alice.id)).toBeNull();
  });

  test("an open challenge looks like the other 1v1s", () => {
    const g = new Game("/ms 100", alice);
    expect(g.view()).toMatchObject({ status: "challenge", cols: 9, mineCount: 10, players: [{ id: "u1" }, null] });
    expect(g.view()).not.toHaveProperty("progress");
    expect(playerView(g.row, alice.id)).toBeNull();
  });

  test("numbers, flood, flags and chords", () => {
    const g = race(3);
    const m = ms(g);
    const mines = new Set(m.mines);
    for (const i of m.seats[0].open) {
      const n = neighbors(i).filter((x) => mines.has(x)).length;
      expect((playerView(g.row, alice.id)!.cells as number[])[i]).toBe(n);
    }
    const flagAt = m.mines[0];
    g.act(alice, { action: "flag", index: flagAt });
    expect((playerView(g.row, alice.id)!.cells as number[])[flagAt]).toBe(MS_FLAG);
    expect(g.try(alice, { action: "reveal", index: flagAt })).toEqual({ error: "Take the flag off first" });
    g.act(alice, { action: "flag", index: flagAt });
    expect(ms(g).seats[0].flags).toEqual([]);
    expect(g.try(alice, { action: "flag", index: m.start })).toEqual({ error: "That cell is already open" });
    expect(g.try(alice, { action: "reveal", index: m.start })).toHaveProperty("error");
    for (const bad of [-1, 81, 1.5]) expect(g.try(alice, { action: "reveal", index: bad })).toEqual({ error: "Pick a cell on the board" });
    expect(g.try(carol, { action: "reveal", index: 0 })).toEqual({ error: "You're not in this game" });
    expect(g.try(alice, { action: "drop", index: 0 })).toEqual({ error: "Unknown action" });

    // Flag every mine, then chord an open number that still borders a hidden cell.
    for (const i of m.mines) g.act(alice, { action: "flag", index: i });
    const before = ms(g).seats[0].open.length;
    const open = new Set(ms(g).seats[0].open);
    const chord = [...open].find((i) => neighbors(i).some((x) => mines.has(x)) && neighbors(i).some((x) => !open.has(x) && !mines.has(x)));
    expect(chord).toBeDefined();
    g.act(alice, { action: "reveal", index: chord! });
    expect(ms(g).seats[0].open.length).toBeGreaterThan(before);
    expect(ms(g).seats[1].open.length).toBe(m.seats[1].open.length);
  });

  test("a chord with a wrong flag hits the mine", () => {
    const g = race(5);
    const m = ms(g);
    const mines = new Set(m.mines);
    const open = new Set(m.seats[1].open);
    // An open 1 beside a mine and a hidden safe cell: flag the safe one instead.
    const at = [...open].find((i) => {
      const around = neighbors(i);
      return around.filter((x) => mines.has(x)).length === 1 && around.some((x) => !open.has(x) && !mines.has(x));
    });
    expect(at).toBeDefined();
    const wrong = neighbors(at!).find((x) => !open.has(x) && !mines.has(x))!;
    g.act(bob, { action: "flag", index: wrong });
    const s = g.act(bob, { action: "reveal", index: at! });
    expect(s).toMatchObject({ status: "settled", winnerId: "u1", payouts: [{ userId: "u1", amount: 180, kind: "pay" }] });
    expect(g.view()).toMatchObject({ status: "done", winner: 1, end: "boom", boom: { slot: 2 } });
  });

  test("first to clear wins; the finished card shows everything", () => {
    const g = race(9);
    let s = g.last;
    for (const i of hiddenSafe(g, 2)) {
      if (ms(g).seats[1].open.includes(i)) continue;
      s = g.act(bob, { action: "reveal", index: i });
      if (s.status === "settled") break;
    }
    expect(s).toMatchObject({ status: "settled", winnerId: "u2", payouts: [{ userId: "u2", amount: 180, kind: "pay" }] });
    const v = g.view();
    expect(v).toMatchObject({ status: "done", winner: 2, end: "clear", mines: ms(g).mines, payout: 180 });
    expect((v.progress as number[])[1]).toBe(MS_SAFE);
    expect((v.boards as number[][])[0].filter((c) => c === MS_MINE).length).toBe(MS_MINES);
    expect((playerView(g.row, alice.id)!.cells as number[]).filter((c) => c === MS_MINE).length).toBe(MS_MINES);
    expect(g.try(alice, { action: "reveal", index: hiddenSafe(g, 1)[0] })).toEqual({ error: "This game is already over" });
  });

  test("stepping on a mine loses at once", () => {
    const g = race(11);
    const s = g.act(alice, { action: "reveal", index: ms(g).mines[0] });
    expect(s).toMatchObject({ status: "settled", winnerId: "u2" });
    expect(g.view()).toMatchObject({ end: "boom", boom: { slot: 1, cell: ms(g).mines[0] } });
  });

  test("idle clocks, both idle, and the hard cap", () => {
    const sweep = (g: Game, now: number) => g.act(null, { action: "timeout" }, seq(), now);

    // Alice keeps moving, bob never does: his clock runs out first.
    const one = race();
    one.act(alice, { action: "flag", index: hiddenSafe(one, 1)[0] }, seq(), 30_000);
    expect(one.row.deadlineAt).toBe(1 + TURN_MS);
    expect(sweep(one, 1 + TURN_MS)).toMatchObject({ status: "settled", winnerId: "u1" });
    expect(one.view()).toMatchObject({ end: "idle", winner: 1 });

    // Both gone: more cells opened wins, level is a draw.
    const both = race();
    both.act(alice, { action: "reveal", index: hiddenSafe(both, 1)[0] }, seq(), 2);
    expect(sweep(both, 10 ** 9)).toMatchObject({ winnerId: "u1" });
    const level = race();
    expect(sweep(level, 10 ** 9)).toMatchObject({ winnerId: null, payouts: [{ amount: 90, kind: "refund" }, { amount: 90, kind: "refund" }] });

    // Nobody idle yet: a stray sweep only re-arms the clock.
    const early = race();
    expect(sweep(early, 100)).toMatchObject({ status: "active", deadlineAt: 1 + TURN_MS });

    // Both active right up to the cap.
    const capped = race();
    let t = 1;
    while (t + 50_000 < MS_MAX_MS) {
      t += 50_000;
      capped.act(alice, { action: "flag", index: hiddenSafe(capped, 1)[0] }, seq(), t);
      capped.act(bob, { action: "flag", index: hiddenSafe(capped, 2)[0] }, seq(), t);
    }
    expect(capped.row.deadlineAt).toBe(1 + MS_MAX_MS);
    expect(msDeadline(ms(capped))).toBe(1 + MS_MAX_MS);
    expect(sweep(capped, 1 + MS_MAX_MS)).toMatchObject({ winnerId: null });
    expect(capped.view()).toMatchObject({ end: "time" });
  });
});

test("casino stats from settled games", () => {
  expect(summarizeStats([])).toEqual({ games: 0, wins: 0, net: 0, biggestWin: 0, byGame: {} });
  const s = summarizeStats([
    { game: "dice", net: 81 },
    { game: "dice", net: -100 },
    { game: "ms", net: 80 },
    { game: "ms", net: -10 },
    { game: "blackjack", net: 164 },
  ]);
  expect(s).toEqual({
    games: 5,
    wins: 3,
    net: 215,
    biggestWin: 164,
    byGame: {
      dice: { games: 2, wins: 1, net: -19 },
      ms: { games: 2, wins: 1, net: 70 },
      blackjack: { games: 1, wins: 1, net: 164 },
    },
  });
});
