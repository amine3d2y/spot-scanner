import { NextResponse } from "next/server";
import { z } from "zod";
import { markRead } from "@/lib/alerts/queries";
import { getDb } from "@/lib/db/client";

export const dynamic = "force-dynamic";
const body = z.object({ ids: z.array(z.number().int().positive()).max(500).optional() });

/** Body `{ ids: [...] }` marks those alerts; an empty body or `{}` marks every unread alert. */
export async function POST(req: Request) {
  const raw = await req.json().catch(() => ({}));
  const parsed = body.safeParse(raw ?? {});
  if (!parsed.success) return NextResponse.json({ error: "طلب غير صالح" }, { status: 400 });
  try {
    await markRead(getDb(), parsed.data.ids);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "unknown" }, { status: 503 });
  }
}
