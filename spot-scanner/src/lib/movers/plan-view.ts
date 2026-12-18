/**
 * Types + wording of a Mover watch plan. Pure and dependency-free, so the client component (MoverCard)
 * and the alert messages can share it without pulling in the detectors.
 */

export type MoverReviewStatus = "OK" | "NO_TRADE" | "REJECTED";

/** Optional second opinion from the model (only when the `moversAiReview` setting is on). It annotates; it never edits the plan. */
export interface MoverAiReview {
  status: MoverReviewStatus;
  verdict: "BUY_ZONE" | "WATCH" | "NO_TRADE";
  confidence: number;
  reasoning: string;
  evidence: string[];
  concerns: string[];
  /** Why the code validator refused the model's reply (status REJECTED only). */
  rejectReason: string | null;
  promptVersion: string;
  model: string;
}

/** Computed by code only (no AI) for EARLY movers that have a pullback zone. Watch-only: never a trade signal. */
export interface WatchPlan {
  /** Live price when the mover was detected. */
  price: number;
  entryLow: number;
  entryHigh: number;
  /** Below the zone by 0.25 x ATR(15m). */
  stopLoss: number;
  t1: number;
  t2: number;
  t3: number;
  /** RR to T2 from the zone midpoint (computeRR). */
  rr: number;
  riskPct: number;
  atr15: number;
  basis?: string;
  aiReview?: MoverAiReview | null;
}

export const PLAN_LABEL_CODE = "خطة مراقبة (لم تُحلَّل بالذكاء الاصطناعي)";

const VERDICT_AR: Record<MoverAiReview["verdict"], string> = { BUY_ZONE: "منطقة شراء", WATCH: "مراقبة", NO_TRADE: "لا صفقة" };

/** The badge text shown next to a plan. It says plainly whether the model looked at it. */
export function planLabel(p: Pick<WatchPlan, "aiReview">): string {
  const r = p.aiReview;
  if (!r) return PLAN_LABEL_CODE;
  if (r.status === "REJECTED") return "خطة مراقبة (راجعها الذكاء الاصطناعي ورفض التحقق ردّه)";
  return `خطة مراقبة (راجعها الذكاء الاصطناعي: ${VERDICT_AR[r.verdict]}، ثقة ${r.confidence})`;
}
