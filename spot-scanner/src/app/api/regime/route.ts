import { NextResponse } from "next/server";
import { getLatestRegime } from "@/lib/regime/service";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const r = await getLatestRegime();
    return NextResponse.json(r ?? { state: null });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "unknown" }, { status: 503 });
  }
}
