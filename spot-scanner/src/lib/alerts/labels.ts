export const ALERT_LABEL: Record<string, { t: string; c: string }> = {
  NEW_SIGNAL: { t: "إشارة جديدة", c: "text-up" },
  ENTRY_ZONE: { t: "منطقة الدخول", c: "text-amber" },
  TARGET_HIT: { t: "هدف", c: "text-up" },
  STOP_HIT: { t: "وقف", c: "text-down" },
  NEW_MOVER: { t: "صاعدة", c: "text-warn" },
  REGIME_CHANGE: { t: "حالة السوق", c: "text-ink" },
};

/** "منذ 5 د" style, UTC-independent. */
export function ago(from: Date | string, now = Date.now()): string {
  const m = Math.max(0, Math.round((now - new Date(from).getTime()) / 60_000));
  if (m < 1) return "الآن";
  if (m < 60) return `منذ ${m} د`;
  if (m < 1440) return `منذ ${Math.round(m / 60)} س`;
  return `منذ ${Math.round(m / 1440)} يوم`;
}
