import type { RegimeDetails, RegimeStateName, TradeableName } from "@/lib/regime/types";
import { THRESHOLDS } from "@/lib/regime/score";

const DECISION: Record<TradeableName, { text: string; cls: string }> = {
  YES: { text: "مناسب للتداول", cls: "text-up" },
  CAUTION: { text: "تداول بحذر", cls: "text-warn" },
  NO: { text: "لا تتداول الآن", cls: "text-down" },
};
const STATE: Record<RegimeStateName, string> = {
  BULL: "سوق صاعد", NEUTRAL: "سوق محايد", BEAR: "سوق هابط", RISKY: "سوق خطِر ومتقلب",
};
const STRUCT = { UP: "صاعد", DOWN: "هابط", RANGE: "نطاق" } as const;

export interface RegimeCardProps {
  state: RegimeStateName;
  score: number;
  tradeable: TradeableName;
  reason: string;
  computedAt: Date;
  details: RegimeDetails;
}

const fmtTime = (d: Date) =>
  new Intl.DateTimeFormat("ar-u-nu-latn", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(d) + " UTC";

export default function RegimeCard(p: RegimeCardProps) {
  const dec = DECISION[p.tradeable];
  const { btc1d, btc4h, breadth, policy } = p.details;
  return (
    <section aria-labelledby="regime-h" className="rounded-lg border border-line bg-panel p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 id="regime-h" className="text-sm text-mute">حالة السوق</h1>
        <span className="text-xs text-mute">آخر تحديث: <span className="num">{fmtTime(p.computedAt)}</span></span>
      </div>

      <p className={`mt-3 text-3xl font-bold ${dec.cls}`}>{dec.text}</p>
      <p className="mt-1 text-base text-ink">{STATE[p.state]}</p>

      <div className="mt-5" role="img" aria-label={`درجة السوق ${p.score} من 100`}>
        <div className="relative h-2 rounded-full bg-raised">
          <div className="absolute inset-y-0 start-0 rounded-full bg-amber" style={{ width: `${p.score}%` }} />
          <span className="absolute -top-1 h-4 w-px bg-line" style={{ insetInlineStart: `${THRESHOLDS.bear}%` }} />
          <span className="absolute -top-1 h-4 w-px bg-line" style={{ insetInlineStart: `${THRESHOLDS.bull}%` }} />
        </div>
        <div className="mt-1 flex justify-between text-xs text-mute">
          <span>هابط</span>
          <span className="num text-ink">{p.score} / 100</span>
          <span>صاعد</span>
        </div>
      </div>

      <p className="mt-5 max-w-3xl text-sm leading-7 text-ink">{p.reason}</p>

      {p.state === "BEAR" && (
        <p className="mt-3 rounded-md bg-raised px-3 py-2 text-sm text-warn">
          مسموح فقط: {policy.allowedStrategies.join(" و ")} — حجم المخاطرة مخفّض.
        </p>
      )}

      <dl className="mt-5 grid gap-3 text-sm sm:grid-cols-3">
        <div className="rounded-md bg-raised p-3">
          <dt className="text-mute">BTC على 1D</dt>
          <dd>هيكل {STRUCT[btc1d.structure]} · ATR <span className="num">{btc1d.atrPct.toFixed(1)}%</span></dd>
        </div>
        <div className="rounded-md bg-raised p-3">
          <dt className="text-mute">BTC على 4H</dt>
          <dd>هيكل {STRUCT[btc4h.structure]} · ATR <span className="num">{btc4h.atrPct.toFixed(1)}%</span></dd>
        </div>
        <div className="rounded-md bg-raised p-3">
          <dt className="text-mute">اتساع السوق</dt>
          <dd>
            <span className="num">{Math.round(breadth.pctAboveEma50 * 100)}%</span> فوق EMA50 ·{" "}
            <span className="num">{Math.round(breadth.pctUp24h * 100)}%</span> صاعدة 24س
          </dd>
        </div>
      </dl>
    </section>
  );
}
