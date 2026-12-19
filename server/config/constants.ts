export const SESSION_COOKIE_NAME = "cherri_session";
export const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30;
/** Bios render in the profile card, the hover popover and every /api/users/list
 * row, so an unbounded one breaks those layouts and bloats the payload. The
 * textarea in src/pages/Profile.tsx keeps its own copy of this number — update
 * both together. */
export const MAX_BIO_LENGTH = 350;
export const MAX_PRONOUNS_LENGTH = 24;
/** Display names sit in every message row, member list and profile card, so an
 * unbounded one breaks those layouts the same way an unbounded bio does. The
 * input in src/pages/Profile.tsx keeps its own copy of this number — update
 * both together. Usernames are separately capped at 24 by USERNAME_REGEX. */
export const MAX_DISPLAY_NAME_LENGTH = 32;

export const USERNAME_REGEX = /^[a-zA-Z0-9_]{1,24}$/;

/* Cloudflare's OpenAI-compatible chat endpoint. Its model ids are dynamic
 * routes owned by the account, so the picker of upstream model names is gone:
 * "primary" answers chats and "title" names them. */
export const AI_CHAT_MODEL = "dynamic/primary";
export const AI_TITLE_MODEL = "dynamic/title";

/** Custom-provider ids on the same gateway, picked in the assistant by staff
 * only. src/lib/aiModels.ts carries the client's copy, and
 * server/routes/ai.test.ts fails when the two lists drift. */
export const AI_STAFF_MODELS = new Set([
  "custom-navy/gpt-6.1-sol",
  "custom-navy/claude-sonnet-5.5",
  "custom-navy/gemini-4-argon",
]);

/** Every id the server will ever send upstream. A client may ask for
 * AI_CHAT_MODEL, staff for AI_STAFF_MODELS too; the title model is internal. */
export const AI_ALLOWED_MODELS = new Set([AI_CHAT_MODEL, AI_TITLE_MODEL, ...AI_STAFF_MODELS]);

export const AI_FREE_DAILY_REQUEST_LIMIT = Number.parseInt(
  process.env.AI_FREE_DAILY_REQUEST_LIMIT ?? "100",
  10,
);
export const AI_PREMIUM_DAILY_REQUEST_LIMIT = Number.parseInt(
  process.env.AI_PREMIUM_DAILY_REQUEST_LIMIT ?? "1000",
  10,
);

export const AI_DEFAULT_MODEL = AI_CHAT_MODEL;
export const AI_MAX_CONTEXT_MESSAGES = 15;
export const AI_MAX_MESSAGE_LENGTH = 8_000;

export const CLOUDFLARE_AI_URL = (
  process.env.CLOUDFLARE_AI_URL ??
  "https://api.cloudflare.com/client/v4/accounts/296773a7b1f990cbd0354765db1a1f23/ai/v1/chat/completions"
).trim();
export const CLOUDFLARE_AI_API_KEY = (
  process.env.CLOUDFLARE_AI_API_KEY ?? ""
).trim();

/* api.navy — the first AI fallback, tried after Cloudflare. OpenAI-compatible;
 * its model ids are its own, so the Cloudflare dynamic routes can't be sent to
 * it. Unset NAVY_API_KEY and the chain goes from Cloudflare straight to
 * Freeway. */
export const NAVY_API_KEY = (process.env.NAVY_API_KEY ?? "").trim();
export const NAVY_BASE_URL = (
  process.env.NAVY_BASE_URL ?? "https://api.navy/v1"
).trim();
export const NAVY_MODEL = (process.env.NAVY_MODEL ?? "gpt-5.4-mini").trim();

/* Freeway — the last AI fallback. OpenAI-compatible, so it drops straight into
 * the same request shape; it takes over when the providers before it are
 * unreachable, rate-limited or erroring. Unset FREEWAY_API_KEY and there is simply no
 * fallback tier, exactly as before. */
export const FREEWAY_API_KEY = (process.env.FREEWAY_API_KEY ?? "").trim();
export const FREEWAY_BASE_URL = (
  process.env.FREEWAY_BASE_URL ?? "https://usefreeway.cfd/v1"
).trim();
/**
 * Freeway's catalogue uses its own ids, so a Cloudflare dynamic route
 * ("dynamic/primary") is a 400 there. Fallback requests go to its
 * auto-router instead, which picks a live frontier model per request — the
 * point of the fallback is to answer at all, and the response reports the
 * model actually used.
 */
export const FREEWAY_MODEL = (process.env.FREEWAY_MODEL ?? "frontier").trim();

/* Report assistant (server/lib/reportAssistant.ts). Dynamic routes in the
 * Cloudflare AI Gateway behind CLOUDFLARE_AI_URL: "mod" is the assistant's own,
 * and "primary" (AI chat's) answers when it errors, stalls or replies with
 * something unreadable. Like AI chat's routes they only resolve when that URL
 * is the gateway, not the default Workers AI endpoint. An empty
 * REPORT_ASSISTANT_MODEL turns the assistant off. */
export const REPORT_ASSISTANT_MODEL = (process.env.REPORT_ASSISTANT_MODEL ?? "dynamic/mod").trim();
export const REPORT_ASSISTANT_FALLBACK_MODEL = (
  process.env.REPORT_ASSISTANT_FALLBACK_MODEL ?? "dynamic/primary"
).trim();

/** Read per call, like proxycheckKey(): bun test shares one module registry
 * across files, so a constant froze whatever the first importer's env said. */
export function ipIntelligenceEnabled(): boolean {
  return (process.env.IP_INTELLIGENCE_ENABLED ?? "false").trim().toLowerCase() !== "false";
}

function envInt(name: string, fallback: number): number {
  const parsed = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function envBool(name: string, fallback: boolean): boolean {
  const raw = (process.env[name] ?? "").trim().toLowerCase();
  if (!raw) return fallback;
  return raw !== "false" && raw !== "0" && raw !== "no";
}

/* --- Direct messages ------------------------------------------------------ */
/** Kill switch: DMS_ENABLED=0 (or false/no) turns every DM endpoint off. */
export const DMS_ENABLED = envBool("DMS_ENABLED", true);
export const DM_MESSAGE_MAX = envInt("DM_MESSAGE_MAX", 2000);
export const DM_GROUP_MAX_MEMBERS = envInt("DM_GROUP_MAX_MEMBERS", 16);
/** New conversations one account may start per day. Counting the behaviour, not
 * the text, is what makes mass-approaching strangers visible. */
export const DM_REQUESTS_PER_DAY = envInt("DM_REQUESTS_PER_DAY", 20);
export const DM_SEND_PER_MINUTE_TRUSTED = envInt("DM_SEND_PER_MINUTE_TRUSTED", 30);
export const DM_SEND_PER_MINUTE_LIMITED = envInt("DM_SEND_PER_MINUTE_LIMITED", 6);
/** How long dm_flags rows (and the message context copied into them) are kept. */
export const DM_FLAG_RETENTION_DAYS = envInt("DM_FLAG_RETENTION_DAYS", 30);
/** Declining should end a request, not restart it: 72h in the old gate. */
export const DM_DECLINE_COOLDOWN_DAYS = envInt("DM_DECLINE_COOLDOWN_DAYS", 3);
export const EMAIL_VERIFY_TTL_HOURS = envInt("EMAIL_VERIFY_TTL_HOURS", 24);

/** Composite 0-100 score at or above which a signup is refused. */
export const IP_INTELLIGENCE_BLOCK_THRESHOLD = envInt("IP_INTELLIGENCE_BLOCK_THRESHOLD", 70);
/** Kept short: this sits in front of the register handler, so a slow provider
 * would otherwise be indistinguishable from a broken signup form. A lookup
 * that runs out lets the signup through and is re-checked after the reply. */
export const IP_INTELLIGENCE_TIMEOUT_MS = envInt("IP_INTELLIGENCE_TIMEOUT_MS", 1500);
/** 3 days: how long what a lookup said about the network (school or not,
 * ASN, home line, place) is kept for links, network classes and the staff
 * dossier. A signup asks again much sooner (freshUntil in intelligence.ts). */
export const IP_INTELLIGENCE_CACHE_TTL_HOURS = envInt("IP_INTELLIGENCE_CACHE_TTL_HOURS", 72);
/** proxycheck.io API key; unset turns lookups off. A function so tests can
 * set it per case. proxycheck only reads it from the query string, so a URL
 * built with it is never logged or put in an error. */
export function proxycheckKey(): string {
  return (process.env.PROXYCHECK_KEY ?? "").trim();
}
export const PROXYCHECK_BASE_URL = "https://proxycheck.io/v3";
export const PROXYCHECK_USAGE_URL = "https://proxycheck.io/dashboard/export/usage/";
/** iCloud Private Relay is technically a proxy, but it's on by default for a
 * large share of iPhone users — blocking it costs more real signups than it
 * stops alts. Off unless relay abuse actually shows up. */
export const IP_INTELLIGENCE_BLOCK_ICLOUD_RELAY = envBool("IP_INTELLIGENCE_BLOCK_ICLOUD_RELAY", false);
/** Turn this off first if filtered school networks (Zscaler, iBoss, Lightspeed)
 * start getting caught — it keeps VPN/proxy/Tor/abuser blocking intact. */
export const IP_INTELLIGENCE_BLOCK_DATACENTER = envBool("IP_INTELLIGENCE_BLOCK_DATACENTER", true);

/* Hard-block content filter (contentFilter.ts).
 *
 * The regex tier always runs. AI tier only fires when a lighter "suspicion"
 * regex hits — i.e. sexual signals present but not conclusive. Fail-open on
 * any AI error so chat is never blocked by an outage in the classifier.
 */
export const CONTENT_FILTER_AI_ENABLED = envBool("CONTENT_FILTER_AI_ENABLED", true);
export const CONTENT_FILTER_TIMEOUT_MS = envInt("CONTENT_FILTER_TIMEOUT_MS", 2500);
export const CONTENT_FILTER_MODEL = (
  process.env.CONTENT_FILTER_MODEL ?? AI_CHAT_MODEL
).trim();

/* Watched and new account check (contentFilterAi.ts classifyWatched). Only a
 * message omni-moderation flagged waits on it. The default model reasons
 * first and takes 3-3.5 s, and 4 s timed out on the hard messages, which are
 * the ones that matter; on a timeout omni's scores decide alone. */
export const WATCH_CHECK_MODEL = (process.env.WATCH_CHECK_MODEL ?? AI_CHAT_MODEL).trim();
export const WATCH_CHECK_TIMEOUT_MS = envInt("WATCH_CHECK_TIMEOUT_MS", 10000);

/* Direct-message check (contentFilterAi.ts classifyDm). Runs on every DM and
 * is sent to the Cloudflare gateway only: the general chat providers answer an
 * explicit message with a polite refusal, which would read as "nothing wrong". */
export const DM_CHECK_MODEL = (process.env.DM_CHECK_MODEL ?? AI_CHAT_MODEL).trim();
export const DM_CHECK_TIMEOUT_MS = envInt("DM_CHECK_TIMEOUT_MS", 10000);

/* Bio automod (server/lib/bioModeration.ts). Deterministic link/PII/slur/word-filter
 * checks run first; clean bios then go to the Cloudflare gateway model with
 * per-call nonce isolation and canary token verification. Fails closed on
 * gateway errors when CLOUDFLARE_AI_API_KEY is configured. */
export const BIO_MODERATION_AI_ENABLED = envBool("BIO_MODERATION_AI_ENABLED", true);
export const BIO_MODERATION_MODEL = (process.env.BIO_MODERATION_MODEL ?? AI_CHAT_MODEL).trim();
export const BIO_MODERATION_TIMEOUT_MS = envInt("BIO_MODERATION_TIMEOUT_MS", 10000);
export const BIO_MODERATION_FAIL_OPEN = envBool("BIO_MODERATION_FAIL_OPEN", false);

/* Vision link scanner for uploaded images (server/lib/imageLinkScan.ts). Runs
 * on chat uploads in no-links channels and on profile pfps/banners to catch
 * screenshots of URLs, obfuscated links, .gg invites, and QR codes. */
export const IMAGE_LINK_SCAN_ENABLED = envBool("IMAGE_LINK_SCAN_ENABLED", true);
export const IMAGE_LINK_SCAN_MODEL = (process.env.IMAGE_LINK_SCAN_MODEL ?? AI_CHAT_MODEL).trim();
export const IMAGE_LINK_SCAN_TIMEOUT_MS = envInt("IMAGE_LINK_SCAN_TIMEOUT_MS", 12000);
export const IMAGE_LINK_SCAN_FAIL_OPEN = envBool("IMAGE_LINK_SCAN_FAIL_OPEN", false);
