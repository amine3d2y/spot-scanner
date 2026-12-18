import { computeRR } from "../detectors/levels";
import type { Candidate } from "../detectors/types";
import type { AiOutput } from "./schema";

export interface ValidatedSignal {
  verdict: AiOutput["verdict"];
  confidence: number;
  entryLow: number | null;
  entryHigh: number | null;
  stopLoss: number | null;
  t1: number | null;
  t2: number | null;
  t3: number | null;
  /** Recomputed by code, never taken from the model. */
  rr: number | null;
  conditionsMet: string[];
  conditionsMissing: string[];
  reasoning: string;
  invalidation: string;
  waitFor: string;
  /** Review notes: shown to the person, never used by the validator to accept or reject. */
  evidence: string[];
  concerns: string[];
}

export type ValidationResult = { ok: true; signal: ValidatedSignal } | { ok: false; reason: string };

export const RR_TOLERANCE = 0.25;       // |model rr - code rr|
export const MAX_ENTRY_ABOVE_PRICE = 0.02; // entry zone may not start >2% above the last close
export const MAX_ENTRY_BELOW_PRICE = 0.12; // ...nor be centred >12% below it
export const LOW_CONFIDENCE_CAP = 65;      // scenario D (reversal)

/** Every price the model may use: exactly what the code sent. */
export function allowedPrices(c: Candidate): number[] {
  return [...new Set([
    c.price, c.entryLow, c.entryHigh, c.stopLoss, ...c.targets,
    ...c.levels.supports, ...c.levels.resistances, c.levels.ema50, c.levels.ema200,
  ].filter(Number.isFinite))].sort((a, b) => a - b);
}

/** Tolerance when matching a model price to a sent level: max(0.1 ATR, 0.2% of price). */
export function priceTolerance(c: Candidate): number {
  return Math.max(0.1 * c.levels.atr, 0.002 * c.price);
}

const matches = (v: number, allowed: number[], tol: number) => allowed.some((a) => Math.abs(a - v) <= tol);

/** Post-AI gate. The model proposes; the code disposes. */
export function validateAiOutput(ai: AiOutput, c: Candidate, minRr: number): ValidationResult {
  const met = ai.conditions_met, missing = ai.conditions_missing;
  const base = {
    verdict: ai.verdict, confidence: ai.confidence, conditionsMet: met, conditionsMissing: missing,
    reasoning: ai.reasoning, invalidation: ai.invalidation, waitFor: ai.wait_for,
    evidence: ai.evidence, concerns: ai.concerns,
  };
  const cap = c.baseConfidence === "LOW" ? Math.min(ai.confidence, LOW_CONFIDENCE_CAP) : ai.confidence;

  if (ai.verdict === "NO_TRADE") {
    return { ok: true, signal: { ...base, confidence: cap, entryLow: null, entryHigh: null, stopLoss: null, t1: null, t2: null, t3: null, rr: null } };
  }

  const { entry_low: eL, entry_high: eH, stop_loss: sl, t1, t2, t3 } = ai;
  if (eL === null || eH === null || sl === null || t1 === null || t2 === null || t3 === null) {
    return { ok: false, reason: "رد النموذج ينقصه سعر مطلوب (دخول/وقف/أهداف)" };
  }

  const allowed = allowedPrices(c), tol = priceTolerance(c);
  const named: Array<[string, number]> = [["entry_low", eL], ["entry_high", eH], ["stop_loss", sl], ["t1", t1], ["t2", t2], ["t3", t3]];
  for (const [name, v] of named) {
    if (!matches(v, allowed, tol)) return { ok: false, reason: `السعر ${name}=${v} لا يطابق أي مستوى مُرسَل` };
  }

  if (!(eH > eL)) return { ok: false, reason: "منطقة الدخول غير صالحة (entry_high ≤ entry_low)" };
  if (!(sl < eL)) return { ok: false, reason: "الوقف ليس تحت أدنى الدخول" };
  if (!(t1 > eH && t2 > t1 && t3 > t2)) return { ok: false, reason: "الأهداف ليست تصاعدية فوق منطقة الدخول" };

  const mid = (eL + eH) / 2;
  if (eL > c.price * (1 + MAX_ENTRY_ABOVE_PRICE)) return { ok: false, reason: "منطقة الدخول فوق السعر الحالي بمسافة كبيرة" };
  if (mid < c.price * (1 - MAX_ENTRY_BELOW_PRICE)) return { ok: false, reason: "منطقة الدخول بعيدة جداً تحت السعر الحالي" };

  const rr = computeRR(eL, eH, sl, t2);
  if (!Number.isFinite(rr)) return { ok: false, reason: "تعذّر حساب العائد/المخاطرة" };
  if (ai.rr !== null && Math.abs(ai.rr - rr) > RR_TOLERANCE) {
    return { ok: false, reason: `RR النموذج ${ai.rr.toFixed(2)} لا يطابق حساب الكود ${rr.toFixed(2)}` };
  }
  if (rr < minRr) return { ok: false, reason: `العائد/المخاطرة ${rr.toFixed(2)} أقل من الحد ${minRr}` };

  return { ok: true, signal: { ...base, confidence: cap, entryLow: eL, entryHigh: eH, stopLoss: sl, t1, t2, t3, rr } };
}