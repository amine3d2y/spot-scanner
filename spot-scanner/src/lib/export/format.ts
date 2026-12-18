import { modeLabel } from "../signals/mode";
import type { SignalListItem } from "../signals/queries";

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : "");
const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? "" : Array.isArray(v) ? v.join(" | ") : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const COLUMNS: Array<[string, (i: SignalListItem) => unknown]> = [
  ["id", (i) => i.signal.id], ["created_at", (i) => iso(i.signal.createdAt)], ["symbol", (i) => i.signal.symbol],
  ["strategy", (i) => i.signal.strategy], ["status", (i) => i.signal.status], ["verdict", (i) => i.signal.verdict],
  ["confidence", (i) => i.signal.confidence], ["regime", (i) => i.signal.regimeState], ["reduced_risk", (i) => i.signal.reducedRisk],
  ["entry_low", (i) => i.signal.entryLow], ["entry_high", (i) => i.signal.entryHigh], ["stop_loss", (i) => i.signal.stopLoss],
  ["t1", (i) => i.signal.t1], ["t2", (i) => i.signal.t2], ["t3", (i) => i.signal.t3], ["rr", (i) => i.signal.rr],
  ["rvol", (i) => i.signal.rvol], ["prompt_version", (i) => i.signal.promptVersion], ["model", (i) => i.signal.model],
  ["reject_reason", (i) => i.signal.rejectReason],
  ["entered_at", (i) => iso(i.outcome?.enteredZoneAt)], ["first_event", (i) => i.outcome?.firstEvent],
  ["r_result", (i) => i.outcome?.rResult], ["duration_min", (i) => i.outcome?.durationMinutes],
  ["max_favorable_pct", (i) => i.outcome?.maxFavorablePct], ["max_adverse_pct", (i) => i.outcome?.maxAdversePct],
  ["closed_at", (i) => iso(i.outcome?.closedAt)], ["review", (i) => i.review?.action], ["review_note", (i) => i.review?.note],
  // Appended last so the position of every older column stays the same for tools that read the CSV by index.
  ["mode", (i) => i.signal.mode], ["mode_label", (i) => modeLabel(i.signal.mode)],
];

export function toCsv(items: SignalListItem[]): string {
  const head = COLUMNS.map(([n]) => n).join(",");
  const lines = items.map((i) => COLUMNS.map(([, f]) => csvCell(f(i))).join(","));
  return "﻿" + [head, ...lines].join("\r\n") + "\r\n"; // BOM so Excel reads Arabic correctly
}

export function toJson(items: SignalListItem[]): string {
  return JSON.stringify(items.map((i) => ({ ...i.signal, outcome: i.outcome, review: i.review })), null, 2);
}

/** Plain text meant to be pasted into a chat/LLM for a second opinion. */
export function toText(items: SignalListItem[]): string {
  return items.map(({ signal: s, outcome: o, review: r }) => {
    const L = [
      `#${s.id} ${s.symbol} · سيناريو ${s.strategy}${s.strategyName ? ` (${s.strategyName})` : ""} · الوضع: ${modeLabel(s.mode)} · ${s.createdAt.toISOString()}`,
      `الحالة: ${s.status}${s.verdict ? ` · القرار: ${s.verdict}` : ""}${s.confidence !== null ? ` · الثقة: ${s.confidence}` : ""} · السوق: ${s.regimeState ?? "-"}${s.reducedRisk ? " (مخاطرة مخفّضة)" : ""}`,
    ];
    if (s.entryLow !== null) {
      L.push(`الدخول: ${s.entryLow} – ${s.entryHigh} · الوقف: ${s.stopLoss} · الأهداف: ${s.t1} / ${s.t2} / ${s.t3} · RR: ${s.rr?.toFixed(2)}`);
    }
    if (s.conditionsMet?.length) L.push(`شروط متحققة: ${s.conditionsMet.join("، ")}`);
    if (s.conditionsMissing?.length) L.push(`شروط ناقصة: ${s.conditionsMissing.join("، ")}`);
    if (s.reasoning) L.push(`السبب: ${s.reasoning}`);
    if (s.invalidation) L.push(`الإبطال: ${s.invalidation}`);
    if (s.waitFor) L.push(`ننتظر: ${s.waitFor}`);
    if (s.rejectReason) L.push(`سبب الرفض: ${s.rejectReason}`);
    if (o) L.push(`النتيجة: ${o.firstEvent ?? "قيد المتابعة"}${o.rResult !== null ? ` · R=${o.rResult}` : ""}${o.enteredZoneAt ? ` · دخل المنطقة ${o.enteredZoneAt.toISOString()}` : ""}`);
    if (r) L.push(`مراجعتي: ${r.action === "ENTERED" ? "دخلت" : "تجاهلت"}${r.note ? ` — ${r.note}` : ""}`);
    return L.join("\n");
  }).join("\n\n---\n\n");
}
