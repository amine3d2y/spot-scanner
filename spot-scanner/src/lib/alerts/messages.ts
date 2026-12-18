import { fmtPrice } from "../format";
import { confirmLines, type Confirm1h } from "../signals/confirm-1h";
import { planLabel, type WatchPlan } from "../movers/plan-view";
import { MODE_LABEL, type SignalMode } from "../signals/mode";

export type AlertType = "NEW_SIGNAL" | "ENTRY_ZONE" | "TARGET_HIT" | "STOP_HIT" | "NEW_MOVER" | "REGIME_CHANGE";

const base = (symbol: string) => symbol.replace(/USDT$/, "") + "/USDT";
const STATE: Record<string, string> = { BULL: "صاعد", NEUTRAL: "محايد", BEAR: "هابط", RISKY: "خطِر" };
const WINDOW: Record<string, string> = { "1h": "ساعة", "4h": "4 ساعات", "24h": "24 ساعة" };

/** The signal the OTHER mode produced for the same symbol (both modes say BUY_ZONE). */
export interface Agreement { mode: SignalMode; strategy: string; strategyName?: string | null; confidence: number | null }

export interface SignalView {
  symbol: string; strategy: string; strategyName?: string | null; confidence: number | null; rr: number | null;
  entryLow: number; entryHigh: number; stopLoss: number; t1: number; t2: number; t3: number; regimeState?: string | null;
  verdict?: string | null; confirm1h?: Confirm1h | null;
  /** Absent => CODE_REVIEW (alerts written before the FREE mode existed). */
  mode?: SignalMode;
  /** Present => ONE alert for both modes instead of two. */
  agreement?: Agreement | null;
}
export interface MoverView { symbol: string; window: string; changePct: number; tier: number; class: "EARLY" | "EXTENDED"; rvol: number | null; pullbackZone: { low: number; high: number } | null; watchPlan?: WatchPlan | null }

export interface Msg { title: string; body: string }

const agreementLine = (s: SignalView): string[] => {
  const a = s.agreement;
  if (!a) return [];
  const mine = s.mode ?? "CODE_REVIEW";
  const part = (m: SignalMode, strategy: string, conf: number | null) => `${MODE_LABEL[m]} (سيناريو ${strategy}، ثقة ${conf ?? "—"})`;
  return [`✅ اتفاق الوضعين: ${part(mine, s.strategy, s.confidence)} و${part(a.mode, a.strategy, a.confidence)} على العملة نفسها.`];
};

export const newSignal = (s: SignalView): Msg => ({
  title: `${s.agreement ? "اتفاق الوضعين — " : ""}إشارة شراء${s.verdict === "WATCH" ? " (مراقبة)" : ""}: ${base(s.symbol)} — سيناريو ${s.strategy}${!s.agreement && s.mode === "FREE" ? " (تحليل حر)" : ""}`,
  body: [
    ...agreementLine(s),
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

const planLines = (p: WatchPlan): string[] => [
  planLabel(p),
  `الدخول: ${fmtPrice(p.entryLow)} – ${fmtPrice(p.entryHigh)} · الوقف: ${fmtPrice(p.stopLoss)}`,
  `الأهداف: ${fmtPrice(p.t1)} / ${fmtPrice(p.t2)} / ${fmtPrice(p.t3)} · RR: ${p.rr.toFixed(2)}`,
];

export const newMover = (m: MoverView): Msg => ({
  title: `${m.class === "EXTENDED" ? "صعود متمدد" : "صعود مبكر"}: ${base(m.symbol)} +${m.changePct.toFixed(1)}%`,
  body: [
    `خلال ${WINDOW[m.window] ?? m.window} · الحجم النسبي ${m.rvol === null ? "—" : m.rvol.toFixed(1) + "×"}`,
    m.class === "EXTENDED" ? "لا تطارد — انتظر تراجعاً." : "راقب فقط.",
    m.pullbackZone ? `منطقة التراجع: ${fmtPrice(m.pullbackZone.low)} – ${fmtPrice(m.pullbackZone.high)}` : "لا توجد منطقة تراجع واضحة.",
    ...(m.class === "EARLY" && m.watchPlan ? planLines(m.watchPlan) : []),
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
