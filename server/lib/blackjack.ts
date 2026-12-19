import type { Rng } from "./casino";

/** The only lever on the blackjack edge. The rules stay standard (S17, peek, double on
 * the first two cards) so ordinary basic strategy is still right; only a win pays
 * 1 + BJ_WIN_PAY instead of 2. 0.82 measures at roughly a 10% edge. */
export const BJ_WIN_PAY = 0.82;

const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
const SUITS = "SHDC";

/** dealer[1] is the hole card. It is the only secret in a hand. */
export type BjState = { player: string[]; dealer: string[]; doubled: boolean; done: boolean };

// Infinite deck: each card is an independent draw of 52, so there is no shoe to persist
// and nothing to count.
export const drawCard = (rng: Rng) => {
  const n = rng(52);
  return RANKS[n % 13] + SUITS[(n / 13) | 0];
};

export function handTotal(cards: string[]): { total: number; soft: boolean } {
  let total = 0;
  let ace = false;
  for (const c of cards) {
    const r = c.slice(0, -1);
    if (r === "A") ace = true;
    total += r === "A" ? 1 : Number(r) || 10;
  }
  return ace && total <= 11 ? { total: total + 10, soft: true } : { total, soft: false };
}

const natural = (cards: string[]) => cards.length === 2 && handTotal(cards).total === 21;

export function bjStart(rng: Rng): BjState {
  const player = [drawCard(rng), drawCard(rng)];
  const dealer = [drawCard(rng), drawCard(rng)];
  // The peek: a dealer natural always has an A or ten-value upcard, so ending the hand on
  // any dealer natural is exactly "peek with A/10 up". It must happen before the player
  // can double, or a double would lose twice to a hand that was already over.
  return { player, dealer, doubled: false, done: natural(player) || natural(dealer) };
}

export function bjAct(s: BjState, action: "hit" | "stand" | "double", rng: Rng): BjState | string {
  if (s.done) return "This hand is over";
  if (action === "double" && (s.player.length !== 2 || s.doubled))
    return "You can only double on your first two cards";
  const player = action === "stand" ? s.player : [...s.player, drawCard(rng)];
  const doubled = action === "double";
  // Nobody hits a 21, so it stands for them rather than waiting on a pointless click.
  if (action === "hit" && handTotal(player).total < 21) return { ...s, player };
  const dealer = [...s.dealer];
  if (handTotal(player).total <= 21) while (handTotal(dealer).total < 17) dealer.push(drawCard(rng));
  return { player, dealer, doubled, done: true };
}

/** What a finished hand returns per coin wagered (the wager is doubled for a double). */
export function bjMult(s: BjState): number {
  const pn = natural(s.player);
  const dn = natural(s.dealer);
  if (pn || dn) return pn && dn ? 1 : pn ? 1 + 1.5 * BJ_WIN_PAY : 0;
  const p = handTotal(s.player).total;
  const d = handTotal(s.dealer).total;
  if (p > 21) return 0;
  if (d > 21 || p > d) return 1 + BJ_WIN_PAY;
  return p === d ? 1 : 0;
}
