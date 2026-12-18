import Link from "next/link";
import { notFound } from "next/navigation";
import ModeBadge from "@/components/ModeBadge";
import ReviewNotes from "@/components/ReviewNotes";
import PriceChart from "@/components/PriceChart";
import ReviewButtons from "@/components/ReviewButtons";
import { buildOverlay } from "@/lib/chart/model";
import { getDb } from "@/lib/db/client";
import { fmtPrice } from "@/lib/format";
import { getSignal } from "@/lib/signals/queries";
import { confirmLines, readConfirm1h } from "@/lib/signals/confirm-1h";
import { readReviewNotes } from "@/lib/signals/review-notes";

export const dynamic = "force-dynamic";

const VERDICT: Record<string, string> = { BUY_ZONE: "منطقة شراء", WATCH: "مراقبة", NO_TRADE: "لا صفقة" };
const STATUS: Record<string, string> = {
  PENDING: "بانتظار الدخول", OPEN: "مفتوحة", WON: "رابحة", LOST: "خاسرة", EXPIRED: "منتهية", REJECTED: "مرفوضة بالتحقق", NO_TRADE: "لا صفقة",
};
const STATE: Record<string, string> = { BULL: "صاعد", NEUTRAL: "محايد", BEAR: "هابط", RISKY: "خطِر" };
const fmt = (d: Date) => new Intl.DateTimeFormat("ar-u-nu-latn", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(d) + " UTC";
const mins = (m: number) => (m >= 1440 ? `${(m / 1440).toFixed(1)} يوم` : m >= 60 ? `${(m / 60).toFixed(1)} س` : `${m} د`);

export default async function SignalPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: raw } = await params;
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) notFound();

  let item;
  try { item = await getSignal(getDb(), id); }
  catch { return <p className="rounded-lg border border-dashed border-line p-6 text-sm text-down">تعذّر الاتصال بقاعدة البيانات.</p>; }
  if (!item) notFound();

  const { signal: s, outcome: o, review } = item;
  const overlay = buildOverlay({ ...s, outcome: o }, 4 * 3_600_000 /* signals are on 4H */);
  const c1h = readConfirm1h(s.codeLevels);
  const notes = readReviewNotes(s.aiJson);
  const trackable = s.verdict === "BUY_ZONE" || s.verdict === "WATCH";
  const timeline = o ? [
    o.enteredZoneAt && ["دخل منطقة الدخول", o.enteredZoneAt],
    o.hitT1At && ["الهدف 1", o.hitT1At], o.hitT2At && ["الهدف 2", o.hitT2At], o.hitT3At && ["الهدف 3", o.hitT3At],
    o.hitSlAt && ["ضُرب الوقف", o.hitSlAt],
    o.closedAt && !o.hitSlAt && !o.hitT3At && ["أُغلقت", o.closedAt],
  ].filter((x): x is [string, Date] => Array.isArray(x)).sort((a, b) => a[1].getTime() - b[1].getTime()) : [];

  return (
    <article className="space-y-6">
      <p><Link href="/history" className="text-sm text-mute hover:text-ink">← السجل</Link></p>

      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="num text-2xl font-semibold">{s.symbol.replace(/USDT$/, "")}<span className="text-mute">/USDT</span><span className="ms-3 align-middle"><ModeBadge mode={s.mode} /></span></h1>
          <p className="mt-1 text-sm text-mute">
            سيناريو {s.strategy}{s.strategyName ? ` — ${s.strategyName}` : ""} · {fmt(s.createdAt)}
            {s.regimeState ? ` · السوق ${STATE[s.regimeState] ?? s.regimeState}` : ""}{s.reducedRisk ? " (مخاطرة مخفّضة)" : ""}
          </p>
        </div>
        <div className="text-end">
          <p className="text-lg font-semibold">{s.verdict ? VERDICT[s.verdict] : "—"}</p>
          <p className="text-sm text-mute">{STATUS[s.status] ?? s.status}{s.confidence !== null ? <> · ثقة <span className="num">{s.confidence}</span></> : null}</p>
        </div>
      </header>

      {s.entryLow !== null && (
        <dl className="num grid grid-cols-2 gap-3 text-sm sm:grid-cols-5" dir="ltr">
          <div className="rounded-lg bg-panel p-3"><dt className="text-xs text-mute">Entry</dt><dd className="mt-1 text-amber">{fmtPrice(s.entryLow)} – {fmtPrice(s.entryHigh!)}</dd></div>
          <div className="rounded-lg bg-panel p-3"><dt className="text-xs text-mute">Stop</dt><dd className="mt-1 text-down">{fmtPrice(s.stopLoss!)}</dd></div>
          <div className="rounded-lg bg-panel p-3"><dt className="text-xs text-mute">T1</dt><dd className="mt-1 text-up">{fmtPrice(s.t1!)}</dd></div>
          <div className="rounded-lg bg-panel p-3"><dt className="text-xs text-mute">T2 / T3</dt><dd className="mt-1 text-up">{fmtPrice(s.t2!)} / {fmtPrice(s.t3!)}</dd></div>
          <div className="rounded-lg bg-panel p-3"><dt className="text-xs text-mute">RR</dt><dd className="mt-1">{s.rr?.toFixed(2)}</dd></div>
        </dl>
      )}

      {c1h && (
        <section aria-label="تأكيد 1H" className="rounded-lg border border-line bg-panel p-4 text-sm leading-7">
          <p className={"font-medium " + (c1h.ok ? "text-up" : "text-warn")}>تأكيد 1H: {c1h.ok ? "متحقق" : "غير متحقق"}</p>
          {!c1h.ok && (
            <>
              {confirmLines(c1h).map((line) => <p key={line} dir="auto">{line}</p>)}
              <p className="text-xs text-mute">الحالة والعتبة كما حُسبتا لحظة صدور الإشارة، ولا تُحدَّثان بعدها.</p>
            </>
          )}
        </section>
      )}

      <section aria-label="الشارت" dir="ltr">
        <PriceChart symbol={s.symbol} lines={overlay.lines} markers={overlay.markers} />
        <p className="mt-2 text-xs text-mute" dir="rtl">شموع 4H مغلقة · EMA50 كهرماني · EMA200 أزرق. الشموع تُجلب من Binance مباشرة عبر متصفحك.</p>
      </section>

      {(s.conditionsMet?.length || s.conditionsMissing?.length) ? (
        <section className="grid gap-4 sm:grid-cols-2">
          <div className="rounded-lg border border-line bg-panel p-4">
            <h2 className="mb-2 text-sm font-medium text-up">شروط متحققة</h2>
            <ul className="list-disc space-y-1 ps-5 text-sm">{s.conditionsMet?.map((c) => <li key={c}>{c}</li>)}</ul>
          </div>
          <div className="rounded-lg border border-line bg-panel p-4">
            <h2 className="mb-2 text-sm font-medium text-warn">شروط ناقصة</h2>
            {s.conditionsMissing?.length
              ? <ul className="list-disc space-y-1 ps-5 text-sm">{s.conditionsMissing.map((c) => <li key={c}>{c}</li>)}</ul>
              : <p className="text-sm text-mute">لا يوجد.</p>}
          </div>
        </section>
      ) : null}

      <section className="space-y-3 rounded-lg border border-line bg-panel p-4 text-sm leading-7">
        {s.reasoning && <p><span className="font-medium">السبب: </span>{s.reasoning}</p>}
        <ReviewNotes evidence={notes.evidence} concerns={notes.concerns} />
        {s.invalidation && <p><span className="font-medium text-down">يُبطل الإعداد: </span>{s.invalidation}</p>}
        {s.waitFor && <p><span className="font-medium text-warn">ننتظر: </span>{s.waitFor}</p>}
        {s.rejectReason && <p className="text-down"><span className="font-medium">سبب الرفض: </span>{s.rejectReason}</p>}
      </section>

      {o && (
        <section aria-labelledby="out-h" className="rounded-lg border border-line bg-panel p-4">
          <h2 id="out-h" className="mb-3 text-sm font-medium">المتابعة</h2>
          {timeline.length === 0 ? <p className="text-sm text-mute">لم يدخل السعر منطقة الدخول بعد.</p> : (
            <ol className="space-y-1 text-sm">{timeline.map(([t, d]) => <li key={t}><span className="num text-mute">{fmt(d)}</span> — {t}</li>)}</ol>
          )}
          <dl className="num mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
            <div><dt className="text-xs text-mute">النتيجة R</dt><dd dir="ltr" className={o.rResult === null ? "" : o.rResult > 0 ? "text-up" : "text-down"}>{o.rResult === null ? "—" : `${o.rResult > 0 ? "+" : ""}${o.rResult.toFixed(2)}R`}</dd></div>
            <div><dt className="text-xs text-mute">المدة</dt><dd>{o.durationMinutes === null ? "—" : mins(o.durationMinutes)}</dd></div>
            <div><dt className="text-xs text-mute">أقصى صعود</dt><dd dir="ltr">{o.maxFavorablePct === null ? "—" : `${o.maxFavorablePct}%`}</dd></div>
            <div><dt className="text-xs text-mute">أقصى هبوط</dt><dd dir="ltr">{o.maxAdversePct === null ? "—" : `${o.maxAdversePct}%`}</dd></div>
          </dl>
        </section>
      )}

      <section className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
        {trackable ? <ReviewButtons signalId={s.id} current={review?.action ?? null} /> : <span />}
        <nav aria-label="تصدير الإشارة" className="flex gap-2 text-sm">
          {(["txt", "json", "csv"] as const).map((f) => (
            <a key={f} href={`/api/export?format=${f}&id=${s.id}`} className="num rounded-md border border-line px-3 py-1 text-mute hover:text-ink">{f.toUpperCase()}</a>
          ))}
        </nav>
      </section>

      <p className="text-xs text-mute">
        البرومبت <span className="num">{s.promptVersion ?? "—"}</span> · النموذج <span className="num">{s.model ?? "—"}</span>
        {s.rvol !== null && <> · RVOL <span className="num">{s.rvol.toFixed(2)}</span></>}
        {s.distFromSupport !== null && <> · البعد عن الدعم <span className="num">{s.distFromSupport.toFixed(2)}%</span></>}
      </p>
    </article>
  );
}