import Link from "next/link";
import type { SignalListItem } from "@/lib/signals/queries";
import ReviewButtons from "./ReviewButtons";
import { fmtPrice } from "@/lib/format";
import ModeBadge from "./ModeBadge";

const STATUS: Record<string, { t: string; c: string }> = {
  PENDING: { t: "بانتظار الدخول", c: "text-warn" }, OPEN: { t: "مفتوحة", c: "text-amber" },
  WON: { t: "رابحة", c: "text-up" }, LOST: { t: "خاسرة", c: "text-down" },
  EXPIRED: { t: "منتهية", c: "text-mute" }, REJECTED: { t: "مرفوضة", c: "text-down" }, NO_TRADE: { t: "لا صفقة", c: "text-mute" },
};
const EVENT: Record<string, string> = {
  T1: "حققت الهدف 1", T2: "حققت الهدف 2", T3: "حققت الهدف 3", SL: "ضُرب الوقف",
  EXPIRED: "انتهت المدة", MISSED: "فاتت (صعدت دون دخول)", INVALIDATED: "أُبطلت (كُسر الوقف قبل الدخول)",
};
const VERDICT: Record<string, string> = { BUY_ZONE: "منطقة شراء", WATCH: "مراقبة", NO_TRADE: "لا صفقة" };
const fmtDate = (d: Date) => new Intl.DateTimeFormat("ar-u-nu-latn", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(d) + " UTC";

export default function SignalHistoryCard({ item }: { item: SignalListItem }) {
  const { signal: s, outcome: o, review } = item;
  const st = STATUS[s.status] ?? { t: s.status, c: "" };
  const trackable = s.verdict === "BUY_ZONE" || s.verdict === "WATCH";
  return (
    <li className="rounded-lg border border-line bg-panel p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="num text-lg font-semibold">{s.symbol.replace(/USDT$/, "")}<span className="text-mute">/USDT</span>
            <span className="ms-2 rounded bg-raised px-2 py-0.5 text-xs font-sans text-mute">سيناريو {s.strategy}</span>
            <span className="ms-2"><ModeBadge mode={s.mode} /></span></p>
          <p className="text-xs text-mute">{fmtDate(s.createdAt)}{s.verdict ? ` · ${VERDICT[s.verdict]}` : ""}{s.confidence !== null ? ` · ثقة ${s.confidence}` : ""}</p>
        </div>
        <div className="text-end">
          <span className={`text-sm font-medium ${st.c}`}>{st.t}</span>
          <Link href={`/signals/${s.id}`} className="mt-1 block text-xs text-amber hover:underline">التفاصيل والشارت</Link>
        </div>
      </div>

      {s.entryLow !== null && (
        <dl className="num mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4" dir="ltr">
          <div className="rounded-md bg-raised p-2"><dt className="text-xs text-mute">Entry</dt><dd>{fmtPrice(s.entryLow)} – {fmtPrice(s.entryHigh!)}</dd></div>
          <div className="rounded-md bg-raised p-2"><dt className="text-xs text-mute">Stop</dt><dd className="text-down">{fmtPrice(s.stopLoss!)}</dd></div>
          <div className="rounded-md bg-raised p-2"><dt className="text-xs text-mute">Targets</dt><dd className="text-up">{[s.t1, s.t2, s.t3].map((t) => fmtPrice(t!)).join(" / ")}</dd></div>
          <div className="rounded-md bg-raised p-2"><dt className="text-xs text-mute">RR</dt><dd>{s.rr?.toFixed(2)}</dd></div>
        </dl>
      )}

      {s.rejectReason && <p className="mt-3 text-sm text-down">سبب الرفض: {s.rejectReason}</p>}
      {s.reasoning && <p className="mt-3 text-sm leading-7">{s.reasoning}</p>}

      {o && (
        <p className="mt-3 text-sm text-mute">
          {o.firstEvent ? EVENT[o.firstEvent] : o.enteredZoneAt ? "دخل المنطقة" : "لم يدخل المنطقة بعد"}
          {o.rResult !== null && <> · <span className={"num " + (o.rResult > 0 ? "text-up" : "text-down")} dir="ltr">{o.rResult > 0 ? "+" : ""}{o.rResult.toFixed(2)}R</span></>}
        </p>
      )}

      {trackable && (
        <div className="mt-3 border-t border-line pt-3">
          <ReviewButtons signalId={s.id} current={review?.action ?? null} />
        </div>
      )}
    </li>
  );
}
