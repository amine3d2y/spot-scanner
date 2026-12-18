import type { Bucket, Comparison, Stats } from "@/lib/stats/compute";

const pct = (x: number | null) => (x === null ? "—" : `${(x * 100).toFixed(0)}%`);
const r2 = (x: number | null) => (x === null ? "—" : (x > 0 ? "+" : "") + x.toFixed(2));
const dur = (m: number | null) => (m === null ? "—" : m >= 1440 ? `${(m / 1440).toFixed(1)} يوم` : m >= 60 ? `${(m / 60).toFixed(1)} س` : `${m} د`);

function Table({ title, rows }: { title: string; rows: Array<[string, Bucket]> }) {
  if (!rows.length) return null;
  return (
    <div className="rounded-lg border border-line bg-panel p-4">
      <h3 className="mb-2 text-sm font-medium">{title}</h3>
      <table className="w-full text-sm">
        <thead className="text-xs text-mute">
          <tr><th className="py-1 text-start font-normal"></th><th className="font-normal">صفقات</th><th className="font-normal">نجاح</th><th className="font-normal">متوسط R</th></tr>
        </thead>
        <tbody className="num text-center">
          {rows.map(([k, b]) => (
            <tr key={k} className="border-t border-line">
              <td className="py-1 text-start font-sans">{k}</td>
              <td>{b.n}</td><td>{pct(b.winRate)}</td>
              <td className={b.avgR === null ? "" : b.avgR > 0 ? "text-up" : "text-down"}>{r2(b.avgR)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function BiasTable({ cmp, byStrategy }: { cmp: Comparison; byStrategy: Array<[string, Comparison]> }) {
  const rows: Array<[string, Comparison]> = [["الإجمالي", cmp], ...byStrategy];
  return (
    <div className="rounded-lg border border-line bg-panel p-4">
      <h3 className="mb-1 text-sm font-medium">حجم التحيّز المتفائل: نموذج الدخول مع الرسوم مقابل اللمس بلا رسوم</h3>
      <p className="mb-2 text-xs leading-6 text-mute">
        «المعدَّل» = نموذج التنفيذ الحالي (MID مع الرسوم والانزلاق افتراضياً). «اللمس» = الطريقة القديمة بلا رسوم. المجموعتان قد تختلفان في عدد الصفقات لأن MID يدخل أقل.
      </p>
      <table className="w-full text-sm">
        <thead className="text-xs text-mute">
          <tr>
            <th className="py-1 text-start font-normal"></th>
            <th className="font-normal">صفقات (معدَّل)</th><th className="font-normal">متوسط R (معدَّل)</th>
            <th className="font-normal">صفقات (لمس)</th><th className="font-normal">متوسط R (لمس)</th>
            <th className="font-normal">الفرق (لمس − معدَّل)</th>
          </tr>
        </thead>
        <tbody className="num text-center">
          {rows.map(([k, c]) => (
            <tr key={k} className="border-t border-line">
              <td className="py-1 text-start font-sans">{STRATEGY_LABEL[k] ?? k}</td>
              <td>{c.adjusted.n}</td>
              <td className={c.adjusted.avgR === null ? "" : c.adjusted.avgR > 0 ? "text-up" : "text-down"}>{r2(c.adjusted.avgR)}</td>
              <td>{c.touchGross.n}</td>
              <td className={c.touchGross.avgR === null ? "" : c.touchGross.avgR > 0 ? "text-up" : "text-down"}>{r2(c.touchGross.avgR)}</td>
              <td>{r2(c.biasR)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const REVIEW_LABEL = { ENTERED: "دخلتُ", IGNORED: "تجاهلتُ", NONE: "بلا مراجعة" } as const;
const STRATEGY_LABEL: Record<string, string> = { A: "A — Pullback", B: "B — Sweep", C: "C — Breakout", D: "D — انعكاس", E: "E — ارتداد (حر)", X: "X — أخرى (حر)" };

/** `title`/`id` let the history page show one panel per mode (the modes are never mixed in one panel). */
export default function StatsPanel({ stats, title = "الإحصائيات", id = "stats-h" }: { stats: Stats; title?: string; id?: string }) {
  const o = stats.overall, f = stats.funnel;
  return (
    <section aria-labelledby={id} className="space-y-4">
      <h2 id={id} className="text-lg font-semibold">{title}</h2>
      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        {[
          ["صفقات منتهية", String(o.n)],
          ["نسبة النجاح", pct(o.winRate)],
          ["متوسط R", r2(o.avgR)],
          ["متوسط المدة", dur(o.avgDurationMinutes)],
        ].map(([k, v]) => (
          <div key={k} className="rounded-lg border border-line bg-panel p-3">
            <dt className="text-xs text-mute">{k}</dt>
            <dd className="num mt-1 text-xl font-semibold">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="text-xs leading-6 text-mute">
        حُلّلت <span className="num">{f.total}</span> · قيد الانتظار <span className="num">{f.pending}</span> · مفتوحة <span className="num">{f.open}</span> ·
        لم تدخل المنطقة <span className="num">{f.neverEntered}</span> · NO_TRADE <span className="num">{f.noTrade}</span> · مرفوضة بالتحقق <span className="num">{f.rejected}</span>.
        النتائج لا تُعدّ إلا للإعدادات التي دخلها السعر فعلاً.
      </p>
      {o.n < 20 && <p className="rounded-md bg-raised px-3 py-2 text-sm text-warn">العيّنة صغيرة (أقل من 20 صفقة): لا تبنِ قراراً على هذه النسب بعد.</p>}
      <div className="grid gap-4 md:grid-cols-2">
        <Table title="حسب السيناريو" rows={Object.entries(stats.byStrategy).map(([k, b]) => [STRATEGY_LABEL[k] ?? k, b])} />
        <Table title="حسب حالة السوق" rows={Object.entries(stats.byRegime)} />
        <Table title="حسب تأكيد 1H" rows={Object.entries(stats.byConfirm1h)} />
        <Table title="حسب الثقة" rows={Object.entries(stats.byConfidence)} />
        <Table title="حسب مراجعتي" rows={(Object.keys(REVIEW_LABEL) as Array<keyof typeof REVIEW_LABEL>).map((k) => [REVIEW_LABEL[k], stats.byReview[k]])} />
      </div>
      <BiasTable cmp={stats.comparison.overall} byStrategy={Object.entries(stats.comparison.byStrategy)} />
    </section>
  );
}
