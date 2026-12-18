import { fmtPrice } from "@/lib/format";
import { planLabel, type WatchPlan } from "@/lib/movers/plan-view";

export interface MoverView {
  symbol: string;
  window: string;
  changePct: number;
  tier: number;
  rvol: number | null;
  class: "EARLY" | "EXTENDED";
  pullbackZone: { low: number; high: number; basis?: string } | null;
  note: string | null;
  /** Item 4: code-computed plan, EARLY movers only. */
  watchPlan?: WatchPlan | null;
  detectedAt: Date;
}

const BASIS: Record<string, string> = { OB: "Order Block", FVG: "FVG", DEMAND: "منطقة طلب", FIB: "فيبوناتشي 38–62%" };
const WINDOW: Record<string, string> = { "1h": "ساعة", "4h": "4 ساعات", "24h": "24 ساعة" };

export default function MoverCard({ m }: { m: MoverView }) {
  const extended = m.class === "EXTENDED";
  const base = m.symbol.replace(/USDT$/, "");
  return (
    <li className="rounded-lg border border-line bg-panel p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="num text-lg font-semibold">{base}<span className="text-mute">/USDT</span></p>
          <p className="text-xs text-mute">خلال {WINDOW[m.window] ?? m.window}</p>
        </div>
        <div className="text-end">
          <p className="num text-xl font-bold text-up" dir="ltr">+{m.changePct.toFixed(1)}%</p>
          <span className={"mt-1 inline-block rounded px-2 py-0.5 text-xs " + (extended ? "bg-raised text-warn" : "bg-raised text-up")}>
            {extended ? "متمدد" : "مبكر"}
          </span>
        </div>
      </div>

      <p className={"mt-3 text-sm " + (extended ? "text-warn" : "text-ink")}>{m.note}</p>

      <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
        <div className="rounded-md bg-raised p-2">
          <dt className="text-xs text-mute">الحجم النسبي</dt>
          <dd className="num">{m.rvol === null ? "—" : `${m.rvol.toFixed(1)}×`}</dd>
        </div>
        <div className="rounded-md bg-raised p-2">
          <dt className="text-xs text-mute">فئة الحركة</dt>
          <dd className="num">{m.tier}%+</dd>
        </div>
      </dl>

      <div className="mt-3 rounded-md border border-dashed border-line p-2 text-sm">
        <p className="text-xs text-mute">منطقة التراجع للمراقبة</p>
        {m.pullbackZone ? (
          <p className="num" dir="ltr">
            {fmtPrice(m.pullbackZone.low)} – {fmtPrice(m.pullbackZone.high)}
            <span className="ms-2 text-xs text-mute">{BASIS[m.pullbackZone.basis ?? ""] ?? ""}</span>
          </p>
        ) : (
          <p className="text-mute">لا توجد منطقة واضحة تحت السعر الحالي</p>
        )}
      </div>

      {!extended && m.watchPlan && <PlanBlock plan={m.watchPlan} />}
    </li>
  );
}

function PlanBlock({ plan }: { plan: WatchPlan }) {
  const r = plan.aiReview;
  return (
    <div className="mt-3 rounded-md border border-line bg-raised p-2 text-sm" data-testid="watch-plan">
      <p className="text-xs font-medium text-warn">{planLabel(plan)}</p>
      <dl className="num mt-2 grid grid-cols-2 gap-x-3 gap-y-1" dir="ltr">
        <dt className="text-xs text-mute">Entry</dt>
        <dd>{fmtPrice(plan.entryLow)} – {fmtPrice(plan.entryHigh)}</dd>
        <dt className="text-xs text-mute">Stop</dt>
        <dd>{fmtPrice(plan.stopLoss)}</dd>
        <dt className="text-xs text-mute">Targets</dt>
        <dd>{fmtPrice(plan.t1)} / {fmtPrice(plan.t2)} / {fmtPrice(plan.t3)}</dd>
        <dt className="text-xs text-mute">RR (T2)</dt>
        <dd>{plan.rr.toFixed(2)}</dd>
      </dl>
      {r && (
        <div className="mt-2 space-y-1 text-xs text-mute">
          <p>{r.reasoning}</p>
          {r.concerns.length > 0 && <p className="text-warn">مخاوف: {r.concerns.join("؛ ")}</p>}
          {r.rejectReason && <p className="text-down">{r.rejectReason}</p>}
        </div>
      )}
    </div>
  );
}
