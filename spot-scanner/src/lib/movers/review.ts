import { analyzeCandidate, type AiClient, type RegimeInfo } from "../ai/analyze";
import { renderChartPng } from "../ai/chart-image";
import { buildMarketSnapshot } from "../ai/market-snapshot";
import type { LoadedPrompt } from "../ai/prompt-loader";
import { validateAiOutput } from "../ai/validate";
import type { BinanceClient } from "../binance/client";
import type { Candle } from "../candles/types";
import { buildContext } from "../detectors/context";
import { resistancesAbove, supportsAtOrBelow } from "../detectors/levels";
import type { Candidate, Strategy } from "../detectors/types";
import type { MoverDetection } from "./detect";
import type { MoverAiReview, WatchPlan } from "./plan-view";

/**
 * Optional model review of a Mover watch plan (setting `moversAiReview`, off by default).
 * It runs through the SAME path as the 4H signals (analyzeCandidate + validateAiOutput) and spends the SAME daily cap.
 * The model only annotates the plan: the plan's prices stay exactly what the code computed.
 */

export interface ReviewUsage {
  todayCalls(): Promise<number>;
  addUsage(calls: number, tokensIn: number, tokensOut: number): Promise<void>;
}

export interface ReviewDeps {
  client: Pick<BinanceClient, "getClosedKlines">;
  ai: AiClient;
  model: string;
  prompt: LoadedPrompt;
  regime: RegimeInfo;
  minRr: number;
  dailyCap: number;
  usage: ReviewUsage;
}

export type ReviewableMover = MoverDetection & { id: number; watchPlan: WatchPlan };

/** Marks the candidate as a mover plan in the payload. Never used by the validator. */
const MOVER_STRATEGY = "MOVER" as unknown as Strategy;

/**
 * Wraps a watch plan in the Candidate shape the shared pipeline expects. 4H context (levels, EMAs, ATR) comes from
 * closed 4H candles; the plan's own prices are part of allowed_prices, so the model can only copy them.
 */
export function planToCandidate(det: MoverDetection, plan: WatchPlan, c4h: Candle[], reducedRisk: boolean): Candidate {
  const ctx = buildContext(c4h);
  const supports = supportsAtOrBelow([...ctx.levels, plan.entryLow], plan.price);
  const resistances = resistancesAbove(ctx.levels, plan.price);
  return {
    strategy: MOVER_STRATEGY,
    strategyName: "خطة مراقبة لعملة صاعدة (Mover)",
    zoneKind: plan.basis ?? "FIB",
    entryLow: plan.entryLow, entryHigh: plan.entryHigh, stopLoss: plan.stopLoss,
    conditionsMet: [
      `صعود ${det.changePct}% خلال ${det.window}`,
      `منطقة التراجع (${plan.basis ?? "FIB"}) تحت السعر الحالي`,
    ],
    conditionsMissing: ["لم يصل السعر إلى منطقة الدخول بعد"],
    confirmation: { tf: "1h", ok: false, detail: "غير مطبّق على مسار العملات الصاعدة" },
    baseConfidence: "NORMAL",
    symbol: det.symbol,
    timeframe: "4h",
    candleCloseTime: ctx.last.closeTime,
    // The live price at detection: the pullback zone is defined relative to it.
    price: plan.price,
    targets: [plan.t1, plan.t2, plan.t3],
    rr: plan.rr,
    rvol: det.rvol ?? ctx.rvol,
    distFromSupportPct: ((plan.price - (supports[0] ?? plan.stopLoss)) / plan.price) * 100,
    reducedRisk,
    levels: { supports: supports.slice(0, 4), resistances: resistances.slice(0, 4), ema50: ctx.ema50, ema200: ctx.ema200, atr: ctx.atr },
  };
}

/**
 * Reviews the plans of the given movers, strongest first, until the daily cap is reached.
 * Returns the reviews by mover id. A failure on one mover never stops the others and never throws.
 */
export async function reviewMoverPlans(movers: ReviewableMover[], d: ReviewDeps): Promise<Map<number, MoverAiReview>> {
  const out = new Map<number, MoverAiReview>();
  let used = await d.usage.todayCalls();
  const ranked = [...movers].sort((a, b) => b.tier - a.tier || b.changePct - a.changePct);

  for (const m of ranked) {
    if (used >= d.dailyCap) break;
    try {
      const [c4h, c1h] = [await d.client.getClosedKlines(m.symbol, "4h", 250), await d.client.getClosedKlines(m.symbol, "1h", 100)];
      const cand = planToCandidate(m, m.watchPlan, c4h, d.regime.reducedRisk);
      const png = renderChartPng(c4h, cand);
      const snapshot = d.prompt.marketSnapshot ? buildMarketSnapshot(c4h, c1h) : undefined;

      let r;
      try {
        r = await analyzeCandidate(d.ai, d.model, d.prompt, cand, d.regime, png, 2, snapshot);
      } catch (e) {
        // An unusable reply after retries still cost two calls; a network/API error did not.
        if (e instanceof Error && e.message.startsWith("رد النموذج غير صالح")) { used += 2; await d.usage.addUsage(2, 0, 0); }
        throw e;
      }
      used += r.attempts;
      await d.usage.addUsage(r.attempts, r.tokensIn, r.tokensOut);

      const v = validateAiOutput(r.output, cand, d.minRr);
      const base = { promptVersion: d.prompt.version, model: d.model };
      out.set(m.id, v.ok
        ? {
            status: v.signal.verdict === "NO_TRADE" ? "NO_TRADE" : "OK", verdict: v.signal.verdict, confidence: v.signal.confidence,
            reasoning: v.signal.reasoning, evidence: v.signal.evidence, concerns: v.signal.concerns, rejectReason: null, ...base,
          }
        : {
            status: "REJECTED", verdict: r.output.verdict, confidence: r.output.confidence,
            reasoning: r.output.reasoning, evidence: r.output.evidence, concerns: r.output.concerns, rejectReason: v.reason, ...base,
          });
    } catch (e) {
      console.warn(`[movers] AI review of ${m.symbol} failed:`, e instanceof Error ? e.message : e);
    }
  }
  return out;
}
