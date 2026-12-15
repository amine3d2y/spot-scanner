import type { Candle } from "../candles/types";
import { rvolAt } from "../indicators/volume";
import { confirmBullish1h } from "./confirm";
import type { Ctx } from "./context";
import type { SetupOutcome } from "./types";

/** C: breakout above a defined range, then a retest of the broken range high that holds. */
export function detectBreakout(ctx: Ctx, c1h: Candle[]): SetupOutcome {
  const { c, last, atr } = ctx;
  const n = c.length;
  const WINDOW = 30;

  for (let b = Math.max(WINDOW, n - 10); b < n; b++) {
    const win = c.slice(b - WINDOW, b);
    const a = ctx.atrArr[b - 1]!;
    const H = Math.max(...win.map((x) => x.high));
    const Lw = Math.min(...win.map((x) => x.low));
    const width = H - Lw;
    if (width > 6 * a || width < 1.2 * a) continue;                       // not a range
    if (win.filter((x) => x.high >= H - 0.3 * a).length < 2) continue;     // resistance not tested twice
    if (!(c[b]!.close > H + 0.1 * a)) continue;                            // no closing breakout

    const after = c.slice(b + 1);
    if (after.some((x) => x.close < H - 0.5 * atr)) continue;              // failed breakout
    if (!(last.close > H)) continue;
    if (last.close - H > 2.5 * atr) return { reason: "الاختراق ممتد بعيداً عن النطاق (لا يوجد Retest قريب)" };

    const retestDone = after.some((x) => x.low <= H + 0.3 * atr);
    const lowestSince = Math.min(...c.slice(b).map((x) => x.low));
    const rv = rvolAt(c, b);
    const confirmation = confirmBullish1h(c1h, H);

    const met = ["نطاق واضح اختُبرت مقاومته مرتين على الأقل", "إغلاق 4H فوق قمة النطاق"];
    const missing: string[] = [];
    if (rv >= 1.3) met.push("حجم مرتفع عند الاختراق"); else missing.push("حجم الاختراق ضعيف");
    if (retestDone) met.push("تم Retest لقمة النطاق وثبت فوقها"); else missing.push("لم يحدث Retest بعد");
    if (confirmation.ok) met.push("تأكيد 1H"); else missing.push("تأكيد 1H");

    return {
      setup: {
        strategy: "C", strategyName: "اختراق نطاق وإعادة اختبار", zoneKind: "RETEST",
        entryLow: H, entryHigh: H + 0.5 * atr,
        stopLoss: Math.min(H, lowestSince) - 0.25 * atr,
        extraTargets: [H + width], // measured move
        conditionsMet: met, conditionsMissing: missing, confirmation, baseConfidence: "NORMAL",
      },
    };
  }
  return { reason: "لا يوجد اختراق نطاق حديث صالح" };
}
