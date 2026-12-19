import { randomUUID } from "crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, eq, gt, inArray, lte, or, sql } from "drizzle-orm";
import { db } from "../data/db";
import { casinoGames, channels, messages, users } from "../data/schema";
import { deletionPending } from "../lib/accountDeletion";
import { getUserFromAccessToken } from "../lib/auth";
import { isBlockedEither } from "../lib/blocks";
import {
  CRASH_BETTING_MS,
  CRASH_MAX,
  MAX_LIVE_MATCHES,
  actStep,
  cardJson,
  crashBustAt,
  crashBustDelay,
  crashCardJson,
  crashPoint,
  crashSettle,
  parseCasinoCommand,
  playerView,
  pay,
  startStep,
  unit,
  type ActInput,
  type CasinoCommand,
  type CasinoRow,
  type CasinoState,
  type CrashBettor,
  type CrashRound,
  type Game,
  type RowStatus,
  type Step,
  type User,
} from "../lib/casino";
import { summarizeStats, type StatRow } from "../lib/casinoStats";
import { checkChatAccess } from "../lib/chatAccess";
import { CHERRIBOT_ID, cherribotMessage, ensureCherribot } from "../lib/cherribot";
import { coinMoveRefused, newAccountBetRefused } from "../lib/coinGuard";
import { announceDelta, debitWrite, ledgerWrite } from "../lib/economy";
import { getEffectivePermissions } from "../lib/permissions";
import { broadcast } from "../lib/realtime";
import { requireActor } from "../lib/requireActor";
import { DELETED_USER_ID } from "../lib/retireUser";
import { canViewChannel, chatPostGate, queueChannelActivity } from "./chat";

// Money and race safety: every start, action and crash settlement is ONE synchronous
// db.transaction covering the debit, the engine step, the guarded row update, the card
// and the payout ledger rows; only broadcasts happen after commit. Never `await` inside
// a transaction callback (bun-sqlite transactions are synchronous, and an await would
// commit half the work), use only .run()/.get()/.all(), and throw rather than return
// after a write that has to be rolled back.

export const CASINO_CHANNEL = "casino";
export const MAX_USER_ID_LEN = 64;
const VERSUS: Game[] = ["c4", "ttt", "rps", "duel", "ms"];
const SWEEP_MS = 5_000;
// A crash bet's row outlives its round by this much at most. Past it the round is gone
// (restart, crash) and the sweeper refunds the bet like any other expired game.
const CRASH_ROW_TTL_MS = CRASH_BETTING_MS + crashBustDelay(CRASH_MAX) + 60_000;

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Delta = { userId: string; delta: number; reason: string };
type GameRow = typeof casinoGames.$inferSelect;

class CasinoError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
const finished = (s: string) => s === "settled" || s === "void";
// Written out, not inArray(): bound parameters cannot be matched to casino_games_live_idx's
// WHERE status IN ('open','active'), so the 5 s sweep scanned the whole table.
const LIVE = sql`${casinoGames.status} in ('open','active')`;

function isUniqueViolation(err: unknown): boolean {
  for (let e = err as { message?: string; cause?: unknown } | undefined; e; e = e.cause as typeof e)
    if (String(e.message).includes("UNIQUE constraint failed")) return true;
  return false;
}

function fail(reply: FastifyReply, err: unknown, unique = "Finish the game you already have going first") {
  if (err instanceof CasinoError) return reply.status(err.status).send({ error: err.message });
  if (isUniqueViolation(err)) return reply.status(409).send({ error: unique });
  throw err;
}

const toEngine = (r: GameRow): CasinoRow => ({
  game: r.game as Game,
  status: r.status as RowStatus,
  stake: r.stake,
  userId: r.userId,
  opponentId: r.opponentId,
  state: JSON.parse(r.state) as CasinoState,
  deadlineAt: r.deadlineAt ? Date.parse(r.deadlineAt) : null,
});

/** The row columns a step writes. */
function rowWrite(step: Step, now: number) {
  return {
    status: step.status,
    state: JSON.stringify(step.state),
    deadlineAt: iso(step.deadlineAt),
    ...(step.opponentId ? { opponentId: step.opponentId } : {}),
    ...(finished(step.status)
      ? {
          payout: step.payouts.reduce((n, p) => n + p.amount, 0),
          winnerId: step.winnerId ?? null,
          settledAt: iso(now),
        }
      : {}),
  };
}

/** Debit first (a short balance throws and rolls everything back), then pay out. */
function applyMoney(tx: DbTx, step: Step, game: string, gameId: string): Delta[] {
  const deltas: Delta[] = [];
  if (step.debit) {
    const reason = `casino:bet:${game}`;
    if (!debitWrite(tx, step.debit.userId, step.debit.amount, reason, gameId))
      throw new CasinoError(402, "You don't have enough coins for that");
    deltas.push({ userId: step.debit.userId, delta: -step.debit.amount, reason });
  }
  for (const p of step.payouts) {
    const reason = `casino:${p.kind}:${game}`;
    ledgerWrite(tx, p.userId, p.amount, reason, gameId);
    deltas.push({ userId: p.userId, delta: p.amount, reason });
  }
  return deltas;
}

function liveMatches(tx: DbTx, userId: string): number {
  const row = tx
    .select({ n: sql<number>`count(*)` })
    .from(casinoGames)
    .where(
      and(
        LIVE,
        inArray(casinoGames.game, VERSUS),
        // Every live 1v1 row has a deadline. The range keeps this on the partial
        // casino_games_live_idx instead of scanning every settled game ever played.
        gt(casinoGames.deadlineAt, ""),
        or(eq(casinoGames.userId, userId), eq(casinoGames.opponentId, userId)),
      ),
    )
    .get();
  return row?.n ?? 0;
}

type Published = { room: string; messageId: number; casinoJson: string; deltas: Delta[] };
function publish(out: Published) {
  broadcast(out.room, { type: "casino", messageId: out.messageId, casinoJson: out.casinoJson });
  for (const d of out.deltas) announceDelta(d.userId, d.delta, d.reason);
}

const safely = (fn: () => void) => () => {
  try {
    fn();
  } catch (err) {
    console.error("[casino]", err);
  }
};

// ---------------------------------------------------------------- solo + 1v1

function startGame(room: string, me: User, cmd: CasinoCommand, target: User | null) {
  const now = Date.now();
  const gameId = randomUUID();
  return db.transaction((tx) => {
    if (VERSUS.includes(cmd.game) && liveMatches(tx, me.id) >= MAX_LIVE_MATCHES)
      throw new CasinoError(409, `You already have ${MAX_LIVE_MATCHES} matches going`);
    const step = startStep(cmd, me, now, target);
    if ("error" in step) throw new CasinoError(400, step.error);
    const deltas = applyMoney(tx, step, cmd.game, gameId);
    const row: CasinoRow = { game: cmd.game, status: step.status, stake: cmd.stake, userId: me.id, opponentId: null, state: step.state, deadlineAt: step.deadlineAt };
    // Empty text, like a /check card: the card is the message, and a text line above
    // it would just repeat the card's header.
    const message = tx
      .insert(messages)
      .values({ ...cherribotMessage(room, ""), casinoJson: JSON.stringify(cardJson(row)) })
      .returning()
      .get();
    tx.insert(casinoGames)
      .values({ id: gameId, game: cmd.game, room, messageId: message.id, userId: me.id, stake: cmd.stake, createdAt: iso(now)!, ...rowWrite(step, now) })
      .run();
    return { message, deltas };
  });
}

/** One step of a stored game; the sweeper's timeouts come through here too (actor null). */
function act(gameId: string, actor: User | null, input: ActInput) {
  const now = Date.now();
  return db.transaction((tx) => {
    const r = tx.select().from(casinoGames).where(eq(casinoGames.id, gameId)).get();
    if (!r) throw new CasinoError(404, "Game not found");
    const row = toEngine(r);
    // A click that lands after the deadline settles the timeout the sweeper hasn't got
    // to yet, so a late move can never beat the clock.
    const late = !!actor && !finished(r.status) && row.deadlineAt != null && row.deadlineAt <= now;
    const step = late ? actStep(row, null, { action: "timeout" }, now) : actStep(row, actor, input, now);
    if ("error" in step) throw new CasinoError(400, step.error);
    if (step.opponentId && step.status === "active" && liveMatches(tx, step.opponentId) >= MAX_LIVE_MATCHES)
      throw new CasinoError(409, `You already have ${MAX_LIVE_MATCHES} matches going`);
    const deltas = applyMoney(tx, step, r.game, r.id);
    // Compare-and-set on the exact state read above: a second click (or a second
    // process) that read the same row finds nothing to update and rolls back.
    const changed = tx
      .update(casinoGames)
      .set(rowWrite(step, now))
      .where(and(eq(casinoGames.id, r.id), eq(casinoGames.status, r.status), eq(casinoGames.state, r.state)))
      .returning({ id: casinoGames.id })
      .get();
    if (!changed) throw new CasinoError(409, "That game just changed, try again");
    let casinoJson: string;
    let view: Record<string, unknown> | null = null;
    if (r.game === "crash") {
      // Only orphaned crash bets get here (refunded); their round card is shared, so
      // it is voided rather than rebuilt from one bettor's row.
      const m = tx.select({ json: messages.casinoJson }).from(messages).where(eq(messages.id, r.messageId)).get();
      casinoJson = JSON.stringify({ ...JSON.parse(m?.json || "{}"), status: "void" });
    } else {
      const next: CasinoRow = { ...row, status: step.status, state: step.state, deadlineAt: step.deadlineAt, opponentId: step.opponentId ?? row.opponentId };
      casinoJson = JSON.stringify(cardJson(next));
      // Only the reply to the actor carries this; publish() never broadcasts it.
      if (actor) view = playerView(next, actor.id);
    }
    tx.update(messages).set({ casinoJson }).where(eq(messages.id, r.messageId)).run();
    return { room: r.room, messageId: r.messageId, casinoJson, deltas, late, view };
  });
}

// ---------------------------------------------------------------- crash

// Rounds live in memory; each bet is a casino_games row. The phase is always computed
// from the timestamps against Date.now(): Bun timers have starved for tens of seconds
// in prod, so no outcome depends on a timer firing on time. Timers only make the card
// update sooner; the sweeper and every cashout tick the round too, and a cashout after
// the bust time is refused however late the bust frame goes out.
type Round = CrashRound & {
  room: string;
  messageId: number;
  ids: Map<string, string>;
  settled: Set<string>;
  done: boolean;
  lastFlush: number;
  flushTimer: ReturnType<typeof setTimeout> | null;
};
const rounds = new Map<string, Round>();
const roundsByMessage = new Map<number, Round>();

function later(ms: number, fn: () => void) {
  setTimeout(safely(fn), Math.max(0, ms)).unref?.();
}

function flush(r: Round) {
  if (r.flushTimer) clearTimeout(r.flushTimer);
  r.flushTimer = null;
  r.lastFlush = Date.now();
  const casinoJson = JSON.stringify(crashCardJson(r, r.lastFlush));
  db.update(messages).set({ casinoJson }).where(eq(messages.id, r.messageId)).run();
  broadcast(r.room, { type: "casino", messageId: r.messageId, casinoJson });
}

/** Card writes and frames at most once a second; clients animate the curve locally. */
function touch(r: Round) {
  if (r.flushTimer) return;
  const wait = r.lastFlush + 1000 - Date.now();
  if (wait <= 0) return flush(r);
  r.flushTimer = setTimeout(safely(() => flush(r)), wait);
  r.flushTimer.unref?.();
}

function settleCrash(r: Round, results: [CrashBettor, number][], now: number) {
  const paid = new Set<string>();
  const deltas = db.transaction((tx) => {
    const out: Delta[] = [];
    for (const [b, mult] of results) {
      const id = r.ids.get(b.id)!;
      const payout = mult > 0 ? pay(b.bet, mult) : 0;
      const state = { ownerName: b.name, at: now, ...(b.auto ? { auto: b.auto } : {}), ...(mult > 0 ? { cash: mult } : {}), payout };
      const ok = tx
        .update(casinoGames)
        .set({ status: "settled", payout, state: JSON.stringify(state), deadlineAt: null, settledAt: iso(now) })
        .where(and(eq(casinoGames.id, id), eq(casinoGames.status, "active")))
        .returning({ id: casinoGames.id })
        .get();
      // Already refunded by the sweeper (the round outlived its row): nothing more is owed.
      if (!ok) continue;
      paid.add(b.id);
      if (payout) {
        ledgerWrite(tx, b.id, payout, "casino:pay:crash", id);
        out.push({ userId: b.id, delta: payout, reason: "casino:pay:crash" });
      }
    }
    return out;
  });
  for (const [b, mult] of results) {
    r.settled.add(b.id);
    if (mult > 0 && paid.has(b.id)) {
      b.cash = mult;
      b.payout = pay(b.bet, mult);
    }
  }
  for (const d of deltas) announceDelta(d.userId, d.delta, d.reason);
}

/** Idempotent: settles auto targets the curve has passed, and everything at the bust. */
function tickCrash(r: Round) {
  if (r.done) return;
  const now = Date.now();
  const results: [CrashBettor, number][] = [];
  for (const b of r.bettors) {
    if (r.settled.has(b.id)) continue;
    const mult = crashSettle(r, b.auto, now);
    if (mult !== null) results.push([b, mult]);
  }
  if (results.length) settleCrash(r, results, now);
  if (now < crashBustAt(r)) {
    if (results.length) touch(r);
    return;
  }
  r.done = true;
  if (rounds.get(r.room) === r) rounds.delete(r.room);
  roundsByMessage.delete(r.messageId);
  flush(r);
}

function crashBet(room: string, me: User, cmd: Extract<CasinoCommand, { game: "crash" }>) {
  const now = Date.now();
  const current = rounds.get(room);
  if (current) tickCrash(current);
  const joining = current && !current.done ? current : null;
  if (joining && now >= joining.bettingEndsAt)
    throw new CasinoError(409, "This round is already running, wait for the next one");
  if (joining?.ids.has(me.id)) throw new CasinoError(409, "You're already in this round");
  const r: Round = joining ?? {
    room,
    messageId: 0,
    ownerId: me.id,
    ownerName: me.username,
    at: now,
    bettingEndsAt: now + CRASH_BETTING_MS,
    crashPoint: crashPoint(unit()),
    bettors: [],
    ids: new Map(),
    settled: new Set(),
    done: false,
    lastFlush: now,
    flushTimer: null,
  };
  const bettor: CrashBettor = { id: me.id, name: me.username, bet: cmd.stake, ...(cmd.auto ? { auto: cmd.auto } : {}) };
  const gameId = randomUUID();
  const casinoJson = JSON.stringify(crashCardJson({ ...r, bettors: [...r.bettors, bettor] }, now));
  const { message, deltas } = db.transaction((tx) => {
    const step = startStep(cmd, me, now);
    if ("error" in step) throw new CasinoError(400, step.error);
    const deltas = applyMoney(tx, step, "crash", gameId);
    // A new round writes its card now; a join leaves the card to the debounced flush.
    const message = joining
      ? tx.select().from(messages).where(eq(messages.id, r.messageId)).get()
      : tx.insert(messages).values({ ...cherribotMessage(room, ""), casinoJson }).returning().get();
    if (!message) throw new CasinoError(409, "That round is gone, start a new one");
    tx.insert(casinoGames)
      .values({ id: gameId, game: "crash", room, messageId: message.id, userId: me.id, stake: cmd.stake, createdAt: iso(now)!, ...rowWrite(step, now), deadlineAt: iso(r.bettingEndsAt + CRASH_ROW_TTL_MS) })
      .run();
    return { message, deltas };
  });

  r.bettors.push(bettor);
  r.ids.set(me.id, gameId);
  if (!joining) {
    r.messageId = message.id;
    rounds.set(room, r);
    roundsByMessage.set(message.id, r);
    later(crashBustAt(r) - now + 50, () => tickCrash(r));
  } else touch(r);
  // Server-side only, so scheduling on the secret crash point leaks nothing.
  if (bettor.auto && bettor.auto <= r.crashPoint)
    later(r.bettingEndsAt + crashBustDelay(bettor.auto) - now + 20, () => tickCrash(r));
  return { message: { ...message, casinoJson }, deltas, joined: !!joining };
}

function crashCashout(r: Round, me: User, action: string): string {
  if (action !== "cashout") throw new CasinoError(400, "Unknown action");
  if (!r.ids.has(me.id)) throw new CasinoError(403, "You're not in this round");
  tickCrash(r);
  const b = r.bettors.find((x) => x.id === me.id)!;
  if (r.settled.has(me.id))
    throw new CasinoError(409, b.cash !== undefined ? "You already cashed out" : "Too late, it crashed");
  const now = Date.now();
  if (now < r.bettingEndsAt) throw new CasinoError(409, "The round hasn't started yet");
  settleCrash(r, [[b, crashSettle(r, b.auto, now, true) ?? 0]], now);
  touch(r);
  return JSON.stringify(crashCardJson(r, now));
}

// ---------------------------------------------------------------- sweeper

function timeout(id: string) {
  try {
    publish(act(id, null, { action: "timeout" }));
  } catch (err) {
    // A CasinoError here means a player settled it first: nothing to do.
    if (!(err instanceof CasinoError)) console.error("[casino] timeout failed", id, err);
  }
}

async function sweep() {
  for (const r of roundsByMessage.values()) safely(() => tickCrash(r))();
  const due = await db
    .select({ id: casinoGames.id })
    .from(casinoGames)
    .where(and(LIVE, lte(casinoGames.deadlineAt, iso(Date.now())!)))
    .limit(200);
  for (const { id } of due) timeout(id);
}

let sweeper: ReturnType<typeof setInterval> | null = null;

/** Chat process only (never ROLE=media): seeds #casino, refunds crash bets whose round
 * died with the previous process, and starts the sweeper. */
export async function startCasino() {
  if (sweeper) return;
  await ensureCherribot();
  const [{ next }] = await db
    .select({ next: sql<number>`coalesce(max(${channels.position}), -1) + 1` })
    .from(channels);
  // Staff turn the casino off by locking the channel or setting view roles, not by
  // deleting it: this seed puts it straight back on the next boot.
  await db
    .insert(channels)
    .values({ name: CASINO_CHANNEL, private: false, kind: "casino", position: next, createdBy: CHERRIBOT_ID, createdAt: iso(Date.now())! })
    .onConflictDoNothing();
  // No round survives a restart, so every live crash bet at boot is an orphan.
  const orphans = await db
    .select({ id: casinoGames.id })
    .from(casinoGames)
    .where(and(eq(casinoGames.game, "crash"), eq(casinoGames.status, "active")));
  for (const { id } of orphans) timeout(id);
  sweeper = setInterval(() => void sweep().catch((err) => console.error("[casino] sweep failed", err)), SWEEP_MS);
  sweeper.unref?.();
}

// ---------------------------------------------------------------- routes

async function findOpponent(meId: string, username: string): Promise<{ user: User } | { status: number; error: string }> {
  const [u] = await db
    .select({ id: users.id, username: users.username })
    .from(users)
    .where(eq(users.username, username))
    .limit(1);
  if (!u || u.id === DELETED_USER_ID || (await deletionPending(u.id)))
    return { status: 404, error: `Couldn't find @${username}` };
  if (u.id === meId) return { status: 400, error: "You can't challenge yourself" };
  if (u.id === CHERRIBOT_ID) return { status: 400, error: "Cherribot doesn't play for coins" };
  // Vague on purpose, like friend requests: it never says who blocked whom.
  if (await isBlockedEither(meId, u.id)) return { status: 403, error: "You can't challenge this user" };
  return { user: u };
}

/** Ban check and channel visibility only: a lock or a timeout that lands mid-game must
 * not force a forfeit, so moves don't take the full post gate. */
async function lightGate(
  me: { id: string },
  req: FastifyRequest,
  room: string,
): Promise<{ status: number; body: Record<string, unknown> } | null> {
  const banned = await checkChatAccess(me.id, req);
  if (banned) return { status: 403, body: { error: "You are banned from chat", reason: banned.reason } };
  if (!(await canViewChannel(me.id, await getEffectivePermissions(me), room)))
    return { status: 404, body: { error: "Game not found" } };
  return null;
}

export async function casinoRoutes(fastify: FastifyInstance) {
  fastify.post(
    "/api/casino/command",
    { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const me = await getUserFromAccessToken(req);
      if (!me) return reply.status(401).send({ error: "Unauthorized" });
      const body = (req.body ?? {}) as { room?: unknown; text?: unknown };
      const cmd = parseCasinoCommand(String(body.text ?? ""));
      if ("error" in cmd) return reply.status(400).send({ error: cmd.error });

      const gate = await chatPostGate(me, req, String(body.room ?? ""));
      if ("error" in gate) return reply.status(gate.error.status).send(gate.error.body);
      if (gate.channel.kind !== "casino")
        return reply.status(403).send({ error: "Casino games only work in #casino" });
      const room = gate.channel.name;
      const user: User = { id: me.id, username: me.username };

      let target: User | null = null;
      if ("target" in cmd && typeof cmd.target === "string") {
        const found = await findOpponent(me.id, cmd.target);
        if ("error" in found) return reply.status(found.status).send({ error: found.error });
        target = found.user;
      }
      const refused = VERSUS.includes(cmd.game)
        ? await coinMoveRefused(me.id, target ? [target.id] : [], "versus", cmd.stake)
        : await newAccountBetRefused(me.id, cmd.stake);
      if (refused) return reply.status(403).send({ error: refused });
      await ensureCherribot();

      try {
        if (cmd.game === "crash") {
          const out = crashBet(room, user, cmd);
          for (const d of out.deltas) announceDelta(d.userId, d.delta, d.reason);
          if (!out.joined) {
            broadcast(room, out.message);
            queueChannelActivity(room);
          }
          return reply.send(out.message);
        }
        const out = startGame(room, user, cmd, target);
        broadcast(room, out.message);
        for (const d of out.deltas) announceDelta(d.userId, d.delta, d.reason);
        queueChannelActivity(room);
        return reply.send(out.message);
      } catch (err) {
        return fail(reply, err, cmd.game === "crash" ? "You already have a crash bet riding" : undefined);
      }
    },
  );

  // 240, not 120: a minesweeper race is a click (or a flag) a second or faster, and a
  // player throttled mid-race loses on the idle clock.
  fastify.post(
    "/api/casino/messages/:id/action",
    { config: { rateLimit: { max: 240, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const me = await getUserFromAccessToken(req);
      if (!me) return reply.status(401).send({ error: "Unauthorized" });
      const messageId = Number((req.params as { id: string }).id);
      if (!Number.isInteger(messageId)) return reply.status(400).send({ error: "Invalid message" });
      const body = (req.body ?? {}) as { action?: unknown; index?: unknown; pick?: unknown };
      const input: ActInput = {
        action: String(body.action ?? ""),
        ...(typeof body.index === "number" ? { index: body.index } : {}),
        ...(typeof body.pick === "string" ? { pick: body.pick } : {}),
      };
      const user: User = { id: me.id, username: me.username };

      const round = roundsByMessage.get(messageId);
      if (round) {
        const denied = await lightGate(me, req, round.room);
        if (denied) return reply.status(denied.status).send(denied.body);
        try {
          return reply.send({ casinoJson: crashCashout(round, user, input.action) });
        } catch (err) {
          return fail(reply, err);
        }
      }

      const [row] = await db
        .select({ id: casinoGames.id, game: casinoGames.game, room: casinoGames.room, userId: casinoGames.userId, stake: casinoGames.stake })
        .from(casinoGames)
        .where(eq(casinoGames.messageId, messageId))
        .limit(1);
      if (!row) return reply.status(404).send({ error: "Game not found" });
      if (row.game === "crash") return reply.status(409).send({ error: "Round is over" });

      // Accepting puts new money on the table, so it takes the full post gate and the
      // block check. Anything else only needs the light one.
      if (input.action === "accept") {
        const gate = await chatPostGate(me, req, row.room);
        if ("error" in gate) return reply.status(gate.error.status).send(gate.error.body);
        if (await isBlockedEither(me.id, row.userId))
          return reply.status(403).send({ error: "You can't play this user" });
        const refused = await coinMoveRefused(me.id, [row.userId], "versus", row.stake);
        if (refused) return reply.status(403).send({ error: refused });
      } else {
        const denied = await lightGate(me, req, row.room);
        if (denied) return reply.status(denied.status).send(denied.body);
      }

      try {
        const out = act(row.id, user, input);
        publish(out);
        const view = out.view ? { view: out.view } : {};
        if (out.late) return reply.status(409).send({ error: "Time's up", casinoJson: out.casinoJson, ...view });
        return reply.send({ casinoJson: out.casinoJson, ...view });
      } catch (err) {
        return fail(reply, err);
      }
    },
  );

  // A minesweeper player's own board after a reload, or when the challenger's card
  // flips to playing on someone else's accept. Never anyone else's while it is live.
  fastify.get(
    "/api/casino/messages/:id/view",
    { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const me = await requireActor(req, reply);
      if (!me) return;
      const messageId = Number((req.params as { id: string }).id);
      if (!Number.isInteger(messageId)) return reply.status(400).send({ error: "Invalid message" });
      const [r] = await db.select().from(casinoGames).where(eq(casinoGames.messageId, messageId)).limit(1);
      if (!r || r.game !== "ms") return reply.status(404).send({ error: "Game not found" });
      const denied = await lightGate(me, req, r.room);
      if (denied) return reply.status(denied.status).send(denied.body);
      const view = playerView(toEngine(r), me.id);
      if (!view) return reply.status(403).send({ error: "You're not in this game" });
      return reply.send({ view });
    },
  );

  fastify.get(
    "/api/casino/stats/:userId",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const me = await requireActor(req, reply);
      if (!me) return;
      const userId = String((req.params as { userId?: string }).userId ?? "").trim();
      if (!userId || userId.length > MAX_USER_ID_LEN) return reply.status(400).send({ error: "Invalid user" });
      const [u] = await db.select({ id: users.id, username: users.username }).from(users).where(eq(users.id, userId)).limit(1);
      if (!u || u.id === DELETED_USER_ID) return reply.status(404).send({ error: "User not found" });
      // The ledger's (user_id, created_at) index narrows this to one player's rows; the
      // join drops games still running and voided ones (refunded challenges, crash orphans).
      const rows = await db.all<StatRow>(sql`
        SELECT g.game AS game, s.net AS net
        FROM (
          SELECT ref_id, SUM(delta) AS net FROM coin_ledger
          WHERE user_id = ${u.id} AND reason LIKE 'casino:%' AND ref_id IS NOT NULL
          GROUP BY ref_id
        ) s
        JOIN casino_games g ON g.id = s.ref_id
        WHERE g.status = 'settled'
      `);
      return reply.send({ userId: u.id, username: u.username, ...summarizeStats(rows) });
    },
  );
}
