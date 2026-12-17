import type { Candle } from "../candles/types";
import type { Confirmation } from "./types";

/**
 * 1H bullish confirmation (closed 1H candles only): the last 1H candle is bullish, closes above
 * the reference level, and closes above the previous 1H candle's high.
 */
export function confirmBullish1h(c1h: Candle[], refLevel: number): Confirmation {
  if (c1h.length < 12) return { tf: "1h", ok: false, detail: "بيانات 1H غير كافية", refLevel };
  const last = c1h[c1h.length - 1]!, prev = c1h[c1h.length - 2]!;
  const info = { refLevel, lastHigh: last.high, lastCloseTime: last.closeTime };
  const above = last.close > refLevel;
  const bullish = last.close > last.open;
  const breaks = last.close > prev.high;
  if (above && bullish && breaks) return { tf: "1h", ok: true, detail: "شمعة 1H صاعدة أغلقت فوق المستوى وفوق قمة الشمعة السابقة", ...info };
  const missing: string[] = [];
  if (!above) missing.push("الإغلاق تحت مستوى التأكيد");
  if (!bullish) missing.push("الشمعة ليست صاعدة");
  if (!breaks) missing.push("لم تُغلق فوق قمة الشمعة السابقة");
  return { tf: "1h", ok: false, detail: `1H: ${missing.join("، ")}`, ...info };
}
