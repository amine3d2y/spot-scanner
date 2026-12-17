import Anthropic from "@anthropic-ai/sdk";
import type { Candidate } from "../detectors/types";
import { allowedPrices } from "./validate";
import type { LoadedPrompt } from "./prompt-loader";
import type { MarketSnapshot } from "./market-snapshot";
import { parseAiText, type AiOutput } from "./schema";

export interface AiRequest { model: string; system: string; userText: string; imagePng: Buffer; maxTokens: number }
export interface AiResponse { text: string; tokensIn: number; tokensOut: number }
/** Thin seam so tests can run without the network. */
export interface AiClient { complete(req: AiRequest): Promise<AiResponse> }

export function createAnthropicClient(apiKey: string): AiClient {
  const sdk = new Anthropic({ apiKey });
  return {
    async complete(r) {
      const res = await sdk.messages.create({
        model: r.model,
        max_tokens: r.maxTokens,
        system: r.system,
        messages: [{
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: "image/png", data: r.imagePng.toString("base64") } },
            { type: "text", text: r.userText },
          ],
        }],
      });
      const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
      return { text, tokensIn: res.usage.input_tokens, tokensOut: res.usage.output_tokens };
    },
  };
}

export interface RegimeInfo { state: string; reducedRisk: boolean }

/** The facts the model sees. Prices come only from the code. */
export function buildUserPayload(c: Candidate, regime: RegimeInfo, snapshot?: MarketSnapshot) {
  return {
    symbol: c.symbol,
    timeframe: c.timeframe,
    strategy: c.strategy,
    strategy_name: c.strategyName,
    zone_kind: c.zoneKind,
    market_regime: regime.state,
    reduced_risk: regime.reducedRisk,
    last_close: c.price,
    entry_zone: { low: c.entryLow, high: c.entryHigh },
    stop_loss: c.stopLoss,
    targets: c.targets,
    rr_to_t2: Number(c.rr.toFixed(2)),
    levels: c.levels,
    rvol: Number(c.rvol.toFixed(2)),
    dist_from_support_pct: Number(c.distFromSupportPct.toFixed(2)),
    confirmation_1h: { tf: c.confirmation.tf, ok: c.confirmation.ok, detail: c.confirmation.detail },
    conditions_met: c.conditionsMet,
    conditions_missing: c.conditionsMissing,
    base_confidence: c.baseConfidence,
    allowed_prices: allowedPrices(c),
    // Context only. Never merged into allowed_prices.
    ...snapshot,
  };
}

export interface AnalyzeResult { output: AiOutput; tokensIn: number; tokensOut: number; attempts: number; rawText: string }

/** One call; on malformed/invalid JSON, one retry that quotes the error back to the model. */
export async function analyzeCandidate(
  ai: AiClient, model: string, prompt: LoadedPrompt, c: Candidate, regime: RegimeInfo, imagePng: Buffer, maxAttempts = 2, snapshot?: MarketSnapshot,
): Promise<AnalyzeResult> {
  const base = `حلّل هذا الإعداد وأجب بـ JSON فقط.\n${JSON.stringify(buildUserPayload(c, regime, snapshot))}`;
  let userText = base, tokensIn = 0, tokensOut = 0, lastErr = "";
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const res = await ai.complete({ model, system: prompt.system, userText, imagePng, maxTokens: 1500 });
    tokensIn += res.tokensIn; tokensOut += res.tokensOut;
    try {
      return { output: parseAiText(res.text), tokensIn, tokensOut, attempts: attempt, rawText: res.text };
    } catch (e) {
      lastErr = e instanceof Error ? e.message : String(e);
      userText = `${base}\n\nردّك السابق لم يكن JSON صالحاً (${lastErr}). أعد الرد بـ JSON واحد مطابق للصيغة فقط.`;
    }
  }
  throw new Error(`رد النموذج غير صالح بعد ${maxAttempts} محاولات: ${lastErr}`);
}
