"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

export default function MarkAllRead() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button" disabled={busy}
      onClick={async () => {
        setBusy(true);
        await fetch("/api/alerts/read", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).catch(() => null);
        setBusy(false); router.refresh();
      }}
      className="rounded-md border border-line px-3 py-1 text-sm text-mute hover:text-ink disabled:opacity-50"
    >تعليم الكل كمقروء</button>
  );
}
