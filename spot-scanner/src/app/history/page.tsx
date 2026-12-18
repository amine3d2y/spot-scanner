import ModeComparisonPanel from "@/components/ModeComparisonPanel";
import ModeFilter from "@/components/ModeFilter";
import SignalHistoryCard from "@/components/SignalHistoryCard";
import StatsPanel from "@/components/StatsPanel";
import { getDb } from "@/lib/db/client";
import { MODE_LABEL, parseMode } from "@/lib/signals/mode";
import { listSignals } from "@/lib/signals/queries";
import { getModeComparison, getStats } from "@/lib/stats/queries";

export const dynamic = "force-dynamic";

export default async function HistoryPage({ searchParams }: { searchParams?: Promise<{ mode?: string | string[] }> }) {
  const raw = (await searchParams)?.mode;
  const mode = parseMode(Array.isArray(raw) ? raw[0] : raw); // null => both modes
  const query = mode ? `&mode=${mode}` : "";

  let data: {
    cr: Awaited<ReturnType<typeof getStats>> | null; free: Awaited<ReturnType<typeof getStats>> | null;
    cmp: Awaited<ReturnType<typeof getModeComparison>>; items: Awaited<ReturnType<typeof listSignals>>;
  } | null = null;
  try {
    const db = getDb();
    data = {
      // The two modes are never mixed: one stats panel per mode.
      cr: mode === "FREE" ? null : await getStats(db, "CODE_REVIEW"),
      free: mode === "CODE_REVIEW" ? null : await getStats(db, "FREE"),
      cmp: await getModeComparison(db),
      items: await listSignals(db, { limit: 100, ...(mode ? { mode } : {}) }),
    };
  } catch { /* shown below */ }

  // With both modes selected, the FREE panel appears only once FREE has stored something.
  const showFree = data?.free && (mode === "FREE" || data.free.funnel.total > 0);
  const both = mode === null && !!showFree;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">السجل والإحصائيات</h1>
          <p className="mt-1 text-sm text-mute">كل إشارة تُتابَع تلقائياً حتى الهدف أو الوقف أو انتهاء المدة، ويُسجَّل ما حدث.</p>
        </div>
        <nav aria-label="تصدير" className="flex gap-2 text-sm">
          {(["csv", "json", "txt"] as const).map((f) => (
            <a key={f} href={`/api/export?format=${f}${query}`} className="num rounded-md border border-line px-3 py-1 text-mute hover:text-ink">{f.toUpperCase()}</a>
          ))}
        </nav>
      </div>

      <ModeFilter current={mode} />

      {!data ? (
        <p className="rounded-lg border border-dashed border-line p-6 text-sm text-down">تعذّر الاتصال بقاعدة البيانات.</p>
      ) : (
        <>
          {data.cr && <StatsPanel stats={data.cr} title={both ? `الإحصائيات: ${MODE_LABEL.CODE_REVIEW}` : "الإحصائيات"} id="stats-cr-h" />}
          {showFree && data.free && <StatsPanel stats={data.free} title={`الإحصائيات: ${MODE_LABEL.FREE}`} id="stats-free-h" />}
          {mode === "FREE" && data.free && data.free.funnel.total === 0 && (
            <p className="rounded-lg border border-dashed border-line p-6 text-sm text-mute">لا توجد إشارات من التحليل الحر بعد. فعّله من الإعدادات.</p>
          )}
          {(data.cmp.free.analyzed > 0 || mode === "FREE") && <ModeComparisonPanel cmp={data.cmp} />}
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
