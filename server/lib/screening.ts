import type { FastifyBaseLogger, FastifyRequest } from "fastify";
import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "../data/db";
import { riskEvents, users } from "../data/schema";
import { getTokenFromHeader, tokenDid } from "./auth";
import { isWall } from "./automod";
import { hasSuspicionSignal } from "./contentFilter";
import { classifyWatched } from "./contentFilterAi";
import { alertOps } from "./errors";
import { moderateTextOmni } from "./imageModeration";
import {
  activeDeviceNetBlock,
  activeIpBan,
  IP_BAN_MESSAGE,
  isWatched,
  recordRiskEvent,
  watchAccount,
  type RiskEventInput,
} from "./intelligence";
import { blockedLinkHosts } from "./linkAllow";
import { withoutMentionedNames } from "./mentions";
import { automodTimeout, banAccount, CHERRIBOT_ACTOR } from "./modActions";
import { formatDuration } from "./modNotices";
import { can, MODERATOR_PERMISSIONS } from "./permissions";
import { realClientIp } from "./request-ip";
import { getLockdown, type Lockdown } from "./siteSettings";
import { findSlur, type SlurHit } from "./slurGuard";
import { isProbation } from "./trust";
import { DEFAULT_FILTER_MESSAGE } from "./wordFilter";

// Text screening for the accounts most likely to be a banned person back:
// watched ones (linked to a banned account) and new ones (probation). Staff
// pass untouched, and everyone else meets only the slur check's timeout for a
// slur nothing innocent explains. Every message from them goes through
// omni-moderation (free), and only what omni scores sexual or hateful goes on
// to the model, which costs tokens. A model block is a strike, and strikes time
// the account out for longer each time. False positives are the worst outcome,
// so only a disguised slur, a second plain n-word, a slur in a new account's
// first day, or a confident model verdict that omni-moderation backs up on a
// watched account (or a new one already struck) bans, and every ban goes
// through the kill switch and the breaker below.

export type ScreenUser = {
  id: string;
  username: string;
  createdAt: string;
  watchedUntil: string | null;
  trustOverride: string | null;
  deviceBanExempt?: boolean;
};

export type ScreenCtx = {
  room: string;
  path: "send" | "edit" | "caption" | "bot";
  req: FastifyRequest;
  log: FastifyBaseLogger;
};

/** `reason` and `until` ride along on a ban so the body matches the one chat
 * sends a banned account, which is what puts the client on its ban screen,
 * and on a timeout as chat sends a timed-out account. */
export type ScreenRefusal = {
  status: number;
  body: { error: string; code: string; reason?: string; until?: string | null };
};

type OmniLine = { sexual: number; minors: number; hate: number };

/** omni-moderation scores that send a message on to the model. Measured on
 * prod (2026-10-16), a new account's sexual-abuse message scored sexual 0.56,
 * minors 0.20, "send pics of ur body rn" 0.38 and "cuz i used to be gay and i
 * got touched" 0.40 (the model allows that one). A new account had a higher
 * line than a watched one until 2026-10-22, when evaders on fresh accounts
 * got past it. Hate is read since then too, for slur spam the slur check's
 * list cannot spell; its lines are a first guess, to be tuned from the
 * omni_high rows. Harassment is not read at all: plain insults score ~0.87
 * there. A watched account is the likelier evader, so its hate line is lower. */
export const ESCALATE_PROBATION: OmniLine = { sexual: 0.2, minors: 0.1, hate: 0.4 };
export const ESCALATE_WATCHED: OmniLine = { sexual: 0.2, minors: 0.1, hate: 0.3 };
/** Slang omni scores near zero (prod, 2026-10-16: "my dih is bigger than urs"
 * sexual 0.003, "ur mom got that fat ahh id hit" 0.01), so a hit here goes to
 * the model whatever omni said, on top of the chat filter's own word list. The
 * model still decides: a term costs a call on every new account's message that
 * has it, never a refusal, so only words with almost no innocent use go here. */
const SLANG_RE =
  /\b(?:dih+|d1ck|dik|dck|peen|cooch(?:ie)?|bussy|cum(?:s|ming|med)?|nutt(?:ed|ing)|molest\w*)\b|\b(?:i'?d|i\s+would)\s+(?:hit|smash|tap)\b/i;
/** The same for hate: omni scores slogans and Nazi references near zero
 * (prod, 2026-10-22: "heil hitler" hate 0.001, "WHITE POWER 1488" 0.008,
 * "RACISM WILL NEVER DIE" 0.12), while the model blocks them. History talk
 * holds these words too, which the model lets through: a hit costs a call,
 * never a refusal. */
const HATE_RE =
  /\b(?:h[i1!|]tl[e3]r|heil|(?:neo-?)?nazis?|swastikas?|kkk|ku\s*klux|1488|14\s*\/?\s*88|(?:14|fourteen)\s+words|white\s+(?:power|pride|genocide|supremac\w*)|racism)\b|[卐卍]/i;
/** A model block at or above this confidence refuses the message and is a
 * strike; below it the message goes through. 0.6 until 2026-10-22. */
export const BLOCK_CONFIDENCE = 0.5;
/** A watched account's block bans only at or above this confidence, and only
 * when omni-moderation agrees this far on the same thing (BAN_OMNI). A new
 * account's does too once it already has a strike in STRIKE_HOURS: one
 * confident mistake on a borderline message is a timeout, a second is someone
 * who came to do it. */
export const AUTOBAN_CONFIDENCE = 0.85;
export const BAN_OMNI: OmniLine = { sexual: 0.5, minors: 0.2, hate: 0.7 };
/** With no answer from the model, omni alone decides: this far is a strike,
 * FALLBACK_REFUSE a refusal without one, anything less goes through. The
 * model is a reasoning one and times out on the hardest messages (58 watched
 * checks in a day), which are exactly the ones that must not slip past. */
export const FALLBACK_STRIKE: OmniLine = { sexual: 0.85, minors: 0.5, hate: 0.9 };
export const FALLBACK_REFUSE: OmniLine = { sexual: 0.6, minors: 0.3, hate: 0.7 };
/** Strikes count over this many hours, and the nth one in it times the
 * account out for STRIKE_TIMEOUT_MINUTES[n - 1] (the last one from there on):
 * 15 minutes, 2 hours, 24 hours, 7 days. */
export const STRIKE_HOURS = 24;
export const STRIKE_TIMEOUT_MINUTES = [15, 120, 24 * 60, 7 * 24 * 60];
export const SCREEN_WATCH_DAYS = 14;
/** A plain n-word from a probation account bans when it already had one
 * refused this long ago or less. A plain copy of the word anywhere in a
 * message makes a disguised one read as plain, so without a second strike an
 * evader would only need to add one. */
export const SLUR_STRIKE_HOURS = 72;
// Only a root with no innocent plain spelling gets a second strike, a watch or
// a timeout for a plain one. Every other family is also a name, a word in
// another language or an everyday object (see the refused-not-banned cases in
// slurGuard.test.ts), which a child can type twice in three days, and a watch
// lowers the line at which omni sends every message after it to the model.
const STRIKE_ROOTS = new Set(["n-word"]);
/** A slur of a STRIKE_ROOTS family, or any slur disguised on purpose, times
 * out an account it does not ban for this long, whatever the account's age. */
export const SLUR_MUTE_MINUTES = 24 * 60;
/** An account younger than this is banned instead, for such a slur or for any
 * second slur: an account made to say it has nothing to lose to a timeout.
 * Ten minutes until 2026-10-22, when evaders learned to wait that out. */
export const NEW_ACCOUNT_SLUR_MINUTES = 24 * 60;
/** A brand-new account's first chat wall (see isWall) times it out this long;
 * its second bans. Longer than the 10 minute spam timeout, since a wall is
 * built on purpose rather than typed too fast, and shorter than the day a slur
 * costs, since a zalgo or "aaaa" generator is something a kid finds funny. */
export const WALL_TIMEOUT_MINUTES = 60;
/** The breaker: this many people autobanned in an hour and bans stop until
 * it clears, since it means the model or the slur list is misfiring at
 * scale. */
export const BREAKER_MAX_AUTOBANS_PER_HOUR = 8;
// A ban this process started for an account holds back further ones this
// long: messages sent together are screened together, and only the first may
// ban (banAccount posts a notice and an audit row each time).
const BAN_GUARD_MS = 10 * 60_000;

export const SCREENED_ERROR = "That message isn't allowed.";
export const PROBATION_LINKS_ERROR = "New accounts can't post links yet.";
const BANNED_ERROR = "You are banned from chat";

const SLUR_BAN_NEW = "Automatic: disguised slur from a new account";
const SLUR_BAN_WATCHED = "Automatic: disguised slur from an account linked to a banned one";
const SLUR_REPEAT_BAN = "Automatic: repeated slur from a new account";
const SLUR_BAN_BRAND_NEW = "Automatic: slur from a brand-new account";
const SLUR_SPAM_BAN = "Automatic: slur spam from a brand-new account";
export const WALL_BAN_REASON = "Automatic: chat walls from a brand-new account";
export const WALL_TIMEOUT_REASON = "Posting a chat wall";
export const WALL_ERROR = "That message is too tall for chat.";
export const SLUR_TIMEOUT_REASON = "Using a slur";
export const LLM_BAN_REASON = "Automatic: sexual content from an account linked to a banned one";
export const LLM_BAN_REASON_NEW = "Automatic: repeated sexual content from a new account";
export const TIMEOUT_REASON_NEW = "Sexual content from a new account";
export const TIMEOUT_REASON_WATCHED = "Sexual content from a watched account";
const REASONS = {
  sexual: {
    says: "sexual content",
    timeout: { watched: TIMEOUT_REASON_WATCHED, new: TIMEOUT_REASON_NEW },
    ban: { watched: LLM_BAN_REASON, new: LLM_BAN_REASON_NEW },
  },
  hate: {
    says: "hate speech",
    timeout: { watched: "Hate speech from a watched account", new: "Hate speech from a new account" },
    ban: {
      watched: "Automatic: hate speech from an account linked to a banned one",
      new: "Automatic: repeated hate speech from a new account",
    },
  },
};
type Topic = keyof typeof REASONS;

const HOUR_MS = 3_600_000;
const EXCERPT = 300;
const PERMANENT = new Date("9999-12-31").toISOString();

/* ----------------------------------------------------------- the breaker -- */

// Keyed by account and kept in time order (an update moves the entry to the
// end), so one account banned twice is not two misfires. Per-process: a
// restart closes the breaker, which is fine at one chat process.
const autobanned = new Map<string, { at: number }>();
let lastBreakerAlert = 0;

function breakerOpen(now = Date.now()): boolean {
  for (const [userId, { at }] of autobanned) {
    if (now - at <= HOUR_MS) break;
    autobanned.delete(userId);
  }
  const open = autobanned.size >= BREAKER_MAX_AUTOBANS_PER_HOUR;
  if (open && now - lastBreakerAlert >= HOUR_MS) {
    lastBreakerAlert = now;
    alertOps(
      "Automatic bans paused",
      `${autobanned.size} accounts autobanned in the last hour. Messages are refused instead until this clears.`,
    );
  }
  return open;
}

/** Why an autoban may not happen right now, or null when it may. An account
 * staff exempted (an undone autoban sets it) is never banned again by this:
 * whatever fooled the check once would do it again. */
function banHeld(user: ScreenUser, lockdown: Lockdown): string | null {
  if (!lockdown.automodEnabled) return "automod off";
  if (user.deviceBanExempt) return "exempt";
  if (breakerOpen()) return "bans paused";
  return null;
}

/* ---------------------------------------------------------------- events -- */

// A request without headers (a test, an internal call) has neither.
function clientIp(ctx: ScreenCtx): string | null {
  try {
    return realClientIp(ctx.req);
  } catch {
    return null;
  }
}

function who(user: ScreenUser, ctx: ScreenCtx): Pick<RiskEventInput, "userId" | "username" | "did" | "ip"> {
  let did: string | null = null;
  try {
    did = tokenDid(getTokenFromHeader(ctx.req?.headers?.authorization as string | undefined));
  } catch {
    // As clientIp.
  }
  return { userId: user.id, username: user.username, did, ip: clientIp(ctx) };
}

// One "couldn't check" row per person a minute: an outage would otherwise
// write one for every retry.
const unavailableAt = new Map<string, number>();

async function flagUnavailable(user: ScreenUser, ctx: ScreenCtx, enforced: boolean, text: string): Promise<void> {
  const now = Date.now();
  if (now - (unavailableAt.get(user.id) ?? 0) < 60_000) return;
  if (unavailableAt.size > 5_000) unavailableAt.clear();
  unavailableAt.set(user.id, now);
  await recordRiskEvent({
    ...who(user, ctx),
    event: "text_flag",
    action: "log",
    enforced,
    signals: ["check_unavailable"],
    detail: { kind: "llm", excerpt: text.slice(0, EXCERPT), reason: "unavailable", room: ctx.room },
  });
}

// Same throttle for the closed-network refusal, which is otherwise the one
// refusal here that leaves no row: staff saw an account that could not post
// and nothing in its dossier saying why.
const closedAt = new Map<string, number>();

async function noteClosedNetwork(
  user: ScreenUser,
  ctx: ScreenCtx,
  text: string,
  until: string,
  signal: "ip_banned" | "ip_hw_banned" | "banned_device" = "ip_banned",
): Promise<void> {
  const now = Date.now();
  if (now - (closedAt.get(user.id) ?? 0) < 60_000) return;
  if (closedAt.size > 5_000) closedAt.clear();
  closedAt.set(user.id, now);
  await recordRiskEvent({
    ...who(user, ctx),
    event: "text_block",
    action: "block",
    enforced: true,
    signals: [signal],
    detail: { kind: "network", excerpt: text.slice(0, EXCERPT), reason: `network closed until ${until}`, room: ctx.room },
  });
}

function bannedRefusal(reason: string, until: string | null): ScreenRefusal {
  return { status: 403, body: { error: BANNED_ERROR, code: "banned", reason, until } };
}

// userId → a ban this process started for it, while it runs and for
// BAN_GUARD_MS after.
const banGuard = new Map<string, { expires: number; done: boolean; reason: string }>();

async function currentBan(userId: string): Promise<{ until: string; reason: string | null } | null> {
  const [u] = await db
    .select({ until: users.chatBannedUntil, reason: users.banReason })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return u?.until && new Date(u.until).getTime() > Date.now() ? { until: u.until, reason: u.reason } : null;
}

async function autoban(
  user: ScreenUser,
  ctx: ScreenCtx,
  d: { kind: "slur" | "llm" | "wall"; reason: string; banReason: string; excerpt: string; root?: string; confidence?: number },
): Promise<ScreenRefusal> {
  // Checked and set before the first await, so messages screened together
  // ban once. A hit neither bans nor counts toward the breaker.
  const prior = banGuard.get(user.id);
  if (prior && prior.expires > Date.now()) {
    if (!prior.done) return bannedRefusal(prior.reason, PERMANENT);
    // Finished: still banned, or unbanned by hand since and fair game again.
    const ban = await currentBan(user.id);
    if (ban) return bannedRefusal(ban.reason ?? prior.reason, ban.until);
    // Another message may have started a ban during that read.
    const latest = banGuard.get(user.id);
    if (latest && !latest.done) return bannedRefusal(latest.reason, PERMANENT);
  }
  const guard = { expires: Date.now() + BAN_GUARD_MS, done: false, reason: d.banReason };
  banGuard.set(user.id, guard);
  if (banGuard.size > 5_000)
    for (const [id, g] of banGuard) if (g.done && g.expires <= Date.now()) banGuard.delete(id);
  autobanned.delete(user.id);
  autobanned.set(user.id, { at: Date.now() });
  let result: Awaited<ReturnType<typeof banAccount>>;
  try {
    // Permanent and appealable. banAccount bans the devices and watches the
    // links itself.
    result = await banAccount(CHERRIBOT_ACTOR, user.id, {
      days: 0,
      reason: d.banReason,
      noAppeal: false,
      room: ctx.room,
    });
  } catch (err) {
    // Not banned, so the next message may try again.
    banGuard.delete(user.id);
    throw err;
  }
  guard.done = true;
  await recordRiskEvent({
    ...who(user, ctx),
    event: "autoban",
    action: "ban",
    enforced: true,
    signals: [`autoban_${d.kind}`],
    detail: {
      kind: d.kind,
      excerpt: d.excerpt.slice(0, EXCERPT),
      reason: d.reason,
      ...(d.root ? { root: d.root } : {}),
      // Exactly the device bans this ban placed, not every one ever sourced
      // from the account.
      bans: result.deviceKeys,
      room: ctx.room,
      ...(d.confidence !== undefined ? { confidence: d.confidence } : {}),
    },
  });
  return bannedRefusal(d.banReason, result.until);
}

/* ------------------------------------------------------------ the checks -- */

type Subject = { watched: boolean; probation: boolean };

function subjectOf(user: ScreenUser, perms: number, text: string): Subject | null {
  if (!text || !text.trim() || can(perms, MODERATOR_PERMISSIONS)) return null;
  // Exempt means staff vouched for the account: never watched again.
  const watched = isWatched(user.watchedUntil) && !user.deviceBanExempt;
  const probation = isProbation(user.createdAt, perms, user.trustOverride);
  return watched || probation ? { watched, probation } : null;
}

/** A probation account inside its first NEW_ACCOUNT_SLUR_MINUTES. A missing or
 * unreadable creation date is a NaN age, which compares false: not new. */
function isBrandNew(user: ScreenUser, probation: boolean): boolean {
  return probation && Date.now() - new Date(user.createdAt).getTime() < NEW_ACCOUNT_SLUR_MINUTES * 60_000;
}

/** Whether this account had a slur of this root (of any, without one), or a
 * wall, refused in the last SLUR_STRIKE_HOURS. Bounded by the (user_id, at)
 * index. */
async function hadRefused(userId: string, kind: "slur" | "wall", root?: string, now = Date.now()): Promise<boolean> {
  const since = new Date(now - SLUR_STRIKE_HOURS * HOUR_MS).toISOString();
  const [row] = await db
    .select({ id: riskEvents.id })
    .from(riskEvents)
    .where(
      and(
        eq(riskEvents.userId, userId),
        gte(riskEvents.at, since),
        eq(riskEvents.event, "text_block"),
        sql`json_extract(${riskEvents.detail}, '$.kind') = ${kind}`,
        root === undefined ? undefined : sql`json_extract(${riskEvents.detail}, '$.root') = ${root}`,
      ),
    )
    .limit(1);
  return !!row;
}

/** `subject` is null for an account screening otherwise leaves alone, which
 * only a slur of a STRIKE_ROOTS family or a disguised one gets this far for. */
async function slurCheck(
  user: ScreenUser,
  subject: Subject | null,
  hit: SlurHit,
  ctx: ScreenCtx,
  lockdown: Lockdown,
): Promise<ScreenRefusal | null> {
  const timeoutWorthy = hit.obfuscated || STRIKE_ROOTS.has(hit.root);
  const probation = !!subject?.probation;
  const brandNew = isBrandNew(user, probation);
  const repeat =
    !hit.obfuscated && probation && STRIKE_ROOTS.has(hit.root) && (await hadRefused(user.id, "slur", hit.root));
  // SLUR_STRIKE_HOURS reaches back past a brand-new account's creation, so
  // this is any slur refused in its life.
  const spam = brandNew && !timeoutWorthy && (await hadRefused(user.id, "slur"));
  const banWorthy = !!subject && (hit.obfuscated || repeat || (brandNew && timeoutWorthy) || spam);
  let reason = "slur";
  if (banWorthy) {
    let why = "slur from a brand-new account";
    let banReason = SLUR_BAN_BRAND_NEW;
    if (hit.obfuscated) [why, banReason] = ["disguised slur", probation ? SLUR_BAN_NEW : SLUR_BAN_WATCHED];
    else if (repeat) [why, banReason] = ["repeated slur", SLUR_REPEAT_BAN];
    else if (spam) [why, banReason] = ["slur spam", SLUR_SPAM_BAN];
    let held = banHeld(user, lockdown);
    if (!held)
      try {
        return await autoban(user, ctx, { kind: "slur", reason: banReason, banReason, excerpt: hit.sample, root: hit.root });
      } catch (err) {
        ctx.log.error({ err: String(err) }, "screening: slur autoban failed, refusing instead");
        held = "ban failed";
      }
    reason = `${why}, not banned: ${held}`;
  }
  let timedOut = false;
  // A held ban falls back to the timeout, which answers to the automod switch
  // like every CherriBot timeout.
  if (timeoutWorthy || banWorthy) {
    if (!lockdown.automodEnabled) reason += "; not timed out: automod off";
    else
      try {
        await automodTimeout(user.id, SLUR_TIMEOUT_REASON, ctx.room || null, SLUR_MUTE_MINUTES);
        timedOut = true;
      } catch (err) {
        ctx.log.error({ err: String(err) }, "screening: slur timeout failed, refusing instead");
        reason += "; not timed out: timeout failed";
      }
  }
  // Always enforced, whatever risk_mode says: only the kill switch, the
  // breaker or an exemption turns a ban into this refusal.
  if (subject && timeoutWorthy)
    await watchAccount(
      user.id,
      {
        label: subject.probation ? "Slur from a new account" : "Slur from a watched account",
        linkedUserIds: [],
        signals: [hit.obfuscated ? "slur_obfuscated" : "slur_plain"],
      },
      SCREEN_WATCH_DAYS,
    );
  await recordRiskEvent({
    ...who(user, ctx),
    event: "text_block",
    action: "block",
    enforced: true,
    signals: ["slur"],
    detail: {
      kind: "slur",
      excerpt: hit.sample,
      reason,
      root: hit.root,
      room: ctx.room,
      ...(timeoutWorthy || banWorthy ? { timeout: timedOut ? SLUR_MUTE_MINUTES : null } : {}),
    },
  });
  return {
    status: 400,
    body: { error: lockdown.wordFilterMessage ?? DEFAULT_FILTER_MESSAGE, code: "word_filter" },
  };
}

type Omni = NonNullable<Awaited<ReturnType<typeof moderateTextOmni>>>;

const overSexual = (omni: Omni, line: OmniLine) => omni.sexual >= line.sexual || omni.minors >= line.minors;
const over = (omni: Omni, line: OmniLine) => overSexual(omni, line) || omni.hate >= line.hate;

/** Strikes in the last STRIKE_HOURS, counting only rows of the same mode, so
 * log mode's would-be strikes never shorten the ladder once it enforces.
 * Bounded by the (user_id, at) index. */
async function countStrikes(userId: string, enforced: boolean, now = Date.now()): Promise<number> {
  const since = new Date(now - STRIKE_HOURS * HOUR_MS).toISOString();
  const [row] = await db
    .select({ n: sql<number>`count(*)` })
    .from(riskEvents)
    .where(
      and(
        eq(riskEvents.userId, userId),
        gte(riskEvents.at, since),
        eq(riskEvents.event, "text_block"),
        eq(riskEvents.enforced, enforced),
        sql`json_extract(${riskEvents.detail}, '$.strike') = 1`,
      ),
    );
  return Number(row?.n) || 0;
}

export function strikeTimeoutMinutes(strike: number): number {
  return STRIKE_TIMEOUT_MINUTES[Math.min(Math.max(strike, 1), STRIKE_TIMEOUT_MINUTES.length) - 1];
}

/** Refuses a message, and on a strike times the account out for the next
 * step of the ladder. In log mode it only records, with `wouldTimeout`. */
async function refuse(
  user: ScreenUser,
  subject: Subject,
  ctx: ScreenCtx,
  lockdown: Lockdown,
  enforce: boolean,
  d: {
    kind: "llm" | "omni";
    topic: Topic;
    signal: string;
    excerpt: string;
    reason: string;
    confidence: number;
    strike: boolean;
  },
): Promise<ScreenRefusal | null> {
  // ponytail: counted before this strike is written, so messages screened
  // together can land on the same step. The first timeout stops the rest at
  // chat's own timeout check, so it never matters past one burst.
  const minutes = d.strike ? strikeTimeoutMinutes((await countStrikes(user.id, enforce)) + 1) : 0;
  const timeoutReason = REASONS[d.topic].timeout[subject.watched ? "watched" : "new"];
  let reason = d.reason;
  let until: string | null = null;
  if (enforce && d.strike) {
    // Every CherriBot timeout answers to the automod switch, the spam ones too.
    if (!lockdown.automodEnabled) reason += "; not timed out: automod off";
    else
      try {
        until = await automodTimeout(user.id, timeoutReason, ctx.room || null, minutes);
      } catch (err) {
        ctx.log.error({ err: String(err) }, "screening: timeout failed, refusing instead");
        reason += "; not timed out: timeout failed";
      }
  }
  await recordRiskEvent({
    ...who(user, ctx),
    event: "text_block",
    action: "block",
    enforced: enforce,
    signals: [d.signal],
    detail: {
      kind: d.kind,
      excerpt: d.excerpt,
      reason,
      confidence: d.confidence,
      room: ctx.room,
      ...(d.strike ? { strike: true, ...(enforce ? { timeout: until ? minutes : null } : { wouldTimeout: minutes }) } : {}),
    },
  });
  if (!enforce) return null;
  if (until)
    return {
      status: 403,
      body: {
        error: `You've been timed out for ${formatDuration(minutes)}: ${REASONS[d.topic].says} isn't allowed.`,
        code: "timed_out",
        reason: timeoutReason,
        until,
      },
    };
  return { status: 400, body: { error: SCREENED_ERROR, code: "screened" } };
}

/** The one check for watched and probation accounts: omni first, the model
 * only on what omni scores past the account's line. */
async function contentCheck(
  user: ScreenUser,
  subject: Subject,
  text: string,
  ctx: ScreenCtx,
  lockdown: Lockdown,
  enforce: boolean,
): Promise<ScreenRefusal | null> {
  // What is judged, as opposed to `text`, which is what the record keeps.
  const judged = await withoutMentionedNames(text);
  const omni = await moderateTextOmni(judged);
  // No answer from omni is an allow: the model alone never reads anyone.
  if (!omni) return null;
  const line = subject.watched ? ESCALATE_WATCHED : ESCALATE_PROBATION;
  if (!over(omni, line) && !hasSuspicionSignal(judged) && !SLANG_RE.test(judged) && !HATE_RE.test(judged)) return null;
  const excerpt = text.slice(0, EXCERPT);
  const scores = `sexual ${omni.sexual.toFixed(2)}, minors ${omni.minors.toFixed(2)}, hate ${omni.hate.toFixed(2)}`;
  const peak = Math.max(omni.sexual, omni.minors, omni.hate);
  const v = await classifyWatched(judged);
  if (v === "unavailable") {
    await flagUnavailable(user, ctx, enforce, text);
    if (!over(omni, FALLBACK_REFUSE)) return null;
    return refuse(user, subject, ctx, lockdown, enforce, {
      kind: "omni",
      topic: overSexual(omni, FALLBACK_REFUSE) ? "sexual" : "hate",
      signal: "omni_fallback",
      excerpt,
      reason: `model unavailable; ${scores}`,
      confidence: peak,
      strike: over(omni, FALLBACK_STRIKE),
    });
  }
  if (!v.block || v.confidence < BLOCK_CONFIDENCE) {
    // Kept for tuning the omni lines: omni was worried, the model wasn't.
    await recordRiskEvent({
      ...who(user, ctx),
      event: "text_flag",
      action: "log",
      enforced: enforce,
      signals: ["omni_high"],
      detail: {
        kind: "omni",
        excerpt,
        reason: `${scores}; model allowed${v.block ? ` at ${v.confidence.toFixed(2)}` : ""}`,
        confidence: peak,
        room: ctx.room,
      },
    });
    return null;
  }
  const topic: Topic = v.kind === "hate_speech" ? "hate" : "sexual";
  const signal = subject.watched ? `watch_${v.kind ?? "sexual_content"}` : `probation_${topic}`;
  // The ban takes a second, independent signal on the same thing: one
  // model's confident mistake on a borderline message must not end an
  // account. A watched account is the one most likely to be someone banned
  // before; a new account with nothing against it gets the strike ladder
  // first, and the ban only once it is struck again.
  const omniAgrees = topic === "hate" ? omni.hate >= BAN_OMNI.hate : overSexual(omni, BAN_OMNI);
  const banWorthy =
    v.confidence >= AUTOBAN_CONFIDENCE &&
    omniAgrees &&
    (subject.watched || (await countStrikes(user.id, enforce)) > 0);
  let held: string | null = null;
  if (banWorthy && !enforce) {
    // Written as a ban, unenforced, so staff can review exactly what enforce
    // mode would have done.
    await recordRiskEvent({
      ...who(user, ctx),
      event: "autoban",
      action: "ban",
      enforced: false,
      signals: [signal],
      detail: { kind: "llm", excerpt, reason: v.reason, confidence: v.confidence, room: ctx.room, bans: [] },
    });
    return null;
  }
  if (banWorthy) {
    held = banHeld(user, lockdown);
    if (!held) {
      try {
        const banReason = REASONS[topic].ban[subject.watched ? "watched" : "new"];
        return await autoban(user, ctx, {
          kind: "llm",
          reason: v.reason || banReason,
          banReason,
          excerpt,
          confidence: v.confidence,
        });
      } catch (err) {
        ctx.log.error({ err: String(err) }, "screening: llm autoban failed, refusing instead");
        held = "ban failed";
      }
    }
  }
  return refuse(user, subject, ctx, lockdown, enforce, {
    kind: "llm",
    topic,
    signal,
    excerpt,
    reason: `${v.reason}; ${scores}${held ? `; not banned: ${held}` : ""}`,
    confidence: v.confidence,
    strike: true,
  });
}

/* --------------------------------------------------------------- entries -- */

// Log-mode checks run behind the reply; tests wait on them through here.
const pending = new Set<Promise<unknown>>();

function inBackground(ctx: ScreenCtx, work: () => Promise<unknown>): null {
  const p = work()
    .catch((err) => ctx.log.error({ err: String(err) }, "screening: background check failed"))
    .finally(() => pending.delete(p));
  pending.add(p);
  return null;
}

/**
 * The built-in slur check. Runs before the word filter in every path, since
 * the filter would refuse the message first and the ban would never happen.
 * Never throws; a failure allows.
 */
export async function screenSlur(
  user: ScreenUser,
  perms: number,
  text: string,
  ctx: ScreenCtx,
): Promise<ScreenRefusal | null> {
  try {
    // findSlur is regex only, so a message without a slur costs no query,
    // whoever sent it.
    if (!text || !text.trim() || can(perms, MODERATOR_PERMISSIONS)) return null;
    const hit = findSlur(text);
    if (!hit) return null;
    const subject = subjectOf(user, perms, text);
    // Anyone else's plain slur from a family with innocent spellings stays
    // the word filter's call.
    if (!subject && !hit.obfuscated && !STRIKE_ROOTS.has(hit.root)) return null;
    return await slurCheck(user, subject, hit, ctx, await getLockdown());
  } catch (err) {
    ctx.log.error({ err: String(err) }, "screening: slur check failed");
    return null;
  }
}

/**
 * Chat walls (isWall): refused from anyone but staff, with no strike. A
 * brand-new account's first is also a WALL_TIMEOUT_MINUTES timeout and its
 * second a ban, as for slur spam: an account made to wall the chat has
 * nothing to lose to a timeout. Never throws; a failure allows.
 */
export async function screenWall(
  user: ScreenUser,
  perms: number,
  text: string,
  ctx: ScreenCtx,
): Promise<ScreenRefusal | null> {
  try {
    if (!text || can(perms, MODERATOR_PERMISSIONS)) return null;
    const kind = isWall(text);
    if (!kind) return null;
    const refused = { status: 400, body: { error: WALL_ERROR, code: "wall" } };
    if (!isBrandNew(user, isProbation(user.createdAt, perms, user.trustOverride))) return refused;
    const lockdown = await getLockdown();
    const excerpt = text.slice(0, EXCERPT);
    let reason = `chat wall (${kind})`;
    if (await hadRefused(user.id, "wall")) {
      let held = banHeld(user, lockdown);
      if (!held)
        try {
          return await autoban(user, ctx, { kind: "wall", reason: WALL_BAN_REASON, banReason: WALL_BAN_REASON, excerpt });
        } catch (err) {
          ctx.log.error({ err: String(err) }, "screening: wall autoban failed, refusing instead");
          held = "ban failed";
        }
      reason += `, not banned: ${held}`;
    }
    let timedOut = false;
    if (!lockdown.automodEnabled) reason += "; not timed out: automod off";
    else
      try {
        await automodTimeout(user.id, WALL_TIMEOUT_REASON, ctx.room || null, WALL_TIMEOUT_MINUTES);
        timedOut = true;
      } catch (err) {
        ctx.log.error({ err: String(err) }, "screening: wall timeout failed, refusing instead");
        reason += "; not timed out: timeout failed";
      }
    await recordRiskEvent({
      ...who(user, ctx),
      event: "text_block",
      action: "block",
      enforced: true,
      signals: [`wall_${kind}`],
      detail: { kind: "wall", excerpt, reason, room: ctx.room, timeout: timedOut ? WALL_TIMEOUT_MINUTES : null },
    });
    return refused;
  } catch (err) {
    ctx.log.error({ err: String(err) }, "screening: wall check failed");
    return null;
  }
}

/**
 * The checks at the last rejection point before a message is stored: a
 * closed network, a probation account's links, then omni-moderation on every message of a
 * watched or probation account and the model on what omni flags. In log mode
 * the omni and model checks run behind the reply and only record. Never
 * throws; a failure allows.
 */
export async function screenContent(
  user: ScreenUser,
  perms: number,
  text: string,
  ctx: ScreenCtx,
): Promise<ScreenRefusal | null> {
  try {
    const subject = subjectOf(user, perms, text);
    if (!subject) return null;
    const lockdown = await getLockdown();
    const enforce = lockdown.riskMode === "enforce";
    // A network (or a (network, hardware hash) pair on a school/shared network)
    // closed after someone kept coming back on new accounts.
    const ip = clientIp(ctx);
    const closedUntil = enforce ? await activeIpBan(ip) : null;
    if (closedUntil) {
      await noteClosedNetwork(user, ctx, text, closedUntil);
      return { status: 403, body: { error: IP_BAN_MESSAGE, code: "network_closed" } };
    }
    if (enforce && !user.deviceBanExempt) {
      const devNet = await activeDeviceNetBlock(ip, user.id);
      if (devNet) {
        await noteClosedNetwork(user, ctx, text, devNet.until, devNet.signal);
        return { status: 403, body: { error: IP_BAN_MESSAGE, code: "network_closed" } };
      }
    }
    // The link rule's own test, so links to this site stay allowed. A watched
    // account that is also new gets it too.
    if (enforce && subject.probation && (await blockedLinkHosts(text)).length)
      return { status: 403, body: { error: PROBATION_LINKS_ERROR, code: "probation_links" } };
    if (!enforce) return inBackground(ctx, () => contentCheck(user, subject, text, ctx, lockdown, false));
    return await contentCheck(user, subject, text, ctx, lockdown, true);
  } catch (err) {
    ctx.log.error({ err: String(err) }, "screening: check failed");
    return null;
  }
}

/** screenSlur then screenContent, for a caller with no word filter between. */
export async function screenText(
  user: ScreenUser,
  perms: number,
  text: string,
  ctx: ScreenCtx,
): Promise<ScreenRefusal | null> {
  return (await screenSlur(user, perms, text, ctx)) ?? (await screenContent(user, perms, text, ctx));
}

/** For tests: wait for log-mode checks, and forget the breaker's counters. */
export async function settleScreening(): Promise<void> {
  await Promise.all([...pending]);
}

export function resetScreening(): void {
  autobanned.clear();
  banGuard.clear();
  lastBreakerAlert = 0;
  unavailableAt.clear();
  closedAt.clear();
}
