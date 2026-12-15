import { NextResponse } from "next/server";
import { listAlerts, countUnread } from "@/lib/alerts/queries";
import { getDb } from "@/lib/db/client";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  try {
    const db = getDb();
    const [items, unread] = await Promise.all([
      listAlerts(db, { limit: Number(p.get("limit")) || 30, unreadOnly: p.get("unread") === "1" }),
      countUnread(db),
    ]);
    return NextResponse.json({ unread, alerts: items });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "unknown" }, { status: 503 });
  }
}
