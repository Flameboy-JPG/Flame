import { expect, test } from "bun:test";
import { BJ_WIN_PAY, bjAct, bjMult, bjStart, handTotal, type BjState } from "./blackjack";
import type { Rng } from "./casino";

const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
/** Deals exactly these cards, in order; throws if the engine draws one more. */
const deal = (...cards: string[]): Rng => () => {
  const c = cards.shift();
  if (!c) throw new Error("drew an unexpected card");
  return RANKS.indexOf(c.slice(0, -1)) + 13 * "SHDC".indexOf(c.slice(-1));
};
const hand = (player: string[], dealer: string[]): BjState => ({ player, dealer, doubled: false, done: false });
const act = (s: BjState, a: "hit" | "stand" | "double", rng: Rng) => {
  const next = bjAct(s, a, rng);
  if (typeof next === "string") throw new Error(next);
  return next;
};

test("soft-ace totals", () => {
  expect(handTotal(["AS", "6H"])).toEqual({ total: 17, soft: true });
  expect(handTotal(["AS", "6H", "10D"])).toEqual({ total: 17, soft: false });
  expect(handTotal(["AS", "AH"])).toEqual({ total: 12, soft: true });
  expect(handTotal(["AS", "AH", "KD"])).toEqual({ total: 12, soft: false });
  expect(handTotal(["AS", "AH", "9D"])).toEqual({ total: 21, soft: true });
  expect(handTotal(["KS", "QH", "AD"])).toEqual({ total: 21, soft: false });
  expect(handTotal(["JS", "QH", "5D"])).toEqual({ total: 25, soft: false });
});

test("dealer stands on soft 17 and hits 16", () => {
  const s17 = act(hand(["10S", "8H"], ["AS", "6H"]), "stand", deal());
  expect(s17.dealer).toEqual(["AS", "6H"]);
  expect(bjMult(s17)).toBe(1 + BJ_WIN_PAY);
  const h16 = act(hand(["10S", "8H"], ["10D", "6H"]), "stand", deal("AC"));
  expect(h16.dealer).toEqual(["10D", "6H", "AC"]);
  expect(bjMult(h16)).toBe(1 + BJ_WIN_PAY);
  const soft16 = act(hand(["10S", "9H"], ["AD", "5H"]), "stand", deal("3C"));
  expect(soft16.dealer).toEqual(["AD", "5H", "3C"]);
  expect(bjMult(soft16)).toBe(1);
});

test("player bust skips the dealer; hitting to 21 stands", () => {
  const bust = act(hand(["10S", "6H"], ["10D", "6C"]), "hit", deal("KS"));
  expect(bust).toMatchObject({ done: true, dealer: ["10D", "6C"] });
  expect(bjMult(bust)).toBe(0);
  const twentyOne = act(hand(["10S", "6H"], ["10D", "7C"]), "hit", deal("5S"));
  expect(twentyOne.done).toBe(true);
  expect(bjMult(twentyOne)).toBe(1 + BJ_WIN_PAY);
  const push = act(hand(["10S", "7H"], ["10D", "7C"]), "stand", deal());
  expect(bjMult(push)).toBe(1);
});

test("peek and naturals end the hand at the deal", () => {
  const dealerBj = bjStart(deal("10S", "9H", "AD", "KC"));
  expect(dealerBj.done).toBe(true);
  expect(bjMult(dealerBj)).toBe(0);
  const tenUp = bjStart(deal("10S", "9H", "QD", "AC"));
  expect(tenUp.done).toBe(true);
  expect(bjMult(tenUp)).toBe(0);
  const playerBj = bjStart(deal("AS", "KH", "9D", "8C"));
  expect(playerBj.done).toBe(true);
  expect(bjMult(playerBj)).toBe(1 + 1.5 * BJ_WIN_PAY);
  const both = bjStart(deal("AS", "KH", "AD", "QC"));
  expect(bjMult(both)).toBe(1);
  const live = bjStart(deal("10S", "9H", "AD", "6C"));
  expect(live.done).toBe(false);
  expect(bjAct({ ...live, done: true }, "hit", deal())).toBe("This hand is over");
});

test("double only on the first two cards, one card, then the dealer", () => {
  const s = act(hand(["5S", "6H"], ["9D", "QC"]), "double", deal("KS"));
  expect(s).toMatchObject({ doubled: true, done: true, player: ["5S", "6H", "KS"], dealer: ["9D", "QC"] });
  const three = act(hand(["2S", "3H"], ["9D", "QC"]), "hit", deal("4S"));
  expect(bjAct(three, "double", deal())).toBe("You can only double on your first two cards");
});

function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return (n) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
}

/** Infinite-deck S17 basic strategy without split or surrender. */
function basic(s: BjState): "hit" | "stand" | "double" {
  const { total, soft } = handTotal(s.player);
  const up = handTotal([s.dealer[0]]).total;
  const two = s.player.length === 2;
  if (soft) {
    if (total >= 19) return "stand";
    if (total === 18) return two && up >= 3 && up <= 6 ? "double" : up >= 9 ? "hit" : "stand";
    const dbl = total === 17 ? up >= 3 && up <= 6 : total >= 15 ? up >= 4 && up <= 6 : up >= 5 && up <= 6;
    return two && dbl ? "double" : "hit";
  }
  if (total >= 17) return "stand";
  if (total >= 13) return up <= 6 ? "stand" : "hit";
  if (total === 12) return up >= 4 && up <= 6 ? "stand" : "hit";
  if (total === 11) return two && up <= 10 ? "double" : "hit";
  if (total === 10) return two && up <= 9 ? "double" : "hit";
  if (total === 9) return two && up >= 3 && up <= 6 ? "double" : "hit";
  return "hit";
}

test("2M basic-strategy hands land the edge at ~10%", () => {
  const rng = mulberry32(0xc0ffee);
  const HANDS = 2_000_000;
  let net = 0;
  for (let i = 0; i < HANDS; i++) {
    let s = bjStart(rng);
    while (!s.done) s = act(s, basic(s), rng);
    const wager = s.doubled ? 2 : 1;
    net += wager * bjMult(s) - wager;
  }
  const edge = -net / HANDS;
  console.log(`blackjack edge over ${HANDS} hands: ${(edge * 100).toFixed(2)}%`);
  expect(edge).toBeGreaterThanOrEqual(0.09);
  expect(edge).toBeLessThanOrEqual(0.11);
});
