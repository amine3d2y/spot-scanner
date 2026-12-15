import type { Candle } from "../candles/types";
import { dropUnclosed } from "../candles/closed";

export const CHART_COLORS = {
  up: "#3fb68b", down: "#e5604d", entry: "#e0b04a", stop: "#e5604d", target: "#3fb68b",
  ema50: "#e0b04a", ema200: "#5b9bd5", text: "#8b98ad", grid: "#27344a", bg: "#151e2b",
} as const;

export interface PriceLineSpec { price: number; title: string; color: string; dashed: boolean; width: 1 | 2 }
export interface MarkerSpec { time: number; position: "aboveBar" | "belowBar"; color: string; shape: "arrowUp" | "arrowDown" | "circle"; text: string }

export interface OverlayInput {
  entryLow: number | null; entryHigh: number | null; stopLoss: number | null;
  t1: number | null; t2: number | null; t3: number | null;
  outcome: {
    enteredZoneAt: Date | null; hitT1At: Date | null; hitT2At: Date | null; hitT3At: Date | null; hitSlAt: Date | null;
  } | null;
}

/** Everything the chart draws on top of the candles, as plain data (testable without a DOM). */
export function buildOverlay(s: OverlayInput, intervalMs: number): { lines: PriceLineSpec[]; markers: MarkerSpec[] } {
  const lines: PriceLineSpec[] = [];
  const add = (price: number | null, title: string, color: string, dashed: boolean, width: 1 | 2 = 1) => {
    if (price !== null && Number.isFinite(price)) lines.push({ price, title, color, dashed, width });
  };
  add(s.entryHigh, "دخول ↑", CHART_COLORS.entry, true);
  add(s.entryLow, "دخول ↓", CHART_COLORS.entry, true);
  add(s.stopLoss, "الوقف", CHART_COLORS.stop, false, 2);
  add(s.t1, "هدف 1", CHART_COLORS.target, true);
  add(s.t2, "هدف 2", CHART_COLORS.target, true);
  add(s.t3, "هدف 3", CHART_COLORS.target, true);

  // markers sit on the candle that contains the event (lightweight-charts wants seconds)
  const snap = (d: Date) => Math.floor(Math.floor(d.getTime() / intervalMs) * intervalMs / 1000);
  const markers: MarkerSpec[] = [];
  const o = s.outcome;
  if (o?.enteredZoneAt) markers.push({ time: snap(o.enteredZoneAt), position: "belowBar", color: CHART_COLORS.entry, shape: "arrowUp", text: "دخول" });
  ([["T1", o?.hitT1At], ["T2", o?.hitT2At], ["T3", o?.hitT3At]] as const).forEach(([t, d]) => {
    if (d) markers.push({ time: snap(d), position: "aboveBar", color: CHART_COLORS.target, shape: "arrowDown", text: t });
  });
  if (o?.hitSlAt) markers.push({ time: snap(o.hitSlAt), position: "belowBar", color: CHART_COLORS.stop, shape: "circle", text: "وقف" });
  markers.sort((a, b) => a.time - b.time);
  return { lines, markers };
}

/** Binance kline rows -> closed candles (the forming candle is never drawn). */
export function parseKlines(rows: unknown, now = Date.now()): Candle[] {
  if (!Array.isArray(rows)) throw new Error("رد شموع غير صالح");
  const candles = rows.map((r) => {
    if (!Array.isArray(r) || r.length < 8) throw new Error("صف شمعة غير صالح");
    return {
      openTime: Number(r[0]), open: Number(r[1]), high: Number(r[2]), low: Number(r[3]), close: Number(r[4]),
      volume: Number(r[5]), closeTime: Number(r[6]), quoteVolume: Number(r[7]),
    } satisfies Candle;
  });
  return dropUnclosed(candles, now);
}

/** Public market-data hosts, tried in order (the second is less geo-restricted). */
export const KLINE_HOSTS = ["https://api.binance.com", "https://data-api.binance.vision"] as const;

export async function fetchKlines(symbol: string, interval: string, limit: number, fetchImpl: typeof fetch = fetch, hosts: readonly string[] = KLINE_HOSTS): Promise<Candle[]> {
  let lastErr: unknown;
  for (const host of hosts) {
    try {
      const res = await fetchImpl(`${host}/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${limit}`);
      if (!res.ok) throw new Error(`Binance ${res.status}`);
      return parseKlines(await res.json());
    } catch (e) { lastErr = e; }
  }
  throw lastErr instanceof Error ? lastErr : new Error("تعذّر جلب الشموع");
}
