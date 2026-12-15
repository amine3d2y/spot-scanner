import type { Env } from "../env";
import { createAnthropicClient, type AiClient } from "./analyze";
import { createGeminiClient } from "./gemini";

export interface ResolvedAi { client: AiClient; model: string; provider: "anthropic" | "gemini" }

/**
 * Picks the AI provider from env.
 *  - AI_PROVIDER=gemini|anthropic forces one.
 *  - Otherwise: Anthropic if its key+model are set, else Gemini if its key+model are set.
 * Returns null when neither is fully configured (the scan is then SKIPPED).
 */
export function resolveAi(env: Env): ResolvedAi | null {
  const anthropicOk = !!(env.ANTHROPIC_API_KEY && env.ANTHROPIC_MODEL);
  const geminiOk = !!(env.GEMINI_API_KEY && env.GEMINI_MODEL);
  const want = env.AI_PROVIDER ?? (anthropicOk ? "anthropic" : geminiOk ? "gemini" : undefined);
  if (want === "gemini" && geminiOk) return { client: createGeminiClient(env.GEMINI_API_KEY!), model: env.GEMINI_MODEL!, provider: "gemini" };
  if (want === "anthropic" && anthropicOk) return { client: createAnthropicClient(env.ANTHROPIC_API_KEY!), model: env.ANTHROPIC_MODEL!, provider: "anthropic" };
  return null;
}
