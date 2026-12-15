import MoverCard from "@/components/MoverCard";
import { getLatestRegime } from "@/lib/regime/service";
import { getRecentMovers } from "@/lib/movers/service";

export const dynamic = "force-dynamic";

export default async function MoversPage() {
  const [movers, regime] = await Promise.all([
    getRecentMovers(24).catch(() => null),
    getLatestRegime().catch(() => null),
  ]);
  const bad = regime && (regime.state === "BEAR" || regime.state === "RISKY");

  return (
    <section className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">العملات الصاعدة</h1>
        <p className="mt-1 text-sm text-mute">
          للمراقبة فقط وليست إشارات دخول. يمسحها العامل بالكود كل بضع دقائق (صعود 5% / 10% / 15% خلال ساعة أو 4 ساعات أو 24 ساعة).
        </p>
      </div>

      {bad && (
        <p className="rounded-md bg-raised px-3 py-2 text-sm text-warn">
          حالة السوق الآن {regime.state === "BEAR" ? "هابطة" : "خطِرة"}: الصعود السريع أكثر عرضة للانعكاس.
        </p>
      )}

      {movers === null ? (
        <p className="rounded-lg border border-dashed border-line p-6 text-sm text-down">تعذّر الاتصال بقاعدة البيانات.</p>
      ) : movers.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line p-6 text-sm text-mute">لا توجد حركات صاعدة مرصودة خلال آخر 24 ساعة.</p>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {movers.map((m) => <MoverCard key={m.symbol} m={m} />)}
        </ul>
      )}
    </section>
  );
}
