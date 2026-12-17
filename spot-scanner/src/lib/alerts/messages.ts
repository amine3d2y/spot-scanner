import { fmtPrice } from "../format";
import { confirmLines, type Confirm1h } from "../signals/confirm-1h";

export type AlertType = "NEW_SIGNAL" | "ENTRY_ZONE" | "TARGET_HIT" | "STOP_HIT" | "NEW_MOVER" | "REGIME_CHANGE";

const base = (symbol: string) => symbol.replace(/USDT$/, "") + "/USDT";
const STATE: Record<string, string> = { BULL: "صاعد", NEUTRAL: "محايد", BEAR: "هابط", RISKY: "خطِر" };
const WINDOW: Record<string, string> = { "1h": "ساعة", "4h": "4 ساعات", "24h": "24 ساعة" };

export interface SignalView {
  symbol: string; strategy: string; strategyName?: string | null; confidence: number | null; rr: number | null;
  entryLow: number; entryHigh: number; stopLoss: number; t1: number; t2: number; t3: number; regimeState?: string | null;
  verdict?: string | null; confirm1h?: Confirm1h | null;
}
export interface MoverView { symbol: string; window: string; changePct: number; tier: number; class: "EARLY" | "EXTENDED"; rvol: number | null; pullbackZone: { low: number; high: number } | null }

export interface Msg { title: string; body: string }

export const newSignal = (s: SignalView): Msg => ({
  title: `إشارة شراء${s.verdict === "WATCH" ? " (مراقبة)" : ""}: ${base(s.symbol)} — سيناريو ${s.strategy}`,
  body: [
    `منطقة الدخول: ${fmtPrice(s.entryLow)} – ${fmtPrice(s.entryHigh)}`,
    `الوقف: ${fmtPrice(s.stopLoss)} · الأهداف: ${fmtPrice(s.t1)} / ${fmtPrice(s.t2)} / ${fmtPrice(s.t3)}`,
    `RR: ${s.rr?.toFixed(2) ?? "—"} · الثقة: ${s.confidence ?? "—"}${s.regimeState ? ` · السوق: ${STATE[s.regimeState] ?? s.regimeState}` : ""}`,
    ...confirmLines(s.confirm1h ?? null),
  ].join("\n"),
});

export const entryZone = (s: SignalView, price: number): Msg => ({
  title: `وصل منطقة الدخول: ${base(s.symbol)}`,
  body: [
    `السعر ${fmtPrice(price)} داخل أو قرب المنطقة ${fmtPrice(s.entryLow)} – ${fmtPrice(s.entryHigh)}`,
    `الوقف: ${fmtPrice(s.stopLoss)} · الهدف 1: ${fmtPrice(s.t1)}`,
    ...confirmLines(s.confirm1h ?? null),
  ].join("\n"),
});

export const targetHit = (symbol: string, n: 1 | 2 | 3, price: number): Msg => ({
  title: `تحقق الهدف ${n}: ${base(symbol)}`,
  body: `بلغ السعر ${fmtPrice(price)}. راجع خطتك لجني الربح أو رفع الوقف.`,
});

export const stopHit = (symbol: string, price: number): Msg => ({
  title: `ضُرب الوقف: ${base(symbol)}`,
  body: `الوقف عند ${fmtPrice(price)}. الإعداد لم يعد صالحاً.`,
});

export const newMover = (m: MoverView): Msg => ({
  title: `${m.class === "EXTENDED" ? "صعود متمدد" : "صعود مبكر"}: ${base(m.symbol)} +${m.changePct.toFixed(1)}%`,
  body: [
    `خلال ${WINDOW[m.window] ?? m.window} · الحجم النسبي ${m.rvol === null ? "—" : m.rvol.toFixed(1) + "×"}`,
    m.class === "EXTENDED" ? "لا تطارد — انتظر تراجعاً." : "راقب فقط.",
    m.pullbackZone ? `منطقة التراجع: ${fmtPrice(m.pullbackZone.low)} – ${fmtPrice(m.pullbackZone.high)}` : "لا توجد منطقة تراجع واضحة.",
  ].join("\n"),
});

export const regimeChange = (from: string, to: string, reason: string): Msg => ({
  title: `تغيّرت حالة السوق: ${STATE[from] ?? from} ← ${STATE[to] ?? to}`,
  body: reason,
});

/** Telegram text: title, body, optional link and the permanent disclaimer. */
export function telegramText(m: Msg, appUrl?: string): string {
  return [m.title, "", m.body, appUrl ? `\n${appUrl.replace(/\/$/, "")}/history` : "", "\nأداة مساعدة وليست نصيحة مالية"].join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
