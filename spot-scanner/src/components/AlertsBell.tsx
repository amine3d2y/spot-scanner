"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ALERT_LABEL, ago } from "@/lib/alerts/labels";

interface Item { id: number; type: string; title: string; body: string | null; createdAt: string; readAt: string | null }

export default function AlertsBell() {
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [items, setItems] = useState<Item[]>([]);
  const box = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/alerts?limit=8", { cache: "no-store" });
      if (!res.ok) return;
      const j = (await res.json()) as { unread: number; alerts: Item[] };
      setUnread(j.unread); setItems(j.alerts);
    } catch { /* offline: keep the last state */ }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [load]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown); document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);

  async function readAll() {
    await fetch("/api/alerts/read", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).catch(() => null);
    await load();
  }

  return (
    <div ref={box} className="relative ms-auto">
      <button
        type="button" onClick={() => { setOpen((o) => !o); if (!open) void load(); }}
        aria-expanded={open} aria-haspopup="true"
        aria-label={unread ? `التنبيهات، ${unread} غير مقروء` : "التنبيهات"}
        className="relative rounded-md border border-line px-3 py-1.5 text-sm text-mute hover:text-ink"
      >
        التنبيهات
        {unread > 0 && (
          <span className="num absolute -top-2 -end-2 min-w-5 rounded-full bg-amber px-1.5 text-center text-xs font-semibold text-bg">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>

      {open && (
        <div role="region" aria-label="آخر التنبيهات" className="absolute end-0 z-40 mt-2 w-80 max-w-[90vw] rounded-lg border border-line bg-panel shadow-lg">
          <div className="flex items-center justify-between border-b border-line px-3 py-2 text-sm">
            <span className="font-medium">آخر التنبيهات</span>
            {unread > 0 && <button type="button" onClick={readAll} className="text-xs text-amber hover:underline">تعليم الكل كمقروء</button>}
          </div>
          {items.length === 0 ? (
            <p className="px-3 py-6 text-center text-sm text-mute">لا توجد تنبيهات بعد.</p>
          ) : (
            <ul className="max-h-80 overflow-y-auto">
              {items.map((a) => {
                const l = ALERT_LABEL[a.type] ?? { t: a.type, c: "" };
                return (
                  <li key={a.id} className={"border-b border-line px-3 py-2 text-sm last:border-0 " + (a.readAt ? "opacity-60" : "")}>
                    <p className="flex justify-between gap-2"><span className={`text-xs ${l.c}`}>{l.t}</span><span className="text-xs text-mute">{ago(a.createdAt)}</span></p>
                    <p className="mt-0.5">{a.title}</p>
                  </li>
                );
              })}
            </ul>
          )}
          <Link href="/alerts" onClick={() => setOpen(false)} className="block border-t border-line px-3 py-2 text-center text-sm text-mute hover:text-ink">كل التنبيهات</Link>
        </div>
      )}
    </div>
  );
}
