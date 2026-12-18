import type { Bucket } from "@/lib/stats/compute";
import type { ModeComparison, ModeSummary } from "@/lib/stats/modes";
import { MODE_LABEL } from "@/lib/signals/mode";

const pct = (x: number | null) => (x === null ? "—" : `${(x * 100).toFixed(0)}%`);
const r2 = (x: number | null) => (x === null ? "—" : (x > 0 ? "+" : "") + x.toFixed(2));
const int = (x: number | null) => (x === null ? "—" : Math.round(x).toLocaleString("en-US"));
const usd = (x: number | null) => (x === null ? "—" : `$${x.toFixed(x < 0.1 ? 4 : 2)}`);
const rClass = (x: number | null) => (x === null ? "" : x > 0 ? "text-up" : "text-down");

const ROWS: Array<[string, (s: ModeSummary) => { v: string; c?: string }]> = [
  ["إشارات محلَّلة (كل التحليلات)", (s) => ({ v: String(s.analyzed) })],
  ["إشارات متابَعة (شراء/مراقبة)", (s) => ({ v: String(s.tracked) })],
  ["نسبة الدخول", (s) => ({ v: pct(s.entryRate) })],
  ["صفقات منتهية", (s) => ({ v: String(s.results) })],
  ["نسبة النجاح", (s) => ({ v: pct(s.winRate) })],
  ["متوسط R بعد الرسوم", (s) => ({ v: r2(s.avgR), c: rClass(s.avgR) })],
  ["متوسط التوكنز لكل تحليل", (s) => ({ v: int(s.tokensPerAnalysis) })],
  ["تكلفة الإشارة التقريبية", (s) => ({ v: usd(s.costPerSignalUsd) })],
];

const sample = (n: number) => (n > 0 && n < 20 ? "text-warn" : "");

function Cell({ b }: { b: Bucket }) {
  return <>{b.n} صفقة · <span className={rClass(b.avgR)}>{r2(b.avgR)}R</span></>;
}

/** Item 9D: the two modes next to each other, and which signals each one found alone or together. */
export default function ModeComparisonPanel({ cmp }: { cmp: ModeComparison }) {
  const cols = [cmp.codeReview, cmp.free];
  const o = cmp.overlap;
  return (
    <section aria-labelledby="modes-h" className="space-y-4">
      <h2 id="modes-h" className="text-lg font-semibold">مقارنة الوضعين</h2>
      <p className="rounded-md bg-raised px-3 py-2 text-xs leading-6 text-warn">وضع التحليل الحر تجريبي: يُقيَّم بنتائجه الحية فقط</p>
      <div className="rounded-lg border border-line bg-panel p-4">
        <table className="w-full text-sm">
          <thead className="text-xs text-mute">
            <tr><th className="py-1 text-start font-normal"></th>{cols.map((c) => <th key={c.mode} className="font-normal">{MODE_LABEL[c.mode]}</th>)}</tr>
          </thead>
          <tbody className="num text-center">
            {ROWS.map(([label, f]) => (
              <tr key={label} className="border-t border-line">
                <td className="py-1 text-start font-sans">{label}</td>
                {cols.map((c) => { const x = f(c); return <td key={c.mode} className={x.c}>{x.v}</td>; })}
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-3 text-xs leading-6 text-mute">
          متوسط R بعد الرسوم والانزلاق بنموذج التنفيذ الحالي. نسبة الدخول = ما دخله السعر من الإشارات التي لم تعد بانتظار الدخول.
          التوكنز مجموع كل الأيام لكل وضع (يشمل إعادة المحاولة)، وتكلفة الإشارة = تكلفة الوضع كله ÷ عدد إشاراته المتابَعة.
          {cmp.pricing === null && <> لا تظهر التكلفة لأن أسعار التوكنز غير مضبوطة (AI_PRICE_IN_PER_MTOK و AI_PRICE_OUT_PER_MTOK بالدولار لكل مليون توكن).</>}
        </p>
        {cols.some((c) => c.results < 20) && (
          <p className="mt-2 rounded-md bg-raised px-3 py-2 text-sm text-warn">العيّنة صغيرة (أقل من 20 صفقة منتهية في أحد الوضعين): لا تبنِ قراراً على هذه المقارنة بعد.</p>
        )}
      </div>

      <div className="rounded-lg border border-line bg-panel p-4">
        <h3 className="mb-1 text-sm font-medium">التقاطع: ما وجده كل وضع على العملة والشمعة نفسها</h3>
        <p className="mb-2 text-xs leading-6 text-mute">الوحدة هي (عملة، شمعة 4H). تُحتسب إشارات الشراء والمراقبة فقط.</p>
        <table className="w-full text-sm">
          <thead className="text-xs text-mute">
            <tr><th className="py-1 text-start font-normal"></th><th className="font-normal">عدد الحالات</th><th className="font-normal">نتيجة كود + مراجعة</th><th className="font-normal">نتيجة التحليل الحر</th></tr>
          </thead>
          <tbody className="num text-center">
            <tr className="border-t border-line">
              <td className="py-1 text-start font-sans">وجدها الوضعان</td><td>{o.both.cells}</td>
              <td className={sample(o.both.codeReview.n)}><Cell b={o.both.codeReview} /></td><td className={sample(o.both.free.n)}><Cell b={o.both.free} /></td>
            </tr>
            <tr className="border-t border-line">
              <td className="py-1 text-start font-sans">وجدها كود + مراجعة فقط</td><td>{o.onlyCodeReview.cells}</td>
              <td className={sample(o.onlyCodeReview.result.n)}><Cell b={o.onlyCodeReview.result} /></td><td>—</td>
            </tr>
            <tr className="border-t border-line">
              <td className="py-1 text-start font-sans">وجدها التحليل الحر فقط</td><td>{o.onlyFree.cells}</td>
              <td>—</td><td className={sample(o.onlyFree.result.n)}><Cell b={o.onlyFree.result} /></td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}
