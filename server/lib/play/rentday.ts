import { DEFAULT_TURN_MS, type Engine, type Rng, type Step, type View } from "./types";
import {
  AIRPORTS,
  AIRPORT_RENTS,
  BOARD,
  CARDS,
  CITIES,
  COMPANIES,
  COMPANY_FACTORS,
  COUNTRIES,
  COUNTRY_CITIES,
  OWNABLE,
  PARDON,
  PRISON,
} from "./rentdayBoard";

export const START_CASH = 1500;
const DEALT_CITIES = 2;
const START_PAY = 200;
const PRISON_FEE = 50;
const PRISON_TRIES = 3;
const DOUBLES_LIMIT = 3;
const HOTEL = 5;
const AUCTION_FLOOR = 10;
const BID_STEPS = [10, 50, 100];
const SAMPLE_OFFERS = 2;
const AUCTION_MS = 15_000;
const BID_MS = 10_000;
const OFFER_MS = 30_000;
const MIN_DEBT_MS = 30_000;
const MAX_TURNS = 400;
const MAX_MISSES = 2;
const LOG_SIZE = 6;
const MAX_CASH = 10_000_000;
/** The share of what a seat has that it may give away in trades over a game. */
const MAX_GIVEN_AWAY = 0.5;
const STATE_V = 2;

/** The creditor, or the owner of an unbought square, when no seat is. */
const BANK = -1;

export type Deal = { cash: number; squares: number[] };
export type Offer = { to: number; give: Deal; get: Deal; at: number };
export type Auction = { square: number; high: number; bidder: number; passed: boolean[]; at: number };
export type Debt = { seat: number; to: number; amount: number; why: string; open: boolean };

export type RentDayState = {
  /** Missing from a match saved on the old 32-square board, whose squares mean nothing now. */
  v?: number;
  n: number;
  capAt: number;
  cash: number[];
  pos: number[];
  /** -1 is free; otherwise the failed tries so far in Prison. */
  held: number[];
  /** -1 is still playing; otherwise the order of going out, later being higher. */
  outAt: number[];
  owner: number[];
  /** Per square: 0 to 4 houses, 5 a hotel. */
  built: number[];
  mortgaged: boolean[];
  turn: number;
  turns: number;
  phase: "roll" | "buy" | "done";
  doubles: number;
  /** The roll in hand was a double, so another comes once this one is resolved. */
  again: boolean;
  dice: [number, number] | null;
  /** Bumped on every roll, so the dice animate even on a repeat. */
  rolls: number;
  turnAt: number;
  turnMs: number;
  /** The clock has already played part of this turn, so it counts as one miss, not three. */
  missed: boolean;
  misses: number[];
  deck: number[];
  /** Who holds the Pardon. */
  pass: number;
  /** What Vacation pays out. Already counted in `bank.took`, so paying it is `fromBank`. */
  pot: number;
  auction: Auction | null;
  /** Paid in order. Only the first can be open, and an open one waits for `settle`. */
  debts: Debt[];
  debtAt: number;
  /** One per seat, indexed by whoever proposed it. */
  offers: (Offer | null)[];
  /** `{n}` stands for seat n's name: the engine doesn't know names. */
  log: string[];
  /** Every dollar in or out of the players' hands that isn't between players. */
  bank: { paid: number; took: number };
  /** What each seat has given away in trades so far, on paper, less anything it's had back. */
  gave: number[];
  over?: true;
  places?: number[];
};

type Move = Record<string, unknown>;

const copy = (s: RentDayState): RentDayState => ({
  ...s,
  cash: [...s.cash],
  pos: [...s.pos],
  held: [...s.held],
  outAt: [...s.outAt],
  owner: [...s.owner],
  built: [...s.built],
  mortgaged: [...s.mortgaged],
  misses: [...s.misses],
  deck: [...s.deck],
  auction: s.auction && { ...s.auction, passed: [...s.auction.passed] },
  debts: [...s.debts],
  offers: [...s.offers],
  log: [...s.log],
  bank: { ...s.bank },
  gave: [...s.gave],
});

const isSquare = (x: unknown): x is number => Number.isInteger(x) && (x as number) >= 0 && (x as number) < BOARD.length;
const isOut = (s: RentDayState, seat: number) => s.outAt[seat] >= 0;
const alive = (s: RentDayState) => s.outAt.filter((o) => o < 0).length;
const name = (sq: number) => BOARD[sq].name;
const mortgageValue = (sq: number) => BOARD[sq].price! / 2;
const liftCost = (sq: number) => mortgageValue(sq) + Math.ceil(mortgageValue(sq) / 10);
const countryOf = (sq: number) => COUNTRY_CITIES[BOARD[sq].country!];
/** A city whose country has anything built: it can't be mortgaged or traded. */
const locked = (s: RentDayState, sq: number) => BOARD[sq].kind === "city" && countryOf(sq).some((i) => s.built[i] > 0);

function note(c: RentDayState, line: string) {
  c.log.push(line);
  if (c.log.length > LOG_SIZE) c.log.shift();
}

/** What a seat is worth at the cap: an unpaid debt counts against it and for its creditor. */
function netWorths(s: RentDayState): number[] {
  const worth = [...s.cash];
  for (const sq of OWNABLE) {
    const o = s.owner[sq];
    if (o < 0) continue;
    worth[o] += (s.mortgaged[sq] ? mortgageValue(sq) : BOARD[sq].price!) + s.built[sq] * (BOARD[sq].house ?? 0);
  }
  for (const d of s.debts) {
    worth[d.seat] -= d.amount;
    if (d.to >= 0) worth[d.to] += d.amount;
  }
  return worth;
}

function placesOf(s: RentDayState): number[] {
  const worth = netWorths(s);
  const beats = (a: number, b: number) => {
    if (isOut(s, a) !== isOut(s, b)) return isOut(s, b);
    return isOut(s, a) ? s.outAt[a] > s.outAt[b] : worth[a] > worth[b];
  };
  return worth.map((_, i) => 1 + worth.filter((_, j) => beats(j, i)).length);
}

function rentOf(s: RentDayState, sq: number): number {
  const q = BOARD[sq];
  const o = s.owner[sq];
  if (q.kind === "airport") return AIRPORT_RENTS[AIRPORTS.filter((i) => s.owner[i] === o).length - 1];
  if (q.kind === "company") {
    const total = s.dice ? s.dice[0] + s.dice[1] : 0;
    return COMPANY_FACTORS[COMPANIES.filter((i) => s.owner[i] === o).length - 1] * total;
  }
  if (s.built[sq] > 0) return q.rents![s.built[sq]];
  return countryOf(sq).every((i) => s.owner[i] === o) ? q.rents![0] * 2 : q.rents![0];
}

function raisable(s: RentDayState, seat: number): number {
  let total = 0;
  for (const sq of OWNABLE)
    if (s.owner[sq] === seat) total += (s.built[sq] * (BOARD[sq].house ?? 0)) / 2 + (s.mortgaged[sq] ? 0 : mortgageValue(sq));
  return total;
}

// ---- What each move needs. `legal` and `act` both ask these, so the two can't disagree.

function buildProblem(s: RentDayState, seat: number, sq: number): string | null {
  const q = BOARD[sq];
  if (q.kind !== "city") return "You can only build on a city";
  if (s.owner[sq] !== seat) return "That city isn't yours";
  const group = countryOf(sq);
  if (!group.every((i) => s.owner[i] === seat)) return "You need the whole country to build";
  if (group.some((i) => s.mortgaged[i])) return "Lift the mortgages in this country first";
  if (s.built[sq] >= HOTEL) return "That city already has a hotel";
  if (group.some((i) => s.built[i] < s.built[sq])) return "Build evenly across the country";
  if (s.cash[seat] < q.house!) return "You can't afford to build";
  return null;
}

function sellProblem(s: RentDayState, seat: number, sq: number): string | null {
  if (BOARD[sq].kind !== "city" || s.owner[sq] !== seat) return "That city isn't yours";
  if (!s.built[sq]) return "There's nothing built there";
  if (countryOf(sq).some((i) => s.built[i] > s.built[sq])) return "Sell evenly across the country";
  return null;
}

function mortgageProblem(s: RentDayState, seat: number, sq: number): string | null {
  if (!BOARD[sq].price || s.owner[sq] !== seat) return "That isn't yours to mortgage";
  if (s.mortgaged[sq]) return "That's already mortgaged";
  if (locked(s, sq)) return "Sell the buildings in this country first";
  return null;
}

function unmortgageProblem(s: RentDayState, seat: number, sq: number): string | null {
  if (!BOARD[sq].price || s.owner[sq] !== seat) return "That isn't yours";
  if (!s.mortgaged[sq]) return "That isn't mortgaged";
  if (s.cash[seat] < liftCost(sq)) return "You can't afford to lift that mortgage";
  return null;
}

/** A deal's worth on paper: its cash, plus each square at what the bank would charge or lend. */
const dealValue = (s: RentDayState, deal: Deal) => deal.cash + deal.squares.reduce((sum, sq) => sum + (s.mortgaged[sq] ? mortgageValue(sq) : BOARD[sq].price!), 0);

/** Holds at offer time and again at accept: either side may have spent or sold since. */
function dealProblem(s: RentDayState, from: number, to: number, give: Deal, get: Deal): string | null {
  for (const [squares, holder] of [[give.squares, from], [get.squares, to]] as const)
    for (const sq of squares) {
      if (s.owner[sq] !== holder) return `${name(sq)} doesn't belong to the player giving it`;
      if (locked(s, sq)) return `${name(sq)} can't be traded while its country has buildings`;
    }
  if (s.cash[from] + get.cash - give.cash < 0 || s.cash[to] + give.cash - get.cash < 0) return "One side can't cover the cash";
  // Otherwise a friend or an alt could be handed the game, and a pot with it, for $1. Counted over
  // the whole game because a run of small gifts gets there too, and measured against what the
  // giver had before any of them, because each one shrinks what they're worth.
  const net = dealValue(s, give) - dealValue(s, get);
  const giver = net > 0 ? from : to;
  if (net && s.gave[giver] + Math.abs(net) > MAX_GIVEN_AWAY * (netWorths(s)[giver] + s.gave[giver])) return "One side would be giving too much away";
  return null;
}

function parseDeal(x: unknown): Deal | null {
  if (!x || typeof x !== "object" || Array.isArray(x)) return null;
  const { cash = 0, squares = [] } = x as { cash?: unknown; squares?: unknown };
  if (!Number.isInteger(cash) || (cash as number) < 0 || (cash as number) > MAX_CASH) return null;
  if (!Array.isArray(squares) || squares.length > BOARD.length || !squares.every(isSquare)) return null;
  if (new Set(squares).size !== squares.length) return null;
  return { cash: cash as number, squares: squares as number[] };
}

function offerProblem(s: RentDayState, seat: number, m: Move): string | null {
  if (s.auction) return "Wait for the auction to finish";
  if (s.debts.length) return "Wait for the debt to be settled";
  if (s.offers[seat]) return "You already have an offer open";
  const to = m.to;
  if (!Number.isInteger(to) || (to as number) < 0 || (to as number) >= s.n || to === seat) return "Pick another player";
  if (isOut(s, to as number)) return "That player is out of the game";
  const give = parseDeal(m.give);
  const get = parseDeal(m.get);
  if (!give || !get) return "That offer doesn't make sense";
  const problem = dealProblem(s, seat, to as number, give, get);
  if (problem) return problem;
  // Each side has to put something in: a trade isn't a way to send someone a gift.
  return (!give.cash && !give.squares.length) || (!get.cash && !get.squares.length) ? "A trade needs something from each side" : null;
}

/** Which offer an `accept` or `decline` means: `from`, or the only one waiting. */
function offerFrom(s: RentDayState, seat: number, from: unknown): number | string {
  if (from !== undefined) {
    if (Number.isInteger(from) && s.offers[from as number]?.to === seat) return from as number;
    return "That offer isn't open";
  }
  const open = s.offers.flatMap((o, i) => (o?.to === seat ? [i] : []));
  if (open.length === 1) return open[0];
  return open.length ? "Say whose offer you mean" : "Nobody has made you an offer";
}

function turnProblem(s: RentDayState, seat: number): string | null {
  if (s.auction) return "Wait for the auction to finish";
  if (s.debts.length) return "Wait for the debt to be settled";
  return seat === s.turn ? null : "It's not your turn";
}

/** Selling and mortgaging are open to a debtor, whoever's turn it is. */
function assetProblem(s: RentDayState, seat: number): string | null {
  return s.debts[0]?.seat === seat ? null : turnProblem(s, seat);
}

function refuse(s: RentDayState, seat: number, m: Move): string | null {
  const busy = turnProblem(s, seat);
  switch (m.t) {
    case "roll":
      if (busy) return busy;
      if (s.phase === "buy") return "Buy it or pass it up first";
      return s.phase === "roll" ? null : "You've already rolled";
    case "buy":
      if (busy) return busy;
      if (s.phase !== "buy") return "There's nothing to buy";
      return s.cash[seat] < BOARD[s.pos[seat]].price! ? "You can't afford it" : null;
    case "auction":
      return busy ?? (s.phase === "buy" ? null : "There's nothing to pass up");
    case "end":
      if (busy) return busy;
      if (s.phase === "buy") return "Buy it or pass it up first";
      return s.phase === "done" ? null : "Roll first";
    case "pay":
    case "card":
      if (busy) return busy;
      if (s.phase !== "roll" || s.held[seat] < 0) return "You're not in Prison";
      if (m.t === "card") return s.pass === seat ? null : "You don't have a Pardon";
      return s.cash[seat] < PRISON_FEE ? `You need $${PRISON_FEE} to pay your way out` : null;
    case "build":
      if (!isSquare(m.city)) return "Pick a city";
      return busy ?? buildProblem(s, seat, m.city);
    case "sell":
      if (!isSquare(m.city)) return "Pick a city";
      return assetProblem(s, seat) ?? sellProblem(s, seat, m.city);
    case "mortgage":
      if (!isSquare(m.square)) return "Pick a square";
      return assetProblem(s, seat) ?? mortgageProblem(s, seat, m.square);
    case "unmortgage":
      if (!isSquare(m.square)) return "Pick a square";
      return busy ?? unmortgageProblem(s, seat, m.square);
    case "settle": {
      const d = s.debts[0];
      if (d?.seat !== seat) return "You don't owe anything";
      return s.cash[seat] < d.amount ? "You haven't raised enough yet" : null;
    }
    case "bankrupt":
      return s.debts[0]?.seat === seat ? null : "You don't owe anything";
    case "bid": {
      const a = s.auction;
      if (!a) return "There's no auction on";
      if (a.passed[seat]) return "You've passed on this one";
      if (a.bidder === seat) return "You already have the high bid";
      if (!Number.isInteger(m.amount)) return "Bid a whole number";
      const amount = m.amount as number;
      if (amount < AUCTION_FLOOR) return `Bids start at $${AUCTION_FLOOR}`;
      if (amount <= a.high) return `Bid more than $${a.high}`;
      return amount > s.cash[seat] ? "You don't have that much" : null;
    }
    case "pass": {
      const a = s.auction;
      if (!a) return "There's no auction on";
      if (a.passed[seat]) return "You've already passed";
      return a.bidder === seat ? "You have the high bid" : null;
    }
    case "offer":
      return offerProblem(s, seat, m);
    case "accept": {
      if (s.auction) return "Wait for the auction to finish";
      if (s.debts.length) return "Wait for the debt to be settled";
      const from = offerFrom(s, seat, m.from);
      if (typeof from === "string") return from;
      const o = s.offers[from]!;
      const no = dealProblem(s, from, seat, o.give, o.get);
      return no && `That deal is off: ${no}`;
    }
    case "decline": {
      const from = offerFrom(s, seat, m.from);
      return typeof from === "string" ? from : null;
    }
    case "withdraw":
      return s.offers[seat] ? null : "You don't have an offer open";
    default:
      return "That isn't a move";
  }
}

// ---- Money. Every change to anyone's cash goes through these three, which is what lets
// the test's ledger balance.

function fromBank(c: RentDayState, seat: number, amount: number) {
  c.cash[seat] += amount;
  c.bank.paid += amount;
}

function toBank(c: RentDayState, seat: number, amount: number) {
  c.cash[seat] -= amount;
  c.bank.took += amount;
}

function pay(c: RentDayState, from: number, to: number, amount: number) {
  if (to === BANK) return toBank(c, from, amount);
  c.cash[from] -= amount;
  c.cash[to] += amount;
}

function charge(c: RentDayState, seat: number, to: number, amount: number, why: string) {
  if (amount > 0) c.debts.push({ seat, to, amount, why, open: false });
}

function payDebt(c: RentDayState, d: Debt) {
  pay(c, d.seat, d.to, d.amount);
  // All that's ever owed to the bank is tax, a fine or the Prison fee. A bankrupt's cash
  // doesn't come through here, so it stays out of the pot.
  if (d.to === BANK) c.pot += d.amount;
  note(c, [`{${d.seat}} paid $${d.amount}`, d.why, d.to >= 0 ? `to {${d.to}}` : ""].filter(Boolean).join(" "));
}

/** Pays what can be paid in order, and opens the first debt that can't. */
function drain(c: RentDayState, now: number) {
  while (c.debts.length) {
    const d = c.debts[0];
    if (d.open) return;
    if (c.cash[d.seat] < d.amount) {
      c.debts[0] = { ...d, open: true };
      c.debtAt = now + Math.max(MIN_DEBT_MS, c.turnMs * 2);
      note(c, `{${d.seat}} owes $${d.amount} and has to raise the cash`);
      return;
    }
    payDebt(c, d);
    c.debts.shift();
  }
}

function settleDebt(c: RentDayState, now: number) {
  payDebt(c, c.debts.shift()!);
  c.turnAt = now + c.turnMs;
}

function sendToPrison(c: RentDayState, seat: number) {
  c.pos[seat] = PRISON;
  c.held[seat] = 0;
  c.again = false;
  c.phase = "done";
}

function advanceTo(c: RentDayState, seat: number, to: number) {
  if (to <= c.pos[seat]) {
    fromBank(c, seat, START_PAY);
    note(c, `{${seat}} collected $${START_PAY} at Start`);
  }
  c.pos[seat] = to;
  land(c, seat);
}

function drawCard(c: RentDayState, seat: number) {
  const id = c.deck.shift()!;
  const card = CARDS[id];
  // The Pardon stays out of the deck until it's used.
  if (card.kind !== "pardon") c.deck.push(id);
  note(c, `{${seat}} drew: ${card.text}`);
  switch (card.kind) {
    case "money":
      if (card.amount > 0) fromBank(c, seat, card.amount);
      else charge(c, seat, BANK, -card.amount, "");
      return;
    case "goto":
      return advanceTo(c, seat, card.square);
    case "airport":
      return advanceTo(c, seat, AIRPORTS.find((i) => i > c.pos[seat]) ?? AIRPORTS[0]);
    case "back":
      c.pos[seat] = (c.pos[seat] - card.steps + BOARD.length) % BOARD.length;
      return land(c, seat);
    case "prison":
      return sendToPrison(c, seat);
    case "each":
      for (let i = 0; i < c.n; i++) {
        if (i === seat || isOut(c, i)) continue;
        if (card.amount > 0) charge(c, i, seat, card.amount, "");
        else charge(c, seat, i, -card.amount, "");
      }
      return;
    case "pardon":
      c.pass = seat;
      return;
  }
}

function land(c: RentDayState, seat: number) {
  const sq = c.pos[seat];
  const q = BOARD[sq];
  if (q.price) {
    const o = c.owner[sq];
    if (o === BANK) c.phase = "buy";
    else if (o !== seat && !c.mortgaged[sq]) charge(c, seat, o, rentOf(c, sq), `rent on ${q.name}`);
  } else if (q.kind === "lucky") drawCard(c, seat);
  else if (q.kind === "tax") charge(c, seat, BANK, q.fee!, `for the ${q.name}`);
  else if (q.kind === "goprison") {
    note(c, `{${seat}} was sent to Prison`);
    sendToPrison(c, seat);
  } else if (q.kind === "vacation" && c.pot) {
    note(c, `{${seat}} collected the $${c.pot} Vacation pot`);
    fromBank(c, seat, c.pot);
    c.pot = 0;
  }
}

function roll(c: RentDayState, rng: Rng, now: number) {
  const seat = c.turn;
  const a = rng(6) + 1;
  const b = rng(6) + 1;
  c.dice = [a, b];
  c.rolls++;
  c.turnAt = now + c.turnMs;
  c.again = false;
  c.phase = "done";
  note(c, `{${seat}} rolled ${a} and ${b}`);
  if (c.held[seat] >= 0) {
    c.held[seat]++;
    if (a === b) {
      c.held[seat] = -1;
      note(c, `{${seat}} rolled out of Prison`);
    } else if (c.held[seat] >= PRISON_TRIES) {
      c.held[seat] = -1;
      charge(c, seat, BANK, PRISON_FEE, "to leave Prison");
    } else return;
  } else if (a === b) {
    c.doubles++;
    if (c.doubles >= DOUBLES_LIMIT) {
      note(c, `A third double sent {${seat}} to Prison`);
      return sendToPrison(c, seat);
    }
    c.again = true;
    c.phase = "roll";
  }
  advanceTo(c, seat, (c.pos[seat] + a + b) % BOARD.length);
}

function nextTurn(c: RentDayState, now: number) {
  c.turns++;
  if (c.turns > MAX_TURNS) return finish(c);
  let t = c.turn;
  do t = (t + 1) % c.n;
  while (isOut(c, t));
  c.turn = t;
  c.phase = "roll";
  c.doubles = 0;
  c.again = false;
  c.missed = false;
  c.turnAt = now + c.turnMs;
}

function resumeAfterSquare(c: RentDayState, now: number) {
  c.phase = c.again ? "roll" : "done";
  c.turnAt = now + c.turnMs;
}

function startAuction(c: RentDayState, now: number) {
  c.auction = { square: c.pos[c.turn], high: 0, bidder: BANK, passed: c.outAt.map((o) => o >= 0), at: now + AUCTION_MS };
  note(c, `${name(c.pos[c.turn])} is up for auction`);
}

function closeAuction(c: RentDayState, now: number) {
  const a = c.auction!;
  if (a.bidder >= 0) {
    toBank(c, a.bidder, a.high);
    c.owner[a.square] = a.bidder;
    note(c, `{${a.bidder}} won ${name(a.square)} for $${a.high}`);
  } else note(c, `Nobody bid on ${name(a.square)}`);
  c.auction = null;
  resumeAfterSquare(c, now);
}

/** Over once nobody is left who could outbid the high bid. A last seat with no bid against
 * it still gets to bid: everyone passing before it shouldn't take its turn away. */
function checkAuction(c: RentDayState, now: number) {
  const a = c.auction!;
  const floor = Math.max(AUCTION_FLOOR, a.high + 1);
  let left = 0;
  for (let i = 0; i < c.n; i++) {
    if (i === a.bidder || a.passed[i]) continue;
    if (c.cash[i] < floor) a.passed[i] = true;
    else left++;
  }
  if (!left) closeAuction(c, now);
}

function sell(c: RentDayState, seat: number, sq: number) {
  c.built[sq]--;
  fromBank(c, seat, BOARD[sq].house! / 2);
}

function mortgage(c: RentDayState, seat: number, sq: number) {
  c.mortgaged[sq] = true;
  fromBank(c, seat, mortgageValue(sq));
}

/** The creditor gets the cash, up to the debt, and everything else goes back to the bank. Handing
 * them the estate would let a player go broke on purpose to give a friend or an alt the game. */
function goOut(c: RentDayState, seat: number, to: number, now: number) {
  const head = c.debts[0];
  if (head?.open && head.seat === seat) c.turnAt = now + c.turnMs;
  if (to !== BANK) pay(c, seat, to, Math.min(c.cash[seat], head?.seat === seat && head.to === to ? head.amount : 0));
  toBank(c, seat, c.cash[seat]);
  for (const sq of OWNABLE) {
    if (c.owner[sq] !== seat) continue;
    c.owner[sq] = BANK;
    c.built[sq] = 0;
    c.mortgaged[sq] = false;
  }
  if (c.pass === seat) {
    c.pass = BANK;
    c.deck.push(PARDON);
  }
  c.outAt[seat] = Math.max(...c.outAt) + 1;
  c.held[seat] = -1;
  // A debt owed to someone now gone is forgiven: no money has moved for it yet.
  c.debts = c.debts.filter((d) => d.seat !== seat && d.to !== seat);
  c.offers = c.offers.map((o, i) => (i === seat || o?.to === seat ? null : o));
  if (c.auction) {
    c.auction.passed[seat] = true;
    if (c.auction.bidder === seat) {
      c.auction.bidder = BANK;
      c.auction.high = 0;
      c.auction.at = now + AUCTION_MS;
    }
  }
}

function finish(c: RentDayState) {
  c.places = placesOf(c);
  c.over = true;
  c.auction = null;
  c.debts = [];
  c.offers = c.offers.map(() => null);
}

function deadlineOf(s: RentDayState): number {
  let at = Math.min(s.capAt, s.auction ? s.auction.at : s.debts.length ? s.debtAt : s.turnAt);
  for (const o of s.offers) if (o && o.at < at) at = o.at;
  return at;
}

/** Runs after every change. An auction or debt holds the turn where it was, so a turn whose
 * holder left waits for them to finish before passing on. */
function settled(c: RentDayState, now: number): Step<RentDayState> {
  if (!c.over) {
    drain(c, now);
    if (c.auction) checkAuction(c, now);
    if (alive(c) <= 1) finish(c);
    else if (!c.auction && !c.debts.length && isOut(c, c.turn)) nextTurn(c, now);
  }
  return c.over ? { state: c, deadlineAt: null, result: { places: c.places! } } : { state: c, deadlineAt: deadlineOf(c) };
}

function apply(c: RentDayState, seat: number, m: Move, rng: Rng, now: number) {
  switch (m.t) {
    case "roll":
      return roll(c, rng, now);
    case "buy": {
      const sq = c.pos[seat];
      toBank(c, seat, BOARD[sq].price!);
      c.owner[sq] = seat;
      note(c, `{${seat}} bought ${name(sq)} for $${BOARD[sq].price}`);
      return resumeAfterSquare(c, now);
    }
    case "auction":
      return startAuction(c, now);
    case "end":
      return nextTurn(c, now);
    case "pay":
      toBank(c, seat, PRISON_FEE);
      c.pot += PRISON_FEE;
      c.held[seat] = -1;
      note(c, `{${seat}} paid $${PRISON_FEE} to leave Prison`);
      return;
    case "card":
      c.pass = BANK;
      c.deck.push(PARDON);
      c.held[seat] = -1;
      note(c, `{${seat}} used a Pardon`);
      return;
    case "build": {
      const sq = m.city as number;
      c.built[sq]++;
      toBank(c, seat, BOARD[sq].house!);
      note(c, `{${seat}} built in ${name(sq)}`);
      return;
    }
    case "sell":
      sell(c, seat, m.city as number);
      note(c, `{${seat}} sold a building in ${name(m.city as number)}`);
      return;
    case "mortgage":
      mortgage(c, seat, m.square as number);
      note(c, `{${seat}} mortgaged ${name(m.square as number)}`);
      return;
    case "unmortgage": {
      const sq = m.square as number;
      c.mortgaged[sq] = false;
      toBank(c, seat, liftCost(sq));
      note(c, `{${seat}} lifted the mortgage on ${name(sq)}`);
      return;
    }
    case "settle":
      return settleDebt(c, now);
    case "bankrupt": {
      const d = c.debts[0];
      note(c, d.to >= 0 ? `{${seat}} went bankrupt to {${d.to}}` : `{${seat}} went bankrupt`);
      return goOut(c, seat, d.to, now);
    }
    case "bid": {
      const a = c.auction!;
      a.high = m.amount as number;
      a.bidder = seat;
      a.at = now + BID_MS;
      return;
    }
    case "pass":
      c.auction!.passed[seat] = true;
      return;
    case "offer": {
      const offer: Offer = { to: m.to as number, give: parseDeal(m.give)!, get: parseDeal(m.get)!, at: now + OFFER_MS };
      c.offers[seat] = offer;
      note(c, `{${seat}} made {${offer.to}} an offer`);
      return;
    }
    case "accept": {
      const from = offerFrom(c, seat, m.from) as number;
      const o = c.offers[from]!;
      const net = dealValue(c, o.give) - dealValue(c, o.get);
      c.gave[from] = Math.max(0, c.gave[from] + net);
      c.gave[seat] = Math.max(0, c.gave[seat] - net);
      pay(c, from, seat, o.give.cash);
      pay(c, seat, from, o.get.cash);
      for (const sq of o.give.squares) c.owner[sq] = seat;
      for (const sq of o.get.squares) c.owner[sq] = from;
      c.offers[from] = null;
      note(c, `{${seat}} accepted {${from}}'s offer`);
      return;
    }
    case "decline": {
      const from = offerFrom(c, seat, m.from) as number;
      c.offers[from] = null;
      note(c, `{${seat}} declined {${from}}'s offer`);
      return;
    }
    case "withdraw":
      c.offers[seat] = null;
      note(c, `{${seat}} withdrew an offer`);
      return;
  }
}

function autoTurn(c: RentDayState, rng: Rng, now: number) {
  const seat = c.turn;
  if (!c.missed) {
    c.missed = true;
    c.misses[seat]++;
    if (c.misses[seat] >= MAX_MISSES) {
      note(c, `{${seat}} missed too many turns and is out`);
      return goOut(c, seat, BANK, now);
    }
  }
  if (c.phase === "roll") roll(c, rng, now);
  else if (c.phase === "buy") startAuction(c, now);
  else nextTurn(c, now);
}

/** Raises only if that will clear it: selling up for a debt it still can't pay would only burn
 * money. Mortgages first, since those come back. */
function autoDebt(c: RentDayState, now: number) {
  const d = c.debts[0];
  if (c.cash[d.seat] + raisable(c, d.seat) < d.amount) {
    note(c, `{${d.seat}} went bankrupt`);
    return goOut(c, d.seat, d.to, now);
  }
  while (c.cash[d.seat] < d.amount) {
    const sq = OWNABLE.find((i) => !mortgageProblem(c, d.seat, i));
    if (sq !== undefined) mortgage(c, d.seat, sq);
    else sell(c, d.seat, OWNABLE.find((i) => !sellProblem(c, d.seat, i))!);
  }
  settleDebt(c, now);
}

/** At most two deals worth a look: finishing your country, or selling your odd city to
 * whoever could finish theirs. `act` takes any offer; this is a suggestion. */
function sampleOffers(s: RentDayState, seat: number): Move[] {
  const out: Move[] = [];
  for (const group of COUNTRY_CITIES) {
    const mine = group.filter((q) => s.owner[q] === seat);
    const theirs = group.filter((q) => s.owner[q] !== seat);
    let offer: Move | null = null;
    if (mine.length === group.length - 1 && s.owner[theirs[0]] >= 0) {
      const price = BOARD[theirs[0]].price!;
      if (s.cash[seat] >= price) {
        const cash = Math.min(s.cash[seat], Math.ceil(price * 1.5));
        offer = { t: "offer", to: s.owner[theirs[0]], give: { cash, squares: [] }, get: { cash: 0, squares: [theirs[0]] } };
      }
    } else if (mine.length === 1 && s.owner[theirs[0]] >= 0 && s.owner[theirs[0]] === s.owner[theirs[1]]) {
      const to = s.owner[theirs[0]];
      const price = BOARD[mine[0]].price!;
      if (s.cash[to] >= price) offer = { t: "offer", to, give: { cash: 0, squares: mine }, get: { cash: price, squares: [] } };
    }
    if (offer && !refuse(s, seat, offer)) out.push(offer);
    if (out.length === SAMPLE_OFFERS) break;
  }
  return out;
}

/** `cost` and `gain` are for the button's label: `act` ignores them. */
function legalFor(s: RentDayState, seat: number): Move[] {
  if (s.over || isOut(s, seat)) return [];
  const moves: Move[] = [];
  const add = (m: Move) => {
    if (!refuse(s, seat, m)) moves.push(m);
  };
  for (let from = 0; from < s.n; from++)
    if (s.offers[from]?.to === seat) {
      add({ t: "accept", from });
      add({ t: "decline", from });
    }
  if (s.offers[seat]) add({ t: "withdraw" });
  if (s.auction) {
    for (const step of BID_STEPS) add({ t: "bid", amount: s.auction.high + step });
    add({ t: "pass" });
    return moves;
  }
  if (s.debts.length) {
    if (s.debts[0].seat !== seat) return moves;
    add({ t: "settle" });
    add({ t: "bankrupt" });
    for (const sq of OWNABLE)
      if (s.owner[sq] === seat) {
        add({ t: "sell", city: sq, gain: (BOARD[sq].house ?? 0) / 2 });
        add({ t: "mortgage", square: sq, gain: mortgageValue(sq) });
      }
    return moves;
  }
  if (seat === s.turn) {
    for (const t of ["roll", "buy", "auction", "end", "card"]) add({ t });
    add({ t: "pay", cost: PRISON_FEE });
    for (const sq of OWNABLE)
      if (s.owner[sq] === seat) {
        add({ t: "build", city: sq, cost: BOARD[sq].house ?? 0 });
        add({ t: "sell", city: sq, gain: (BOARD[sq].house ?? 0) / 2 });
        add({ t: "mortgage", square: sq, gain: mortgageValue(sq) });
        add({ t: "unmortgage", square: sq, cost: liftCost(sq) });
      }
  }
  if (!s.offers[seat]) moves.push(...sampleOffers(s, seat));
  return moves;
}

function viewOf(s: RentDayState, seat: number | null): View {
  const head = s.debts[0];
  return {
    squares: BOARD,
    countries: COUNTRIES,
    turn: s.turn,
    turns: s.turns,
    phase: s.phase,
    dice: s.dice,
    rolls: s.rolls,
    capAt: s.capAt,
    turnAt: s.turnAt,
    cash: s.cash,
    worth: netWorths(s),
    pos: s.pos,
    held: s.held,
    outAt: s.outAt,
    owner: s.owner,
    built: s.built,
    mortgaged: s.mortgaged,
    rent: BOARD.map((q, sq) => (s.owner[sq] >= 0 && !s.mortgaged[sq] && q.kind !== "company" ? rentOf(s, sq) : null)),
    pot: s.pot,
    pass: s.pass,
    auction: s.auction,
    debt: head ? { seat: head.seat, to: head.to, amount: head.amount, at: s.debtAt } : null,
    offers: s.offers,
    tradable: OWNABLE.filter((sq) => s.owner[sq] >= 0 && !locked(s, sq)),
    log: s.log,
    legal: seat === null ? [] : legalFor(s, seat),
  };
}

/** The table before anything is dealt, which is also what a lobby draws. */
const freshTable = (n: number): RentDayState => ({
  v: STATE_V,
  n,
  capAt: 0,
  cash: Array(n).fill(START_CASH),
  pos: Array(n).fill(0),
  held: Array(n).fill(-1),
  outAt: Array(n).fill(-1),
  owner: BOARD.map(() => BANK),
  built: BOARD.map(() => 0),
  mortgaged: BOARD.map(() => false),
  turn: 0,
  turns: 1,
  phase: "roll",
  doubles: 0,
  again: false,
  dice: null,
  rolls: 0,
  turnAt: 0,
  turnMs: DEFAULT_TURN_MS,
  missed: false,
  misses: Array(n).fill(0),
  deck: [],
  pass: BANK,
  pot: 0,
  auction: null,
  debts: [],
  debtAt: 0,
  offers: Array(n).fill(null),
  log: [],
  bank: { paid: 0, took: 0 },
  gave: Array(n).fill(0),
});

/** Stakes come back and it counts for nobody: nothing of a saved match fits this board. */
const abortOld = (s: RentDayState): Step<RentDayState> => ({
  state: { ...s, over: true },
  deadlineAt: null,
  result: { places: Array(s.n).fill(1), aborted: true },
});

export const rentday: Engine<RentDayState> = {
  seats: [2, 6],

  start(n, rng, now, opts) {
    const shuffled = (items: number[]) => {
      const out = [...items];
      for (let i = out.length - 1; i > 0; i--) {
        const j = rng(i + 1);
        [out[i], out[j]] = [out[j], out[i]];
      }
      return out;
    };
    const owner = BOARD.map(() => BANK);
    shuffled(CITIES)
      .slice(0, n * DEALT_CITIES)
      .forEach((sq, i) => {
        owner[sq] = i % n;
      });
    const minutes = opts.board === "10" ? 10 : opts.board === "30" ? 30 : 20;
    const turnMs = opts.turnMs ?? DEFAULT_TURN_MS;
    const state: RentDayState = {
      ...freshTable(n),
      capAt: now + minutes * 60_000,
      owner,
      turn: rng(n),
      turnAt: now + turnMs,
      turnMs,
      deck: shuffled(CARDS.map((_, i) => i)),
    };
    return { state, deadlineAt: deadlineOf(state) };
  },

  act(s, seat, input, rng, now) {
    if (s.v !== STATE_V) return abortOld(s);
    if (s.over) return "This game is over";
    if (isOut(s, seat)) return "You're out of this game";
    if (!input || typeof input !== "object" || Array.isArray(input)) return "That isn't a move";
    const m = input as Move;
    const no = refuse(s, seat, m);
    if (no) return no;
    const c = copy(s);
    // The route ticks a late click instead, so only something driving the engine directly
    // gets here; ending the game keeps the cap true for it too.
    if (now >= c.capAt) finish(c);
    else {
      c.misses[seat] = 0;
      apply(c, seat, m, rng, now);
    }
    return settled(c, now);
  },

  tick(s, rng, now) {
    if (s.v !== STATE_V) return abortOld(s);
    if (s.over) return { state: s, deadlineAt: null, result: { places: s.places! } };
    const c = copy(s);
    if (now >= c.capAt) {
      finish(c);
      return settled(c, now);
    }
    let expired = false;
    c.offers = c.offers.map((o, i) => {
      if (!o || o.at > now) return o;
      expired = true;
      note(c, `{${i}}'s offer to {${o.to}} ran out`);
      return null;
    });
    const main = c.auction ? c.auction.at : c.debts.length ? c.debtAt : c.turnAt;
    // Called with nothing due, it still plays the main clock: it must always progress.
    if (!expired || now >= main) {
      if (c.auction) closeAuction(c, now);
      else if (c.debts.length) autoDebt(c, now);
      else autoTurn(c, rng, now);
    }
    return settled(c, now);
  },

  drop(s, seat, _rng, now) {
    if (s.v !== STATE_V) return abortOld(s);
    if (s.over) return { state: s, deadlineAt: null, result: { places: s.places! } };
    if (isOut(s, seat)) return { state: s, deadlineAt: deadlineOf(s) };
    const c = copy(s);
    note(c, `{${seat}} left the game`);
    goOut(c, seat, BANK, now);
    return settled(c, now);
  },

  view(s, seat) {
    return s.v === STATE_V ? viewOf(s, seat) : viewOf(freshTable(s.n), null);
  },

  preview(n) {
    return viewOf(freshTable(n), null);
  },
};
