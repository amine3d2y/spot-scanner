import type { Candle } from "../candles/types";
import { activeZones, findDemandZones, findFVG, findOrderBlocks, overlaps, type Zone } from "./zones";
import { confirmBullish1h } from "./confirm";
import type { Ctx } from "./context";
import type { SetupOutcome } from "./types";

const KIND_AR = { OB: "Order Block", FVG: "FVG", DEMAND: "منطقة طلب" } as const;

/** A: pullback into a demand zone / order block / FVG while the 4H trend is up. */
export function detectPullback(ctx: Ctx, c1h: Candle[]): SetupOutcome {
  const { c, last, atr } = ctx;
  if (ctx.structure !== "UP") return { reason: "الهيكل على 4H ليس صاعداً" };
  if (!(ctx.ema50 > ctx.ema200) || !(last.close > ctx.ema200)) return { reason: "الاتجاه غير صاعد (EMA50/EMA200)" };

  const recentHigh = Math.max(...c.slice(-20).map((x) => x.high));
  if (recentHigh - last.close < atr) return { reason: "لا يوجد تراجع كافٍ (أقل من 1 ATR)" };

  const all: Zone[] = [
    ...findFVG(c, ctx.atrArr),
    ...findOrderBlocks(c, ctx.atrArr),
    ...findDemandZones(c, ctx.atrArr, ctx.lows.map((p) => p.index)),
  ].filter((z) => z.index >= c.length - 80);
  const active = activeZones(all, c);

  const inPlay = active.filter((z) => last.close >= z.low && last.close - z.high <= 2 * atr && z.high < recentHigh);
  if (!inPlay.length) return { reason: "لا توجد منطقة طلب/OB/FVG سليمة قريبة من السعر" };

  const dist = (z: Zone) => Math.max(0, last.close - z.high);
  const confl = (z: Zone) => inPlay.filter((o) => o !== z && overlaps(z, o)).length;
  const best = [...inPlay].sort((a, b) => dist(a) - dist(b) || confl(b) - confl(a))[0]!;

  let low = best.low;
  const high = best.high;
  if (high - low > 3 * atr) low = high - 3 * atr;
  const mid = (low + high) / 2;

  const confirmation = confirmBullish1h(c1h, mid);
  const met = ["اتجاه صاعد على 4H (قمم وقيعان أعلى، EMA50 > EMA200)", `تراجع إلى ${KIND_AR[best.kind]}`];
  const nConf = confl(best);
  if (nConf > 0) met.push(`تقاطع مع ${nConf} منطقة أخرى`);
  if (last.close <= high) met.push("السعر داخل المنطقة الآن");
  const missing: string[] = [];
  if (last.close > high) missing.push("السعر لم يدخل المنطقة بعد");
  if (!confirmation.ok) missing.push("تأكيد 1H");
  else met.push("تأكيد 1H");

  return {
    setup: {
      strategy: "A", strategyName: "Pullback إلى منطقة طلب", zoneKind: best.kind,
      entryLow: low, entryHigh: high, stopLoss: low - 0.25 * atr,
      conditionsMet: met, conditionsMissing: missing, confirmation, baseConfidence: "NORMAL",
    },
  };
}
