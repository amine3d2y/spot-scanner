import type { Candle } from "../candles/types";
import { rsi } from "../indicators/rsi";
import { classifyStructure } from "../indicators/swings";
import { rvolAt } from "../indicators/volume";
import { confirmBullish1h } from "./confirm";
import type { Ctx } from "./context";
import type { SetupOutcome } from "./types";

/** D: reversal after a decline = bullish RSI divergence + volume surge + small CHoCH. Lower confidence. */
export function detectReversal(ctx: Ctx, c1h: Candle[]): SetupOutcome {
  const { c, last, atr } = ctx;
  const n = c.length;
  if (ctx.lows.length < 2) return { reason: "قيعان غير كافية" };

  const l2 = ctx.lows[ctx.lows.length - 1]!;
  const l1 = ctx.lows[ctx.lows.length - 2]!;
  if (l2.index < n - 16) return { reason: "آخر قاع قديم (أكثر من 15 شمعة)" };

  // Was the structure down AT the last low? (pivots after it may already show the turn)
  const highsBefore = ctx.highs.filter((h) => h.index < l2.index);
  const lowsUpTo = ctx.lows.filter((p) => p.index <= l2.index);
  if (classifyStructure(highsBefore, lowsUpTo) !== "DOWN") return { reason: "لم يسبق الانعكاس هبوط واضح (قمم وقيعان أدنى)" };

  const r = rsi(c.map((x) => x.close), 14);
  const r1 = r[l1.index]!, r2 = r[l2.index]!;
  if (!(l2.price < l1.price && r2 > r1)) return { reason: "لا يوجد تباعد إيجابي في RSI" };

  const choch = highsBefore[highsBefore.length - 1];
  if (!choch) return { reason: "لا توجد قمة أدنى لكسرها" };
  const level = choch.price;
  if (!(last.close > level)) return { reason: "لم يُكسر الهيكل الصغير (CHoCH) بعد" };
  if (last.close - level > 2.5 * atr) return { reason: "السعر ابتعد كثيراً عن مستوى الكسر" };

  let maxRv = 0;
  for (let i = Math.max(1, n - 4); i < n; i++) maxRv = Math.max(maxRv, rvolAt(c, i));
  if (!(maxRv >= 1.5)) return { reason: "لا يوجد ارتفاع حجم مصاحب للانعكاس" };

  const confirmation = confirmBullish1h(c1h, level);
  const met = [
    "هبوط سابق (قمم وقيعان أدنى)",
    "تباعد إيجابي بين السعر وRSI",
    "كسر هيكل صغير (CHoCH) فوق آخر قمة أدنى",
    "ارتفاع حجم مصاحب",
  ];
  const missing: string[] = [];
  if (confirmation.ok) met.push("تأكيد 1H"); else missing.push("تأكيد 1H");

  return {
    setup: {
      strategy: "D", strategyName: "انعكاس بعد هبوط", zoneKind: "CHOCH",
      entryLow: level - 0.25 * atr, entryHigh: level + 0.5 * atr, stopLoss: l2.price - 0.2 * atr,
      extraTargets: ctx.ema50 > last.close ? [ctx.ema50] : [],
      conditionsMet: met, conditionsMissing: missing, confirmation, baseConfidence: "LOW",
    },
  };
}
