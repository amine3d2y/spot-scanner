import { fmtPrice } from "../format";

export const NOT_MET_LABEL = "1H Confirmation Not Met";
/** The condition string all four detectors push when confirmBullish1h() fails. */
export const CONDITION_1H = "تأكيد 1H";

export interface Confirm1h {
  ok: boolean;
  refLevel: number | null;
  lastHigh: number | null;
  lastCloseTime: number | null;
}

const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);

/** Reads the confirmation from a candidate or from signals.code_levels. null => unknown. */
export function readConfirm1h(codeLevels: unknown): Confirm1h | null {
  const c = (codeLevels as { confirmation?: Record<string, unknown> } | null | undefined)?.confirmation;
  if (!c || typeof c.ok !== "boolean") return null;
  return { ok: c.ok, refLevel: num(c.refLevel), lastHigh: num(c.lastHigh), lastCloseTime: num(c.lastCloseTime) };
}

const HOUR = 3_600_000;
const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16);

/**
 * What it takes to confirm, mirroring confirmBullish1h(): a bullish closed 1H candle whose close is
 * above the reference level AND above the previous 1H candle's high.
 */
export function confirmLines(c: Confirm1h | null): string[] {
  if (!c) return [];
  if (c.ok) return ["تأكيد 1H: متحقق"];
  const head = `⚠️ ${NOT_MET_LABEL}`;
  if (c.refLevel === null) return [head];
  if (c.lastHigh === null || c.lastCloseTime === null) {
    return [head, `بيانات 1H غير كافية لحساب العتبة. الشرط: شمعة 1H صاعدة تغلق فوق ${fmtPrice(c.refLevel)} وفوق قمة الشمعة السابقة لها.`];
  }
  const level = Math.max(c.refLevel, c.lastHigh);
  return [
    head,
    `يتحقق التأكيد بإغلاق شمعة 1H صاعدة فوق ${fmtPrice(level)} (الشمعة التي تغلق ${hhmm(c.lastCloseTime + 1 + HOUR)} UTC).`,
    `إن فاتت هذه الشمعة: إغلاق صاعد فوق ${fmtPrice(c.refLevel)} وفوق قمة الشمعة السابقة لها.`,
  ];
}

/**
 * Which tracked signals page the user. BUY_ZONE always (as before). WATCH only when missing 1H
 * confirmation is the ONLY condition the code found missing: the prompt tells the model to answer
 * WATCH when a condition is missing, and 1H alone must not hide an opportunity.
 */
export function isAlertableSignal(verdict: string | null, codeLevels: unknown): boolean {
  if (verdict === "BUY_ZONE") return true;
  if (verdict !== "WATCH" || readConfirm1h(codeLevels)?.ok !== false) return false;
  const missing = (codeLevels as { conditionsMissing?: unknown }).conditionsMissing;
  return Array.isArray(missing) && missing.length === 1 && missing[0] === CONDITION_1H;
}
