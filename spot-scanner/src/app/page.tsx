import RegimeCard from "@/components/RegimeCard";
import SignalCard from "@/components/SignalCard";
import { getDb } from "@/lib/db/client";
import { checkHealth } from "@/lib/health";
import { getLatestRegime } from "@/lib/regime/service";
import type { RegimeDetails } from "@/lib/regime/types";
import { listSignals } from "@/lib/signals/queries";
import { getSystemStatus } from "@/lib/status";

export const dynamic = "force-dynamic";

const ago = (d: Date) => {
  const m = Math.max(0, Math.round((Date.now() - d.getTime()) / 60_000));
  return m < 1 ? "الآن" : m < 60 ? `منذ ${m} د` : m < 1440 ? `منذ ${Math.round(m / 60)} س` : `منذ ${Math.round(m / 1440)} يوم`;
};
const RUN: Record<string, { t: string; c: string }> = {
  OK: { t: "نجح", c: "text-up" }, RUNNING: { t: "يعمل", c: "text-amber" }, FAILED: { t: "فشل", c: "text-down" }, SKIPPED: { t: "تخطّى", c: "text-warn" },
};

export default async function Home() {
  const h = await checkHealth();
  const db = h.db ? getDb() : null;
  const [regime, active, status] = db
    ? await Promise.all([
        getLatestRegime().catch(() => null),
        listSignals(db, { statuses: ["PENDING", "OPEN"], limit: 100 }).catch(() => []),
        getSystemStatus(db).catch(() => null),
      ])
    : [null, [], null];
  const top = active
    .filter((i) => i.signal.verdict === "BUY_ZONE")
    .sort((a, b) => (b.signal.confidence ?? 0) - (a.signal.confidence ?? 0))
    .slice(0, 6);

  return (
    <div className="space-y-6">
      {regime ? (
        <RegimeCard
          state={regime.state} score={regime.score} tradeable={regime.tradeable} reason={regime.reason}
          computedAt={regime.computedAt} details={regime.details as RegimeDetails}
        />
      ) : (
        <section aria-labelledby="regime" className="rounded-lg border border-line bg-panel p-6">
          <h1 id="regime" className="text-sm text-mute">حالة السوق</h1>
          <p className="mt-2 text-2xl font-semibold">لم تُحسب بعد</p>
          <p className="mt-1 text-sm text-mute">
            يحسبها العامل (worker) بعد كل إغلاق شمعة 4H. للحساب الفوري شغّل: <span className="num">npm run regime:run</span>
          </p>
        </section>
      )}

      <section aria-labelledby="signals">
        <h2 id="signals" className="mb-3 text-lg font-semibold">أفضل الإشارات</h2>
        {top.length === 0 ? (
          <div className="rounded-lg border border-dashed border-line p-6 text-sm text-mute">
            {regime && !(regime.details as RegimeDetails).policy.newSignals
              ? "حالة السوق لا تسمح بإشارات جديدة الآن."
              : "لا توجد إشارات نشطة الآن. تظهر هنا بعد المسح التالي إن وُجد إعداد مناسب."}
          </div>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{top.map((i) => <SignalCard key={i.signal.id} item={i} />)}</ul>
        )}
      </section>

      <section aria-labelledby="sys" className="rounded-lg border border-line bg-panel p-4 text-sm">
        <h2 id="sys" className="mb-2 font-medium">حالة النظام</h2>
        <ul className="space-y-1 text-mute">
          <li>قاعدة البيانات: <span className={h.db ? "text-up" : "text-down"}>{h.db ? "متصلة" : "غير متصلة"}</span></li>
          <li>الإعدادات: <span className={h.settings ? "text-up" : "text-warn"}>{h.settings ? "جاهزة" : "غير مهيّأة (شغّل db:migrate)"}</span></li>
          {status && (
            <>
              <li>
                آخر مسح 4H:{" "}
                {status.lastScan4h ? (
                  <>
                    <span className={RUN[status.lastScan4h.status]?.c}>{RUN[status.lastScan4h.status]?.t ?? status.lastScan4h.status}</span>{" "}
                    <span className="num">{ago(status.lastScan4h.at)}</span>
                    {status.lastScan4h.error && <span className="text-warn"> — {status.lastScan4h.error}</span>}
                  </>
                ) : <span className="text-warn">لم يعمل بعد (تحقق من أن العامل يعمل)</span>}
              </li>
              {status.lastScan4h?.coverage && (
                <li>
                  تغطية آخر مسح 4H: تجاوزت الفلتر <span className="num text-ink">{status.lastScan4h.coverage.passed}</span>
                  {" · "}مُسحت <span className="num text-ink">{status.lastScan4h.coverage.scanned}</span>
                  {" · "}فشلت <span className={"num " + (status.lastScan4h.coverage.failed > 0 ? "text-warn" : "text-ink")}>{status.lastScan4h.coverage.failed}</span>
                </li>
              )}
              <li>
                آخر مسح للصاعدة:{" "}
                {status.lastMovers ? <><span className={RUN[status.lastMovers.status]?.c}>{RUN[status.lastMovers.status]?.t}</span> <span className="num">{ago(status.lastMovers.at)}</span></> : <span className="text-warn">لم يعمل بعد</span>}
              </li>
              <li>استدعاءات الذكاء الاصطناعي اليوم: <span className="num text-ink">{status.aiCallsToday}{status.aiCap !== null ? ` / ${status.aiCap}` : ""}</span></li>
            </>
          )}
        </ul>
      </section>
    </div>
  );
}
