import Link from "next/link";
import { fmtPrice } from "@/lib/format";
import type { SignalListItem } from "@/lib/signals/queries";
import { readConfirm1h } from "@/lib/signals/confirm-1h";
import ModeBadge from "./ModeBadge";

/** Compact card for the home page; the full view is /signals/[id]. */
export default function SignalCard({ item }: { item: SignalListItem }) {
  const s = item.signal;
  const c1h = readConfirm1h(s.codeLevels);
  return (
    <li>
      <Link href={`/signals/${s.id}`} className="block rounded-lg border border-line bg-panel p-4 transition-colors hover:border-amber">
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="num text-lg font-semibold">{s.symbol.replace(/USDT$/, "")}<span className="text-mute">/USDT</span></p>
            <p className="text-xs text-mute">سيناريو {s.strategy}{s.strategyName ? ` — ${s.strategyName}` : ""}</p>
            <p className="mt-1"><ModeBadge mode={s.mode} /></p>
          </div>
          <div className="text-end">
            <p className="num text-xl font-bold text-amber">{s.confidence ?? "—"}</p>
            <p className="text-xs text-mute">{s.status === "OPEN" ? "مفتوحة" : "بانتظار الدخول"}</p>
          </div>
        </div>
        {s.entryLow !== null && (
          <p className="num mt-3 text-sm" dir="ltr">
            <span className="text-amber">{fmtPrice(s.entryLow)} – {fmtPrice(s.entryHigh!)}</span>
            <span className="mx-2 text-mute">|</span><span className="text-down">SL {fmtPrice(s.stopLoss!)}</span>
            <span className="mx-2 text-mute">|</span><span>RR {s.rr?.toFixed(2)}</span>
          </p>
        )}
        {c1h && (
          <p className={"mt-2 inline-block rounded-md bg-raised px-2 py-1 text-xs " + (c1h.ok ? "text-up" : "text-warn")}>
            تأكيد 1H: {c1h.ok ? "متحقق" : "غير متحقق"}
          </p>
        )}
      </Link>
    </li>
  );
}
