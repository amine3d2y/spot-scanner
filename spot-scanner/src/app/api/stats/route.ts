import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { getStats } from "@/lib/stats/queries";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json(await getStats(getDb()));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "unknown" }, { status: 503 });
  }
}
