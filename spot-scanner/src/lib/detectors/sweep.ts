import type { Candle } from "../candles/types";
import { rvolAt } from "../indicators/volume";
import { confirmBullish1h } from "./confirm";
import type { Ctx } from "./context";
import type { SetupOutcome } from "./types";

/** B: wick below a previous swing low (liquidity sweep) followed by a close back above it. */
export function detectSweep(ctx: Ctx, c1h: Candle[]): SetupOutcome {
  const { c, last, atr } = ctx;
  const n = c.length;
  const pivots = ctx.lows.filter((p) => p.index >= n - 100 && p.index <= n - 4).slice(-5).reverse();

  for (const p of pivots) {
    const L = p.price;
    for (let s = n - 1; s >= n - 3 && s > p.index + 2; s--) {
      const k = c[s]!;
      if (!(k.low < L && k.close > L)) continue;
      // The level must be intact until the sweep (no earlier break, even by a wick).
      let clean = true;
      for (let j = p.index + 1; j < s; j++) if (c[j]!.low < L) { clean = false; break; }
      if (!clean) continue;

      if (!(last.close > L)) continue; // reclaimed level must hold on the last close
      if (last.close - L > 1.5 * atr) return { reason: "السعر ابتعد كثيراً عن المستوى المستعاد" };

      const sweepLow = Math.min(...c.slice(s).map((x) => x.low));
      let entryHigh = Math.min(last.close, L + 0.75 * atr);
      if (entryHigh <= L) entryHigh = L + 0.25 * atr;
      const confirmation = confirmBullish1h(c1h, L);
      const rv = rvolAt(c, s);

      const met = ["كنس سيولة تحت قاع سابق", "إغلاق 4H فوق القاع المستعاد"];
      const missing: string[] = [];
      if (rv >= 1.2) met.push("حجم مرتفع على شمعة الكنس"); else missing.push("حجم شمعة الكنس ضعيف");
      if (confirmation.ok) met.push("تأكيد 1H"); else missing.push("تأكيد 1H");

      return {
        setup: {
          strategy: "B", strategyName: "Liquidity Sweep واستعادة المستوى", zoneKind: "SWEEP",
          entryLow: L, entryHigh, stopLoss: sweepLow - 0.2 * atr,
          conditionsMet: met, conditionsMissing: missing, confirmation, baseConfidence: "NORMAL",
        },
      };
    }
  }
  return { reason: "لا يوجد كنس سيولة لقاع سابق مع استعادة" };
}
