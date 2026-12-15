import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { listSignals } from "@/lib/signals/queries";

export const dynamic = "force-dynamic";
const STATUSES = ["PENDING", "OPEN", "WON", "LOST", "EXPIRED", "REJECTED", "NO_TRADE"] as const;

export async function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  const statuses = (p.get("status") ?? "").split(",").filter((s): s is (typeof STATUSES)[number] => (STATUSES as readonly string[]).includes(s));
  try {
    const items = await listSignals(getDb(), { limit: Number(p.get("limit")) || 50, statuses });
    return NextResponse.json({ count: items.length, signals: items });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "unknown" }, { status: 503 });
  }
}
