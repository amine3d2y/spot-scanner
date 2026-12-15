import SignalHistoryCard from "@/components/SignalHistoryCard";
import StatsPanel from "@/components/StatsPanel";
import { getDb } from "@/lib/db/client";
import { listSignals } from "@/lib/signals/queries";
import { getStats } from "@/lib/stats/queries";

export const dynamic = "force-dynamic";

export default async function HistoryPage() {
  let data: { stats: Awaited<ReturnType<typeof getStats>>; items: Awaited<ReturnType<typeof listSignals>> } | null = null;
  try {
    const db = getDb();
    data = { stats: await getStats(db), items: await listSignals(db, { limit: 100 }) };
  } catch { /* shown below */ }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">السجل والإحصائيات</h1>
          <p className="mt-1 text-sm text-mute">كل إشارة تُتابَع تلقائياً حتى الهدف أو الوقف أو انتهاء المدة، ويُسجَّل ما حدث.</p>
        </div>
        <nav aria-label="تصدير" className="flex gap-2 text-sm">
          {(["csv", "json", "txt"] as const).map((f) => (
            <a key={f} href={`/api/export?format=${f}`} className="num rounded-md border border-line px-3 py-1 text-mute hover:text-ink">{f.toUpperCase()}</a>
          ))}
        </nav>
      </div>

      {!data ? (
        <p className="rounded-lg border border-dashed border-line p-6 text-sm text-down">تعذّر الاتصال بقاعدة البيانات.</p>
      ) : (
        <>
          <StatsPanel stats={data.stats} />
          <section aria-labelledby="log-h" className="space-y-3">
            <h2 id="log-h" className="text-lg font-semibold">آخر الإشارات</h2>
            {data.items.length === 0
              ? <p className="rounded-lg border border-dashed border-line p-6 text-sm text-mute">لا توجد إشارات مسجّلة بعد.</p>
              : <ul className="grid gap-4 lg:grid-cols-2">{data.items.map((i) => <SignalHistoryCard key={i.signal.id} item={i} />)}</ul>}
          </section>
        </>
      )}
    </div>
  );
}
