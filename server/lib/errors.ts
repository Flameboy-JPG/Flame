/**
 * Error reporting: keeps 5xx details out of responses, makes sure nothing
 * fails silently, and optionally pushes alerts to a webhook.
 *
 * There is no third-party monitoring here on purpose -- no new dependency, no
 * account, nothing to expire. Set ALERT_WEBHOOK_URL to a Discord (or
 * Slack-compatible) webhook and crashes arrive where you already look;
 * leave it unset and this is just structured logging.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

// Read per call, not once at load: bun test shares one module registry across
// files, so a constant would freeze whatever the first importer saw.
const webhook = () => process.env.ALERT_WEBHOOK_URL;
const APP_URL = process.env.APP_URL ?? "cherri";

// A failing route can throw on every request. Alerting on each one would rate
// limit the webhook, bury the first (most useful) report, and in the worst
// case turn an error into an outbound traffic problem of its own.
const WINDOW_MS = 5 * 60_000;
const MAX_PER_WINDOW = 5;
let windowStart = 0;
let sentInWindow = 0;
let suppressed = 0;

// Identical errors repeating are one incident, not hundreds.
const seen = new Map<string, number>();
const DEDUPE_MS = 10 * 60_000;
const DEDUPE_MAX = 500;

async function postAlert(title: string, body: string) {
  if (!webhook()) return;

  const now = Date.now();
  if (now - windowStart > WINDOW_MS) {
    // Report anything muted during the window that just ended.
    if (suppressed > 0) {
      const note = suppressed;
      suppressed = 0;
      windowStart = now;
      sentInWindow = 1;
      void send(`${note} further alert(s) suppressed in the last 5 minutes.`);
    } else {
      windowStart = now;
      sentInWindow = 0;
    }
  }
  if (sentInWindow >= MAX_PER_WINDOW) {
    suppressed++;
    return;
  }
  sentInWindow++;
  await send(`**${title}** \`${APP_URL}\`\n\`\`\`\n${body.slice(0, 1500)}\n\`\`\``);
}

async function send(content: string) {
  const url = webhook();
  if (!url) return;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content, text: content }),
      signal: ctrl.signal,
    }).finally(() => clearTimeout(timer));
  } catch {
    // Alerting must never be able to take the server down.
  }
}

function shouldReport(key: string): boolean {
  const now = Date.now();
  const last = seen.get(key) ?? 0;
  if (now - last < DEDUPE_MS) return false;
  seen.set(key, now);
  // Bounded: this map is keyed by error signature and would otherwise grow
  // without limit on a server that stays up for months.
  if (seen.size > DEDUPE_MAX) {
    for (const [k, t] of seen) if (now - t > DEDUPE_MS) seen.delete(k);
    while (seen.size > DEDUPE_MAX) {
      const oldest = seen.keys().next().value;
      if (oldest === undefined) break;
      seen.delete(oldest);
    }
  }
  return true;
}

// What a risk alert may carry: counts, ASN numbers, account names. An IP or a
// credential in a webhook channel would undo the owner-only rule for raw
// network data, so a caller that slips one in gets it masked here.
function scrubOps(text: string): string {
  return text
    .replace(/\b(token|password|secret|api[_-]?key|authorization)\b\s*[:=]\s*\S+/gi, "$1=[redacted]")
    // Compressed or full IPv6 only: a clock time like 12:34:56 must survive.
    .replace(/(?<![\w:])[0-9a-f:]*::[0-9a-f:]*(?![\w:])/gi, "[ip]")
    .replace(/(?<![\w:])(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}(?![\w:])/gi, "[ip]")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[ip]");
}

/** Pages the owner about a risk event, through the same webhook, dedupe and
 * 5-per-5-minutes cap as a 500. Fire and forget: it never throws and never
 * waits, because the caller is a signup or a chat message. */
export function alertOps(title: string, body: string): void {
  try {
    const t = scrubOps(String(title).slice(0, 100));
    const b = scrubOps(String(body));
    if (!shouldReport(`ops:${t}:${b.slice(0, 200)}`)) return;
    postAlert(t, b).catch(() => {});
  } catch {
    // Alerting must never be able to take the caller down.
  }
}

export function installErrorHandling(fastify: FastifyInstance) {
  fastify.setErrorHandler((err, req: FastifyRequest, reply: FastifyReply) => {
    const status = err.statusCode ?? 500;

    // 4xx is the caller's problem and its message is meant for them --
    // validation failures, bad payloads. Pass those through untouched.
    if (status < 500) {
      return reply.status(status).send({ error: err.message });
    }

    const where = `${req.method} ${req.url}`;
    fastify.log.error({ err, url: req.url, method: req.method }, "unhandled route error");
    if (shouldReport(`${where}:${err.message}`)) {
      void postAlert("500", `${where}\n${err.stack ?? err.message}`);
    }

    // Deliberately generic: err.message on a 500 is an internal detail (file
    // paths, SQL, upstream hostnames) and the client can do nothing with it.
    return reply.status(500).send({ error: "Something went wrong on our end." });
  });

  process.on("unhandledRejection", (reason) => {
    const text = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);
    fastify.log.error({ reason }, "unhandled promise rejection");
    if (shouldReport(`rejection:${text.slice(0, 200)}`)) {
      void postAlert("Unhandled rejection", text);
    }
    // Not fatal on purpose. Most rejections here come from fire-and-forget
    // background work (coin bookkeeping, mail, moderation callbacks) and
    // killing every chat session over one is the worse outcome.
  });

  process.on("uncaughtException", (err) => {
    fastify.log.fatal({ err }, "uncaught exception - exiting");
    void postAlert("Uncaught exception - restarting", err.stack ?? err.message);
    // Unlike a rejection this leaves the process in an unknown state, so hand
    // it to pm2 rather than limping on. Give the webhook a moment to flush.
    setTimeout(() => process.exit(1), 1000);
  });
}
