"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

const items = [
  { href: "/", label: "الرئيسية" },
  { href: "/movers", label: "الصاعدة" },
  { href: "/history", label: "السجل والإحصائيات" },
  { href: "/alerts", label: "سجل التنبيهات" },
  { href: "/settings", label: "الإعدادات" },
];

export default function Nav() {
  const path = usePathname();
  return (
    <nav aria-label="التنقل الرئيسي" className="flex gap-1 overflow-x-auto">
      {items.map((i) => {
        const active = i.href === "/" ? path === "/" : path.startsWith(i.href);
        return (
          <Link
            key={i.href}
            href={i.href}
            aria-current={active ? "page" : undefined}
            className={
              "whitespace-nowrap rounded-md px-3 py-1.5 text-sm transition-colors " +
              (active ? "bg-raised text-amber" : "text-mute hover:text-ink")
            }
          >
            {i.label}
          </Link>
        );
      })}
    </nav>
  );
}
