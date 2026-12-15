import MarkAllRead from "@/components/MarkAllRead";
import { ALERT_LABEL, ago } from "@/lib/alerts/labels";
import { countUnread, listAlerts } from "@/lib/alerts/queries";
import { getDb } from "@/lib/db/client";

export const dynamic = "force-dynamic";

export default async function AlertsPage() {
  let data: { items: Awaited<ReturnType<typeof listAlerts>>; unread: number } | null = null;
  try {
    const db = getDb();
    data = { items: await listAlerts(db, { limit: 100 }), unread: await countUnread(db) };
  } catch { /* shown below */ }

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">سجل التنبيهات</h1>
          <p className="mt-1 text-sm text-mute">كل ما أُرسل لك: إشارات، دخول المنطقة، الأهداف، الوقف، الصاعدة، وتغيّر حالة السوق.</p>
        </div>
        {data && data.unread > 0 && <MarkAllRead />}
      </div>

      {!data ? (
        <p className="rounded-lg border border-dashed border-line p-6 text-sm text-down">تعذّر الاتصال بقاعدة البيانات.</p>
      ) : data.items.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line p-6 text-sm text-mute">لا توجد تنبيهات بعد.</p>
      ) : (
        <ul className="space-y-2">
          {data.items.map((a) => {
            const l = ALERT_LABEL[a.type] ?? { t: a.type, c: "" };
            return (
              <li key={a.id} className={"rounded-lg border bg-panel p-4 " + (a.readAt ? "border-line" : "border-amber")}>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className={l.c}>{l.t}</span>
                  <span className="text-mute">
                    {ago(a.createdAt)}{a.sentTelegram ? " · أُرسل إلى تيليجرام" : ""}
                  </span>
                </div>
                <p className="mt-1 font-medium">{a.title}</p>
                {a.body && <p className="num mt-1 whitespace-pre-line text-sm leading-7 text-mute">{a.body}</p>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
