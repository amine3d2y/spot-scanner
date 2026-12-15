import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { getSettings, updateSettings } from "@/lib/settings";
import { settingsPatchSchema } from "@/lib/settings-schema";

export const dynamic = "force-dynamic";

export async function GET() {
  try { return NextResponse.json(await getSettings()); }
  catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : "unknown" }, { status: 503 }); }
}

export async function PUT(req: Request) {
  const parsed = settingsPatchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("؛ ") }, { status: 400 });
  }
  try { return NextResponse.json(await updateSettings(getDb(), parsed.data)); }
  catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : "unknown" }, { status: 503 }); }
}
