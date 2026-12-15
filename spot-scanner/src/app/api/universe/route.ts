import { NextResponse } from "next/server";
import { getBinance } from "@/lib/binance";
import { getUniverse } from "@/lib/binance/universe";
import { getSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const s = await getSettings();
    const u = await getUniverse(getBinance(), { minQuoteVolume: s.minQuoteVolume });
    return NextResponse.json({
      minQuoteVolume: s.minQuoteVolume,
      count: u.symbols.length,
      excluded: u.excluded,
      symbols: u.symbols,
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "unknown" }, { status: 502 });
  }
}
