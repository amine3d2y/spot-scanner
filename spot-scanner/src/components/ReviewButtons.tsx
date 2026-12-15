"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

type Action = "ENTERED" | "IGNORED";

export default function ReviewButtons({ signalId, current }: { signalId: number; current: Action | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function send(action: Action | "CLEAR") {
    setBusy(true); setErr(null);
    try {
      const res = await fetch("/api/reviews", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ signalId, action }),
      });
      if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? "فشل الحفظ");
      router.refresh();
    } catch (e) { setErr(e instanceof Error ? e.message : "فشل الحفظ"); }
    finally { setBusy(false); }
  }

  const btn = (action: Action, label: string) => {
    const active = current === action;
    return (
      <button
        type="button" disabled={busy} aria-pressed={active}
        onClick={() => send(active ? "CLEAR" : action)}
        className={"rounded-md border px-3 py-1 text-sm transition-colors disabled:opacity-50 " +
          (active ? "border-amber bg-raised text-amber" : "border-line text-mute hover:text-ink")}
      >{label}</button>
    );
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      {btn("ENTERED", "دخلت")}
      {btn("IGNORED", "تجاهلت")}
      {err && <span role="alert" className="text-xs text-down">{err}</span>}
    </div>
  );
}
