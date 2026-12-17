import { dropUnclosed } from "../candles/closed";
import type { Candle } from "../candles/types";
import type { RegimePolicy } from "../regime/types";
import { detectBreakout } from "./breakout";
import { buildContext, type Ctx } from "./context";
import { buildTargets, computeRR, resistancesAbove, supportsAtOrBelow } from "./levels";
import { detectPullback } from "./pullback";
import { detectReversal } from "./reversal";
import { detectSweep } from "./sweep";
import type { Candidate, RawSetup, SetupOutcome, Strategy } from "./types";

export const MAX_RISK_PCT = 12; // reject setups whose stop is farther than this from entry

const DETECTORS: Record<Extract<Strategy, "A" | "B" | "C" | "D">, (ctx: Ctx, c1h: Candle[]) => SetupOutcome> = {
  A: detectPullback, B: detectSweep, C: detectBreakout, D: detectReversal,
};

/** Shared math: targets, RR, RVOL, distance from support + sanity checks. */
export function assemble(ctx: Ctx, raw: RawSetup, symbol: string, reducedRisk: boolean): Candidate | { reason: string } {
  const { entryLow, entryHigh, stopLoss } = raw;
  if (![entryLow, entryHigh, stopLoss].every(Number.isFinite) || !(entryHigh > entryLow)) return { reason: "منطقة دخول غير صالحة" };
  if (!(stopLoss < entryLow)) return { reason: "الوقف ليس تحت منطقة الدخول" };
  const mid = (entryLow + entryHigh) / 2;
  const risk = mid - stopLoss;
  if ((risk / mid) * 100 > MAX_RISK_PCT) return { reason: `الوقف بعيد جداً (> ${MAX_RISK_PCT}%)` };

  const levelsAbove = resistancesAbove(ctx.levels, mid);
  const targets = buildTargets(mid, stopLoss, levelsAbove, raw.extraTargets ?? []);
  const rr = computeRR(entryLow, entryHigh, stopLoss, targets[1]);

  const supports = supportsAtOrBelow([...ctx.levels, entryLow], ctx.last.close);
  const supportRef = supports[0] ?? stopLoss;
  const missing = [...raw.conditionsMissing];
  const nearRes = levelsAbove[0];
  if (nearRes !== undefined && nearRes - mid < 0.8 * risk) missing.push("مقاومة قريبة قبل الهدف الأول");

  const { extraTargets: _ignored, ...rest } = raw;
  void _ignored;
  return {
    ...rest,
    conditionsMissing: missing,
    symbol, timeframe: "4h",
    candleCloseTime: ctx.last.closeTime,
    price: ctx.last.close,
    targets, rr, rvol: ctx.rvol,
    distFromSupportPct: ((ctx.last.close - supportRef) / ctx.last.close) * 100,
    reducedRisk,
    levels: {
      supports: supports.slice(0, 4),
      resistances: levelsAbove.slice(0, 4),
      ema50: ctx.ema50, ema200: ctx.ema200, atr: ctx.atr,
    },
  };
}

export interface DetectInput {
  symbol: string;
  c4h: Candle[];
  c1h: Candle[];
  policy: RegimePolicy;
  minRr: number;
  now?: number;
}
export interface DetectResult {
  candidates: Candidate[];
  rejections: Array<{ strategy: Strategy | "ALL"; reason: string }>;
}

/** Code-only detection (no AI). Unclosed candles are dropped here as a last line of defence. */
export function detectCandidates(input: DetectInput): DetectResult {
  const now = input.now ?? Date.now();
  const rejections: DetectResult["rejections"] = [];
  if (!input.policy.newSignals) return { candidates: [], rejections: [{ strategy: "ALL", reason: "حالة السوق لا تسمح بإشارات جديدة" }] };

  const c4h = dropUnclosed(input.c4h, now);
  const c1h = dropUnclosed(input.c1h, now);
  let ctx: Ctx;
  try { ctx = buildContext(c4h); }
  catch (e) { return { candidates: [], rejections: [{ strategy: "ALL", reason: e instanceof Error ? e.message : "بيانات غير كافية" }] }; }

  const candidates: Candidate[] = [];
  for (const s of ["A", "B", "C", "D"] as const) {
    if (!input.policy.allowedStrategies.includes(s)) { rejections.push({ strategy: s, reason: "غير مسموح في حالة السوق الحالية" }); continue; }
    const out = DETECTORS[s](ctx, c1h);
    if ("reason" in out) { rejections.push({ strategy: s, reason: out.reason }); continue; }
    const cand = assemble(ctx, out.setup, input.symbol, input.policy.reducedRisk);
    if ("reason" in cand) { rejections.push({ strategy: s, reason: cand.reason }); continue; }
    if (!(cand.rr >= input.minRr)) { rejections.push({ strategy: s, reason: `العائد/المخاطرة ${cand.rr.toFixed(2)} أقل من الحد ${input.minRr}` }); continue; }
    candidates.push(cand);
  }
  return { candidates, rejections };
}
