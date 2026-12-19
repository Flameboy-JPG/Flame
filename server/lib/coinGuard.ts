import { and, eq, gt, gte, inArray, like, lt, ne } from "drizzle-orm";
import { db } from "../data/db";
import { coinLedger, riskEvents, users } from "../data/schema";
import { getRiskMode, isWatched, recordRiskEvent, watchAccount } from "./intelligence";
import { staffUserIds } from "./moderationHierarchy";
import { getTrust } from "./trust";
import { findStrongAltLinks, type AltLink, type LinkKind } from "./userDevices";

// Sign-up achievements pay 150 coins in about a minute, so a throwaway account is free
// money the moment those coins can reach another account, and a free bankroll to gamble
// with since losing it costs nothing. This is the one gate in front of every way coins pass
// between people. On prod in the month before it, 320 accounts gifted 127k coins to an
// account on their own browser, and one 13-minute-old alt turned 158 coins into 18k on mines
// and sent it to its main.
//
// Client ids can be reset, so no check here rests on them alone: a fresh browser still has to
// wait out the age limit, stays under the daily limit, and shows up in the fan-in count.

export const MOVE_MIN_AGE_DAYS = 7;
export const NEW_ACCOUNT_MAX_BET = 100;
export const YOUNG_ACCOUNT_DAYS = 30;
export const YOUNG_DAILY_GIFT = 1_000;
export const FAN_IN_SENDERS = 5;
export const FAN_IN_DAYS = 7;

// Waiting out the age limits costs nothing: on prod (2026-11-02) 1,179 idle accounts past all of
// them held 100+ coins, and a ring can park as many as it likes. What a ring can't do is send
// hundreds of public messages from every alt. So below trust an account moves one coin per
// channel message, whatever it holds. Sign-up rewards, casino wins and coins it was given stay
// spendable on itself, which also ends relays and the free bankroll, and none of it rests on
// spotting that two accounts are one person. On prod's numbers about a quarter of gifts from
// accounts past the age limit would be refused, and chatting is what clears it.
export const COINS_PER_CHANNEL_MESSAGE = 1;
const DAY_MS = 86_400_000;
const GIFT_COINS_FROM = "gift_coins_from:";

export type CoinMove = "gift_coins" | "gift_item" | "versus" | "stake";
export type CoinRefusal = "banned" | "linked" | "watched" | "too_new" | "unearned" | "fan_in" | "daily_limit";

const isGift = (move: CoinMove) => move === "gift_coins" || move === "gift_item";
const iso = (ms: number) => new Date(ms).toISOString();

/**
 * Whether two accounts count as one person where coins are concerned. A browser used by many
 * accounts is only a "medium" link everywhere else, because it may be a family or library PC,
 * but here that is the farm itself: every alt in the ring above read as medium. Only a shared
 * provider stays out, since that is thousands of strangers, and so do the browser check's
 * possible matches: a fingerprint, or a profile on a school's laptops, is a whole class.
 */
const WEAK_COIN_KINDS = new Set<LinkKind>(["hw_asn", "ext", "tm"]);
export const isCoinLink = (link: Pick<AltLink, "strength" | "kinds">) =>
  link.strength !== "medium" || link.kinds.some((k) => !WEAK_COIN_KINDS.has(k));

// A home network is a sibling as often as an alt: enough to refuse, not enough to watch.
export const isSameMachine = (link: Pick<AltLink, "kinds">) => link.kinds.some((k) => k === "did" || k === "fp" || k === "hw_net");

export interface MoveFacts {
  move: CoinMove;
  amount: number;
  banned: boolean;
  /** Staff, a trust grant or an exemption from device bans: someone already answered for them. */
  vouched: boolean;
  watched: boolean;
  linked: boolean;
  ageDays: number;
  /** Earned trust (lib/trust.ts), which no limit below applies to. */
  trusted: boolean;
  /** Below trust: what may still leave this account. */
  movable: number;
  /** Gifts only: what the sender has gifted today, coins and items. */
  giftedToday: number;
  /** Gifts only: other young accounts that have gifted, or tried to, the recipient lately. */
  otherYoungSenders: number;
}

/** The whole policy, pure. Linked comes before too_new so a new alt reads as what it is, and
 * before vouched because a grant says nothing about sending coins to yourself: staff granted
 * trust to their own alts and then fed them. */
export function refusalFor(f: MoveFacts): CoinRefusal | null {
  if (f.banned) return "banned";
  if (f.linked) return "linked";
  if (f.vouched) return null;
  if (f.watched) return "watched";
  if (f.ageDays < MOVE_MIN_AGE_DAYS) return "too_new";
  if (!f.trusted && f.amount > f.movable) return "unearned";
  if (!isGift(f.move) || f.ageDays >= YOUNG_ACCOUNT_DAYS) return null;
  if (f.otherYoungSenders >= FAN_IN_SENDERS) return "fan_in";
  if (f.giftedToday + f.amount > YOUNG_DAILY_GIFT) return "daily_limit";
  return null;
}

export function refusalText(code: CoinRefusal, move: CoinMove, movable = 0): string {
  const gift = isGift(move);
  switch (code) {
    case "banned":
      return gift ? "You can't send gifts while you're banned" : "You can't play for coins while you're banned";
    case "linked":
      return gift ? "You can't send gifts to an account linked to yours" : "You can't play for coins with an account linked to yours";
    case "watched":
      return gift ? "Your account can't send gifts right now" : "Your account can't play for coins right now";
    case "too_new":
      return gift
        ? `New accounts can't send gifts for their first ${MOVE_MIN_AGE_DAYS} days`
        : `New accounts can't play other people for coins for their first ${MOVE_MIN_AGE_DAYS} days`;
    case "unearned": {
      const verb = gift ? "gift" : "stake";
      const room = movable > 0 ? `You can ${verb} up to ${movable} coin${movable === 1 ? "" : "s"} right now.` : `You can't ${verb} coins yet.`;
      return `${room} Every message you send in a channel adds 1 coin, and once you're trusted there's no limit.`;
    }
    case "fan_in":
      return "This account can't take gifts from newer accounts right now";
    case "daily_limit":
      return `Accounts under ${YOUNG_ACCOUNT_DAYS} days old can gift up to ${YOUNG_DAILY_GIFT.toLocaleString("en-US")} coins a day`;
  }
}

const GIFT_OUT = /^(gift:|gift_coins:|refund:gift:)/;
// 1v1 games and Playables stakes: losing on purpose is a gift by another name.
const STAKED = /^(play:(bet|pay|refund):|casino:(bet|pay|refund):(c4|ttt|rps|duel|ms)$)/;

/** Coins that have left an account. Stakes count as a net loss, so breaking even costs nothing,
 * and past zero a win adds nothing: across a whole ring, what leaves can't pass what it typed. */
export function movedOut(rows: { delta: number; reason: string }[]): number {
  let gifts = 0;
  let stakes = 0;
  for (const r of rows) {
    if (GIFT_OUT.test(r.reason)) gifts -= r.delta;
    else if (STAKED.test(r.reason)) stakes -= r.delta;
  }
  return gifts + Math.max(0, stakes);
}

// ponytail: walks the ledger of an account below trust, which only a heavy gambler makes long, and
// only when it moves coins. A running total on users if that ever shows up in a profile.
async function movableCoins(userId: string, channelMessages: number): Promise<number> {
  const rows = await db
    .select({ delta: coinLedger.delta, reason: coinLedger.reason })
    .from(coinLedger)
    .where(and(eq(coinLedger.userId, userId), ne(coinLedger.reason, "message")));
  return Math.max(0, channelMessages * COINS_PER_CHANNEL_MESSAGE - movedOut(rows));
}

/** Other accounts under YOUNG_ACCOUNT_DAYS that gifted this recipient in the last FAN_IN_DAYS,
 * plus any account refused on the way to them, which leaves no ledger row of its own. */
async function otherYoungSenders(toId: string, fromId: string, now: number): Promise<Set<string>> {
  const since = iso(now - FAN_IN_DAYS * DAY_MS);
  const landed = await db
    .select({ reason: coinLedger.reason })
    .from(coinLedger)
    .where(
      and(
        eq(coinLedger.userId, toId),
        gte(coinLedger.createdAt, since),
        gt(coinLedger.delta, 0),
        like(coinLedger.reason, `${GIFT_COINS_FROM}%`),
      ),
    )
    .limit(500);
  const names = [...new Set(landed.map((r) => r.reason.slice(GIFT_COINS_FROM.length)))];
  const young = names.length
    ? await db
        .select({ id: users.id })
        .from(users)
        .where(and(inArray(users.username, names), gt(users.createdAt, iso(now - YOUNG_ACCOUNT_DAYS * DAY_MS))))
    : [];
  const refused = await db
    .select({ userId: riskEvents.userId })
    .from(riskEvents)
    .where(and(eq(riskEvents.event, "coin_block"), gte(riskEvents.at, since), like(riskEvents.detail, `%${toId}%`)))
    .limit(500);
  const out = new Set([...young.map((r) => r.id), ...refused.flatMap((r) => (r.userId ? [r.userId] : []))]);
  out.delete(fromId);
  return out;
}

async function giftedToday(userId: string, now: number): Promise<number> {
  const day = new Date(now);
  day.setUTCHours(0, 0, 0, 0);
  const rows = await db
    .select({ delta: coinLedger.delta })
    .from(coinLedger)
    .where(
      and(
        eq(coinLedger.userId, userId),
        gte(coinLedger.createdAt, day.toISOString()),
        lt(coinLedger.delta, 0),
        like(coinLedger.reason, "gift%"),
      ),
    );
  return rows.reduce((sum, r) => sum - r.delta, 0);
}

/** The account a farm feeds shows up here even when every alt was refused. */
async function watchHub(toId: string, senders: Set<string>, now: number): Promise<void> {
  const [to] = await db.select({ until: users.watchedUntil }).from(users).where(eq(users.id, toId)).limit(1);
  if (!to || isWatched(to.until, now)) return;
  await watchAccount(toId, {
    label: "Getting coins from many new accounts",
    linkedUserIds: [...senders].slice(0, 20),
    signals: ["coin_fan_in"],
  });
}

/**
 * Asks before coins go from `fromId` to `toIds`, and returns the refusal to show, or null to
 * go ahead. `toIds` may be empty for an open challenge. A refusal is a coin_block risk event
 * and may watch the accounts involved; log mode writes the event and lets the move through.
 */
export async function coinMoveRefused(
  fromId: string,
  toIds: string[],
  move: CoinMove,
  amount: number,
  now = Date.now(),
): Promise<string | null> {
  const [from] = await db
    .select({
      username: users.username,
      createdAt: users.createdAt,
      bannedUntil: users.chatBannedUntil,
      watchedUntil: users.watchedUntil,
      exempt: users.deviceBanExempt,
      trust: users.trustOverride,
    })
    .from(users)
    .where(eq(users.id, fromId))
    .limit(1);
  if (!from) return null;
  const ageDays = (now - Date.parse(from.createdAt)) / DAY_MS;
  // Not cached, unlike the Playables lookup: an alt signs up and gifts within minutes.
  const links = toIds.length
    ? (await findStrongAltLinks(fromId)).filter((l) => toIds.includes(l.id) && isCoinLink(l))
    : [];
  const hub = isGift(move) && ageDays < YOUNG_ACCOUNT_DAYS ? toIds[0] : undefined;
  const others = hub ? await otherYoungSenders(hub, fromId, now) : new Set<string>();
  const vouched = from.exempt || from.trust === "granted" || (await staffUserIds()).includes(fromId);
  // No permission bits: `vouched` has answered for staff, so this is only what was earned.
  const trust = vouched ? null : await getTrust(fromId, 0, now);
  const movable = trust && !trust.trusted ? await movableCoins(fromId, trust.progress.messages.have) : 0;
  const code = refusalFor({
    move,
    amount,
    banned: !!from.bannedUntil && Date.parse(from.bannedUntil) > now,
    vouched,
    watched: isWatched(from.watchedUntil, now),
    linked: links.length > 0,
    ageDays,
    trusted: !!trust?.trusted,
    movable,
    giftedToday: isGift(move) && ageDays < YOUNG_ACCOUNT_DAYS ? await giftedToday(fromId, now) : 0,
    otherYoungSenders: others.size,
  });
  if (!code) return null;

  const enforce = (await getRiskMode()) === "enforce";
  await recordRiskEvent({
    event: "coin_block",
    action: "block",
    enforced: enforce,
    userId: fromId,
    username: from.username,
    signals: [`coin_${code}`, ...links.flatMap((l) => l.kinds.map((k) => `coin_linked_${k}`))],
    detail: { code, move, amount, toIds },
  });
  if (!enforce) return null;

  const same = links.filter(isSameMachine);
  // Refused either way, but one sibling on a shared browser shouldn't put staff under screening.
  if (same.length && !vouched) {
    const reason = { label: "Tried to move coins to an account on the same device", signals: ["coin_linked"] };
    await watchAccount(fromId, { ...reason, linkedUserIds: same.map((l) => l.id) });
    for (const l of same) await watchAccount(l.id, { ...reason, linkedUserIds: [fromId] });
  }
  if (hub && others.size + 1 >= FAN_IN_SENDERS) await watchHub(hub, new Set([...others, fromId]), now);
  return refusalText(code, move, movable);
}

/** A throwaway account's bet is free, so it gets to take few of them big. The coins are stuck
 * on that account anyway, but this keeps one lucky run from being worth a week's wait. */
export async function newAccountBetRefused(userId: string, stake: number, now = Date.now()): Promise<string | null> {
  if (stake <= NEW_ACCOUNT_MAX_BET) return null;
  const [u] = await db.select({ createdAt: users.createdAt }).from(users).where(eq(users.id, userId)).limit(1);
  if (!u || (now - Date.parse(u.createdAt)) / DAY_MS >= MOVE_MIN_AGE_DAYS) return null;
  if ((await getRiskMode()) !== "enforce") return null;
  return `New accounts can bet up to ${NEW_ACCOUNT_MAX_BET} coins for their first ${MOVE_MIN_AGE_DAYS} days`;
}
