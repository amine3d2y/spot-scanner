import Link from "next/link";
import { MODE_LABEL, MODES, type SignalMode } from "@/lib/signals/mode";

/** History / stats filter: both modes, or one of them. Plain links (server rendered, no client state). */
export default function ModeFilter({ current }: { current: SignalMode | null }) {
  const items: Array<{ key: SignalMode | null; label: string; href: string }> = [
    { key: null, label: "الكل", href: "/history" },
    ...MODES.map((m) => ({ key: m, label: MODE_LABEL[m], href: `/history?mode=${m}` })),
  ];
  return (
    <nav aria-label="فلتر الوضع" className="flex flex-wrap gap-2 text-sm">
      {items.map((i) => (
        <Link
          key={i.label} href={i.href} aria-current={i.key === current ? "page" : undefined}
          className={"rounded-md border px-3 py-1 " + (i.key === current ? "border-amber text-amber" : "border-line text-mute hover:text-ink")}
        >
          {i.label}
        </Link>
      ))}
    </nav>
  );
}
