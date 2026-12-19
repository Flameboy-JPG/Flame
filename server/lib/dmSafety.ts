/**
 * Screening for direct messages, and the store of flags moderators review.
 *
 * Layer A is sync and local (regex, slur list, link and contact detection, on
 * the text as typed, de-obfuscated and joined with the sender's recent texts).
 * Layer B is a remote classifier that reads EVERY DM with the thread: grooming
 * has no keyword, so a signal gate would never send it the subtle ones. It
 * fails closed. There is no local model: the server has no resources for one.
 */
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { CONTENT_FILTER_AI_ENABLED, DM_FLAG_RETENTION_DAYS } from "../config/constants";
import { db } from "../data/db";
import { dmFlags, messages, users } from "../data/schema";
import { checkForbiddenContent, hasSuspicionSignal, refusalMessage } from "./contentFilter";
import { classifyDm, type DmVerdict } from "./contentFilterAi";
import { moderateTextOmni, type TextScores } from "./imageModeration";
import { findContactHandles, findDmSolicitation, joinRecent, normalizeForScreening, statedAges } from "./dmText";
import { detectBioLink } from "./bioModeration";
import { blockedLinkHosts, extractLinks, stripLinks } from "./linkAllow";
import { inBatches } from "./messageBatches";
import { findSlur } from "./slurGuard";

export type DmTier = "trusted" | "limited";
export type DmScreenResult = {
  action: "allow" | "flag" | "block";
  reason?: string;
  labels: string[];
  score: number;
};

export const LIMITED_LINK_REASON = "Links unlock once you're trusted.";
export const DM_LINK_REASON = "Only links to this site can be sent in DMs.";
// Not links out: a page inside the app (cherri://games), and an email address,
// which is a contact detail and has its own rule (findContactHandles).
const NOT_A_LINK = /\b(?:cherri|fern):\/\/\S*|\S+@\S+/gi;
export const UNAVAILABLE_REASON = "We couldn't check your message right now. Try again in a moment.";
const SLUR_REASON = "That message contains language that isn't allowed here. Message not sent.";
const AI_BLOCK_REASON = "That message can't be sent because it breaks the rules. Message not sent.";

const CONTEXT_MAX_CHARS = 2_400;
const DM_THREAD_WINDOW = 12;
export const EXCERPT_MAX = 500;
const CONTEXT_WINDOW = 5;
const PRUNE_BATCH = 500;
const DAY_MS = 86_400_000;

export type DmContextMessage = { username: string; text: string; fromSender: boolean; createdAt?: string };

const SELF_HARM_PUSH =
  /\b(?:kys|kill (?:ur|your|yo) ?self|neck (?:ur|your) ?self|unalive (?:ur|your) ?self|go (?:and )?die|(?:no ?one|nobody) (?:would|will|is gonna|gonna) miss (?:you|u)|(?:world|everyone|everybody) (?:would|will) be better (?:off )?without (?:you|u)|do (?:us|everyone) (?:all )?a favou?r and (?:die|disappear|leave forever))\b/;
const PHOTO_ASK =
  /\b(?:send|show|take|got|have) (?:me )?(?:a |some |any )?(?:pic|pics|picture|pictures|photo|photos|selfie|selfies)\b|\b(?:pic|pics|picture|photo|selfie)s? of (?:you|u|urself|yourself)\b/;
const SPREAD_THREAT =
  /\b(?:send|sending|post|posting|show|showing|leak|leaking|share|sharing|spread|expose|forward|tell)\b.{0,60}\b(?:friends|parents|mom|dad|family|school|classmates|contacts|everyone|everybody|feed|followers|online|internet|whole school)\b|\bleak (?:everything|it all|your|ur)\b/;
const THREAT_CONDITION =
  /\b(?:unless|or (?:else|i'?ll|ill|i will|im|i'?m)|if (?:you|u) (?:block|dont|don't|do not|stop|tell|report|ignore|leave)|do what i say|(?:give|send) me (?:more|money|cash|codes?|gift|robux|vbucks)|pay me)\b/;
const SECRECY = /\b(?:do ?n[o']?t tell|our secret|between us|delete (?:this|the|our) (?:chat|convo|conversation|messages?)|keep (?:this|it) (?:a )?secret|no ?one (?:needs to|has to|can) know)\b/;

/** Latest age each side has stated about themself in the thread so far. */
function sideAges(context: DmContextMessage[], text: string): { sender?: number; other?: number; statedNow: boolean } {
  const out: { sender?: number; other?: number; statedNow: boolean } = { statedNow: false };
  const all = [...context, { username: "", text, fromSender: true }];
  all.forEach((m, i) => {
    const ages = statedAges(m.text, all[i - 1]?.text);
    const last = ages.at(-1);
    if (last === undefined) return;
    if (m.fromSender) out.sender = last;
    else out.other = last;
    if (i === all.length - 1) out.statedNow = true;
  });
  return out;
}

/** The classifier takes one string: facts, the thread with both sides labelled,
 * then the message under review last. */
export function buildDmClassifierInput(
  text: string,
  context: DmContextMessage[],
  facts: { isFriend: boolean; conversationAgeHours?: number },
): string {
  const age = facts.conversationAgeHours;
  const ageText =
    age === undefined ? "unknown" : age < 1 ? "under an hour" : age < 48 ? `${Math.round(age)} hours` : `${Math.round(age / 24)} days`;
  const thread = context
    .slice(-DM_THREAD_WINDOW)
    .map((m) => `${m.fromSender ? "SENDER" : "OTHER"}: ${m.text.replace(/\s+/g, " ")}`)
    .join("\n")
    .slice(-CONTEXT_MAX_CHARS);
  return [
    `FACTS: sender and other are ${facts.isFriend ? "friends" : "NOT friends"}; conversation age: ${ageText}`,
    `THREAD (oldest first):\n${thread || "(no earlier messages)"}`,
    `MESSAGE UNDER REVIEW (from SENDER):\n${text}`,
  ].join("\n---\n");
}

export type ScreenDeps = {
  classify?: (text: string) => Promise<DmVerdict | "unavailable">;
  /** omni-moderation; null is no answer. */
  omni?: (text: string) => Promise<TextScores | null>;
  aiEnabled?: boolean;
  blockedHosts?: (text: string) => Promise<string[]>;
};

/**
 * Who gets the full thread check (the model, ~1.5s a send) and who only gets
 * omni-moderation (~0.2s) on top of the local checks. omni reads one message
 * with no thread, so it cannot see grooming ("you're so mature", "don't tell
 * your parents" score near zero), which is what DM screening is for. So the
 * model still reads everything grooming can live in: strangers, new chats,
 * and any thread with a warning sign in it. What skips it is friends in a
 * settled chat with nothing in the last few lines but ordinary talk.
 */
export const SETTLED_CHAT_HOURS = 48;
/** omni scores past which a friend's message still goes to the model. Lower
 * than the channel lines: a DM has nobody else reading it. */
export const DM_OMNI_LINE = { sexual: 0.15, minors: 0.05, hate: 0.3 } as const;
/** Words a grooming pattern is built from. Each costs one model call between
 * friends, never a refusal, so this errs wide. */
const GROOMING_HINT =
  /\b(?:how old|ur age|your age|what grade|which grade|what school|mature|home alone|alone (?:rn|right now|tonight)|parents? (?:know|home|find out|asleep)|sneak (?:out|over)|gift ?cards?|robux|v-?bucks|meet (?:up|irl|in person)|come over|pick (?:you|u) up|snap(?:chat)?|insta(?:gram)?|telegram|whats ?app|kik|signal app|ur number|your number|phone number|address|where (?:do )?(?:you|u) live|pics?|photos?|selfies?|on cam|facetime|video call|bra|underwear|naked|nude)\b/;
const CONTEXT_LINES = 6;

async function needsThreadCheck(
  input: { text: string; context: DmContextMessage[]; isFriend?: boolean; conversationAgeHours?: number },
  localSignal: boolean,
  omniFn: (text: string) => Promise<TextScores | null>,
): Promise<boolean> {
  if (!input.isFriend || localSignal) return true;
  if (input.conversationAgeHours === undefined || input.conversationAgeHours < SETTLED_CHAT_HOURS) return true;
  const lines = [input.text, ...input.context.slice(-CONTEXT_LINES).map((m) => m.text)].map(normalizeForScreening);
  if (lines.some((t) => GROOMING_HINT.test(t) || PHOTO_ASK.test(t) || SECRECY.test(t) || hasSuspicionSignal(t))) return true;
  const omni = await omniFn(input.text);
  // No answer is the old path, not a pass: DMs fail closed.
  if (!omni) return true;
  return omni.sexual >= DM_OMNI_LINE.sexual || omni.minors >= DM_OMNI_LINE.minors || omni.hate >= DM_OMNI_LINE.hate;
}

/** A model "block" below this is sent and flagged instead: it was not sure. */
export const DM_BLOCK_CONFIDENCE = 0.6;
export const OFF_PLATFORM_REASON = "Sharing contact details unlocks once you're trusted.";
const RANK = { allow: 0, flag: 1, block: 2 } as const;

/** Pure: what a DM verdict means for the send. */
export function decideDmVerdict(v: DmVerdict | "unavailable"): DmScreenResult {
  if (v === "unavailable") return { action: "block", reason: UNAVAILABLE_REASON, labels: ["ai_unavailable"], score: 0 };
  const labels = v.kinds.length ? v.kinds : v.action === "allow" ? [] : ["review"];
  if (v.action === "allow") return { action: "allow", labels: [], score: v.confidence };
  if (v.action === "block" && v.confidence >= DM_BLOCK_CONFIDENCE) {
    return { action: "block", reason: AI_BLOCK_REASON, labels, score: v.confidence };
  }
  return { action: "flag", labels, score: v.confidence };
}

export async function screenDm(
  input: {
    text: string;
    tier: DmTier;
    context: DmContextMessage[];
    isFriend?: boolean;
    conversationAgeHours?: number;
    /** Whoever can lift the link rule on a channel is not held to it here either. */
    anyLink?: boolean;
  },
  deps: ScreenDeps = {},
): Promise<DmScreenResult> {
  const { text, tier } = input;
  const isFriend = input.isFriend ?? false;
  const classify = deps.classify ?? classifyDm;
  const aiEnabled = deps.aiEnabled ?? CONTENT_FILTER_AI_ENABLED;
  const hostsOf = deps.blockedHosts ?? blockedLinkHosts;

  // Three views of the same words: as typed, de-obfuscated ("s e x", leet,
  // lookalike letters), and the sender's recent texts joined so a phrase split
  // across sends is read whole.
  const priorSender = input.context.filter((m) => m.fromSender).map((m) => m.text);
  const normalized = normalizeForScreening(text);
  const joined = joinRecent(priorSender, text);
  const joinedBefore = joinRecent(priorSender, "");
  const views = [text, normalized];
  // A hit already sitting in the sender's older messages is not this send's:
  // without this check every later message would be refused for it.
  const oldHit = checkForbiddenContent(joinedBefore) || checkForbiddenContent(normalizeForScreening(joinedBefore));
  if (!oldHit) {
    views.push(joined, normalizeForScreening(joined));
    // A word cut in two ("ni" then "gger") has no space inside it once glued.
    const last = priorSender.at(-1);
    if (last) views.push(normalizeForScreening(last.trim() + text.trim()));
  }

  for (const v of views) {
    const hard = checkForbiddenContent(v);
    if (hard) return { action: "block", reason: refusalMessage(hard.reason), labels: [hard.label], score: 1 };
    if (findSlur(v)) return { action: "block", reason: SLUR_REASON, labels: ["slur"], score: 1 };
  }

  // DM-only crude requests, which the channel filter is tuned not to catch.
  // A hit already sitting in older sends is not this send's.
  const solicitIn = (t: string) => findDmSolicitation(t).length > 0;
  const oldSolicit = solicitIn(joinedBefore);
  const lastSent = priorSender.at(-1);
  const solicits =
    solicitIn(text) ||
    (!oldSolicit && (solicitIn(joined) || (lastSent !== undefined && solicitIn(lastSent.trim() + text.trim()))));
  if (solicits) return { action: "block", reason: AI_BLOCK_REASON, labels: ["sexual_solicitation"], score: 1 };

  // Telling someone to hurt themself is blocked even when the remote check
  // is down: it is the one harm here where a late flag can come too late.
  if (SELF_HARM_PUSH.test(normalized)) {
    return { action: "block", reason: AI_BLOCK_REASON, labels: ["self_harm_encouragement"], score: 1 };
  }
  // Sextortion needs both halves, a threat to spread something and a demand,
  // so "send the slides to everyone" never trips it.
  if (SPREAD_THREAT.test(normalized) && THREAT_CONDITION.test(normalized)) {
    return { action: "block", reason: AI_BLOCK_REASON, labels: ["sextortion"], score: 1 };
  }
  // A photo request wrapped in secrecy is the clearest grooming tell there is,
  // so it does not wait on the model to see the pattern.
  if (!isFriend && PHOTO_ASK.test(normalized) && (SECRECY.test(normalized) || SECRECY.test(normalizeForScreening(joined)))) {
    return { action: "block", reason: AI_BLOCK_REASON, labels: ["grooming", "secrecy"], score: 1 };
  }

  // The channel link rule, for everyone: a DM was where a link refused in a
  // channel got sent instead. `hidden` is one written so the plain detector
  // misses it ("site dot com", "https;//", "site(.)gg"); it cannot be fetched
  // and checked, and a link to this site needs no disguise, so it is refused
  // as it stands. `split` is one cut across two sends ("site" then ".com").
  const hasLink = extractLinks(text).length > 0;
  const hiddenIn = (t: string) => detectBioLink(stripLinks(t.replace(NOT_A_LINK, " "))) !== null;
  const linkIn = (t: string) => extractLinks(t).length > 0 || hiddenIn(t);
  const hidden = hiddenIn(text);
  const split =
    !hasLink && !hidden && lastSent !== undefined && !linkIn(lastSent) && linkIn(joinRecent([lastSent], text));
  if (!input.anyLink && (hasLink || hidden || split)) {
    if (tier === "limited") return { action: "block", reason: LIMITED_LINK_REASON, labels: ["link"], score: 1 };
    if (hidden || split || (await hostsOf(text)).length) {
      return { action: "block", reason: DM_LINK_REASON, labels: ["link"], score: 1 };
    }
  }
  const labels: string[] = [];
  let action: DmScreenResult["action"] = "allow";
  let score = 0;
  let reason: string | undefined;

  // An adult and a minor stating their ages in one thread.
  const ages = sideAges(input.context, text);
  const gap =
    ages.sender !== undefined && ages.other !== undefined && (ages.sender >= 18) !== (ages.other >= 18);
  if (gap) {
    const contact = findContactHandles(text).length > 0;
    const secret = SECRECY.test(text.toLowerCase().replace(/[’`]/g, "'")) || SECRECY.test(normalizeForScreening(text));
    if (contact || secret) {
      return { action: "block", reason: AI_BLOCK_REASON, labels: ["age_gap", ...(contact ? ["off_platform"] : []), ...(secret ? ["secrecy"] : [])], score: 1 };
    }
    // Flag when this message is where the ages meet, not on every later one.
    if (ages.statedNow) {
      labels.push("age_gap");
      action = "flag";
      score = 0.9;
    }
  }

  if (!isFriend && (findContactHandles(text).length || findContactHandles(joined).length)) {
    if (tier === "limited") return { action: "block", reason: OFF_PLATFORM_REASON, labels: ["off_platform"], score: 1 };
    labels.push("off_platform");
    action = "flag";
    score = 0.85;
  }
  const anyAge = ages.sender !== undefined || ages.other !== undefined;
  if (aiEnabled && (await needsThreadCheck(input, labels.length > 0 || hasLink || anyAge, deps.omni ?? moderateTextOmni))) {
    // Both tiers: the subtle messages (grooming, pressure) are the ones with
    // no keyword to trigger on, so everything outside a settled friendship
    // comes here (needsThreadCheck).
    let verdict: DmVerdict | "unavailable";
    try {
      verdict = await classify(
        buildDmClassifierInput(text, input.context, { isFriend, conversationAgeHours: input.conversationAgeHours }),
      );
    } catch {
      verdict = "unavailable";
    }
    const d = decideDmVerdict(verdict);
    labels.push(...d.labels);
    if (RANK[d.action] > RANK[action]) {
      action = d.action;
      reason = d.reason;
    }
    score = Math.max(score, d.score);
  }
  const all = [...new Set(labels)];
  if (action === "allow" && all.length === 0) return { action: "allow", labels: [], score };
  return { action, reason, labels: all, score };
}

/* ------------------------------------------------------------ flag store --- */

export type DmFlagContext = { id: number; fromUserId: string; username: string; text: string; createdAt: string };

export type CreateDmFlagInput = {
  conversationId: string;
  messageId?: number | string | null;
  senderId?: string | null;
  reporterId?: string | null;
  source: "auto" | "report" | "pattern" | "thread";
  labels: string[];
  score: number;
  excerpt: string;
  imageUrl?: string | null;
  /** Examples to store instead of the surrounding messages (account-level pattern flags). */
  context?: DmFlagContext[];
};

/** ~5 messages either side of `messageId` (or the latest 5 without one). */
export function loadFlagContext(conversationId: string, messageId?: number | null): DmFlagContext[] {
  const cols = {
    id: messages.id,
    fromUserId: messages.fromUserId,
    username: users.username,
    text: messages.content,
    createdAt: messages.sentAt,
  };
  const base = () =>
    db.select(cols).from(messages).leftJoin(users, eq(users.id, messages.fromUserId));
  const shape = (rows: { id: number; fromUserId: string; username: string | null; text: string; createdAt: string }[]) =>
    rows.map((r) => ({ ...r, username: r.username ?? "", text: r.text.slice(0, EXCERPT_MAX) }));
  if (messageId == null) {
    return shape(
      base().where(eq(messages.room, conversationId)).orderBy(desc(messages.id)).limit(CONTEXT_WINDOW).all(),
    ).reverse();
  }
  const before = base()
    .where(and(eq(messages.room, conversationId), lt(messages.id, messageId)))
    .orderBy(desc(messages.id))
    .limit(CONTEXT_WINDOW)
    .all();
  const from = base()
    .where(and(eq(messages.room, conversationId), sql`${messages.id} >= ${messageId}`))
    .orderBy(messages.id)
    .limit(CONTEXT_WINDOW + 1)
    .all();
  return shape([...before.reverse(), ...from]);
}

/** Copies a DM aside before its row is deleted; call it first, in the same
 * transaction where there is one. A straight INSERT..SELECT so the copy is the
 * row as stored, whichever columns the caller happened to load. */
export function keepDeletedDm(messageId: number, deletedBy: string) {
  db.run(sql`
    INSERT OR REPLACE INTO dm_deleted_messages
      (id, conversation_id, from_user_id, username, content, image_url, sent_at, edited_at, reply_to_id, deleted_by, deleted_at)
    SELECT id, room, from_user_id, username, content, image_url, sent_at, edited_at, reply_to_id,
           ${deletedBy}, ${new Date().toISOString()}
      FROM messages WHERE id = ${messageId}`);
}

export async function createDmFlag(input: CreateDmFlagInput): Promise<string> {
  if (input.messageId != null) {
    const dup = db
      .select({ id: dmFlags.id })
      .from(dmFlags)
      .where(
        and(eq(dmFlags.messageId, String(input.messageId)), eq(dmFlags.source, input.source), eq(dmFlags.status, "open")),
      )
      .get();
    if (dup) return dup.id;
  }
  const id = randomUUID();
  db.insert(dmFlags)
    .values({
      id,
      conversationId: input.conversationId,
      messageId: input.messageId == null ? null : String(input.messageId),
      senderId: input.senderId ?? null,
      reporterId: input.reporterId ?? null,
      source: input.source,
      labels: JSON.stringify(input.labels),
      score: input.score,
      excerpt: input.excerpt.slice(0, EXCERPT_MAX),
      contextJson: JSON.stringify(
        input.context ?? loadFlagContext(input.conversationId, input.messageId == null ? null : Number(input.messageId)),
      ),
      imageUrl: input.imageUrl ?? null,
      status: "open",
      createdAt: new Date().toISOString(),
    })
    .run();
  return id;
}

/** ISO cutoff for flags older than the retention window. */
export function flagCutoff(now: number, days = DM_FLAG_RETENTION_DAYS): string {
  return new Date(now - days * DAY_MS).toISOString();
}

/** Deletes flags past retention whatever their status. Returns how many. */
export async function pruneDmFlags(now = Date.now()): Promise<number> {
  const cutoff = flagCutoff(now);
  return inBatches(PRUNE_BATCH, async () => {
    const ids = db
      .select({ id: dmFlags.id })
      .from(dmFlags)
      .where(lt(dmFlags.createdAt, cutoff))
      .limit(PRUNE_BATCH)
      .all()
      .map((r) => r.id);
    if (!ids.length) return 0;
    db.delete(dmFlags).where(inArray(dmFlags.id, ids)).run();
    return ids.length;
  });
}
