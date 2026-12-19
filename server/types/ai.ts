import {
  AI_ALLOWED_MODELS,
  AI_DEFAULT_MODEL,
  CLOUDFLARE_AI_API_KEY,
  CLOUDFLARE_AI_URL,
  FREEWAY_API_KEY,
  FREEWAY_BASE_URL,
  FREEWAY_MODEL,
  NAVY_API_KEY,
  NAVY_BASE_URL,
  NAVY_MODEL,
} from "../config/constants";

export interface AiChatMessage {
  role: "system" | "user" | "assistant";
  content:
    | string
    | Array<{
        type?: string;
        text?: string;
        image_url?: { url: string };
      }>;
}

interface OpenAiCompatibleChoice {
  message?: {
    content?: string | Array<{ type?: string; text?: string }>;
    // Where a thinking model's reasoning comes back: `reasoning_content` from
    // DeepSeek-style servers and Workers AI, `reasoning` from OpenRouter-style
    // ones. Neither is part of OpenAI's own shape.
    reasoning_content?: unknown;
    reasoning?: unknown;
  };
}

interface OpenAiCompatibleResponse {
  error?: {
    message?: string;
  };
  choices?: OpenAiCompatibleChoice[];
}

export class AiProviderError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "AiProviderError";
    this.status = status;
  }
}

function chatCompletionsUrl(base: string) {
  const baseUrl = base.replace(/\/+$/, "");
  if (!baseUrl) {
    throw new Error("AI provider base URL is not configured");
  }

  if (baseUrl.endsWith("/chat/completions")) {
    return baseUrl;
  }

  if (baseUrl.endsWith("/v1")) {
    return `${baseUrl}/chat/completions`;
  }

  return `${baseUrl}/v1/chat/completions`;
}

interface AiProvider {
  name: string;
  url: string;
  key: string;
  /** What this provider should be asked for, given what the caller wanted. */
  modelFor: (requested: string) => string;
}

/**
 * Tried in order. Cloudflare answers first; api.navy and then Freeway follow
 * when their keys are set, so an outage or a rate-limit degrades to a slower
 * answer instead of a 502.
 */
export function providers(): AiProvider[] {
  const list: AiProvider[] = [
    {
      name: "cloudflare",
      url: chatCompletionsUrl(CLOUDFLARE_AI_URL),
      key: CLOUDFLARE_AI_API_KEY,
      modelFor: (requested) => requested,
    },
  ];
  if (NAVY_API_KEY) {
    list.push({
      name: "navy",
      url: chatCompletionsUrl(NAVY_BASE_URL),
      key: NAVY_API_KEY,
      // See NAVY_MODEL: Cloudflare's dynamic route ids don't exist there.
      modelFor: () => NAVY_MODEL,
    });
  }
  if (FREEWAY_API_KEY) {
    list.push({
      name: "freeway",
      url: chatCompletionsUrl(FREEWAY_BASE_URL),
      key: FREEWAY_API_KEY,
      // See FREEWAY_MODEL: its catalogue doesn't share ids with the primary.
      modelFor: () => FREEWAY_MODEL,
    });
  }
  return list;
}

function normalizeModel(model: string | null | undefined) {
  if (!model || !AI_ALLOWED_MODELS.has(model)) {
    return AI_DEFAULT_MODEL;
  }

  return model;
}

function getResponseText(data: OpenAiCompatibleResponse): string {
  const content = data.choices?.[0]?.message?.content;
  if (typeof content === "string") {
    return content.trim();
  }

  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part.text === "string" ? part.text : ""))
      .join("")
      .trim();
  }

  return "";
}

// A model that thinks out loud in the answer itself puts it first, in tags.
const THINK_BLOCK = /^\s*<think>([\s\S]*?)<\/think>/;

function readCompletion(data: OpenAiCompatibleResponse) {
  let content = getResponseText(data);
  const message = data.choices?.[0]?.message;
  const field = [message?.reasoning_content, message?.reasoning].find(
    (r): r is string => typeof r === "string" && r.trim() !== "",
  );
  let reasoning = field?.trim() ?? "";
  const think = content.match(THINK_BLOCK);
  if (think) {
    reasoning ||= think[1].trim();
    content = content.slice(think[0].length).trim();
  }
  return { content, reasoning };
}

export async function createAiChatCompletion(input: {
  model?: string | null;
  messages: AiChatMessage[];
  /** Sampling override. Left off for chat so the provider default applies. */
  temperature?: number;
  /** Lets background callers bound how long they'll wait — an interactive
   * chat request can afford to hang, a fire-and-forget classifier can't. */
  signal?: AbortSignal;
  /** Sends exactly this id to the Cloudflare gateway and nowhere else. Its
   * custom-provider ids mean nothing to navy or freeway, and a caller that
   * runs its own model fallback needs to know which model failed. */
  gatewayModel?: string;
  /** Sent as max_tokens. A reasoning model counts its thinking against it,
   * and the gateway's default (512) can run out before any answer. */
  maxTokens?: number;
}) {
  const requested = input.gatewayModel ?? normalizeModel(input.model);
  let lastError: unknown;
  const chain = input.gatewayModel
    ? providers().filter((p) => p.name === "cloudflare")
    : providers();

  for (const provider of chain) {
    const model = provider.modelFor(requested);
    try {
      const response = await fetch(provider.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(provider.key ? { Authorization: `Bearer ${provider.key}` } : {}),
        },
        body: JSON.stringify({
          model,
          messages: input.messages,
          ...(input.temperature === undefined
            ? {}
            : { temperature: input.temperature }),
          ...(input.maxTokens === undefined
            ? {}
            : { max_tokens: input.maxTokens }),
        }),
        signal: input.signal,
      });

      const data = (await response
        .json()
        .catch(() => ({}))) as OpenAiCompatibleResponse;

      if (!response.ok) {
        throw new AiProviderError(
          data.error?.message ||
            `AI provider request failed with status ${response.status}`,
          response.status,
        );
      }

      const { content, reasoning } = readCompletion(data);
      if (!content) {
        throw new Error("AI provider returned an empty response");
      }

      // Reports what actually answered, not what was asked for: on a fallback
      // those differ, and the client shows this back to the user.
      return { model, content, reasoning };
    } catch (error) {
      // The caller gave up (timeout, disconnect). Trying the next provider
      // would ignore that and hold the request open past its deadline.
      if (input.signal?.aborted) throw error;
      lastError = error;
      console.warn(
        `[ai] ${provider.name} (${model}) failed:`,
        error instanceof Error ? error.message : error,
      );
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("AI request failed.");
}
