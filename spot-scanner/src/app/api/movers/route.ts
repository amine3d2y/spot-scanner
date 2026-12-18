import { NextResponse } from "next/server";
import { getRecentMovers } from "@/lib/movers/queries";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const hours = Math.min(168, Math.max(1, Number(new URL(req.url).searchParams.get("hours")) || 24));
  try {
    return NextResponse.json({ hours, movers: await getRecentMovers(hours) });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "unknown" }, { status: 503 });
  }
}
