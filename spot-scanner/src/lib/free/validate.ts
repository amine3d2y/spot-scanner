import type { Candle } from "../candles/types";
import { MAX_RISK_PCT } from "../detectors/index";
import { buildTargets, computeRR } from "../detectors/levels";
import { LOW_CONFIDENCE_CAP, MAX_ENTRY_ABOVE_PRICE, MAX_ENTRY_BELOW_PRICE, RR_TOLERANCE } from "../ai/validate";
import type { RegimeStateName } from "../regime/types";
import type { FreeModePolicy } from "./policy";
import {
  FREE_STRATEGY_NAME_AR, FREE_TO_DB, sanitizeWakeConditions,
  type FreeAiOutput, type FreeDbStrategy, type FreeStrategy, type WakeCondition,
} from "./schema";

/** The model's prices may also match a real candle (open/high/low/close) among the last N 4H candles. */
export const CANDLE_MATCH_BARS = 120;
const RR_EPS = 1e-9;

export interface FreeValidationContext {
  /** Closed 4H candles, oldest to newest. */
  c4h: Candle[];
  price: number;
  atr: number;
  /** Flat anchor prices exactly as sent (FreeAnchorSet.prices). */
  anchorPrices: number[];
  regimeState: RegimeStateName;
  policy: FreeModePolicy;
  minRr: number;
  defaultRecheckCandles: number;
  maxRecheckCandles: number;
}

export interface FreeValidatedSignal {
  verdict: FreeAiOutput["verdict"];
  strategy: FreeStrategy | null;
  dbStrategy: FreeDbStrategy | null;
  strategyName: string | null;
  strategyLabel: string;
  confidence: number;
  entryLow: number | null; entryHigh: number | null; stopLoss: number | null;
  t1: number | null; t2: number | null; t3: number | null;
  /** Recomputed by code (computeRR), never the model's number. */
  rr: number | null;
  /** MODEL: all three targets matched real prices. CODE: filled by buildTargets. null: no trade. */
  targetsSource: "MODEL" | "CODE" | null;
  conditionsMet: string[]; conditionsMissing: string[];
  reasoning: string; invalidation: string; waitFor: string;
  evidence: string[]; concerns: string[];
  recheckAfterCandles: number;
  wakeConditions: WakeCondition[];
}

export type FreeValidationResult = { ok: true; signal: FreeValidatedSignal } | { ok: false; reason: string };

/** Tolerance when matching a model price: max(0.1 ATR, 0.2% of price). */
export const freePriceTolerance = (atr: number, price: number) => Math.max(0.1 * atr, 0.002 * price);

/** Missing / non-numeric -> default; otherwise rounded and clamped to [1, max]. */
export function normalizeRecheck(raw: number | null | undefined, defaultCandles: number, maxCandles: number): number {
  if (raw === null || raw === undefined || !Number.isFinite(raw)) return Math.min(Math.max(defaultCandles, 1), maxCandles);
  return Math.min(Math.max(Math.round(raw), 1), maxCandles);
}

const matches = (v: number, set: number[], tol: number) => set.some((a) => Math.abs(a - v) <= tol);

/** Post-AI gate for FREE mode. The model proposes; the code decides. Any failure is a REJECTED with a reason. */
export function validateFreeOutput(ai: FreeAiOutput, x: FreeValidationContext): FreeValidationResult {
  const recheckAfterCandles = normalizeRecheck(ai.recheck_after_candles, x.defaultRecheckCandles, x.maxRecheckCandles);
  const wakeConditions = sanitizeWakeConditions(ai.wake_conditions, x.price);
  const base = {
    verdict: ai.verdict, conditionsMet: ai.conditions_met, conditionsMissing: ai.conditions_missing,
    reasoning: ai.reasoning, invalidation: ai.invalidation, waitFor: ai.wait_for,
    evidence: ai.evidence.slice(0, 4), concerns: ai.concerns, recheckAfterCandles, wakeConditions,
  };
  const noPrices = { entryLow: null, entryHigh: null, stopLoss: null, t1: null, t2: null, t3: null, rr: null, targetsSource: null } as const;

  if (ai.verdict === "NO_TRADE") {
    const strategy = ai.strategy;
    return {
      ok: true,
      signal: {
        ...base, ...noPrices, strategy, dbStrategy: strategy ? FREE_TO_DB[strategy] : null,
        strategyName: strategy ? nameOf(strategy, ai.strategy_label) : null, strategyLabel: ai.strategy_label.trim().slice(0, 40),
        confidence: ai.confidence,
      },
    };
  }

  const strategy = ai.strategy;
  if (!strategy) return { ok: false, reason: "رد النموذج ينقصه التصنيف (strategy)" };
  if (!x.policy.allowedStrategies.includes(strategy)) return { ok: false, reason: `التصنيف ${strategy} غير مسموح في حالة السوق ${x.regimeState}` };

  const { entry_low: eL, entry_high: eH, stop_loss: sl } = ai;
  if (eL === null || eH === null || sl === null) return { ok: false, reason: "رد النموذج ينقصه سعر مطلوب (دخول/وقف)" };

  const tol = freePriceTolerance(x.atr, x.price);
  const candlePrices = x.c4h.slice(-CANDLE_MATCH_BARS).flatMap((k) => [k.open, k.high, k.low, k.close]);
  const real = (v: number) => matches(v, x.anchorPrices, tol) || matches(v, candlePrices, tol);

  for (const [name, v] of [["entry_low", eL], ["entry_high", eH], ["stop_loss", sl]] as Array<[string, number]>) {
    if (!real(v)) return { ok: false, reason: `السعر ${name}=${v} لا يطابق أي مستوى هيكلي ولا شمعة حقيقية` };
  }
  if (!(eH > eL)) return { ok: false, reason: "منطقة الدخول غير صالحة (entry_high ≤ entry_low)" };
  if (!(sl < eL)) return { ok: false, reason: "الوقف ليس تحت أدنى الدخول" };

  const mid = (eL + eH) / 2;
  if (((mid - sl) / mid) * 100 > MAX_RISK_PCT) return { ok: false, reason: `الوقف بعيد جداً (> ${MAX_RISK_PCT}%)` };
  if (eL > x.price * (1 + MAX_ENTRY_ABOVE_PRICE)) return { ok: false, reason: "منطقة الدخول فوق السعر الحالي بمسافة كبيرة" };
  if (mid < x.price * (1 - MAX_ENTRY_BELOW_PRICE)) return { ok: false, reason: "منطقة الدخول بعيدة جداً تحت السعر الحالي" };

  // Targets: all three real -> keep; none real (or none given) -> code fills with R multiples; a mix -> rejected.
  const given = [ai.t1, ai.t2, ai.t3];
  const realCount = given.filter((t): t is number => t !== null && real(t)).length;
  let t: [number, number, number], targetsSource: "MODEL" | "CODE";
  if (realCount === 3) {
    t = [ai.t1!, ai.t2!, ai.t3!]; targetsSource = "MODEL";
    if (!(t[0] > eH && t[1] > t[0] && t[2] > t[1])) return { ok: false, reason: "الأهداف ليست تصاعدية فوق منطقة الدخول" };
  } else if (realCount === 0) {
    t = buildTargets(mid, sl, []); targetsSource = "CODE";
  } else {
    return { ok: false, reason: "بعض الأهداف لا تطابق أي سعر حقيقي وبعضها يطابق: يُرفض بدل التخمين" };
  }

  const rr = computeRR(eL, eH, sl, t[1]);
  if (!Number.isFinite(rr)) return { ok: false, reason: "تعذّر حساب العائد/المخاطرة" };
  // When the code replaced the targets, the model's rr described other targets: comparing it would be meaningless.
  if (targetsSource === "MODEL" && ai.rr !== null && Math.abs(ai.rr - rr) > RR_TOLERANCE) {
    return { ok: false, reason: `RR النموذج ${ai.rr.toFixed(2)} لا يطابق حساب الكود ${rr.toFixed(2)}` };
  }
  if (rr + RR_EPS < x.minRr) return { ok: false, reason: `العائد/المخاطرة ${rr.toFixed(2)} أقل من الحد ${x.minRr}` };

  const confidence = strategy === "REVERSAL" && x.regimeState === "BEAR" ? Math.min(ai.confidence, LOW_CONFIDENCE_CAP) : ai.confidence;
  return {
    ok: true,
    signal: {
      ...base, strategy, dbStrategy: FREE_TO_DB[strategy], strategyName: nameOf(strategy, ai.strategy_label),
      strategyLabel: ai.strategy_label.trim().slice(0, 40), confidence,
      entryLow: eL, entryHigh: eH, stopLoss: sl, t1: t[0], t2: t[1], t3: t[2], rr, targetsSource,
    },
  };
}

function nameOf(s: FreeStrategy, label: string): string {
  if (s === "OTHER") return label.trim().slice(0, 40) || "إعداد آخر";
  return FREE_STRATEGY_NAME_AR[s];
}
