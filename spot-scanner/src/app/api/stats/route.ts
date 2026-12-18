import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { parseMode } from "@/lib/signals/mode";
import { getStats } from "@/lib/stats/queries";

export const dynamic = "force-dynamic";

/** ?mode=FREE for the FREE statistics; anything else keeps the CODE_REVIEW figures (the modes are never mixed). */
export async function GET(req: Request) {
  const mode = parseMode(new URL(req.url).searchParams.get("mode")) ?? "CODE_REVIEW";
  try {
    return NextResponse.json(await getStats(getDb(), mode));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "unknown" }, { status: 503 });
  }
}
