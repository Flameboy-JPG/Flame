// The assistant's models. The first is everyone's and the default; the rest
// only staff may pick, and the server refuses them to anyone else
// (AI_STAFF_MODELS in server/config/constants.ts, held to this list by
// server/routes/ai.test.ts).

export type AiProvider = "openai" | "anthropic" | "google";

export interface AiModel {
  id: string;
  label: string;
  provider: AiProvider;
}

export const AI_MODELS: AiModel[] = [
  { id: "dynamic/primary", label: "GPT-6 Luna", provider: "openai" },
  { id: "custom-navy/gpt-6.1-sol", label: "GPT-6.1 Sol", provider: "openai" },
  { id: "custom-navy/claude-sonnet-5.5", label: "Claude Sonnet 5.5", provider: "anthropic" },
  { id: "custom-navy/gemini-4-argon", label: "Gemini 4 Argon", provider: "google" },
];

export const DEFAULT_AI_MODEL = AI_MODELS[0].id;

/** What a chat is sent with: its own pick for staff, and the default for
 * everyone else and for ids saved before the picker (or dropped from it). */
export function chatModel(model: string | undefined, staff: boolean): string {
  return staff && AI_MODELS.some((m) => m.id === model) ? model! : DEFAULT_AI_MODEL;
}
