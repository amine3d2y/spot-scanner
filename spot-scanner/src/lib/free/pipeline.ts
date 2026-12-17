import type { AiClient } from "../ai/analyze";
import type { Candle } from "../candles/types";
import type { Strategy } from "../detectors/types";
import { buildFreePayload } from "./payload";
import { freeModePolicy, type FreeRegime } from "./policy";
import { parseFreeAiText, type FreeAiOutput } from "./schema";
import { validateFreeOutput, type ValidatedFreeSignal } from "./validate";
import { renderFreeChartPng } from "../ai/chart-image-free";
import { toStoredFreeStrategy } from "./strategy-map";

export class FreeParseError extends Error {
  constructor(message: string) { super(message); this.name = "FreeParseError"; }
}
export interface FreeSignalPatch extends Omit<ValidatedFreeSignal, "strategy"> {
  strategy: Strategy;
  status: "PENDING" | "NO_TRADE" | "REJECTED";
  aiJson?: Record<string, unknown>;
  rejectReason?: string;
}
export interface FreeSignalStore {
  claim(input: {
    symbol: string; timeframe: "4h"; candleCloseTime: number; strategy: Strategy;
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
  if (await d.store.todayCalls() >= d.dailyCap) return { status: "CAPPED" };

  const payload = buildFreePayload({ ...input, regime: d.regime });
  const candleCloseTime = input.c4h.at(-1)!.closeTime;
  const image = renderFreeChartPng(input.c4h, d.chartBars ?? 80);
  // The partial unique FREE index ignores strategy, so this stable X reservation key is safe.
  const id = await d.store.claim({
    symbol: input.symbol, timeframe: "4h", candleCloseTime,
    strategy: toStoredFreeStrategy("OTHER"), mode: "FREE",
    regimeState: d.regime, reducedRisk: policy.reducedRisk,
    promptVersion: d.prompt.version, model: d.model,
  });
  if (id === null) return { status: "DUPLICATE" };

  const base = `حلّل السوق بحرية وأجب JSON فقط.\n${JSON.stringify(payload)}`;
  let userText = base, tokensIn = 0, tokensOut = 0;
  let output: FreeAiOutput | undefined;
  let attempts = 0;
  try {
    for (let attempt = 1; attempt <= 2; attempt++) {
      attempts = attempt;
      const response = await d.ai.complete({ model: d.model, system: d.prompt.system, userText, imagePng: image, maxTokens: 1800 });
      tokensIn += response.tokensIn;
      tokensOut += response.tokensOut;
      await d.store.addUsage(1, response.tokensIn, response.tokensOut);
      try {
        output = parseFreeAiText(response.text);
        break;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (attempt === 2) throw new FreeParseError(message);
        userText = `${base}\nالرد السابق غير مطابق للمخطط: ${message}. أعد JSON واحداً مطابقاً للمخطط فقط.`;
      }
    }
  } catch (error) {
    if (error instanceof FreeParseError) {
      // A paid but unusable model response is persisted once; DB errors are not retried as model errors.
      await d.store.complete(id, {
        status: "REJECTED", verdict: "NO_TRADE", strategy: toStoredFreeStrategy("OTHER"), strategyLabel: "",
        confidence: 0, entryLow: null, entryHigh: null, stopLoss: null, t1: null, t2: null, t3: null,
        rr: null, targetsSource: "MODEL", conditionsMet: [], conditionsMissing: [],
        reasoning: "رد النموذج غير مطابق للمخطط.", invalidation: "", waitFor: "",
        evidence: [], concerns: [], recheckAfterCandles: undefined, wakeConditions: [],
        rejectReason: error.message,
      });
      return { status: "ERROR", reason: error.message, attempts, tokensIn, tokensOut };
    }
    // Transient AI/network/usage errors release the reservation. A complete() failure is outside this block.
    await d.store.release(id);
    return { status: "ERROR", reason: error instanceof Error ? error.message : String(error), attempts, tokensIn, tokensOut };
  }

  if (!output) {
    await d.store.release(id);
    return { status: "ERROR", reason: "FREE returned no parsed output", attempts, tokensIn, tokensOut };
  }

  const validation = validateFreeOutput(output, {
    regime: d.regime, anchors: payload.anchors, candles: input.c4h, minRr: d.minRr,
  });
  if (!validation.ok) {
    await d.store.complete(id, {
      status: "REJECTED", verdict: output.verdict, strategy: toStoredFreeStrategy(output.strategy), strategyLabel: output.strategy_label,
      confidence: output.confidence, entryLow: null, entryHigh: null, stopLoss: null, t1: null, t2: null, t3: null,
      rr: null, targetsSource: "MODEL", conditionsMet: output.conditions_met, conditionsMissing: output.conditions_missing,
      reasoning: output.reasoning, invalidation: output.invalidation, waitFor: output.wait_for,
      evidence: output.evidence, concerns: output.concerns, recheckAfterCandles: output.recheck_after_candles,
      wakeConditions: output.wake_conditions, rejectReason: validation.reason,
      aiJson: { ...output, _attempts: attempts },
    });
    return { status: "ANALYZED", verdict: output.verdict, reason: validation.reason, attempts, tokensIn, tokensOut };
  }

  const signal = validation.signal;
  // WATCH has no entry prices and must not occupy the active PENDING tracker state.
  await d.store.complete(id, {
    ...signal,
    strategy: toStoredFreeStrategy(signal.strategy),
    status: signal.verdict === "BUY_ZONE" ? "PENDING" : "NO_TRADE",
    aiJson: { ...output, _attempts: attempts, targets_source: signal.targetsSource },
  });
  return { status: "ANALYZED", verdict: signal.verdict, attempts, tokensIn, tokensOut };
}
