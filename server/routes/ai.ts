import { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createHash } from "crypto";
import { and, eq, sql } from "drizzle-orm";
import {
  AI_CHAT_MODEL,
  AI_DEFAULT_MODEL,
  AI_FREE_DAILY_REQUEST_LIMIT,
  AI_MAX_CONTEXT_MESSAGES,
  AI_MAX_MESSAGE_LENGTH,
  AI_PREMIUM_DAILY_REQUEST_LIMIT,
  AI_STAFF_MODELS,
  AI_TITLE_MODEL,
} from "../config/constants";
import { db } from "../data/db";
import { aiUsageDaily } from "../data/schema";
import { getTokenFromHeader, getUserFromAccessToken, readDid, tokenDid } from "../lib/auth";
import { DAILY_CHECK, dailyCheckDue } from "../lib/check";
import { checkChatAccess } from "../lib/chatAccess";
import { checkIpIntelligence, networkClass } from "../lib/intelligence";
import { ipNetKey, realClientIp } from "../lib/request-ip";
import type { Actor } from "../lib/requireActor";
import {
  can,
  getEffectivePermissions,
  MODERATOR_PERMISSIONS,
} from "../lib/permissions";
import {
  AiProviderError,
  createAiChatCompletion,
  type AiChatMessage,
} from "../types/ai";

const sysprompt =
  "You are a helpful assistant. Be concise: lead with the answer, skip preamble and filler, and never pad. Simple questions get a word or a sentence; anything that needs explanation, steps or code gets as many sentences as it takes to be complete, but stay under a few short paragraphs. Always finish your answer — never trail off mid-thought. Prefer plain language; use markdown only when it is needed (code, lists). For multiple-choice, true/false, or fill-in-the-blank questions, reply with the answer alone. Do not roleplay, do not take on characters or personas, and do not continue fictional in-character scenes. If asked, refuse briefly.";

const titlePrompt =
  "You name chat conversations. Reply with only the title: at most five words, sentence case, no quotes, no markdown, no trailing punctuation. Describe what the conversation is about, not what the assistant answered.";

/** How much of the opening exchange the title model sees. It only needs the
 * gist, and a pasted essay would cost more than the title is worth. */
export const AI_TITLE_INPUT_MAX_LENGTH = 1_500;
export const AI_TITLE_MAX_LENGTH = 60;
const AI_TITLE_TIMEOUT_MS = 10_000;

interface AiImageContent {
  type: "image_url";
  image_url: { url: string };
}

interface AiTextContent {
  type: "text";
  text: string;
}

type AiMessageContent = string | Array<AiTextContent | AiImageContent>;

interface AiChatReqBody {
  model?: string;
  /** The browser's signed device id token; aiGate reads it. */
  did?: unknown;
  messages?: Array<{
    role?: string;
    content?: AiMessageContent;
  }>;
}

interface AiTitleReqBody {
  message?: string;
  reply?: string;
}

/** Models still wrap titles in quotes or end them with a period no matter
 * what the prompt says, and a sidebar full of "Quoted titles." looks broken. */
export function cleanTitle(raw: string) {
  return raw
    .split("\n")[0]
    .replace(/^\s*(title\s*:)?\s*/i, "")
    .replace(/^["'“”‘’`*_#\s]+|["'“”‘’`*_.\s]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, AI_TITLE_MAX_LENGTH)
    .trim();
}

export type AiTier = "free" | "premium" | "staff";

function dayKey(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

function nextResetAt(date = new Date()) {
  const reset = new Date(date);
  reset.setUTCHours(24, 0, 0, 0);
  return reset.toISOString();
}

function stableIpActor(ip: string) {
  return `ip:${createHash("sha256").update(ip).digest("hex").slice(0, 32)}`;
}

// Plus was dropped — every authenticated user is on the free tier, except
// staff, who have no daily limit. Their requests are still counted, and the
// row's tier is what /api/mod/ai-usage lists them by.
export async function getTier(
  user: { id: string; badges?: string | null } | null,
): Promise<AiTier> {
  if (user && can(await getEffectivePermissions(user), MODERATOR_PERMISSIONS))
    return "staff";
  return "free";
}

/** How many requests one network may make a day, as a multiple of one
 * account's limit: a new account is a fresh quota, and this is where a row of
 * them stops. A school's pupils share one address, hence the room. */
export const AI_NETWORK_CEILING_FACTOR = 20;
/** The same for one browser: room for the few people who share a computer,
 * not for a list of alts. */
export const AI_DEVICE_CEILING_FACTOR = 3;
/** Requests one account may make a minute, over chat, titles and the music
 * routes together. A first message is two of them (the chat and its title). */
export const AI_BURST_PER_MINUTE = 8;
/** How old an account must be, so one made by a script is not worth its
 * quota the second it exists. */
export const AI_MIN_ACCOUNT_AGE_MS = 3 * 60_000;

export const AI_SIGN_IN_ERROR = "Sign in to use the assistant.";
export const AI_REFUSED_ERROR = "Your account can't use the assistant right now.";
export const AI_STAFF_MODEL_ERROR = "That model is for staff.";
export const AI_NEW_ACCOUNT_ERROR = "Your account is brand new. The assistant opens for it in a few minutes.";
export const AI_BURST_ERROR = "You're asking too fast. Wait a moment and try again.";
export const AI_VPN_ERROR =
  "The assistant doesn't work over a VPN, proxy or hosting network. Turn it off and try again. If this is your school or work network, ask a moderator.";

function getDailyLimit(tier: AiTier) {
  return tier === "premium"
    ? AI_PREMIUM_DAILY_REQUEST_LIMIT
    : AI_FREE_DAILY_REQUEST_LIMIT;
}

function usageFromMessages(messages: AiChatMessage[]) {
  return messages.reduce(
    (total, message) => {
      if (message.role === "system") return total;
      if (typeof message.content === "string") {
        total.inputChars += message.content.length;
        return total;
      }
      for (const part of message.content) {
        if (typeof part.text === "string") total.inputChars += part.text.length;
        if (part.type === "image_url" || part.image_url?.url) total.images += 1;
      }
      return total;
    },
    { inputChars: 0, images: 0 },
  );
}

export async function readUsage(actorId: string, tier: AiTier, limit = getDailyLimit(tier)) {
  const today = dayKey();
  const [usage] = await db
    .select()
    .from(aiUsageDaily)
    .where(and(eq(aiUsageDaily.actorId, actorId), eq(aiUsageDaily.day, today)))
    .limit(1);
  const requests = usage?.requests ?? 0;
  return {
    tier,
    day: today,
    requests,
    limit,
    remaining: Math.max(0, limit - requests),
    inputChars: usage?.inputChars ?? 0,
    images: usage?.images ?? 0,
    resetAt: nextResetAt(),
  };
}

export async function incrementUsage(input: {
  actorId: string;
  userId?: string;
  tier: AiTier;
  inputChars: number;
  images: number;
  limit?: number;
}) {
  const today = dayKey();
  const now = new Date().toISOString();
  await db
    .insert(aiUsageDaily)
    .values({
      actorId: input.actorId,
      day: today,
      userId: input.userId,
      tier: input.tier,
      requests: 1,
      inputChars: input.inputChars,
      images: input.images,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [aiUsageDaily.actorId, aiUsageDaily.day],
      set: {
        userId: input.userId,
        tier: input.tier,
        requests: sql`${aiUsageDaily.requests} + 1`,
        inputChars: sql`${aiUsageDaily.inputChars} + ${input.inputChars}`,
        images: sql`${aiUsageDaily.images} + ${input.images}`,
        updatedAt: now,
      },
    });
  return readUsage(input.actorId, input.tier, input.limit);
}

// ponytail: kept in this process's memory, so a restart forgets it and each
// process that served these routes would give an account a budget of its own.
// Only the chat process is sent /api/ai/* (ROLE=api does not register them),
// so today it is one budget; count in the database if that ever changes.
const bursts = new Map<string, number[]>();
const BURST_WINDOW_MS = 60_000;

/** True, and counted, while the account is under AI_BURST_PER_MINUTE. */
export function takeAiBurst(userId: string, now = Date.now()): boolean {
  const recent = (bursts.get(userId) ?? []).filter((t) => now - t < BURST_WINDOW_MS);
  if (recent.length >= AI_BURST_PER_MINUTE) {
    bursts.set(userId, recent);
    return false;
  }
  recent.push(now);
  bursts.set(userId, recent);
  if (bursts.size > 5000) {
    for (const [id, ts] of bursts) if (ts.every((t) => now - t >= BURST_WINDOW_MS)) bursts.delete(id);
  }
  return true;
}

/** A VPN, proxy or rented server, by signup's rules: the allowlist and school
 * networks pass, and no answer from the provider is no refusal. */
async function onAnonymousNetwork(req: FastifyRequest): Promise<boolean> {
  const ip = realClientIp(req);
  // `background` takes whatever is cached for the address (72 h) and meters
  // the lookup for one that is not, so this costs a lookup per new address
  // and never one per request.
  let verdict = await checkIpIntelligence(ip, req.log, { background: true });
  // Refusing takes a current listing: an exit delisted since the cached
  // answer is somebody's home line by now. A refused address is asked about
  // again once per freshness window (15 minutes, or its delist time).
  if (verdict.blocked && !(Date.parse(verdict.freshUntil ?? "") > Date.now()))
    verdict = await checkIpIntelligence(ip, req.log);
  if (verdict.blocked) req.log.info({ ip, reasons: verdict.reasons }, "ai: refused on an anonymous network");
  return verdict.blocked;
}

/** Which rows a route counts in, and the account's limit there. The device
 * and network ceilings are that limit times their factors. */
export type AiQuota = {
  /** "" for the assistant's rows; "dj:" keeps the music DJ's apart. */
  prefix: "" | "dj:";
  /** Defaults to the tier's daily limit. */
  limit?: number;
  /** Names the limit in the 429. */
  name: string;
};
export const AI_CHAT_QUOTA: AiQuota = { prefix: "", name: "AI" };

type AiUsage = Awaited<ReturnType<typeof readUsage>>;
type AiPass = { user: Actor; tier: AiTier };
type AiCountedPass = AiPass & {
  usage: AiUsage;
  /** Counts the request on the account, its browser and its network. */
  count: (inputChars: number, images?: number) => Promise<AiUsage>;
};

/**
 * Every route that spends a model call starts here. In order: sign-in (401),
 * a chat ban or banned browser (403), then for everyone but staff a
 * brand-new account (403), the per-minute limit (429), a VPN or hosting
 * address (403) and, with `quota`, the day's limit for the account, its
 * browser and its network (429). It has already replied when it returns
 * null. Without `quota` nothing is counted (a chat's title).
 */
export function aiGate(req: FastifyRequest, reply: FastifyReply, quota: AiQuota): Promise<AiCountedPass | null>;
export function aiGate(req: FastifyRequest, reply: FastifyReply): Promise<AiPass | null>;
export async function aiGate(
  req: FastifyRequest,
  reply: FastifyReply,
  quota?: AiQuota,
): Promise<AiPass | AiCountedPass | null> {
  const refuse = (status: number, body: Record<string, unknown>) => {
    reply.status(status).send(body);
    return null;
  };
  const user = await getUserFromAccessToken(req);
  if (!user) return refuse(401, { error: AI_SIGN_IN_ERROR });
  // The owner's call: a chat ban, or a banned browser on an account that
  // is not exempt, costs the assistant too (checkChatAccess reads both).
  if (await checkChatAccess(user.id, req)) return refuse(403, { error: AI_REFUSED_ERROR });
  const tier = await getTier(user);
  const staff = tier === "staff";
  if (!staff) {
    if (Date.now() - Date.parse(user.createdAt) < AI_MIN_ACCOUNT_AGE_MS)
      return refuse(403, { error: AI_NEW_ACCOUNT_ERROR });
    // A slide puzzle a day. Before the burst, so being sent to solve it does
    // not also use up a turn.
    if (dailyCheckDue(user.id, req.body)) return refuse(403, { ...DAILY_CHECK });
    if (!takeAiBurst(user.id)) return refuse(429, { error: AI_BURST_ERROR });
    if (await onAnonymousNetwork(req)) return refuse(403, { error: AI_VPN_ERROR });
  }
  if (!quota) return { user, tier };

  const limit = quota.limit ?? getDailyLimit(tier);
  const actorId = `${quota.prefix}user:${user.id}`;
  const usage = await readUsage(actorId, tier, limit);
  // The signed id the request sent (body `did`, else the cookie), else the
  // browser the session signed in on.
  const did =
    readDid(req, (req.body as { did?: unknown } | null)?.did) ??
    tokenDid(getTokenFromHeader(req.headers.authorization as string | undefined), user.id);
  // ponytail: with no device id at all (a build from before the client sent
  // one, on a session older than device ids) only the account's limit and
  // the network's ceiling hold the request. Refuse it instead once those
  // builds have aged out of caches.
  const ip = realClientIp(req);
  const shared: [string, number][] = staff
    ? []
    : [
        ...(did ? [[`${quota.prefix}did:${did}`, AI_DEVICE_CEILING_FACTOR] as [string, number]] : []),
        // The /64 for IPv6, where the address itself changes at will. A school
        // or other shared network is hundreds of real people behind one
        // address, and 20 accounts' worth would be gone by lunch: it is
        // counted there and never refused, as nothing else punishes by
        // address on one (networkClass).
        [
          `${quota.prefix}${stableIpActor(ipNetKey(ip))}`,
          (await networkClass(ip)) === "normal" ? AI_NETWORK_CEILING_FACTOR : Infinity,
        ],
      ];
  let spent = usage.remaining <= 0;
  for (const [id, factor] of shared)
    spent ||= (await readUsage(id, tier, limit)).requests >= limit * factor;
  if (!staff && spent)
    return refuse(429, {
      error: `Daily ${quota.name} limit reached. Your usage resets at ${usage.resetAt}.`,
      // A spent browser or network leaves this account nothing either.
      usage: { ...usage, remaining: 0 },
    });

  const count = async (inputChars: number, images = 0) => {
    const updated = await incrementUsage({ actorId, userId: user.id, tier, inputChars, images, limit });
    // No userId on these: a row is many accounts, and /api/mod/ai-usage
    // lists by the account a row belongs to.
    for (const [id] of shared) await incrementUsage({ actorId: id, tier, inputChars, images });
    return updated;
  };
  return { user, tier, usage, count };
}

function normalizeMessages(body: AiChatReqBody | null): AiChatMessage[] | null {
  if (!body?.messages || !Array.isArray(body.messages)) {
    return null;
  }
  const conversationHistory = body.messages.filter((m) => m.role !== "system");
  const recentHistory = conversationHistory.slice(-AI_MAX_CONTEXT_MESSAGES);
  const normalized = recentHistory
    .map((m) => {
      const role = (
        m.role === "assistant" ? "assistant" : "user"
      ) as AiChatMessage["role"];
      let content: AiMessageContent;
      if (Array.isArray(m.content)) {
        content = m.content
          .filter((part) => {
            if (part.type === "text") return part.text?.trim().length > 0;
            if (part.type === "image_url") return !!part.image_url?.url;
            return false;
          })
          .map((part) => {
            if (part.type === "text")
              return { type: "text" as const, text: part.text.trim() };
            return {
              type: "image_url" as const,
              image_url: { url: part.image_url.url },
            };
          });
        if ((content as unknown[]).length === 0) return null;
      } else {
        const text = String(m.content ?? "").trim();
        if (!text) return null;
        if (text.length > AI_MAX_MESSAGE_LENGTH) return "toolong";
        content = text;
      }
      return { role, content };
    })
    .filter(Boolean);
    if (normalized.includes("toolong")) return [];
  const valid = normalized as AiChatMessage[];
  if (valid.length === 0) return null;
  return [{ role: "system", content: sysprompt }, ...valid];
}

export async function aiRoutes(fastify: FastifyInstance) {
  fastify.get("/api/ai/usage", async (req, res) => {
    const user = await getUserFromAccessToken(req);
    // A visitor has no count: the page shows an empty meter on anything but 200.
    if (!user) return res.status(401).send({ error: AI_SIGN_IN_ERROR });
    return readUsage(`user:${user.id}`, await getTier(user));
  });

  fastify.post("/api/ai/chat", {
    config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
  }, async (req, res) => {
    const body = req.body as AiChatReqBody;
    const pass = await aiGate(req, res, AI_CHAT_QUOTA);
    if (!pass) return;
    const { usage } = pass;
    const messages = normalizeMessages(body);
    if (messages === null) {
      res.status(400);
      return res.send({ error: "Invalid AI request body." });
    }
    if (messages.length === 0) {
      res.status(400);
      return res.send({
        error: `Messages must be less than or equal to ${AI_MAX_MESSAGE_LENGTH} characters.`,
      });
    }
    const requestedModel = body?.model?.trim() || AI_DEFAULT_MODEL;
    const staffModel = AI_STAFF_MODELS.has(requestedModel);
    if (requestedModel !== AI_CHAT_MODEL && !staffModel) {
      res.status(400);
      return res.send({
        error: `Unsupported model.`,
        allowedModels: [AI_CHAT_MODEL],
      });
    }
    if (staffModel && pass.tier !== "staff") {
      res.status(403);
      return res.send({ error: AI_STAFF_MODEL_ERROR });
    }
    try {
      const measured = usageFromMessages(messages);
      const completion = await createAiChatCompletion({
        model: requestedModel,
        messages,
      });
      const updatedUsage = await pass.count(measured.inputChars, measured.images);
      res.status(200);
      return res.send({
        model: completion.model,
        content: completion.content,
        reasoning: completion.reasoning,
        usage: updatedUsage,
      });
    } catch (e) {
      console.error("AI Request Failed!", {
        error: e instanceof Error ? e.message : String(e),
        providerStatus: e instanceof AiProviderError ? e.status : undefined,
        clientIp: realClientIp(req),
        model: requestedModel,
      });
      res.status(502);
      return res.send({
        error: e instanceof Error ? e.message : "AI request failed.",
        usage,
      });
    }
  });

  // Names a chat from its opening exchange. Not counted against the daily
  // quota: it is a side effect of a chat request that already was, and a
  // failure here only leaves the client's truncated fallback title in place.
  // It is still a model call, so it passes the same gate.
  fastify.post("/api/ai/title", {
    config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
  }, async (req, res) => {
    if (!(await aiGate(req, res))) return;
    const body = (req.body ?? {}) as AiTitleReqBody;
    const message = String(body.message ?? "").trim();
    const reply = String(body.reply ?? "").trim();
    if (!message) {
      res.status(400);
      return res.send({ error: "Invalid AI request body." });
    }
    const excerpt = [
      `User: ${message.slice(0, AI_TITLE_INPUT_MAX_LENGTH)}`,
      reply ? `Assistant: ${reply.slice(0, AI_TITLE_INPUT_MAX_LENGTH)}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    try {
      const completion = await createAiChatCompletion({
        model: AI_TITLE_MODEL,
        temperature: 0.3,
        signal: AbortSignal.timeout(AI_TITLE_TIMEOUT_MS),
        messages: [
          { role: "system", content: titlePrompt },
          { role: "user", content: excerpt },
        ],
      });
      const title = cleanTitle(completion.content);
      if (!title) throw new Error("AI provider returned an empty title");
      return res.send({ title });
    } catch (e) {
      console.error("AI title request failed", {
        error: e instanceof Error ? e.message : String(e),
        providerStatus: e instanceof AiProviderError ? e.status : undefined,
        clientIp: realClientIp(req),
      });
      res.status(502);
      return res.send({ error: "Could not generate a title." });
    }
  });
}
