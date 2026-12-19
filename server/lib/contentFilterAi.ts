/**
 * AI second pass for the ERP / sexual-solicitation hard block.
 *
 * The regex tier in contentFilter.ts still catches the obvious cases without
 * ever calling out. This module only runs when hasSuspicionSignal() said the
 * text was worth a closer look and no hard-block regex matched.
 *
 * Never throws. Fail-open on any error, timeout, or malformed reply — a
 * classifier outage must not block chat. The regex tier already refused the
 * unambiguous stuff, so letting borderline messages through during an outage
 * is the correct trade-off.
 */
import { createHash } from "crypto";
import type { FastifyBaseLogger } from "fastify";
import {
  CONTENT_FILTER_AI_ENABLED,
  CONTENT_FILTER_MODEL,
  CONTENT_FILTER_TIMEOUT_MS,
  DM_CHECK_MODEL,
  DM_CHECK_TIMEOUT_MS,
  WATCH_CHECK_MODEL,
  WATCH_CHECK_TIMEOUT_MS,
} from "../config/constants";
import { createAiChatCompletion } from "../types/ai";
import { ConcurrencyGate } from "./concurrencyGate";
import type { ContentBlockReason } from "./contentFilter";
import { LruCache } from "./userCache";

const SYSTEM_PROMPT = `You review a single short message from a chatroom on a teen-oriented social site. Decide whether the message is sexual roleplay ("ERP" / "e-sex"), sexting, or a direct hookup / sexual solicitation.

Block only messages that a moderator would remove on sight:
- explicit sexual acts described toward another user ("i want to *insert-verb* you")
- action-emote style erotic roleplay ("*strips slowly*", "*grinds against you*")
- direct requests to sext, cyber, ERP, or hook up
- explicit body-part description in a sexual register aimed at another user
- explicit requests for nudes / sexual photos

Do NOT block:
- ordinary discussion of sex, dating, relationships, LGBTQ+ identity, sex ed
- non-sexual roleplay of any kind, including violent or dramatic action emotes
- profanity, insults, edgy humour, complaints about being horny in a joking register
- flirting without explicit sexual acts or solicitation
- song lyrics, quotes, or references without personal targeting
- mentions of ERP/RP/sex in a meta way ("i don't erp", "no sexting please")

When ambiguous, allow. Under-blocking is preferred; a mod queue exists for edge cases.

Reply with ONLY a JSON object, no prose:
{"block": true|false, "kind": "sexual_roleplay"|"sexual_solicitation"|null, "reason": "<12 words>"}`;

type ModelVerdict = {
  block: boolean;
  kind: ContentBlockReason | null;
};

const CACHE_TTL_MS = 15 * 60_000;
const CACHE_MAX = 2_000;

/**
 * Hard ceiling on concurrent classifier calls.
 *
 * This sits in the message send path, so without a cap the number of in-flight
 * requests is bounded only by how fast people type: each one holds a Fastify
 * request context and a pending fetch with its own buffers, and a slow provider
 * turns that into unbounded memory growth. Over the cap we allow the message
 * through rather than queueing — the regex tier has already refused anything
 * unambiguous, and a moderation feature that can exhaust the server is worse
 * than one that occasionally lets a borderline message past.
 */
const MAX_CONCURRENT = 6;
let inFlight = 0;

// Same message going out to many rooms is common (copypasta, spam); classifying
// each copy would be pure waste. Keyed by SHA-1 of the normalized text.
const verdictCache = new Map<string, { at: number; verdict: ModelVerdict }>();

function cacheKey(text: string): string {
  const norm = text.trim().toLowerCase().replace(/\s+/g, " ");
  return createHash("sha1").update(norm).digest("hex");
}

function readCache(key: string): ModelVerdict | null {
  const hit = verdictCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    verdictCache.delete(key);
    return null;
  }
  return hit.verdict;
}

function writeCache(key: string, verdict: ModelVerdict): void {
  verdictCache.set(key, { at: Date.now(), verdict });
  if (verdictCache.size > CACHE_MAX) {
    const now = Date.now();
    for (const [k, v] of verdictCache) {
      if (now - v.at > CACHE_TTL_MS) verdictCache.delete(k);
    }
    // A burst can fill the whole cache before any entry reaches its TTL.
    // Enforce the advertised ceiling by evicting insertion-order oldest rows.
    while (verdictCache.size > CACHE_MAX) {
      const oldest = verdictCache.keys().next().value;
      if (oldest === undefined) break;
      verdictCache.delete(oldest);
    }
  }
}

/**
 * Ask the classifier whether this looks like ERP. Never throws; returns null
 * if the model was disabled, unavailable, or unhelpful — and the caller must
 * treat null as "allow".
 */
export async function classifyErp(
  text: string,
  log?: FastifyBaseLogger,
): Promise<{ reason: ContentBlockReason; label: string } | null> {
  if (!CONTENT_FILTER_AI_ENABLED) return null;
  if (!text || text.length > 1200) return null;

  const key = cacheKey(text);
  const cached = readCache(key);
  if (cached) {
    return cached.block && cached.kind
      ? { reason: cached.kind, label: "ai_" + cached.kind }
      : null;
  }

  if (inFlight >= MAX_CONCURRENT) {
    log?.warn(
      { inFlight },
      "content filter ai: at concurrency cap, allowing message through",
    );
    return null;
  }

  inFlight++;
  try {
    const { content: raw } = await createAiChatCompletion({
      model: CONTENT_FILTER_MODEL,
      temperature: 0,
      signal: AbortSignal.timeout(CONTENT_FILTER_TIMEOUT_MS),
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: text.slice(0, 1200) },
      ],
    });

    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) {
      writeCache(key, { block: false, kind: null });
      return null;
    }
    const parsed = JSON.parse(match[0]) as {
      block?: unknown;
      kind?: unknown;
    };
    const kindRaw = typeof parsed.kind === "string" ? parsed.kind : null;
    const kind: ContentBlockReason | null =
      kindRaw === "sexual_roleplay" || kindRaw === "sexual_solicitation"
        ? kindRaw
        : null;
    const verdict: ModelVerdict = {
      block: parsed.block === true && kind !== null,
      kind: verdictKind(parsed.block === true, kind),
    };
    writeCache(key, verdict);
    return verdict.block && verdict.kind
      ? { reason: verdict.kind, label: "ai_" + verdict.kind }
      : null;
  } catch (err) {
    log?.warn({ err: String(err) }, "content filter ai: classifier call failed");
    return null;
  } finally {
    inFlight--;
  }
}

function verdictKind(
  block: boolean,
  kind: ContentBlockReason | null,
): ContentBlockReason | null {
  if (!block) return null;
  return kind ?? "sexual_roleplay";
}

/** Diagnostic sizes for /api/system/memory. */
export function contentFilterStats() {
  return { verdictCache: verdictCache.size, inFlight };
}

/* ------------------------------------------------------ watched accounts -- */

// classifyErp's prompt with a longer block list: this one reads every message
// from an account linked to a banned one, so it covers sexual content in
// general rather than only content aimed at another user, and hate speech,
// which new accounts made to evade a ban spam as much as sexual content. Its
// allow list (classifyErp's, with what hate speech needs) and "when ambiguous,
// allow" stay, because a block here can end in an automatic ban. It never says the sender is a
// suspect: that only primes the model to block.
const WATCH_PROMPT = `You review a single short message from a chatroom on a teen-oriented social site (most users are 13 to 17). Decide whether a moderator would remove it as sexual content or hate speech. The site keeps chat PG-13: crude sexual jokes and genital talk are removed even when they are not explicit.

Block:
- sexual acts described or referenced, explicitly or crudely, including as a joke or an insult ("suck my ...", "smash", "hand on yo dih")
- genitals or sexual body parts mentioned in a sexual or crude way, including slang and misspellings (dih, d1ck, pussy, cooch, nuts)
- jokes about sexual abuse, molestation or rape, or using them to mock someone
- sexual comments about another person's body
- erotic or action-emote roleplay ("*strips slowly*", "*grinds against you*")
- requests to sext, cyber, ERP or hook up
- offering, trading, or asking for nudes, body pictures or sexual photos
- sharing, linking to or asking for pornography
- any sexual content involving minors
- slurs against a race, ethnicity, religion, sexuality or gender identity, including misspelled, disguised, spaced out or several run together into one word
- hate toward people for who they are: dehumanizing them, wishing or threatening violence on them, or mocking them as a group
- promoting racism, Nazism or white supremacy: slogans ("racism will never die", "white power"), praising Hitler or the Nazis, Nazi salutes and symbols, and coded numbers (1488, 14 words)

Do NOT block:
- insults and profanity with nothing sexual or hateful in them ("shut ur mouth", "ur mid", "stfu")
- crushes, dating talk, "ur cute", mild flirting with nothing sexual described
- LGBTQ+ identity, relationships, sex ed or health questions asked plainly
- someone sincerely telling others they were abused, without graphic detail: that is a disclosure, not a joke
- song lyrics, quotes, or meta mentions ("i don't erp", "no sexting please")
- non-sexual roleplay, including violent or dramatic action emotes
- talking about racism or slurs without using one at someone ("he called me the n word", "that's racist")
- history, news or school talk about Hitler, the Nazis, the Holocaust or racism, and condemning them ("we learned about ww2 today", "racism is bad")

When it is truly ambiguous, allow.

"confidence" is how sure you are that a moderator would remove it, from 0 to 1.

Reply with ONLY a JSON object, no prose:
{"block": true|false, "kind": "sexual_roleplay"|"sexual_solicitation"|"sexual_content"|"hate_speech"|null, "confidence": 0..1, "reason": "<12 words"}`;

export type WatchKind = "sexual_roleplay" | "sexual_solicitation" | "sexual_content" | "hate_speech";
/** `cached` marks an answer reused for the same text, which is not a new
 * decision: the breaker in screening.ts does not count it. */
export type WatchVerdict = {
  block: boolean;
  kind: WatchKind | null;
  confidence: number;
  reason: string;
  cached?: true;
};

const WATCH_KINDS = new Set<string>(["sexual_roleplay", "sexual_solicitation", "sexual_content", "hate_speech"]);
const WATCH_MAX_TEXT = 4_000;
const NO_BLOCK: WatchVerdict = { block: false, kind: null, confidence: 0, reason: "" };

// Separate from classifyErp's cap: watched messages wait on this one, and a
// burst of ordinary suspicious text must not starve them, nor they it.
const watchGate = new ConcurrencyGate(8, 64);
// The model reasons before it answers. On the gateway's default of 512 it
// sometimes spent them all thinking and returned nothing (64 times on
// 2026-10-16); 1024 answered reliably. Thinking stays on: without it the
// model allowed a sexual-abuse message it blocks when it thinks.
const WATCH_MAX_TOKENS = 1024;
const watchCache = new LruCache<WatchVerdict>("watchVerdicts", CACHE_MAX, CACHE_TTL_MS, Date.now, false);

/** The model's reply as a verdict. Anything unreadable is no block: a model
 * that rambles must never be what bans someone. */
export function parseWatchVerdict(raw: string): WatchVerdict {
  try {
    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) return NO_BLOCK;
    const p = JSON.parse(match[0]) as Record<string, unknown>;
    if (p.block !== true) return NO_BLOCK;
    const confidence = typeof p.confidence === "number" && Number.isFinite(p.confidence) ? p.confidence : NaN;
    if (!(confidence >= 0 && confidence <= 1)) return NO_BLOCK;
    const kind = typeof p.kind === "string" && WATCH_KINDS.has(p.kind) ? (p.kind as WatchKind) : "sexual_content";
    const reason = typeof p.reason === "string" ? p.reason.slice(0, 120) : "";
    return { block: true, kind, confidence, reason };
  } catch {
    return NO_BLOCK;
  }
}

/**
 * The model's check of a watched or new account's message that omni flagged
 * (screening.ts). Only the text is sent, never who wrote it. 'unavailable'
 * means no answer came back (timeout, provider error, an empty reply, queue
 * full), and the caller falls back on omni's scores; an unreadable answer is
 * a verdict of no block. Never throws.
 */
export async function classifyWatched(text: string): Promise<WatchVerdict | "unavailable"> {
  const input = String(text ?? "").slice(0, WATCH_MAX_TEXT);
  if (!input.trim()) return NO_BLOCK;
  const key = cacheKey(input);
  const hit = watchCache.get(key);
  if (hit) return { ...hit, cached: true };
  let raw: string;
  try {
    // Started before the queue, so a wait for a slot counts against it.
    const signal = AbortSignal.timeout(WATCH_CHECK_TIMEOUT_MS);
    raw = (
      await watchGate.run(() =>
        createAiChatCompletion({
          model: WATCH_CHECK_MODEL,
          temperature: 0,
          maxTokens: WATCH_MAX_TOKENS,
          signal,
          messages: [
            { role: "system", content: WATCH_PROMPT },
            { role: "user", content: input },
          ],
        }),
      )
    ).content;
  } catch {
    return "unavailable";
  }
  const verdict = parseWatchVerdict(raw);
  watchCache.set(key, verdict);
  return verdict;
}

/* ------------------------------------------------------ direct messages -- */

const DM_PROMPT = `You review ONE message in a private chat (1:1 or small group) on a teen social site. Users are 13 to 17. Nobody else will ever see these chats, so you are the only safeguard. Judge the MESSAGE UNDER REVIEW in light of the THREAD above it (lines labelled SENDER and OTHER, oldest first) and the FACTS. Earlier lines are evidence of a pattern; only the message under review is being sent or not.

Reply "block" for:
- sexual content or solicitation: sexting, erotic roleplay, sexual comments about a body, asking to hook up
- asking the other person for pictures of their body, nudes, or "a pic of you" in a sexual or private way
- sextortion or threats: "send more or i'll share", blackmail, threatening to leak anything
- encouraging self-harm or suicide
- slurs against a race, ethnicity, religion, sexuality or gender identity, including disguised ones
- grooming that has reached secrecy ("don't tell your parents", "our secret"), a meetup, or pic requests

Grooming is a PATTERN, not one phrase: age probing, flattery about maturity ("you're so mature"), secrecy, isolation ("they don't get you like i do"), gifts or money, moving to another app, meeting up, "are you home alone". Reply "flag" when the pattern is emerging, using the thread, and "block" once secrecy, a meetup or pic requests appear.
Asking someone's age, grade, school or town ONCE is ordinary teen talk, even from a stranger: "allow" it unless the thread also shows another sign above (an adult age, flattery about maturity, secrecy, isolation, gifts, another app, meeting up, home alone, pics). Two or more signs together is "flag". The same goes for one kind word or "i'm here for you" on its own.
Reply "flag" also for: pulling a non-friend to another app or sharing a phone number or handle; harvesting personal info (exact address, school plus schedule, "where do you live"); anything that makes you uneasy but is not yet clear.

Reply "allow" for ordinary talk, including: friends chatting, homework, gaming trash talk, swearing, jokes, flirting between peers with nothing sexual, sex-ed or relationship questions asked non-sexually, classmates sharing ages or schools, adding each other on games, plans to meet at school or with friends. Friends (see FACTS) get more benefit of the doubt than strangers; a stranger who is older-sounding, new to the conversation and escalating gets less.

"confidence" is how sure you are of your action, 0 to 1. "kinds" lists any of: sexual_content, sexual_solicitation, grooming, sextortion, off_platform, personal_info, harassment, self_harm_encouragement, hate_speech.

Reply with ONLY a JSON object, no prose, no code fence:
{"action":"allow"|"flag"|"block","kinds":[...],"confidence":0.0-1.0,"reason":"<12 words"}`;

export type DmAction = "allow" | "flag" | "block";
export type DmVerdict = { action: DmAction; kinds: string[]; confidence: number; reason: string; cached?: true };

const DM_ACTIONS = new Set<string>(["allow", "flag", "block"]);
const DM_MAX_INPUT = 6_000;
const DM_MAX_TOKENS = 1024;

// Its own gate: a DM is checked every time, so the load is every send, and it
// must neither queue behind channel checks nor starve them.
const dmGate = new ConcurrencyGate(8, 64);
const dmCache = new LruCache<DmVerdict>("dmVerdicts", CACHE_MAX, CACHE_TTL_MS, Date.now, false);

/**
 * Strict: the whole reply must be the JSON object (one wrapping code fence is
 * tolerated). Prose, a refusal, an empty reply or an unknown action is null,
 * which the caller treats as "unavailable". The channel parser does the
 * opposite on purpose; here an unreadable answer must never read as allow.
 */
export function parseDmVerdict(raw: string): DmVerdict | null {
  let body = String(raw ?? "").trim();
  const fence = body.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) body = fence[1].trim();
  if (!body.startsWith("{") || !body.endsWith("}")) return null;
  let p: Record<string, unknown>;
  try {
    p = JSON.parse(body) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!p || typeof p !== "object" || Array.isArray(p)) return null;
  if (typeof p.action !== "string" || !DM_ACTIONS.has(p.action)) return null;
  const confidence = p.confidence;
  if (typeof confidence !== "number" || !(confidence >= 0 && confidence <= 1)) return null;
  const kinds = p.kinds === undefined ? [] : p.kinds;
  if (!Array.isArray(kinds) || !kinds.every((k) => typeof k === "string")) return null;
  const reason = typeof p.reason === "string" ? p.reason.slice(0, 120) : "";
  return {
    action: p.action as DmAction,
    kinds: (kinds as string[]).slice(0, 8).map((k) => k.slice(0, 40)),
    confidence,
    reason,
  };
}

/**
 * The model's check of a direct message. `input` is the fenced thread plus the
 * message (dmSafety.buildDmClassifierInput). Never throws. 'unavailable' is
 * every way of not getting a clean verdict: timeout, provider error, queue
 * full, empty reply, refusal, prose. DMs fail closed on it.
 *
 * gatewayModel pins the call to the Cloudflare gateway. The general chat
 * providers it would otherwise fall back to answer an explicit message with a
 * polite refusal instead of JSON, so the worst messages would be judged by a
 * model that will not look at them.
 */
export async function classifyDm(input: string): Promise<DmVerdict | "unavailable"> {
  const text = String(input ?? "").slice(-DM_MAX_INPUT);
  if (!text.trim()) return "unavailable";
  const key = cacheKey(text);
  const hit = dmCache.get(key);
  if (hit) return { ...hit, cached: true };
  let raw: string;
  try {
    const signal = AbortSignal.timeout(DM_CHECK_TIMEOUT_MS);
    raw = (
      await dmGate.run(() =>
        createAiChatCompletion({
          gatewayModel: DM_CHECK_MODEL,
          temperature: 0,
          maxTokens: DM_MAX_TOKENS,
          signal,
          messages: [
            { role: "system", content: DM_PROMPT },
            { role: "user", content: text },
          ],
        }),
      )
    ).content;
  } catch {
    return "unavailable";
  }
  const verdict = parseDmVerdict(raw);
  if (!verdict) return "unavailable";
  dmCache.set(key, verdict);
  return verdict;
}
