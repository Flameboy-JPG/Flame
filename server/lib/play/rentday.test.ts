import { describe, expect, test } from "bun:test";
import { fuzzEngine, seeded } from "./harness";
import { rentday, START_CASH, type RentDayState } from "./rentday";
import { BOARD, CARDS, CITIES, COUNTRIES, COUNTRY_CITIES, PARDON, PRISON } from "./rentdayBoard";
import { DEFAULT_TURN_MS, type Rng, type Step } from "./types";

const MX1 = 6;
const US2 = 39;
const MX2 = 8;
const MX3 = 9;
const ES1 = 11;
const ES2 = 13;
const ES3 = 14;
const CA1 = 16;
const PT1 = 1;
const PT2 = 3;
const ROAD_TAX = 4;
const HOTEL_TAX = 38;
const LUCKY = 2;
const MID_LUCKY = 17;
const VACATION = 20;
const GO_TO_PRISON = 30;
const DEBT_MS = DEFAULT_TURN_MS * 2;
const NOW = 1000;

/** Rolls these faces, in order. */
const dice = (...faces: number[]): Rng => {
  const left = [...faces];
  return () => {
    if (!left.length) throw new Error("rolled more than the test scripted");
    return left.shift()! - 1;
  };
};

/** A table with nothing owned, seat 0 to roll, and the clock at zero. */
function blank(n = 2): RentDayState {
  const s = rentday.start(n, seeded(1), 0, {}).state;
  s.owner = s.owner.map(() => -1);
  s.turn = 0;
  return s;
}

function step(s: RentDayState, seat: number, input: unknown, rng: Rng = dice(), now = NOW): Step<RentDayState> {
  const out = rentday.act(s, seat, input, rng, now);
  if (typeof out === "string") throw new Error(out);
  return out;
}

const go = (s: RentDayState, seat: number, input: unknown, rng: Rng = dice(), now = NOW) => step(s, seat, input, rng, now).state;

/** Rolls seat 0 a 1 and a 2 onto `sq`, which keeps it clear of doubles. */
function landOn(s: RentDayState, sq: number, seat = 0): RentDayState {
  s.pos[seat] = (sq - 3 + BOARD.length) % BOARD.length;
  s.turn = seat;
  return go(s, seat, { t: "roll" }, dice(1, 2));
}

/** Puts this card on top of the deck, and seat 0 on a Lucky Break. */
function draw(s: RentDayState, kindText: string, at = MID_LUCKY): RentDayState {
  const id = CARDS.findIndex((c) => c.text.includes(kindText));
  s.deck = [id, ...s.deck.filter((c) => c !== id)];
  return landOn(s, at);
}

const legal = (s: RentDayState, seat: number) => rentday.view(s, seat, NOW).legal as Record<string, unknown>[];
const hasMove = (s: RentDayState, seat: number, t: string) => legal(s, seat).some((m) => m.t === t);

describe("the board", () => {
  test("has what the design calls for, in a ring of 40", () => {
    expect(BOARD).toHaveLength(40);
    const count = (kind: string) => BOARD.filter((q) => q.kind === kind).length;
    expect(count("city")).toBe(22);
    expect(count("airport")).toBe(4);
    expect(count("company")).toBe(2);
    expect(count("lucky")).toBe(6);
    expect(count("tax")).toBe(2);
    expect([0, 10, 20, 30].map((i) => BOARD[i].kind)).toEqual(["start", "prison", "vacation", "goprison"]);
    expect(COUNTRY_CITIES.map((d) => d.length)).toEqual([2, 3, 3, 3, 3, 3, 3, 2]);
    for (const i of CITIES) expect([...BOARD[i].rents!].sort((a, b) => a - b)).toEqual(BOARD[i].rents!);
    expect(CARDS.length).toBeGreaterThanOrEqual(15);
  });

  test("prices rise around the loop", () => {
    const prices = CITIES.map((i) => BOARD[i].price!);
    expect([...prices].sort((a, b) => a - b)).toEqual(prices);
  });

  test("every card goto points at a square that isn't another card's", () => {
    for (const c of CARDS) if (c.kind === "goto") expect(BOARD[c.square].kind).not.toBe("lucky");
  });
});

describe("the start", () => {
  test("everyone has the starting cash and two cities, and nothing is built", () => {
    const { state, deadlineAt } = rentday.start(6, seeded(5), 100, {});
    expect(state.cash).toEqual(Array(6).fill(START_CASH));
    for (let seat = 0; seat < 6; seat++) expect(state.owner.filter((o) => o === seat)).toHaveLength(2);
    for (let sq = 0; sq < BOARD.length; sq++) if (state.owner[sq] >= 0) expect(BOARD[sq].kind).toBe("city");
    expect(state.built.every((b) => b === 0)).toBe(true);
    expect(deadlineAt).toBe(100 + DEFAULT_TURN_MS);
    expect(state.deck.sort((a, b) => a - b)).toEqual(CARDS.map((_, i) => i));
  });

  test("the deck stays out of the view, and spectators get no moves", () => {
    const { state } = rentday.start(3, seeded(9), 0, {});
    const view = rentday.view(state, null, 0);
    expect(view.legal).toEqual([]);
    expect("deck" in view).toBe(false);
    const seen = JSON.stringify(rentday.view(state, 0, 0));
    for (const c of CARDS) expect(seen).not.toContain(c.text);
  });
});

describe("moving", () => {
  test("Start pays for passing and for landing, once", () => {
    const s = blank();
    s.owner = s.owner.map((_, i) => (BOARD[i].price ? 0 : -1));
    expect(landOn(s, PT1).cash[0]).toBe(START_CASH + 200);
    const exact = blank();
    expect(landOn(exact, 0).cash[0]).toBe(START_CASH + 200);
  });

  test("being sent to Prison pays nothing and ends the rolling", () => {
    const s = landOn(blank(), GO_TO_PRISON);
    expect(s.pos[0]).toBe(PRISON);
    expect(s.held[0]).toBe(0);
    expect(s.cash[0]).toBe(START_CASH);
    expect(s.phase).toBe("done");
  });

  test("a tax square takes its fee, and Vacation and Prison do nothing with no pot", () => {
    expect(landOn(blank(), ROAD_TAX).cash[0]).toBe(START_CASH - 100);
    expect(landOn(blank(), HOTEL_TAX).cash[0]).toBe(START_CASH - 75);
    expect(landOn(blank(), VACATION).cash[0]).toBe(START_CASH);
    const visiting = landOn(blank(), PRISON);
    expect(visiting.held[0]).toBe(-1);
    expect(visiting.cash[0]).toBe(START_CASH);
  });

  test("doubles roll again, the third goes to Prison without moving", () => {
    let s = blank();
    s.owner = s.owner.map((_, i) => (BOARD[i].price ? 0 : -1));
    s.pos[0] = 12;
    s = go(s, 0, { t: "roll" }, dice(1, 1));
    expect(s.pos[0]).toBe(14);
    expect(s.phase).toBe("roll");
    expect(rentday.act(s, 0, { t: "end" }, dice(), NOW)).toBe("Roll first");
    s = go(s, 0, { t: "roll" }, dice(2, 2));
    expect(s.pos[0]).toBe(18);
    s = go(s, 0, { t: "roll" }, dice(3, 3));
    expect(s.pos[0]).toBe(PRISON);
    expect(s.held[0]).toBe(0);
    expect(s.phase).toBe("done");
    expect(rentday.act(s, 0, { t: "roll" }, dice(), NOW)).toBe("You've already rolled");
  });

  test("turns go round and skip whoever is out", () => {
    let s = landOn(blank(3), VACATION);
    s = rentday.drop(s, 1, dice(), NOW).state;
    s = go(s, 0, { t: "end" });
    expect(s.turn).toBe(2);
    expect(s.turns).toBe(2);
  });

  test("only the seat to move moves", () => {
    const s = blank();
    expect(rentday.act(s, 1, { t: "roll" }, dice(), NOW)).toBe("It's not your turn");
    expect(rentday.act(s, 0, { t: "end" }, dice(), NOW)).toBe("Roll first");
    expect(rentday.act(s, 0, { t: "buy" }, dice(), NOW)).toBe("There's nothing to buy");
  });
});

describe("the deck", () => {
  test("money cards pay and charge", () => {
    expect(draw(blank(), "travel blog").cash[0]).toBe(START_CASH + 120);
    expect(draw(blank(), "weight limit").cash[0]).toBe(START_CASH - 80);
  });

  test("a card can move you forward through Start, or back without it", () => {
    const back = draw(blank(), "passport");
    expect(back.pos[0]).toBe(ES3);
    expect(back.cash[0]).toBe(START_CASH);
    expect(back.phase).toBe("buy");

    // The roll onto square 2 passes Start once; walking back over it doesn't pay again.
    const wrapped = draw(blank(), "passport", LUCKY);
    expect(wrapped.pos[0]).toBe(39);
    expect(wrapped.cash[0]).toBe(START_CASH + 200);

    const up = draw(blank(), "shuttle");
    expect(up.pos[0]).toBe(0);
    expect(up.cash[0]).toBe(START_CASH + 200);

    const tram = draw(blank(), "airport bus");
    expect(tram.pos[0]).toBe(25);
    expect(tram.phase).toBe("buy");
  });

  test("a card to Prison sends you there with no Start money", () => {
    const s = draw(blank(), "Customs");
    expect(s.pos[0]).toBe(PRISON);
    expect(s.cash[0]).toBe(START_CASH);
  });

  test("pay each and collect from each move money between players", () => {
    const paid = draw(blank(3), "lost the bet");
    expect(paid.cash).toEqual([START_CASH - 50, START_CASH + 25, START_CASH + 25]);
    const got = draw(blank(3), "birthday dinner");
    expect(got.cash).toEqual([START_CASH + 50, START_CASH - 25, START_CASH - 25]);
  });

  test("the Pardon leaves the deck while held, and the rest go to the bottom", () => {
    const s = draw(blank(), "Pardon");
    expect(s.pass).toBe(0);
    expect(s.deck).not.toContain(PARDON);
    expect(s.deck).toHaveLength(CARDS.length - 1);
    const other = draw(blank(), "travel blog");
    expect(other.deck).toHaveLength(CARDS.length);
    expect(other.deck[other.deck.length - 1]).toBe(CARDS.findIndex((c) => c.text.includes("travel blog")));
  });
});

describe("buying", () => {
  test("buying takes the price and ends the choice", () => {
    let s = landOn(blank(), MX1);
    expect(s.phase).toBe("buy");
    expect(rentday.act(s, 0, { t: "end" }, dice(), NOW)).toBe("Buy it or pass it up first");
    s = go(s, 0, { t: "buy" });
    expect(s.owner[MX1]).toBe(0);
    expect(s.cash[0]).toBe(START_CASH - 100);
    expect(s.phase).toBe("done");
  });

  test("too expensive leaves only the auction", () => {
    const s = blank();
    s.cash[0] = 50;
    const there = landOn(s, MX1);
    expect(rentday.act(there, 0, { t: "buy" }, dice(), NOW)).toBe("You can't afford it");
    expect(hasMove(there, 0, "buy")).toBe(false);
    expect(hasMove(there, 0, "auction")).toBe(true);
  });

  test("a double in hand carries on after the purchase", () => {
    const s = blank();
    s.pos[0] = MX1 - 2;
    const after = go(go(s, 0, { t: "roll" }, dice(1, 1)), 0, { t: "buy" });
    expect(after.phase).toBe("roll");
  });
});

describe("rent", () => {
  const rentOn = (sq: number, prep: (s: RentDayState) => void) => {
    const s = blank();
    s.owner[sq] = 1;
    prep(s);
    return landOn(s, sq).cash[1] - START_CASH;
  };
  const fullB = (s: RentDayState) => {
    for (const i of [MX1, MX2, MX3]) s.owner[i] = 1;
  };

  test("a lone city charges the base rent", () => {
    expect(rentOn(MX1, () => {})).toBe(8);
  });

  test("a full country with nothing built doubles it", () => {
    expect(rentOn(MX1, fullB)).toBe(16);
  });

  test("buildings charge from the table, hotel last", () => {
    for (const [built, rent] of [[1, 40], [2, 110], [3, 300], [4, 420], [5, 560]])
      expect(
        rentOn(MX1, (s) => {
          fullB(s);
          s.built[MX1] = built;
        }),
      ).toBe(rent);
  });

  test("a mortgaged square charges nothing", () => {
    expect(
      rentOn(MX1, (s) => {
        s.mortgaged[MX1] = true;
      }),
    ).toBe(0);
  });

  test("your own square charges nothing", () => {
    const s = blank();
    s.owner[MX1] = 0;
    expect(landOn(s, MX1).cash[0]).toBe(START_CASH);
  });

  test("airports charge by how many the owner holds", () => {
    expect(rentOn(5, () => {})).toBe(25);
    expect(rentOn(5, (s) => void (s.owner[15] = 1))).toBe(50);
    expect(
      rentOn(5, (s) => {
        s.owner[15] = 1;
        s.owner[25] = 1;
      }),
    ).toBe(100);
    expect(
      rentOn(5, (s) => {
        s.owner[15] = 1;
        s.owner[25] = 1;
        s.owner[35] = 1;
      }),
    ).toBe(200);
  });

  test("companies charge a factor of the dice", () => {
    expect(rentOn(12, () => {})).toBe(5 * 3);
    expect(rentOn(12, (s) => void (s.owner[28] = 1))).toBe(12 * 3);
  });
});

describe("building and mortgaging", () => {
  const withB = () => {
    const s = blank();
    for (const i of [MX1, MX2, MX3]) s.owner[i] = 0;
    return s;
  };

  test("needs the whole country", () => {
    const s = withB();
    s.owner[MX3] = 1;
    expect(rentday.act(s, 0, { t: "build", city: MX1 }, dice(), NOW)).toBe("You need the whole country to build");
    expect(hasMove(s, 0, "build")).toBe(false);
  });

  test("goes evenly, and costs the house price", () => {
    let s = go(withB(), 0, { t: "build", city: MX1 });
    expect(s.built[MX1]).toBe(1);
    expect(s.cash[0]).toBe(START_CASH - 50);
    expect(rentday.act(s, 0, { t: "build", city: MX1 }, dice(), NOW)).toBe("Build evenly across the country");
    expect(legal(s, 0).filter((m) => m.t === "build").map((m) => m.city)).toEqual([MX2, MX3]);
    s = go(go(s, 0, { t: "build", city: MX2 }), 0, { t: "build", city: MX3 });
    s = go(s, 0, { t: "build", city: MX1 });
    expect(s.built[MX1]).toBe(2);
  });

  test("stops at a hotel and when the cash runs out", () => {
    const s = withB();
    s.built = s.built.map((_, i) => ([MX1, MX2, MX3].includes(i) ? 5 : 0));
    expect(rentday.act(s, 0, { t: "build", city: MX1 }, dice(), NOW)).toBe("That city already has a hotel");
    const poor = withB();
    poor.cash[0] = 49;
    expect(rentday.act(poor, 0, { t: "build", city: MX1 }, dice(), NOW)).toBe("You can't afford to build");
  });

  test("a mortgage anywhere in the country stops building", () => {
    const s = withB();
    s.mortgaged[MX3] = true;
    expect(rentday.act(s, 0, { t: "build", city: MX1 }, dice(), NOW)).toBe("Lift the mortgages in this country first");
  });

  test("only on your turn, or on a city", () => {
    const s = withB();
    s.turn = 1;
    expect(rentday.act(s, 0, { t: "build", city: MX1 }, dice(), NOW)).toBe("It's not your turn");
    expect(rentday.act(withB(), 0, { t: "build", city: 5 }, dice(), NOW)).toBe("You can only build on a city");
  });

  test("selling pays half and goes evenly too", () => {
    const s = withB();
    s.built[MX1] = 2;
    s.built[MX2] = 1;
    s.built[MX3] = 1;
    expect(rentday.act(s, 0, { t: "sell", city: MX2 }, dice(), NOW)).toBe("Sell evenly across the country");
    const after = go(s, 0, { t: "sell", city: MX1 });
    expect(after.built[MX1]).toBe(1);
    expect(after.cash[0]).toBe(START_CASH + 25);
    expect(rentday.act(withB(), 0, { t: "sell", city: MX1 }, dice(), NOW)).toBe("There's nothing built there");
  });

  test("a mortgage pays half the price, and lifting it costs that plus 10%", () => {
    const s = withB();
    const mortgaged = go(s, 0, { t: "mortgage", square: MX1 });
    expect(mortgaged.cash[0]).toBe(START_CASH + 50);
    expect(mortgaged.mortgaged[MX1]).toBe(true);
    expect(rentday.act(mortgaged, 0, { t: "mortgage", square: MX1 }, dice(), NOW)).toBe("That's already mortgaged");
    const lifted = go(mortgaged, 0, { t: "unmortgage", square: MX1 });
    expect(lifted.cash[0]).toBe(START_CASH - 5);
    expect(lifted.mortgaged[MX1]).toBe(false);
    expect(rentday.act(lifted, 0, { t: "unmortgage", square: MX1 }, dice(), NOW)).toBe("That isn't mortgaged");
    mortgaged.cash[0] = 54;
    expect(rentday.act(mortgaged, 0, { t: "unmortgage", square: MX1 }, dice(), NOW)).toBe("You can't afford to lift that mortgage");
  });

  test("buildings in the country stop a mortgage", () => {
    const s = withB();
    s.built[MX2] = 1;
    expect(rentday.act(s, 0, { t: "mortgage", square: MX1 }, dice(), NOW)).toBe("Sell the buildings in this country first");
    expect(rentday.act(s, 1, { t: "mortgage", square: MX1 }, dice(), NOW)).toBe("It's not your turn");
    expect(rentday.act(s, 0, { t: "mortgage", square: LUCKY }, dice(), NOW)).toBe("That isn't yours to mortgage");
  });
});

describe("Prison", () => {
  const detained = () => {
    const s = blank();
    s.pos[0] = PRISON;
    s.held[0] = 0;
    return s;
  };

  test("a failed roll stays and uses the turn", () => {
    const s = go(detained(), 0, { t: "roll" }, dice(1, 2));
    expect(s.pos[0]).toBe(PRISON);
    expect(s.held[0]).toBe(1);
    expect(s.phase).toBe("done");
  });

  test("doubles walk out, move by that roll, and don't roll again", () => {
    const s = go(detained(), 0, { t: "roll" }, dice(3, 3));
    expect(s.held[0]).toBe(-1);
    expect(s.pos[0]).toBe(CA1);
    expect(go(s, 0, { t: "buy" }).phase).toBe("done");
  });

  test("$50 buys a way out, and then you roll", () => {
    const s = go(detained(), 0, { t: "pay" });
    expect(s.held[0]).toBe(-1);
    expect(s.cash[0]).toBe(START_CASH - 50);
    expect(s.phase).toBe("roll");
    const poor = detained();
    poor.cash[0] = 49;
    expect(rentday.act(poor, 0, { t: "pay" }, dice(), NOW)).toBe("You need $50 to pay your way out");
    expect(hasMove(poor, 0, "pay")).toBe(false);
    expect(rentday.act(blank(), 0, { t: "pay" }, dice(), NOW)).toBe("You're not in Prison");
  });

  test("a Pardon walks out and goes back in the deck", () => {
    const s = detained();
    expect(rentday.act(s, 0, { t: "card" }, dice(), NOW)).toBe("You don't have a Pardon");
    s.pass = 0;
    s.deck = s.deck.filter((c) => c !== PARDON);
    expect(hasMove(s, 0, "card")).toBe(true);
    const out = go(s, 0, { t: "card" });
    expect(out.held[0]).toBe(-1);
    expect(out.pass).toBe(-1);
    expect(out.deck[out.deck.length - 1]).toBe(PARDON);
    expect(out.cash[0]).toBe(START_CASH);
    expect(out.phase).toBe("roll");
  });

  test("the third failure pays $50 and moves by that roll", () => {
    let s = detained();
    s = go(s, 0, { t: "roll" }, dice(1, 2));
    s = { ...s, phase: "roll" };
    s = go(s, 0, { t: "roll" }, dice(1, 2));
    expect(s.held[0]).toBe(2);
    s = { ...s, phase: "roll" };
    s = go(s, 0, { t: "roll" }, dice(1, 2));
    expect(s.held[0]).toBe(-1);
    expect(s.cash[0]).toBe(START_CASH - 50);
    expect(s.pos[0]).toBe(ES2);
    expect(s.phase).toBe("buy");
  });

  test("a third failure with no cash opens a debt, then the choice to buy waits behind it", () => {
    const s = detained();
    s.held[0] = 2;
    s.cash[0] = 40;
    s.owner[PT1] = 0;
    let after = go(s, 0, { t: "roll" }, dice(1, 2));
    expect(after.debts[0]).toMatchObject({ seat: 0, to: -1, amount: 50, open: true });
    expect(after.phase).toBe("buy");
    expect(rentday.act(after, 0, { t: "auction" }, dice(), NOW)).toBe("Wait for the debt to be settled");
    after = go(go(after, 0, { t: "mortgage", square: PT1 }), 0, { t: "settle" });
    expect(after.cash[0]).toBe(40 + 30 - 50);
    expect(after.debts).toEqual([]);
    expect(hasMove(after, 0, "auction")).toBe(true);
  });
});

describe("auctions", () => {
  const passedUp = (n = 3) => go(landOn(blank(n), MX1), 0, { t: "auction" }, dice(), NOW);

  test("from a pass to a sale", () => {
    let s = passedUp();
    expect(s.auction).toMatchObject({ square: MX1, high: 0, bidder: -1, at: NOW + 15_000 });
    expect(s.phase).toBe("buy");
    expect(legal(s, 1)).toEqual([{ t: "bid", amount: 10 }, { t: "bid", amount: 50 }, { t: "bid", amount: 100 }, { t: "pass" }]);
    expect(legal(s, 0).map((m) => m.t)).toContain("bid");

    s = go(s, 1, { t: "bid", amount: 50 }, dice(), 2000);
    expect(s.auction).toMatchObject({ high: 50, bidder: 1, at: 2000 + 10_000 });
    expect(legal(s, 2)).toEqual([{ t: "bid", amount: 60 }, { t: "bid", amount: 100 }, { t: "bid", amount: 150 }, { t: "pass" }]);
    expect(legal(s, 1)).toEqual([]);
    expect(rentday.act(s, 1, { t: "pass" }, dice(), 2000)).toBe("You have the high bid");
    expect(rentday.act(s, 1, { t: "bid", amount: 70 }, dice(), 2000)).toBe("You already have the high bid");
    expect(rentday.act(s, 2, { t: "bid", amount: 50 }, dice(), 2000)).toBe("Bid more than $50");
    expect(rentday.act(s, 2, { t: "bid", amount: START_CASH + 1 }, dice(), 2000)).toBe("You don't have that much");

    s = go(s, 2, { t: "bid", amount: 73 }, dice(), 3000);
    expect(s.auction!.bidder).toBe(2);
    s = go(s, 0, { t: "pass" }, dice(), 3000);
    expect(rentday.act(s, 0, { t: "bid", amount: 100 }, dice(), 3000)).toBe("You've passed on this one");
    s = go(s, 1, { t: "pass" }, dice(), 3000);

    expect(s.auction).toBeNull();
    expect(s.owner[MX1]).toBe(2);
    expect(s.cash[2]).toBe(START_CASH - 73);
    expect(s.bank.took).toBe(73);
    expect(s.phase).toBe("done");
    expect(s.turn).toBe(0);
  });

  test("nobody bidding leaves it with the bank", () => {
    let s = passedUp();
    for (const seat of [0, 1, 2]) s = go(s, seat, { t: "pass" });
    expect(s.auction).toBeNull();
    expect(s.owner[MX1]).toBe(-1);
    expect(s.bank.took).toBe(0);
    expect(s.phase).toBe("done");
  });

  test("the clock ends it, with or without a bid", () => {
    const quiet = rentday.tick(passedUp(), dice(), NOW + 15_000);
    expect(quiet.state.auction).toBeNull();
    expect(quiet.state.owner[MX1]).toBe(-1);

    const bid = go(passedUp(), 1, { t: "bid", amount: 30 });
    const sold = rentday.tick(bid, dice(), bid.auction!.at);
    expect(sold.state.owner[MX1]).toBe(1);
    expect(sold.state.cash[1]).toBe(START_CASH - 30);
  });

  test("the first bid is at least the floor", () => {
    expect(rentday.act(passedUp(), 1, { t: "bid", amount: 9 }, dice(), NOW)).toBe("Bids start at $10");
    expect(rentday.act(passedUp(), 1, { t: "bid", amount: 12.5 }, dice(), NOW)).toBe("Bid a whole number");
    expect(typeof rentday.act(passedUp(), 1, { t: "bid", amount: 11 }, dice(), NOW)).toBe("object");
  });

  test("the last seat standing still gets to bid when nobody has", () => {
    let s = passedUp(2);
    s = go(s, 0, { t: "pass" });
    expect(s.auction).not.toBeNull();
    s = go(s, 1, { t: "bid", amount: 10 });
    expect(s.auction).toBeNull();
    expect(s.owner[MX1]).toBe(1);
  });

  test("someone who can't reach the next bid is passed for them", () => {
    const s = blank(3);
    s.cash[1] = 5;
    const live = go(landOn(s, MX1), 0, { t: "auction" });
    expect(live.auction!.passed[1]).toBe(true);
    expect(legal(live, 1)).toEqual([]);
  });

  test("the turn carries on where it was, with a double still in hand", () => {
    const s = blank();
    s.pos[0] = MX1 - 2;
    let live = go(go(s, 0, { t: "roll" }, dice(1, 1)), 0, { t: "auction" });
    expect(rentday.act(live, 0, { t: "roll" }, dice(1, 2), NOW)).toBe("Wait for the auction to finish");
    live = go(go(live, 0, { t: "pass" }), 1, { t: "pass" });
    expect(live.phase).toBe("roll");
    expect(live.turnAt).toBe(NOW + DEFAULT_TURN_MS);
  });

  test("the auction sets the deadline while it runs", () => {
    const s = landOn(blank(3), MX1);
    const out = step(s, 0, { t: "auction" }, dice(), 5000);
    expect(out.deadlineAt).toBe(5000 + 15_000);
    expect(step(out.state, 1, { t: "bid", amount: 10 }, dice(), 6000).deadlineAt).toBe(6000 + 10_000);
  });
});

describe("trades", () => {
  const table = (n = 3) => {
    const s = blank(n);
    s.owner[MX1] = 0;
    s.owner[ES1] = 1;
    return s;
  };
  const swap = { t: "offer", to: 1, give: { cash: 100, squares: [MX1] }, get: { cash: 20, squares: [ES1] } };

  test("an accepted offer moves everything at once", () => {
    let s = go(table(), 0, swap, dice(), 2000);
    expect(s.offers[0]).toMatchObject({ to: 1, at: 2000 + 30_000 });
    expect(rentday.view(s, 2, 2000).offers).toEqual(s.offers);
    expect(legal(s, 1).map((m) => m.t)).toEqual(["accept", "decline"]);
    s = go(s, 1, { t: "accept" });
    expect(s.owner[MX1]).toBe(1);
    expect(s.owner[ES1]).toBe(0);
    expect(s.cash[0]).toBe(START_CASH - 80);
    expect(s.cash[1]).toBe(START_CASH + 80);
    expect(s.offers[0]).toBeNull();
    expect(s.bank).toEqual({ paid: 0, took: 0 });
  });

  test("anyone can offer out of turn", () => {
    const s = table();
    const out = go(s, 1, { t: "offer", to: 0, give: { squares: [ES1] }, get: { cash: 5 } });
    expect(out.offers[1]).toMatchObject({ to: 0, give: { cash: 0, squares: [ES1] }, get: { cash: 5, squares: [] } });
  });

  test("a bad offer is refused in words", () => {
    const s = table();
    const offer = (o: object) => rentday.act(s, 0, { t: "offer", to: 1, give: {}, get: {}, ...o }, dice(), NOW);
    expect(offer({})).toBe("A trade needs something from each side");
    expect(offer({ give: { cash: 500 } })).toBe("A trade needs something from each side");
    expect(offer({ get: { cash: 500 } })).toBe("A trade needs something from each side");
    expect(offer({ to: 0, give: { cash: 1 } })).toBe("Pick another player");
    expect(offer({ to: 9, give: { cash: 1 } })).toBe("Pick another player");
    expect(offer({ give: { cash: -5 } })).toBe("That offer doesn't make sense");
    expect(offer({ give: { cash: 1.5 } })).toBe("That offer doesn't make sense");
    expect(offer({ give: { squares: [MX1, MX1] } })).toBe("That offer doesn't make sense");
    expect(offer({ give: { squares: ["x"] } })).toBe("That offer doesn't make sense");
    expect(offer({ give: "lots" })).toBe("That offer doesn't make sense");
    expect(offer({ give: { squares: [ES1] } })).toBe(`${BOARD[ES1].name} doesn't belong to the player giving it`);
    expect(offer({ get: { squares: [MX1] } })).toBe(`${BOARD[MX1].name} doesn't belong to the player giving it`);
    expect(offer({ give: { squares: [LUCKY] } })).toContain("doesn't belong");
    expect(offer({ give: { cash: START_CASH + 1 } })).toBe("One side can't cover the cash");
    expect(offer({ get: { cash: START_CASH + 1 } })).toBe("One side can't cover the cash");
  });

  test("nothing in a country with buildings can be traded", () => {
    const s = table();
    for (const i of [MX1, MX2, MX3]) s.owner[i] = 0;
    s.built[MX3] = 1;
    expect(rentday.act(s, 0, { t: "offer", to: 1, give: { squares: [MX1] }, get: {} }, dice(), NOW)).toBe(
      `${BOARD[MX1].name} can't be traded while its country has buildings`,
    );
  });

  test("one open offer per seat, and several can wait on one player", () => {
    let s = go(table(), 0, swap);
    expect(rentday.act(s, 0, swap, dice(), NOW)).toBe("You already have an offer open");
    s = go(s, 2, { t: "offer", to: 1, give: { cash: 10 }, get: { cash: 1 } });
    expect(rentday.act(s, 1, { t: "accept" }, dice(), NOW)).toBe("Say whose offer you mean");
    s = go(s, 1, { t: "accept", from: 2 });
    expect(s.cash[1]).toBe(START_CASH + 9);
    expect(s.offers[0]).not.toBeNull();
  });

  test("decline and withdraw clear it, and only the right seats can", () => {
    const s = go(table(), 0, swap);
    expect(go(s, 1, { t: "decline" }).offers[0]).toBeNull();
    expect(go(s, 0, { t: "withdraw" }).offers[0]).toBeNull();
    expect(rentday.act(s, 2, { t: "accept" }, dice(), NOW)).toBe("Nobody has made you an offer");
    expect(rentday.act(s, 2, { t: "decline", from: 0 }, dice(), NOW)).toBe("That offer isn't open");
    expect(rentday.act(s, 2, { t: "withdraw" }, dice(), NOW)).toBe("You don't have an offer open");
  });

  test("an offer that went stale is refused in words and not moved", () => {
    const spent = table();
    spent.cash[0] = 100;
    let s = go(spent, 0, swap);
    s = landOn(s, ROAD_TAX);
    expect(s.cash[0]).toBe(0);
    expect(rentday.act(s, 1, { t: "accept" }, dice(), NOW)).toBe("That deal is off: One side can't cover the cash");
    expect(legal(s, 1).map((m) => m.t)).toEqual(["decline"]);
    expect(s.owner[ES1]).toBe(1);

    const sold = go(table(), 2, { t: "offer", to: 1, give: { cash: 50 }, get: { squares: [ES1] } });
    const first = go(go(sold, 0, swap), 1, { t: "accept", from: 0 });
    expect(rentday.act(first, 1, { t: "accept", from: 2 }, dice(), NOW)).toBe(
      `That deal is off: ${BOARD[ES1].name} doesn't belong to the player giving it`,
    );

    const built = table();
    for (const i of [MX1, MX2, MX3]) built.owner[i] = 0;
    const pending = go(built, 0, swap);
    const raised = go(pending, 0, { t: "build", city: MX2 });
    expect(rentday.act(raised, 1, { t: "accept" }, dice(), NOW)).toContain("while its country has buildings");
  });

  test("a stale offer is dropped on its deadline, without touching the turn", () => {
    const roomy = table();
    roomy.turnAt = 45_000;
    const made = step(roomy, 0, swap, dice(), 2000);
    expect(made.deadlineAt).toBe(32_000);
    const after = rentday.tick(made.state, dice(), 32_000);
    expect(after.state.offers[0]).toBeNull();
    expect(after.state.phase).toBe("roll");
    expect(after.state.turn).toBe(0);
    expect(after.state.misses).toEqual([0, 0, 0]);
    expect(after.deadlineAt).toBe(made.state.turnAt);
  });

  test("no trades during an auction or a debt", () => {
    const s = table();
    const live = go(landOn(s, MX2), 0, { t: "auction" });
    expect(rentday.act(live, 1, { t: "offer", to: 0, give: { cash: 1 }, get: {} }, dice(), NOW)).toBe("Wait for the auction to finish");

    const open = go(table(), 0, swap);
    const auction = go(landOn(open, MX2), 0, { t: "auction" });
    expect(rentday.act(auction, 1, { t: "accept" }, dice(), NOW)).toBe("Wait for the auction to finish");
    expect(legal(auction, 1).map((m) => m.t)).not.toContain("accept");
    expect(go(auction, 1, { t: "decline" }).offers[0]).toBeNull();

    const poor = table();
    poor.cash[0] = 5;
    const owing = landOn(poor, ROAD_TAX);
    expect(owing.debts[0].open).toBe(true);
    expect(rentday.act(owing, 1, { t: "offer", to: 0, give: { cash: 100 }, get: {} }, dice(), NOW)).toBe("Wait for the debt to be settled");
  });

  test("sample offers are real offers, and there are at most two", () => {
    const s = blank(3);
    for (const [sq, o] of [[MX1, 0], [MX2, 0], [MX3, 1], [ES1, 0], [ES2, 0], [ES3, 2], [PT1, 0], [PT2, 1]] as const) s.owner[sq] = o;
    const offers = legal(s, 0).filter((m) => m.t === "offer");
    expect(offers).toHaveLength(2);
    // A country of two is finished by buying its other city.
    expect(offers[0]).toMatchObject({ to: 1, get: { squares: [PT2] } });
    for (const o of offers) expect(typeof rentday.act(s, 0, o, dice(), NOW)).toBe("object");
  });
});

describe("giving the game away", () => {
  const offering = (s: RentDayState, give: object, get: object, seat = 0, to = 1) => rentday.act(s, seat, { t: "offer", to, give, get }, dice(), NOW);
  const TOO_MUCH = "One side would be giving too much away";

  test("$1 for a whole country is refused", () => {
    const s = blank();
    for (const i of [MX1, MX2, MX3]) s.owner[i] = 0;
    s.cash[0] = 100;
    expect(offering(s, { squares: [MX1, MX2, MX3] }, { cash: 1 })).toBe(TOO_MUCH);
  });

  test("the line is half of what they have, whichever side is the one giving", () => {
    const s = blank();
    expect(offering(s, { cash: 751 }, { cash: 1 })).toBeObject();
    expect(offering(s, { cash: 752 }, { cash: 1 })).toBe(TOO_MUCH);
    expect(offering(s, { cash: 1 }, { cash: 752 })).toBe(TOO_MUCH);
  });

  test("a fair swap is fine at any size, and a mortgaged square counts at half", () => {
    const s = blank();
    s.owner[US2] = 0;
    s.owner[MX1] = 1;
    s.cash[0] = 0;
    expect(offering(s, { squares: [US2] }, { cash: 400 })).toBeObject();
    s.mortgaged[US2] = true;
    // Worth $200 mortgaged, so swapping it for a $100 city gives away $100 of the $200 they have.
    expect(offering(s, { squares: [US2] }, { squares: [MX1] })).toBeObject();
    expect(offering(s, { squares: [US2] }, { cash: 1 })).toBe(TOO_MUCH);
  });

  test("a run of small gifts can't get past it, and getting value back makes room again", () => {
    let s = blank();
    const gift = () => {
      s = go(s, 0, { t: "offer", to: 1, give: { cash: 301 }, get: { cash: 1 } });
      s = go(s, 1, { t: "accept" });
    };
    gift();
    gift();
    expect(s.gave).toEqual([600, 0]);
    expect(offering(s, { cash: 301 }, { cash: 1 })).toBe(TOO_MUCH);
    s = go(s, 1, { t: "offer", to: 0, give: { cash: 301 }, get: { cash: 1 } });
    s = go(s, 0, { t: "accept" });
    expect(s.gave).toEqual([300, 300]);
    expect(offering(s, { cash: 301 }, { cash: 1 })).toBeObject();
  });

  test("it's checked again at accept, because either side's money may have moved", () => {
    let s = blank();
    s = go(s, 0, { t: "offer", to: 1, give: { cash: 400 }, get: { cash: 1 } });
    s = { ...s, cash: [500, START_CASH] };
    expect(rentday.act(s, 1, { t: "accept" }, dice(), NOW)).toBe(`That deal is off: ${TOO_MUCH}`);
    expect(legal(s, 1).map((m) => m.t)).toContain("decline");
  });
});

describe("debt", () => {
  const rentDue = (cash = 5, n = 3) => {
    const s = blank(n);
    s.owner[MX1] = 1;
    s.owner[PT1] = 0;
    s.cash[0] = cash;
    return landOn(s, MX1);
  };

  test("a debt opens naming the creditor and waits", () => {
    const s = rentDue();
    expect(rentday.view(s, 2, NOW).debt).toEqual({ seat: 0, to: 1, amount: 8, at: NOW + DEBT_MS });
    expect(s.cash[0]).toBe(5);
    expect(rentday.act(s, 0, { t: "end" }, dice(), NOW)).toBe("Wait for the debt to be settled");
    expect(rentday.act(s, 0, { t: "settle" }, dice(), NOW)).toBe("You haven't raised enough yet");
    expect(rentday.act(s, 1, { t: "settle" }, dice(), NOW)).toBe("You don't owe anything");
    expect(rentday.act(s, 1, { t: "bankrupt" }, dice(), NOW)).toBe("You don't owe anything");
    expect(legal(s, 1)).toEqual([]);
    expect(legal(s, 0).map((m) => m.t)).toEqual(["bankrupt", "mortgage"]);
  });

  test("raising the cash and settling carries on with the turn", () => {
    let s = rentDue();
    s = go(s, 0, { t: "mortgage", square: PT1 }, dice(), 3000);
    expect(s.cash[0]).toBe(35);
    expect(hasMove(s, 0, "settle")).toBe(true);
    s = go(s, 0, { t: "settle" }, dice(), 3000);
    expect(s.cash[0]).toBe(27);
    expect(s.cash[1]).toBe(START_CASH + 8);
    expect(s.debts).toEqual([]);
    expect(s.phase).toBe("done");
    expect(s.turnAt).toBe(3000 + DEFAULT_TURN_MS);
    expect(hasMove(s, 0, "end")).toBe(true);
  });

  test("selling buildings counts as raising, out of turn too", () => {
    const s = blank(3);
    for (const i of [MX1, MX2, MX3]) s.owner[i] = 1;
    s.built[MX1] = 1;
    s.cash[1] = 10;
    const owed = draw(s, "birthday dinner");
    expect(owed.debts[0]).toMatchObject({ seat: 1, to: 0, amount: 25, open: true });
    const raised = go(owed, 1, { t: "sell", city: MX1 });
    expect(raised.cash[1]).toBe(35);
    const paid = go(raised, 1, { t: "settle" });
    expect(paid.cash[0]).toBe(START_CASH + 25 + 25);
    expect(paid.turn).toBe(0);
  });

  test("bankruptcy pays the creditor in cash, and everything else goes back to the bank", () => {
    const s = blank(3);
    for (const i of [ES1, ES2, ES3]) {
      s.owner[i] = 0;
      s.built[i] = 2;
    }
    s.owner[PT1] = 0;
    s.mortgaged[PT1] = true;
    s.owner[MX1] = 1;
    s.pass = 0;
    s.deck = s.deck.filter((c) => c !== PARDON);
    s.cash[0] = 5;
    const owing = landOn(s, MX1);
    const out = step(owing, 0, { t: "bankrupt" });
    expect(out.result).toBeUndefined();
    const after = out.state;
    expect(after.cash[0]).toBe(0);
    expect(after.cash[1]).toBe(START_CASH + 5);
    for (const i of [ES1, ES2, ES3, PT1]) {
      expect(after.owner[i]).toBe(-1);
      expect(after.built[i]).toBe(0);
      expect(after.mortgaged[i]).toBe(false);
    }
    expect(after.pass).toBe(-1);
    expect(after.deck).toContain(PARDON);
    expect(after.outAt[0]).toBe(0);
    expect(after.debts).toEqual([]);
    expect(after.turn).toBe(1);
    expect(after.bank).toEqual({ paid: 0, took: 0 });
    expect(rentday.act(after, 0, { t: "roll" }, dice(), NOW)).toBe("You're out of this game");
    expect(legal(after, 0)).toEqual([]);
  });

  test("a creditor gets no more than the debt, however much was raised first", () => {
    const s = blank(3);
    s.owner[MX1] = 1;
    s.owner[PT1] = 0;
    s.owner[US2] = 0;
    s.cash[0] = 1;
    const owing = landOn(s, MX1);
    const raised = go(owing, 0, { t: "mortgage", square: US2 });
    const after = go(raised, 0, { t: "bankrupt" });
    expect(after.cash[1]).toBe(START_CASH + 8);
    expect(after.cash[0]).toBe(0);
    expect(after.bank.took).toBe(201 - 8);
  });

  test("bankruptcy to the bank empties the board of them", () => {
    const s = blank(3);
    for (const i of [ES1, ES2, ES3]) {
      s.owner[i] = 0;
      s.built[i] = 1;
    }
    s.owner[PT1] = 0;
    s.mortgaged[PT1] = true;
    s.pass = 0;
    s.deck = s.deck.filter((c) => c !== PARDON);
    s.cash[0] = 5;
    const after = go(landOn(s, ROAD_TAX), 0, { t: "bankrupt" });
    for (const i of [ES1, ES2, ES3, PT1]) {
      expect(after.owner[i]).toBe(-1);
      expect(after.built[i]).toBe(0);
      expect(after.mortgaged[i]).toBe(false);
    }
    expect(after.cash[0]).toBe(0);
    expect(after.bank.took).toBe(5);
    expect(after.pass).toBe(-1);
    expect(after.deck).toContain(PARDON);
    expect(after.turn).toBe(1);
  });

  test("bankruptcy at a table of two ends the game", () => {
    const out = step(rentDue(5, 2), 0, { t: "bankrupt" });
    expect(out.result).toEqual({ places: [2, 1] });
    expect(out.deadlineAt).toBeNull();
    expect(out.state.over).toBe(true);
  });

  test("paying each player goes one at a time, and bankruptcy pays only the one it's stuck on", () => {
    const s = blank(3);
    s.cash[0] = 30;
    const owing = draw(s, "lost the bet");
    expect(owing.cash).toEqual([5, START_CASH + 25, START_CASH]);
    expect(owing.debts).toHaveLength(1);
    expect(owing.debts[0]).toMatchObject({ seat: 0, to: 2, amount: 25, open: true });
    const after = go(owing, 0, { t: "bankrupt" });
    expect(after.cash).toEqual([0, START_CASH + 25, START_CASH + 5]);
  });

  test("the clock raises the cash if that will clear it", () => {
    const s = blank(3);
    for (const i of [ES1, ES2, ES3]) {
      s.owner[i] = 0;
      s.built[i] = 1;
    }
    s.owner[PT1] = 0;
    s.owner[MX1] = 1;
    s.built[MX1] = 0;
    s.cash[0] = 0;
    const owing = landOn(s, ROAD_TAX);
    const after = rentday.tick(owing, dice(), owing.debtAt);
    expect(after.state.debts).toEqual([]);
    expect(after.state.mortgaged[PT1]).toBe(true);
    expect(after.state.built[ES1] + after.state.built[ES2] + after.state.built[ES3]).toBeLessThan(3);
    expect(after.state.cash[0]).toBe(30 + 45 + 45 - 100);
    expect(after.state.pot).toBe(100);
    expect(after.state.outAt[0]).toBe(-1);
  });

  test("the clock bankrupts a seat that can't raise it, and what it held goes back to the bank", () => {
    const s = blank(3);
    s.owner[PT1] = 0;
    s.owner[MX1] = 1;
    for (const i of [MX1, MX2, MX3]) s.owner[i] = 1;
    for (const i of [MX1, MX2, MX3]) s.built[i] = 5;
    s.cash[0] = 0;
    const owing = landOn(s, MX1);
    const after = rentday.tick(owing, dice(), owing.debtAt).state;
    expect(after.outAt[0]).toBe(0);
    expect(after.owner[PT1]).toBe(-1);
    expect(after.mortgaged[PT1]).toBe(false);
  });

  test("the debt sets the deadline while it's open", () => {
    const s = blank(3);
    s.cash[0] = 5;
    s.pos[0] = ROAD_TAX - 3;
    expect(step(s, 0, { t: "roll" }, dice(1, 2), 7000).deadlineAt).toBe(7000 + DEBT_MS);
  });
});

describe("the caps", () => {
  test("the time cap ends it on net worth, counting mortgages at half and buildings at cost", () => {
    const s = blank(3);
    s.cash = [100, 100, 500];
    for (const i of [MX1, MX2, MX3]) s.owner[i] = 0;
    s.built[MX1] = 2;
    s.owner[ES1] = 1;
    s.mortgaged[ES1] = true;
    const worth0 = 100 + 100 + 100 + 120 + 2 * 50;
    const worth1 = 100 + 70;
    expect(rentday.view(s, null, 0).worth).toEqual([worth0, worth1, 500]);
    const out = rentday.tick(s, dice(), s.capAt);
    expect(out.result).toEqual({ places: [1, 3, 2] });
    expect(out.deadlineAt).toBeNull();
  });

  test("ties share first place, and the next place after them is third", () => {
    const s = blank(3);
    s.cash = [700, 700, 100];
    expect(rentday.tick(s, dice(), s.capAt).result).toEqual({ places: [1, 1, 3] });
  });

  test("whoever went out ranks below everyone left, later going out ranking higher", () => {
    let s = blank(4);
    s.cash = [10, 20, 30, 40];
    s = rentday.drop(s, 3, dice(), NOW).state;
    s = rentday.drop(s, 2, dice(), NOW).state;
    expect(rentday.tick(s, dice(), s.capAt).result).toEqual({ places: [2, 1, 3, 4] });
  });

  test("an unpaid debt counts against the debtor at the cap", () => {
    const s = blank(2);
    s.owner[MX1] = 1;
    s.cash = [5, 5];
    const owing = landOn(s, MX1);
    const out = rentday.tick(owing, dice(), owing.capAt);
    expect(rentday.view(owing, null, NOW).worth).toEqual([5 - 8, 5 + 100 + 8]);
    expect(out.result).toEqual({ places: [2, 1] });
  });

  test("400 turns end it the same way", () => {
    const s = landOn(blank(2), VACATION);
    s.turns = 400;
    s.cash = [10, 900];
    const out = step(s, 0, { t: "end" });
    expect(out.result).toEqual({ places: [2, 1] });
    expect(out.state.over).toBe(true);
    expect(rentday.act(out.state, 1, { t: "roll" }, dice(), NOW)).toBe("This game is over");
  });

  test("a turn before the cap carries on", () => {
    const s = landOn(blank(2), VACATION);
    s.turns = 399;
    expect(step(s, 0, { t: "end" }).result).toBeUndefined();
  });
});

describe("the clock", () => {
  test("a missed turn plays itself one step per tick, and counts as one miss", () => {
    let s = blank(2);
    s = rentday.tick(s, dice(1, 2), s.turnAt).state;
    expect(s.pos[0]).toBe(3);
    expect(s.misses[0]).toBe(1);
    expect(s.phase).toBe("buy");
    s = rentday.tick(s, dice(), s.turnAt).state;
    expect(s.auction).not.toBeNull();
    expect(s.misses[0]).toBe(1);
    s = rentday.tick(s, dice(), s.auction!.at).state;
    expect(s.auction).toBeNull();
    expect(s.owner[3]).toBe(-1);
    s = rentday.tick(s, dice(), s.turnAt).state;
    expect(s.turn).toBe(1);
    expect(s.misses[0]).toBe(1);

    s = go(s, 1, { t: "roll" }, dice(1, 2));
    s = go(s, 1, { t: "auction" });
    s = go(go(s, 0, { t: "pass" }), 1, { t: "pass" });
    s = go(s, 1, { t: "end" });
    expect(s.turn).toBe(0);
    expect(s.misses[0]).toBe(0);
  });

  test("two missed turns in a row drop the seat", () => {
    let s = blank(3);
    s = rentday.tick(s, dice(1, 2), s.turnAt).state;
    s = rentday.tick(s, dice(), s.turnAt).state;
    s = rentday.tick(s, dice(), s.auction!.at).state;
    s = rentday.tick(s, dice(), s.turnAt).state;
    expect(s.turn).toBe(1);
    s = go(landOn(s, VACATION, 1), 1, { t: "end" });
    s = go(landOn(s, VACATION, 2), 2, { t: "end" });
    expect(s.turn).toBe(0);
    const out = rentday.tick(s, dice(), s.turnAt);
    expect(out.state.outAt[0]).toBe(0);
    expect(out.state.turn).toBe(1);
  });

  test("a real move clears the misses", () => {
    let s = blank(2);
    s = rentday.tick(s, dice(1, 2), s.turnAt).state;
    expect(s.misses[0]).toBe(1);
    s = go(s, 0, { t: "buy" });
    expect(s.misses[0]).toBe(0);
  });

  test("the deadline is the earliest of what's live", () => {
    const s = blank(3);
    s.turnAt = 45_000;
    s.owner[MX1] = 0;
    const made = step(s, 1, { t: "offer", to: 0, give: { cash: 5 }, get: { cash: 1 } }, dice(), 40_000);
    expect(made.deadlineAt).toBe(s.turnAt);
    const late = step(s, 1, { t: "offer", to: 0, give: { cash: 5 }, get: { cash: 1 } }, dice(), 1000);
    expect(late.deadlineAt).toBe(31_000);
    const near = { ...s, capAt: 10_000 };
    expect(step(near, 0, { t: "mortgage", square: MX1 }, dice(), 1000).deadlineAt).toBe(10_000);
  });

  test("tick plays the main clock even when called early", () => {
    const s = blank(2);
    const before = JSON.stringify(s);
    const out = rentday.tick(s, dice(1, 2), 1);
    expect(JSON.stringify(out.state)).not.toBe(before);
    expect(out.state.pos[0]).toBe(3);
  });
});

describe("dropping", () => {
  test("on your own turn at the roll, it passes on", () => {
    const after = rentday.drop(blank(3), 0, dice(), NOW);
    expect(after.state.turn).toBe(1);
    expect(after.state.phase).toBe("roll");
    expect(after.state.cash[0]).toBe(0);
    expect(after.state.bank.took).toBe(START_CASH);
    expect(after.state.outAt[0]).toBe(0);
    expect(after.result).toBeUndefined();
  });

  test("at the choice to buy, the square stays with the bank", () => {
    const after = rentday.drop(landOn(blank(3), MX1), 0, dice(), NOW).state;
    expect(after.turn).toBe(1);
    expect(after.owner[MX1]).toBe(-1);
    expect(after.phase).toBe("roll");
  });

  test("after rolling, it passes on", () => {
    const after = rentday.drop(landOn(blank(3), VACATION), 0, dice(), NOW).state;
    expect(after.turn).toBe(1);
    expect(after.phase).toBe("roll");
  });

  test("out of turn, the turn stays where it is and their squares clear", () => {
    const s = blank(3);
    s.owner[ES1] = 1;
    s.built[ES1] = 1;
    const after = rentday.drop(s, 1, dice(), NOW).state;
    expect(after.turn).toBe(0);
    expect(after.owner[ES1]).toBe(-1);
    expect(after.built[ES1]).toBe(0);
  });

  test("the high bidder leaving voids the bid and the auction goes on", () => {
    let s = go(landOn(blank(3), MX1), 0, { t: "auction" });
    s = go(s, 1, { t: "bid", amount: 80 });
    s = rentday.drop(s, 1, dice(), 2000).state;
    expect(s.auction).toMatchObject({ high: 0, bidder: -1, at: 2000 + 15_000 });
    expect(legal(s, 2)[0]).toEqual({ t: "bid", amount: 10 });
    s = go(go(s, 0, { t: "pass" }), 2, { t: "bid", amount: 10 });
    expect(s.owner[MX1]).toBe(2);
    expect(s.cash[2]).toBe(START_CASH - 10);
  });

  test("the last bidder standing wins when the other leaves", () => {
    let s = go(landOn(blank(3), MX1), 0, { t: "auction" });
    s = go(go(s, 1, { t: "bid", amount: 80 }), 0, { t: "pass" });
    s = rentday.drop(s, 2, dice(), NOW).state;
    expect(s.auction).toBeNull();
    expect(s.owner[MX1]).toBe(1);
  });

  test("the turn holder leaving lets the auction finish, then the turn passes", () => {
    let s = go(landOn(blank(3), MX1), 0, { t: "auction" });
    s = rentday.drop(s, 0, dice(), NOW).state;
    expect(s.auction).not.toBeNull();
    expect(legal(s, 1).length).toBeGreaterThan(0);
    s = go(s, 1, { t: "bid", amount: 10 });
    s = go(s, 2, { t: "pass" });
    expect(s.auction).toBeNull();
    expect(s.owner[MX1]).toBe(1);
    expect(s.turn).toBe(1);
    expect(s.phase).toBe("roll");
  });

  test("the debtor leaving pays the bank, not the creditor, and the game moves on", () => {
    const s = blank(3);
    s.owner[MX1] = 1;
    s.owner[PT1] = 0;
    s.cash[0] = 5;
    const owing = landOn(s, MX1);
    const after = rentday.drop(owing, 0, dice(), NOW).state;
    expect(after.debts).toEqual([]);
    expect(after.cash[1]).toBe(START_CASH);
    expect(after.owner[PT1]).toBe(-1);
    expect(after.turn).toBe(1);
  });

  test("the creditor leaving forgives the debt", () => {
    const s = blank(3);
    s.owner[MX1] = 1;
    s.cash[0] = 5;
    const owing = landOn(s, MX1);
    const after = rentday.drop(owing, 1, dice(), 5000).state;
    expect(after.debts).toEqual([]);
    expect(after.cash[0]).toBe(5);
    expect(after.turn).toBe(0);
    expect(after.outAt[0]).toBe(-1);
  });

  test("someone else leaving during a debt changes nothing about it", () => {
    const s = blank(3);
    s.owner[MX1] = 1;
    s.cash[0] = 5;
    const owing = landOn(s, MX1);
    const after = rentday.drop(owing, 2, dice(), NOW).state;
    expect(after.debts).toHaveLength(1);
    expect(after.debts[0].open).toBe(true);
  });

  test("their offers go with them, either way", () => {
    let s = blank(3);
    s.owner[MX1] = 0;
    s = go(s, 0, { t: "offer", to: 1, give: { squares: [MX1] }, get: { cash: 1 } });
    s = go(s, 2, { t: "offer", to: 0, give: { cash: 1 }, get: { cash: 1 } });
    s = rentday.drop(s, 0, dice(), NOW).state;
    expect(s.offers).toEqual([null, null, null]);
    expect(rentday.act(s, 1, { t: "offer", to: 0, give: { cash: 1 }, get: {} }, dice(), NOW)).toBe("That player is out of the game");
  });

  test("dropping twice is harmless, and the last one left wins", () => {
    const one = rentday.drop(blank(3), 1, dice(), NOW);
    const again = rentday.drop(one.state, 1, dice(), NOW);
    expect(again.state).toEqual(one.state);
    expect(again.result).toBeUndefined();
    const last = rentday.drop(one.state, 2, dice(), NOW);
    expect(last.result).toEqual({ places: [1, 3, 2] });
    const afterEnd = rentday.drop(last.state, 0, dice(), NOW);
    expect(afterEnd.result).toEqual({ places: [1, 3, 2] });
  });

  test("going out later ranks higher", () => {
    let s = blank(4);
    for (const seat of [2, 0, 3]) s = rentday.drop(s, seat, dice(), NOW).state;
    expect(s.places).toEqual([3, 1, 4, 2]);
  });
});

describe("junk", () => {
  const junk = [null, undefined, "", "roll", 3, [], {}, { t: 1 }, { t: "nope" }, { t: "__proto__" }, { t: "build" }, { t: "build", city: "x" }, { t: "build", city: -1 }, { t: "build", city: 99 }, { t: "sell", city: 1.5 }, { t: "mortgage", square: null }, { t: "unmortgage", square: {} }, { t: "bid" }, { t: "bid", amount: "10" }, { t: "bid", amount: 1e308 }, { t: "offer" }, { t: "offer", to: "1" }, { t: "offer", to: 1, give: null, get: [] }, { t: "offer", to: 1, give: { squares: [[1]] }, get: {} }, { t: "offer", to: 1, give: { cash: 1e300 }, get: { cash: 1e300 } }, { t: "accept", from: "x" }, { t: "accept", from: -1 }, { t: "decline", from: 1e9 }, { t: "withdraw", extra: [] }];

  test("is refused in every phase, and never throws", () => {
    const buying = landOn(blank(3), MX1);
    const auction = go(buying, 0, { t: "auction" });
    const owing = (() => {
      const s = blank(3);
      s.cash[0] = 5;
      return landOn(s, ROAD_TAX);
    })();
    const over = rentday.tick(blank(3), dice(), blank(3).capAt).state;
    for (const s of [blank(3), buying, auction, owing, over])
      for (const seat of [0, 1, 2])
        for (const input of junk) {
          const out = rentday.act(s, seat, input, dice(1, 2, 1, 2), NOW);
          expect(typeof out).toBe("string");
        }
  });

  test("a refusal leaves the state it was given alone", () => {
    const s = landOn(blank(3), MX1);
    const before = JSON.stringify(s);
    rentday.act(s, 1, { t: "roll" }, dice(), NOW);
    step(s, 0, { t: "buy" });
    expect(JSON.stringify(s)).toBe(before);
  });
});

describe("the Vacation pot", () => {
  test("tax, card fines and the Prison fee go in", () => {
    expect(landOn(blank(), ROAD_TAX).pot).toBe(100);
    expect(landOn(blank(), HOTEL_TAX).pot).toBe(75);
    expect(draw(blank(), "weight limit").pot).toBe(80);
    const held = blank();
    held.pos[0] = PRISON;
    held.held[0] = 0;
    expect(go(held, 0, { t: "pay" }).pot).toBe(50);
    held.held[0] = 2;
    expect(go(held, 0, { t: "roll" }, dice(1, 2)).pot).toBe(50);
  });

  test("a tax goes in when it's paid, not when it's owed", () => {
    const s = blank();
    s.cash[0] = 80;
    s.owner[PT1] = 0;
    let owing = landOn(s, ROAD_TAX);
    expect(owing.debts[0].open).toBe(true);
    expect(owing.pot).toBe(0);
    owing = go(go(owing, 0, { t: "mortgage", square: PT1 }), 0, { t: "settle" });
    expect(owing.pot).toBe(100);
    expect(owing.cash[0]).toBe(10);
  });

  test("landing on Vacation pays all of it out, through the bank", () => {
    let s = go(landOn(blank(), ROAD_TAX), 0, { t: "end" });
    s = landOn(s, VACATION, 1);
    expect(s.cash).toEqual([START_CASH - 100, START_CASH + 100]);
    expect(s.pot).toBe(0);
    expect(s.bank).toEqual({ paid: 100, took: 100 });
    expect(s.log.at(-1)).toBe("{1} collected the $100 Vacation pot");
  });

  test("rolling past Vacation pays nothing", () => {
    const s = blank();
    s.pot = 300;
    s.bank.took = 300;
    s.pos[0] = 18;
    const past = go(s, 0, { t: "roll" }, dice(1, 2));
    expect(past.pos[0]).toBe(21);
    expect(past.pot).toBe(300);
  });

  test("a bankruptcy, a walkout and what's bought from the bank stay out of it", () => {
    const owing = blank(3);
    owing.cash[0] = 5;
    const broke = go(landOn(owing, ROAD_TAX), 0, { t: "bankrupt" });
    expect(broke.bank.took).toBe(5);
    expect(broke.pot).toBe(0);
    expect(rentday.drop(blank(3), 0, dice(), NOW).state.pot).toBe(0);
    expect(go(landOn(blank(), MX1), 0, { t: "buy" }).pot).toBe(0);
  });
});

describe("the host's clock", () => {
  const capAt = (opts: { board?: string }) => rentday.start(2, seeded(1), 1000, opts).state.capAt;

  test("board is the game length in minutes, twenty if not chosen", () => {
    expect(capAt({})).toBe(1000 + 20 * 60_000);
    expect(capAt({ board: "20" })).toBe(1000 + 20 * 60_000);
    expect(capAt({ board: "10" })).toBe(1000 + 10 * 60_000);
    expect(capAt({ board: "30" })).toBe(1000 + 30 * 60_000);
    expect(capAt({ board: "nonsense" })).toBe(1000 + 20 * 60_000);
  });

  test("turnMs sets the first turn and is kept, with the default if not chosen", () => {
    const fast = rentday.start(2, seeded(1), 1000, { turnMs: 10_000 });
    expect(fast.state.turnMs).toBe(10_000);
    expect(fast.deadlineAt).toBe(11_000);
    const plain = rentday.start(2, seeded(1), 1000, {});
    expect(plain.state.turnMs).toBe(DEFAULT_TURN_MS);
    expect(plain.deadlineAt).toBe(1000 + DEFAULT_TURN_MS);
  });

  test("every later turn keeps to it", () => {
    let s = blank();
    s.turnMs = 10_000;
    s = go(s, 0, { t: "roll" }, dice(1, 2), 2000);
    expect(s.turnAt).toBe(12_000);
    s = go(s, 0, { t: "buy" }, dice(), 3000);
    expect(s.turnAt).toBe(13_000);
    s = go(s, 0, { t: "end" }, dice(), 4000);
    expect(s.turnAt).toBe(14_000);
  });

  test("a debt gets twice the turn, and never under 30 seconds", () => {
    const debtAt = (turnMs: number) => {
      const s = blank();
      s.turnMs = turnMs;
      s.cash[0] = 5;
      s.pos[0] = ROAD_TAX - 3;
      return go(s, 0, { t: "roll" }, dice(1, 2), 1000).debtAt;
    };
    expect(debtAt(10_000)).toBe(1000 + 30_000);
    expect(debtAt(20_000)).toBe(1000 + 40_000);
    expect(debtAt(60_000)).toBe(1000 + 120_000);
  });

  test("auctions and offers keep their own clocks", () => {
    const s = blank(3);
    s.turnMs = 60_000;
    const auction = go(landOn(s, MX1), 0, { t: "auction" }, dice(), 5000);
    expect(auction.auction!.at).toBe(5000 + 15_000);
    expect(go(auction, 1, { t: "bid", amount: 10 }, dice(), 6000).auction!.at).toBe(6000 + 10_000);
    const offered = go(blank(3), 1, { t: "offer", to: 0, give: { cash: 5 }, get: { cash: 1 } }, dice(), 5000);
    expect(offered.offers[1]!.at).toBe(5000 + 30_000);
  });
});

describe("a match saved on the old board", () => {
  /** What prod's live matches hold: 32 squares and none of the new fields. */
  const saved = () => {
    const s: Partial<RentDayState> = blank(3);
    delete s.v;
    delete s.turnMs;
    delete s.rolls;
    delete s.pot;
    s.owner = Array(32).fill(-1);
    s.owner[31] = 1;
    s.built = Array(32).fill(0);
    s.mortgaged = Array(32).fill(false);
    return s as RentDayState;
  };

  test("a new game carries the marker", () => {
    expect(rentday.start(2, seeded(1), 0, {}).state.v).toBe(2);
  });

  test("ends as aborted on act, tick and drop", () => {
    const acted = rentday.act(saved(), 0, { t: "roll" }, dice(), NOW);
    expect(typeof acted).toBe("object");
    for (const out of [acted as Step<RentDayState>, rentday.tick(saved(), dice(), NOW), rentday.drop(saved(), 1, dice(), NOW)]) {
      expect(out.result).toEqual({ places: [1, 1, 1], aborted: true });
      expect(out.deadlineAt).toBeNull();
      expect(out.state.over).toBe(true);
    }
  });

  test("view doesn't throw, offers no moves and draws a board that fits", () => {
    for (const seat of [0, 1, null]) {
      const view = rentday.view(saved(), seat, NOW);
      expect(view.legal).toEqual([]);
      expect(view.owner).toHaveLength(BOARD.length);
      expect(view.cash).toHaveLength(3);
    }
  });
});

describe("the lobby preview", () => {
  test("is a table nobody has touched, with no legal moves", () => {
    const view = rentday.preview!(4);
    expect(view.legal).toEqual([]);
    expect(view).toMatchObject({ dice: null, rolls: 0, capAt: 0, turnAt: 0, log: [], turn: 0, phase: "roll", pot: 0, pass: -1, auction: null, debt: null, tradable: [] });
    expect(view.cash).toEqual(Array(4).fill(1500));
    expect(view.worth).toEqual(Array(4).fill(1500));
    expect(view.pos).toEqual(Array(4).fill(0));
    expect(view.offers).toEqual(Array(4).fill(null));
    expect(view.owner).toEqual(BOARD.map(() => -1));
    expect(view.rent).toEqual(BOARD.map(() => null));
  });
});

describe("the view", () => {
  test("has exactly what the page reads", () => {
    const view = rentday.view(blank(), 0, NOW);
    expect(Object.keys(view).sort()).toEqual(
      ["squares", "countries", "turn", "turns", "phase", "dice", "rolls", "capAt", "turnAt", "cash", "worth", "pos", "held", "outAt", "owner", "built", "mortgaged", "rent", "pot", "pass", "auction", "debt", "offers", "tradable", "log", "legal"].sort(),
    );
    expect(view.squares).toBe(BOARD);
    expect(view.countries).toBe(COUNTRIES);
  });

  test("rolls goes up on every roll, even a repeat", () => {
    let s = blank();
    s.owner = s.owner.map((_, i) => (BOARD[i].price ? 0 : -1));
    s.pos[0] = 12;
    s = go(s, 0, { t: "roll" }, dice(1, 1));
    s = go(s, 0, { t: "roll" }, dice(1, 1));
    expect(s.dice).toEqual([1, 1]);
    expect(rentday.view(s, null, NOW).rolls).toBe(2);
  });

  test("rent is what landing costs right now", () => {
    const rent = (s: RentDayState) => rentday.view(s, null, NOW).rent as (number | null)[];
    const s = blank();
    expect(rent(s)).toEqual(BOARD.map(() => null));
    s.owner[MX1] = 1;
    expect(rent(s)[MX1]).toBe(8);
    s.owner[MX2] = 1;
    s.owner[MX3] = 1;
    expect(rent(s)[MX1]).toBe(16);
    s.built[MX1] = 1;
    expect(rent(s)[MX1]).toBe(40);
    expect(rent(s)[MX2]).toBe(16);
    s.mortgaged[MX2] = true;
    expect(rent(s)[MX2]).toBeNull();
    s.owner[5] = 1;
    expect(rent(s)[5]).toBe(25);
    s.owner[15] = 1;
    expect(rent(s)[5]).toBe(50);
    s.owner[12] = 1;
    expect(rent(s)[12]).toBeNull();
    expect(rent(s)[LUCKY]).toBeNull();
  });
});

/** Random play through the engine's own moves, clock and walkouts included. */
function ledgerGame(n: number, seed: number) {
  const rng = seeded(seed);
  let now = 1_000_000;
  let current = rentday.start(n, rng, now, {});
  const idle = seed % 3 === 0;
  const leave = seed % 3 === 1;
  let pot = 0;
  let potPaid = false;
  for (let i = 0; i < 20_000 && !current.result; i++) {
    const { state: s } = current;
    const total = s.cash.reduce((a, b) => a + b, 0);
    const expected = n * START_CASH + s.bank.paid - s.bank.took;
    if (total !== expected) throw new Error(`seed ${seed} step ${i}: players hold ${total}, the ledger says ${expected}`);
    if (!Number.isInteger(s.pot) || s.pot < 0 || s.pot > s.bank.took) throw new Error(`seed ${seed} step ${i}: bad pot ${s.pot}`);
    if (s.pot < pot) potPaid = true;
    pot = s.pot;
    if (s.cash.some((c) => c < 0 || !Number.isInteger(c))) throw new Error(`seed ${seed} step ${i}: bad cash ${s.cash}`);
    if (s.outAt.some((o, seat) => o >= 0 && s.cash[seat] !== 0)) throw new Error(`seed ${seed} step ${i}: someone out kept cash`);
    if (s.owner.some((o, sq) => o >= 0 && (!BOARD[sq].price || s.outAt[o] >= 0))) throw new Error(`seed ${seed} step ${i}: bad owner`);
    if (s.built.some((b, sq) => b > 0 && (BOARD[sq].kind !== "city" || s.owner[sq] < 0))) throw new Error(`seed ${seed} step ${i}: bad building`);

    now += 1 + rng(500);
    if (leave && i === 40) {
      current = rentday.drop(s, rng(n), rng, now);
      continue;
    }
    if (idle && rng(5) === 0) {
      current = rentday.tick(s, rng, current.deadlineAt!);
      continue;
    }
    const seats = Array.from({ length: n }, (_, seat) => seat).filter((seat) => rentday.view(s, seat, now).legal.length);
    if (!seats.length) {
      current = rentday.tick(s, rng, current.deadlineAt!);
      continue;
    }
    const seat = seats[rng(seats.length)];
    const moves = rentday.view(s, seat, now).legal;
    const next = rentday.act(s, seat, moves[rng(moves.length)], rng, now);
    if (typeof next === "string") throw new Error(`seed ${seed} step ${i}: refused a legal move: ${next}`);
    current = next;
  }
  if (!current.result) throw new Error(`seed ${seed}: never ended`);
  return { ...current, potPaid };
}

test("the money always balances, over hundreds of random games", () => {
  let finished = 0;
  let pots = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const out = ledgerGame(2 + (seed % 5), seed * 31);
    expect(Math.min(...out.result!.places)).toBe(1);
    finished++;
    pots += out.potPaid ? 1 : 0;
  }
  expect(finished).toBe(300);
  expect(pots).toBeGreaterThan(0);
}, 30_000);

test("random games always end, with idle players and walkouts", () => {
  fuzzEngine(rentday as never, { games: 30, boards: ["20", "10", "30"] });
}, 30_000);
