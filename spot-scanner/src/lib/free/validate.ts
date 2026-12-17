import { computeRR, buildTargets } from "../detectors/levels";
import { LOW_CONFIDENCE_CAP, MAX_ENTRY_ABOVE_PRICE, MAX_ENTRY_BELOW_PRICE, RR_TOLERANCE } from "../ai/validate";
import type { Candle } from "../candles/types";
import type { FreeAiOutput } from "./schema";
import { freeModePolicy, type FreeRegime } from "./policy";
import type { FreeAnchors } from "./types";

export interface ValidatedFreeSignal {
  verdict: FreeAiOutput["verdict"];
  strategy: FreeAiOutput["strategy"];
  strategyLabel: string;
  confidence: number;
  entryLow: number | null; entryHigh: number | null; stopLoss: number | null;
  t1: number | null; t2: number | null; t3: number | null; rr: number | null;
  targetsSource: "MODEL" | "CODE";
  conditionsMet: string[]; conditionsMissing: string[];
  reasoning: string; invalidation: string; waitFor: string;
  evidence: string[]; concerns: string[];
  recheckAfterCandles: number; wakeConditions: FreeAiOutput["wake_conditions"];
}
export type FreeValidationResult = { ok: true; signal: ValidatedFreeSignal } | { ok: false; reason: string };

const matches = (v: number, allowed: number[], tol: number) => allowed.some(x => Math.abs(x - v) <= tol);

/**
 * maxRiskPct is injected from the project's existing MAX_RISK_PCT constant by the caller.
 * It is intentionally not duplicated here: ai/validate.ts currently exports no such constant.
 */
export function validateFreeOutput(
  ai: FreeAiOutput,
  input: { regime: FreeRegime; anchors: FreeAnchors; candles: Candle[]; minRr: number; maxRiskPct: number },
): FreeValidationResult {
  const { regime, anchors, candles, minRr, maxRiskPct } = input;
  const policy = freeModePolicy(regime);
  if (!policy.newSignals) return { ok: false, reason: "حالة السوق RISKY: لا يسمح بإشارات FREE" };
  if (!policy.allowedStrategies.includes(ai.strategy)) return { ok: false, reason: `التصنيف ${ai.strategy} غير مسموح في حالة ${regime}` };
  const confidence = regime === "BEAR" && ai.strategy === "REVERSAL"
    ? Math.min(ai.confidence, LOW_CONFIDENCE_CAP) : ai.confidence;
  const common = {
    verdict: ai.verdict, strategy: ai.strategy, strategyLabel: ai.strategy_label, confidence,
    conditionsMet: ai.conditions_met, conditionsMissing: ai.conditions_missing,
    reasoning: ai.reasoning, invalidation: ai.invalidation, waitFor: ai.wait_for,
    evidence: ai.evidence, concerns: ai.concerns,
    recheckAfterCandles: ai.recheck_after_candles, wakeConditions: ai.wake_conditions,
  };
  if (ai.verdict === "NO_TRADE" || ai.verdict === "WATCH") {
    return { ok: true, signal: {
      ...common, entryLow: null, entryHigh: null, stopLoss: null, t1: null, t2: null, t3: null,
      rr: null, targetsSource: "MODEL",
    } };
  }
  const { entry_low: low, entry_high: high, stop_loss: stop } = ai;
  if (low === null || high === null || stop === null || ai.t1 === null || ai.t2 === null || ai.t3 === null)
    return { ok: false, reason: "BUY_ZONE ينقصه سعر الدخول أو الوقف أو الأهداف" };
  const price = candles.at(-1)?.close;
  if (!price || !Number.isFinite(price)) return { ok: false, reason: "لا يوجد سعر إغلاق صالح" };
  const tol = Math.max(0.1 * anchors.atr, 0.002 * price);
  const realPrices = candles.slice(-120).flatMap(c => [c.open, c.high, c.low, c.close]);
  const allowed = [...anchors.values, ...realPrices];
  for (const [name, value] of [["entry_low", low], ["entry_high", high], ["stop_loss", stop]] as const) {
    if (!matches(value, allowed, tol)) return { ok: false, reason: `السعر ${name}=${value} لا يطابق anchor أو سعراً من شمعة حقيقية` };
  }
  if (!(high > low)) return { ok: false, reason: "منطقة الدخول غير صالحة: entry_high يجب أن يتجاوز entry_low" };
  if (!(stop < low)) return { ok: false, reason: "الوقف يجب أن يكون أسفل entry_low" };
  const mid = (low + high) / 2;
  if (mid <= stop || !Number.isFinite(maxRiskPct) || maxRiskPct <= 0)
    return { ok: false, reason: "حد المخاطرة غير مضبوط أو الوقف غير صالح" };
  if ((mid - stop) / mid > maxRiskPct) return { ok: false, reason: "مسافة الوقف تتجاوز MAX_RISK_PCT" };
  if (low > price * (1 + MAX_ENTRY_ABOVE_PRICE)) return { ok: false, reason: "منطقة الدخول أعلى السعر الحالي بمسافة كبيرة" };
  if (mid < price * (1 - MAX_ENTRY_BELOW_PRICE)) return { ok: false, reason: "منطقة الدخول بعيدة جداً أسفل السعر الحالي" };

  const modelTargets = [ai.t1, ai.t2, ai.t3] as number[];
  const targetsValid = modelTargets.every((v, i) => matches(v, allowed, tol) && v > high && (i === 0 || v > modelTargets[i - 1]!));
  let targets: [number, number, number], targetsSource: "MODEL" | "CODE";
  if (targetsValid) {
    targets = modelTargets as [number, number, number];
    targetsSource = "MODEL";
  } else {
    targets = buildTargets(mid, stop, anchors.resistances.filter(v => v > mid), anchors.values.filter(v => v > mid));
    targetsSource = "CODE";
  }
  if (!(targets[0] > high && targets[1] > targets[0] && targets[2] > targets[1]))
    return { ok: false, reason: "تعذّر إنشاء أهداف تصاعدية صالحة" };
  const rr = computeRR(low, high, stop, targets[1]);
  if (!Number.isFinite(rr)) return { ok: false, reason: "تعذّر حساب RR برمجياً" };
  if (targetsSource === "MODEL" && ai.rr !== null && Math.abs(ai.rr - rr) > RR_TOLERANCE)
    return { ok: false, reason: `RR النموذج ${ai.rr.toFixed(2)} لا يطابق حساب الكود ${rr.toFixed(2)}` };
  if (rr < minRr) return { ok: false, reason: `RR ${rr.toFixed(2)} أقل من الحد ${minRr}` };
  return { ok: true, signal: {
    ...common, entryLow: low, entryHigh: high, stopLoss: stop,
    t1: targets[0], t2: targets[1], t3: targets[2], rr, targetsSource,
  } };
}
