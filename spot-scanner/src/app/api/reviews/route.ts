import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { clearReview, saveReview } from "@/lib/signals/queries";

export const dynamic = "force-dynamic";

const body = z.object({
  signalId: z.number().int().positive(),
  action: z.enum(["ENTERED", "IGNORED", "CLEAR"]),
  note: z.string().max(500).nullish(),
});

export async function POST(req: Request) {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "طلب غير صالح" }, { status: 400 });
  const { signalId, action, note } = parsed.data;
  try {
    if (action === "CLEAR") await clearReview(getDb(), signalId);
    else await saveReview(getDb(), signalId, action, note);
    return NextResponse.json({ ok: true });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "unknown";
    return NextResponse.json({ error: msg }, { status: msg === "الإشارة غير موجودة" ? 404 : 503 });
  }
}
