import { randomUUID } from "crypto";
import { and, desc, eq, gt, gte, sql } from "drizzle-orm";
import { db } from "../data/db";
import { achievements, coinLedger, messages, users } from "../data/schema";
import { broadcast } from "./realtime";
import { LruCache } from "./userCache";

// Central place for coin credits/debits. Every mutation goes through here so
// the ledger is always the source of truth for how a balance got where it is.
//
// ledgerWrite/debitWrite are synchronous on purpose: drizzle's bun-sqlite
// transactions are synchronous, so a caller (shop, casino) can run them inside
// its own db.transaction and have the money move atomically with its other
// writes. Never await inside such a callback, and throw rather than return
// after a write you want rolled back.
/** `db` or a transaction handle: both expose the sync insert/update builders. */
export type Tx = Pick<typeof db, "insert" | "update">;

export function ledgerWrite(
  tx: Tx,
  userId: string,
  delta: number,
  reason: string,
  refId?: string,
): void {
  tx.insert(coinLedger)
    .values({
      id: randomUUID(),
      userId,
      delta,
      reason,
      refId: refId ?? null,
      createdAt: new Date().toISOString(),
    })
    .run();
  tx.update(users)
    .set({ coins: sql`coins + ${delta}` })
    .where(eq(users.id, userId))
    .run();
}

// The balance check and the decrement are one UPDATE, so two concurrent
// debits can't both pass a check made against the same starting balance.
export function debitWrite(
  tx: Tx,
  userId: string,
  amount: number,
  reason: string,
  refId?: string,
): boolean {
  if (!Number.isFinite(amount) || amount <= 0) return false;
  const row = tx
    .update(users)
    .set({ coins: sql`coins - ${amount}` })
    .where(and(eq(users.id, userId), gte(users.coins, amount)))
    .returning({ coins: users.coins })
    .get();
  if (!row) return false;
  tx.insert(coinLedger)
    .values({
      id: randomUUID(),
      userId,
      delta: -amount,
      reason,
      refId: refId ?? null,
      createdAt: new Date().toISOString(),
    })
    .run();
  return true;
}

/** The live wallet update. Call after the transaction commits, never inside. */
export function announceDelta(
  userId: string,
  delta: number,
  reason: string,
  meta?: Record<string, unknown>,
): void {
  broadcast(`user:${userId}`, { type: "wallet_delta", delta, reason, ...meta });
}

export async function credit(
  userId: string,
  delta: number,
  reason: string,
  refId?: string,
  meta?: Record<string, unknown>,
): Promise<void> {
  if (!Number.isFinite(delta) || delta === 0) return;
  db.transaction((tx) => ledgerWrite(tx, userId, delta, reason, refId));
  announceDelta(userId, delta, reason, meta);
}

// Attempts a debit; returns false if the user can't afford it.
export async function tryDebit(
  userId: string,
  amount: number,
  reason: string,
  refId?: string,
): Promise<boolean> {
  const ok = db.transaction((tx) => debitWrite(tx, userId, amount, reason, refId));
  if (ok) announceDelta(userId, -amount, reason);
  return ok;
}

// --- Daily earn cap -----------------------------------------------------
// Hard ceiling on how much a user can *earn* per day, across every source
// (messages, achievements, whatever comes later). Spending and refunds are
// untouched — only inflow is metered.
//
// This is a calendar day in UTC, not a trailing 24h window. A rolling window
// meant the allowance came back at whatever times you happened to earn the day
// before, so it appeared to reset at random points mid-day and never sat at 0
// at any predictable moment — which is exactly what it looked like from the
// outside, and what the "come back tomorrow" copy already promised.
export const DAILY_EARN_CAP = 225;

/** Midnight UTC today, as the ISO string the ledger stores. Comparisons on
 * created_at are lexicographic, which is sound because every write uses
 * toISOString() (always UTC, always the same width). */
function startOfDay(): string {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}

// Reasons that represent inflow the cap shouldn't police: staff grants, money
// coming back from a reversed purchase, casino payouts (winnings of coins
// already staked) and coins someone was given aren't "earning", and nor are
// Playables pots or a week's prize. play:daily is earning, so it stays capped.
const CAP_EXEMPT_REASON = /^(admin|refund|casino:|gift_coins_from:|play:(pay|refund|prize))/i;

// Sums positive, non-exempt ledger deltas since midnight. Cheap via the
// existing (user_id, created_at) index. Synchronous, so earnWrite can read
// the cap inside the transaction that spends it.
function earnedTodayIn(tx: Pick<typeof db, "select">, userId: string): number {
  const since = startOfDay();
  const rows = tx
    .select({ delta: coinLedger.delta, reason: coinLedger.reason })
    .from(coinLedger)
    .where(
      and(
        eq(coinLedger.userId, userId),
        gt(coinLedger.delta, 0),
        gte(coinLedger.createdAt, since),
      ),
    )
    .all();
  let total = 0;
  for (const r of rows) {
    if (!CAP_EXEMPT_REASON.test(r.reason)) total += r.delta;
  }
  return total;
}

export async function earnedToday(userId: string): Promise<number> {
  return earnedTodayIn(db, userId);
}

/** What an earn did, for announceEarn once its transaction has committed. */
export type EarnOutcome = {
  userId: string;
  reason: string;
  granted: number;
  /** Nothing granted because the day's allowance is spent. */
  capped?: boolean;
  meta?: Record<string, unknown>;
};

// The only way coins should ever be *earned*. Clamps the grant to whatever
// headroom is left under the daily cap and reports what actually landed, so
// callers can show the real number instead of the nominal one.
//
// In two halves, like ledgerWrite and announceDelta, so the chat send can
// commit the coin with the message. The cap is read in the same transaction
// that spends it: two sends can no longer both take the last coin of headroom.
export function earnWrite(
  tx: Tx & Pick<typeof db, "select">,
  userId: string,
  amount: number,
  reason: string,
  refId?: string,
): EarnOutcome {
  if (!Number.isFinite(amount) || amount <= 0) return { userId, reason, granted: 0 };
  const used = earnedTodayIn(tx, userId);
  const room = DAILY_EARN_CAP - used;
  if (room <= 0) return { userId, reason, granted: 0, capped: true };
  const granted = Math.min(amount, room);
  ledgerWrite(tx, userId, granted, reason, refId);
  return {
    userId,
    reason,
    granted,
    meta: { earnedToday: used + granted, cap: DAILY_EARN_CAP, capped: granted < amount },
  };
}

/** The live half of an earn. Call after the transaction commits, never inside. */
export function announceEarn(outcome: EarnOutcome): void {
  if (outcome.granted > 0)
    announceDelta(outcome.userId, outcome.granted, outcome.reason, outcome.meta);
  // Let the client explain the silence rather than dropping coins quietly.
  else if (outcome.capped)
    broadcast(`user:${outcome.userId}`, {
      type: "earn_capped",
      reason: outcome.reason,
      cap: DAILY_EARN_CAP,
    });
}

export async function earn(
  userId: string,
  amount: number,
  reason: string,
  refId?: string,
): Promise<number> {
  const outcome = db.transaction((tx) => earnWrite(tx, userId, amount, reason, refId));
  announceEarn(outcome);
  return outcome.granted;
}

// Message-earn: 1 coin per message across chat + DMs, bounded only by the
// global daily earn cap.
//
// There used to be a second ceiling here (20/day) stacked under DAILY_EARN_CAP.
// Because messages are the only *repeatable* earn source — everything else in
// ACHIEVEMENTS is a one-shot unlock — that made 20 the real daily allowance for
// anyone past onboarding, with the 175 cap sitting ~9x above anything reachable
// and never engaging. Worse, it returned silently, so earning simply stopped
// with no toast and no explanation. earn() already meters inflow and announces
// the cap; one ceiling is enough.
export const MESSAGE_EARN = { amount: 1, reason: "message" } as const;

// --- Achievements -------------------------------------------------------
// Each achievement is a one-shot unlock. Server owns the catalog so mods
// can't be gamed by client-supplied codes.
export type AchievementDef = {
  code: string;
  title: string;
  /** Past-tense, shown once unlocked: what you did. */
  description: string;
  /** Shown while locked: how to get there. */
  hint: string;
  coinReward: number;
  /** No code path calls unlock() for this one yet, so it can never fire. The
   * catalog still ships it (the reward and copy are decided; only the trigger
   * is missing) but the UI must not dangle it as something you can chase. */
  comingSoon?: boolean;
};

export const ACHIEVEMENTS: AchievementDef[] = [
  // Playables pays no coins for these: an alt can be made to lose on purpose, and
  // achievement coins are what the farming rings lived on.
  {
    code: "play_first_win",
    title: "Game on",
    description: "Won a ranked Playables match.",
    hint: "Win a ranked match in Playables.",
    coinReward: 0,
  },
  {
    code: "play_ten_wins",
    title: "On a roll",
    description: "Won 10 ranked Playables matches.",
    hint: "Win 10 ranked matches in Playables.",
    coinReward: 0,
  },
  {
    code: "play_on_board",
    title: "On the board",
    description: "Put a score on a Playables leaderboard.",
    hint: "Finish a solo game in Playables while signed in.",
    coinReward: 0,
  },
  {
    code: "first_message",
    title: "Say hi",
    description: "Sent your first message.",
    hint: "Open any channel in Chat and send something.",
    coinReward: 25,
  },
  {
    code: "century_messages",
    title: "Chatty",
    description: "Sent 100 messages.",
    hint: "Keep talking — messages in channels and DMs both count.",
    coinReward: 100,
  },
  {
    code: "millennial",
    title: "Regular",
    description: "Sent 1,000 messages.",
    hint: "The long haul: ten times Chatty.",
    coinReward: 500,
  },
  {
    code: "first_friend",
    title: "Making friends",
    description: "Added your first friend.",
    hint: "Find someone in Members, open their profile, send a friend request.",
    coinReward: 50,
  },
  {
    code: "five_friends",
    title: "Circle of five",
    description: "Made 5 friends.",
    hint: "Four more after your first.",
    coinReward: 150,
  },
  {
    code: "first_playlist",
    title: "Curator",
    description: "Made your first playlist.",
    hint: "Head to Music and save a playlist of your own.",
    coinReward: 75,
  },
  {
    code: "voice_hour",
    title: "In the room",
    description: "Spent an hour in voice.",
    hint: "Join a voice channel and stick around.",
    coinReward: 100,
    comingSoon: true,
  },
  {
    code: "day_streak_7",
    title: "Regular attendance",
    description: "Signed in 7 days in a row.",
    hint: "Sign in once a day, seven days running.",
    coinReward: 200,
    comingSoon: true,
  },
];

const CATALOG = new Map(ACHIEVEMENTS.map((a) => [a.code, a] as const));

export async function unlock(userId: string, code: string): Promise<boolean> {
  const def = CATALOG.get(code);
  if (!def) return false;
  try {
    await db.insert(achievements).values({
      userId,
      code,
      unlockedAt: new Date().toISOString(),
    });
  } catch {
    // Already unlocked (unique constraint) — no-op, don't re-credit.
    return false;
  }
  // Report what actually landed, not the nominal reward — the daily cap may
  // have trimmed it, and a toast promising coins the wallet never got is worse
  // than a smaller honest number.
  const granted =
    def.coinReward > 0 ? await earn(userId, def.coinReward, `achievement:${code}`) : 0;
  broadcast(`user:${userId}`, {
    type: "achievement_unlocked",
    code,
    title: def.title,
    reward: granted,
    nominalReward: def.coinReward,
  });
  return true;
}

export async function listUnlocked(userId: string): Promise<string[]> {
  const rows = await db
    .select({ code: achievements.code })
    .from(achievements)
    .where(eq(achievements.userId, userId));
  return rows.map((r) => r.code);
}

// Called from message-post paths.
//
// Counts the messages table rather than "message" rows in the ledger. The
// ledger stops recording once a user hits the daily cap, so counting it meant
// "Sent 1,000 messages" really meant "earned 1,000 coins from messages" — an
// achievement you could not reach in under a week of maxed-out days no matter
// how much you actually talked. The thresholds are about messages sent, so ask
// the table that knows.
//
// The count is seeded once per user per process and then incremented: the
// COUNT(*) over a prolific sender's 40k rows ran on every message they sent,
// and the three unlock() calls after it were three write attempts each time
// for rows that already existed.
export const MESSAGE_MILESTONES: readonly [number, string][] = [
  [1, "first_message"],
  [100, "century_messages"],
  [1000, "millennial"],
];
// Not user-invalidated: nothing a profile or role write changes is in here,
// and dropping an entry puts the COUNT(*) back on that user's next message.
const msgCounts = new LruCache<number>("messageCounts", 20_000, 24 * 60 * 60 * 1000, Date.now, false);
const milestoneDone = new LruCache<true>("milestonesDone", 60_000, 24 * 60 * 60 * 1000, Date.now, false);

/** Codes whose threshold `n` messages reaches. Pure, for tests. */
export function milestonesReached(n: number): string[] {
  return MESSAGE_MILESTONES.filter(([at]) => n >= at).map(([, code]) => code);
}

export async function checkMessageMilestones(userId: string): Promise<void> {
  let n = msgCounts.get(userId);
  if (n === undefined) {
    const [row] = await db
      .select({ n: sql<number>`count(*)` })
      .from(messages)
      .where(eq(messages.fromUserId, userId));
    n = Number(row?.n ?? 0);
  } else {
    n += 1;
  }
  msgCounts.set(userId, n);
  for (const code of milestonesReached(n)) {
    const key = `${userId}:${code}`;
    if (milestoneDone.get(key)) continue;
    await unlock(userId, code);
    // Whether it unlocked now or already had, no need to try again.
    milestoneDone.set(key, true);
  }
}

export async function getWallet(userId: string): Promise<{
  coins: number;
  earnedToday: number;
  dailyCap: number;
  recent: { delta: number; reason: string; createdAt: string }[];
}> {
  const [row] = await db
    .select({ coins: users.coins })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const recent = await db
    .select({
      delta: coinLedger.delta,
      reason: coinLedger.reason,
      createdAt: coinLedger.createdAt,
    })
    .from(coinLedger)
    .where(eq(coinLedger.userId, userId))
    .orderBy(desc(coinLedger.createdAt))
    .limit(20);
  return {
    coins: row?.coins ?? 0,
    earnedToday: await earnedToday(userId),
    dailyCap: DAILY_EARN_CAP,
    recent,
  };
}

// Staff read the ledger to answer "where did my coins go", so reasons are
// shown in words. Item-based ones name the item through `items`.
export function ledgerItemId(reason: string): string | null {
  const m = /^(?:buy|gift|refund:gift):(.+)$/.exec(reason);
  return m ? m[1] : null;
}

const CASINO_GAMES: Record<string, string> = {
  blackjack: "Blackjack",
  mines: "Mines",
  crash: "Crash",
  dice: "Dice",
  limbo: "Limbo",
  plinko: "Plinko",
  roulette: "Roulette",
  c4: "Connect 4",
  ttt: "Tic-tac-toe",
  rps: "Rock Paper Scissors",
  duel: "Coinflip duel",
  ms: "Minesweeper",
  hilo: "Hi-lo",
  keno: "Keno",
};

const PLAY_GAMES: Record<string, string> = {
  connect4: "Connect 4",
  reversi: "Reversi",
  checkers: "Checkers",
  seabattle: "Sea Battle",
  chess: "Chess",
  lastcard: "Last Card",
  liarsdice: "Liar's Dice",
  rentday: "Rent Day",
  minesweeper: "Minesweeper",
  dailyword: "Daily Word",
  wordspy: "Word Spy",
};

export const playGameTitle = (id: string): string => PLAY_GAMES[id] ?? id;

export function ledgerLabel(reason: string, items: Map<string, string>): string {
  const itemId = ledgerItemId(reason);
  const item = itemId ? (items.get(itemId) ?? itemId) : "";
  if (reason === "message") return "Chat message";
  if (reason.startsWith("achievement:")) {
    const code = reason.slice("achievement:".length);
    return `Achievement: ${ACHIEVEMENTS.find((a) => a.code === code)?.title ?? code}`;
  }
  const casino = /^casino:(bet|pay|refund):(.+)$/.exec(reason);
  if (casino) {
    const what = { bet: "bet", pay: "payout", refund: "refund" }[casino[1]];
    return `Casino ${what}: ${CASINO_GAMES[casino[2]] ?? casino[2]}`;
  }
  const play = /^play:(bet|pay|refund|prize):(.+)$/.exec(reason);
  if (play) {
    const what = { bet: "stake", pay: "winnings", refund: "refund", prize: "weekly prize" }[play[1]];
    const [game, board] = play[2].split(":");
    return `Playables ${what}: ${PLAY_GAMES[game] ?? game}${board ? ` (${board})` : ""}`;
  }
  if (reason === "play:daily") return "Playables: first solo game today";
  if (reason.startsWith("buy:")) return `Bought ${item}`;
  if (reason.startsWith("refund:gift:")) return `Refund for gifting ${item}`;
  if (reason.startsWith("gift:")) return `Gifted ${item}`;
  if (reason.startsWith("gift_coins_from:"))
    return `Coins from @${reason.slice("gift_coins_from:".length)}`;
  if (reason.startsWith("gift_coins:")) return `Coins to @${reason.slice("gift_coins:".length)}`;
  // The staff note, if any, follows as ": note".
  if (reason.startsWith("admin_grant")) return `Staff grant${reason.slice("admin_grant".length)}`;
  if (reason.startsWith("admin_deduct"))
    return `Staff deduction${reason.slice("admin_deduct".length)}`;
  return reason;
}
