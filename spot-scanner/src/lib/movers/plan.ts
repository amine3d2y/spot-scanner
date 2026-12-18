import type { Candle } from "../candles/types";
import { MAX_RISK_PCT } from "../detectors/index";
import { buildTargets, computeRR } from "../detectors/levels";
import { atr } from "../indicators/atr";
import { lastValid } from "../indicators/ema";
import { findPivots } from "../indicators/swings";
import { refIndex, WINDOW_MS, type MoverDetection } from "./detect";
import type { WatchPlan } from "./plan-view";

/** Stop sits this many ATR(15m) below the bottom of the pullback zone. */
export const STOP_ATR_MULT = 0.25;

export type WatchPlanResult = { plan: WatchPlan } | { reason: string };

/**
 * Code-only watch plan for an EARLY mover (item 4). Entry = the pullback zone, stop = below it,
 * targets from buildTargets and RR from computeRR (the same helpers the detectors use).
 * The plan is dropped (with a reason) when the stop is farther than MAX_RISK_PCT or RR is under `minRr`.
 * EXTENDED movers never get a plan: they stay "لا تطارد".
 *
 * `candles` = the CLOSED 15m candles the detection was made from; `now` = the detection time.
 */
export function buildWatchPlan(det: MoverDetection, candles: Candle[], price: number, now: number, minRr: number): WatchPlanResult {
  if (det.class !== "EARLY") return { reason: "عملة متمددة: لا خطة، لا تطارد" };
  const zone = det.pullbackZone;
  if (!zone) return { reason: "لا توجد منطقة تراجع" };

  const atr15 = lastValid(atr(candles, 14));
  if (atr15 === null || !(atr15 > 0)) return { reason: "تعذّر حساب ATR (15د)" };

  const entryLow = zone.low, entryHigh = zone.high;
  const stopLoss = entryLow - STOP_ATR_MULT * atr15;
  if (!(entryHigh > entryLow) || !(stopLoss > 0)) return { reason: "منطقة دخول غير صالحة" };

  const mid = (entryLow + entryHigh) / 2;
  const riskPct = ((mid - stopLoss) / mid) * 100;
  if (riskPct > MAX_RISK_PCT) return { reason: `الوقف بعيد جداً (> ${MAX_RISK_PCT}%)` };

  // Real levels above the entry: the impulse high and confirmed 15m swing highs inside the move.
  const startIdx = Math.max(0, refIndex(candles, now, WINDOW_MS[det.window]));
  const impulse = candles.slice(startIdx);
  const levelsAbove = [
    Math.max(...impulse.map((c) => c.high)),
    ...findPivots(candles, 3, 3).highs.filter((p) => p.index >= startIdx).map((p) => p.price),
  ].filter((l) => l > mid);
  const [t1, t2, t3] = buildTargets(mid, stopLoss, levelsAbove);

  const rr = computeRR(entryLow, entryHigh, stopLoss, t2);
  if (!Number.isFinite(rr)) return { reason: "تعذّر حساب العائد/المخاطرة" };
  if (rr < minRr) return { reason: `العائد/المخاطرة ${rr.toFixed(2)} أقل من الحد ${minRr}` };
  if (!(stopLoss < entryLow && entryLow < entryHigh && entryHigh < t1 && t1 < t2 && t2 < t3)) return { reason: "ترتيب الأسعار غير صالح" };

  return { plan: { price, entryLow, entryHigh, stopLoss, t1, t2, t3, rr, riskPct, atr15, basis: zone.basis, aiReview: null } };
}
