import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { toCsv, toJson, toText } from "@/lib/export/format";
import { parseMode } from "@/lib/signals/mode";
import { listSignals } from "@/lib/signals/queries";

export const dynamic = "force-dynamic";

const TYPES = {
  csv: { mime: "text/csv; charset=utf-8", ext: "csv", fn: toCsv },
  json: { mime: "application/json; charset=utf-8", ext: "json", fn: toJson },
  txt: { mime: "text/plain; charset=utf-8", ext: "txt", fn: toText },
} as const;

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const fmt = params.get("format") ?? "csv";
  const id = params.get("id") === null ? undefined : Number(params.get("id"));
  if (id !== undefined && !(Number.isInteger(id) && id > 0)) return NextResponse.json({ error: "id غير صالح" }, { status: 400 });
  if (!(fmt in TYPES)) return NextResponse.json({ error: "الصيغة المسموحة: csv أو json أو txt" }, { status: 400 });
  const t = TYPES[fmt as keyof typeof TYPES];
  const mode = parseMode(params.get("mode")); // absent or unknown => both modes
  try {
    const body = t.fn(await listSignals(getDb(), { id, limit: 5000, ...(mode ? { mode } : {}) }));
    return new NextResponse(body, {
      headers: {
        "Content-Type": t.mime,
        "Content-Disposition": `attachment; filename="spot-scanner-${id ? `signal-${id}` : mode ? `signals-${mode.toLowerCase()}` : "signals"}.${t.ext}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "unknown" }, { status: 503 });
  }
}
