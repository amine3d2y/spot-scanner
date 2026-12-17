import type { AiClient } from "../ai/analyze";
import type { Candle } from "../candles/types";
import { buildFreePayload } from "./payload";
import { freeModePolicy, type FreeRegime } from "./policy";
import { parseFreeAiText } from "./schema";
import { validateFreeOutput, type ValidatedFreeSignal } from "./validate";
import { renderFreeChartPng } from "../ai/chart-image-free";
import type { FreeStrategy } from "./types";

export interface FreeSignalPatch extends ValidatedFreeSignal {
  status: "PENDING" | "NO_TRADE" | "REJECTED";
  aiJson?: Record<string, unknown>;
  rejectReason?: string;
}
export interface FreeSignalStore {
  claim(input: {
    symbol: string; timeframe: "4h"; candleCloseTime: number; strategy: FreeStrategy;
    mode: "FREE"; regimeState: FreeRegime; reducedRisk: boolean; promptVersion: string; model: string;
  }): Promise<number | null>;
  complete(id: number, patch: FreeSignalPatch): Promise<void>;
  release(id: number): Promise<void>;
  todayCalls(): Promise<number>;
  addUsage(calls: number, tokensIn: number, tokensOut: number): Promise<void>;
}
export interface FreePipelineDeps {
  store: FreeSignalStore; ai: AiClient; model: string;
  prompt: { version: string; system: string };
  regime: FreeRegime; minRr: number;
  /** Inject the existing MAX_RISK_PCT constant; do not duplicate its value here. */
  maxRiskPct: number;
  dailyCap: number; chartBars?: number;
}
export interface FreePipelineResult {
  status: "ANALYZED" | "DUPLICATE" | "CAPPED" | "SKIPPED_REGIME" | "ERROR";
  verdict?: "BUY_ZONE" | "WATCH" | "NO_TRADE";
  reason?: string; attempts?: number; tokensIn?: number; tokensOut?: number;
}

/** One symbol per invocation. Caller (9C) owns universe selection and scheduling. */
export async function analyzeFreeSymbol(input: {
  symbol: string; c4h: Candle[]; c1h: Candle[];
}, d: FreePipelineDeps): Promise<FreePipelineResult> {
  const policy = freeModePolicy(d.regime);
  if (!policy.newSignals) return { status: "SKIPPED_REGIME", reason: "RISKY" };
  if (input.c4h.length < 200) return { status: "ERROR", reason: "يلزم تاريخ كافٍ لحساب EMA200" };
  const used = await d.store.todayCalls();
  if (used >= d.dailyCap) return { status: "CAPPED" };
  const payload = buildFreePayload({ ...input, regime: d.regime });
  const candleCloseTime = input.c4h.at(-1)!.closeTime;
  const image = renderFreeChartPng(input.c4h, d.chartBars ?? 80);
  let id: number | null = null;
  // Claim uses a provisional strategy key; storage should enforce the FREE symbol/timeframe/candle
  // uniqueness guard before the model call. X is the neutral reservation key.
  id = await d.store.claim({
    symbol: input.symbol, timeframe: "4h", candleCloseTime, strategy: "OTHER",
    mode: "FREE", regimeState: d.regime, reducedRisk: policy.reducedRisk,
    promptVersion: d.prompt.version, model: d.model,
  });
  if (id === null) return { status: "DUPLICATE" };

  const base = `حلّل السوق بحرية وأجب JSON فقط.\\n${JSON.stringify(payload)}`;
  let userText = base, tokensIn = 0, tokensOut = 0, lastError = "";
  try {
    for (let attempt = 1; attempt <= 2; attempt++) {
      const response = await d.ai.complete({ model: d.model, system: d.prompt.system, userText, imagePng: image, maxTokens: 1800 });
      tokensIn += response.tokensIn; tokensOut += response.tokensOut;
      await d.store.addUsage(1, response.tokensIn, response.tokensOut);
      try {
        const output = parseFreeAiText(response.text);
        const validation = validateFreeOutput(output, {
          regime: d.regime,
          anchors: payload.anchors,
          candles: input.c4h,
          minRr: d.minRr,
          maxRiskPct: d.maxRiskPct,
        });
        if (!validation.ok) {
          await d.store.complete(id, {
            status: "REJECTED", verdict: output.verdict, strategy: output.strategy, strategyLabel: output.strategy_label,
            confidence: output.confidence, entryLow: null, entryHigh: null, stopLoss: null, t1: null, t2: null, t3: null,
            rr: null, targetsSource: "MODEL", conditionsMet: output.conditions_met, conditionsMissing: output.conditions_missing,
            reasoning: output.reasoning, invalidation: output.invalidation, waitFor: output.wait_for,
            evidence: output.evidence, concerns: output.concerns, recheckAfterCandles: output.recheck_after_candles,
            wakeConditions: output.wake_conditions, rejectReason: validation.reason,
            aiJson: { ...output, _attempts: attempt },
          });
          return { status: "ANALYZED", verdict: output.verdict, reason: validation.reason, attempts: attempt, tokensIn, tokensOut };
        }
        const signal = validation.signal;
        await d.store.complete(id, {
          ...signal,
          status: signal.verdict === "NO_TRADE" ? "NO_TRADE" : "PENDING",
          aiJson: { ...output, _attempts: attempt, targets_source: signal.targetsSource },
        });
        return { status: "ANALYZED", verdict: signal.verdict, attempts: attempt, tokensIn, tokensOut };
      } catch (e) {
        lastError = e instanceof Error ? e.message : String(e);
        userText = `${base}\\nالرد السابق غير صالح: ${lastError}. أعد JSON واحداً مطابقاً للمخطط فقط.`;
        if (attempt === 2) throw e;
      }
    }
    throw new Error(lastError || "FREE analysis failed");
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    if (reason.includes("غير صالح") || reason.includes("JSON")) {
      await d.store.complete(id, {
        status: "REJECTED", verdict: "NO_TRADE", strategy: "OTHER", strategyLabel: "",
        confidence: 0, entryLow: null, entryHigh: null, stopLoss: null, t1: null, t2: null, t3: null,
        rr: null, targetsSource: "MODEL", conditionsMet: [], conditionsMissing: [], reasoning: "رد النموذج غير صالح.",
        invalidation: "", waitFor: "", evidence: [], concerns: [], recheckAfterCandles: 2, wakeConditions: [],
        rejectReason: reason,
      });
    } else await d.store.release(id);
    return { status: "ERROR", reason, attempts: 2, tokensIn, tokensOut };
  }
}
