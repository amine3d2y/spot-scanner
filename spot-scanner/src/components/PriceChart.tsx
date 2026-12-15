"use client";
import { useEffect, useRef, useState } from "react";
import { CandlestickSeries, ColorType, LineSeries, LineStyle, createChart, createSeriesMarkers, type UTCTimestamp } from "lightweight-charts";
import { CHART_COLORS, fetchKlines, type MarkerSpec, type PriceLineSpec } from "@/lib/chart/model";
import { ema } from "@/lib/indicators/ema";

interface Props { symbol: string; lines: PriceLineSpec[]; markers: MarkerSpec[]; interval?: "4h" | "1h" | "15m" }

export default function PriceChart({ symbol, lines, markers, interval = "4h" }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let cancelled = false;
    const chart = createChart(el, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: CHART_COLORS.bg }, textColor: CHART_COLORS.text },
      grid: { vertLines: { color: CHART_COLORS.grid }, horzLines: { color: CHART_COLORS.grid } },
      rightPriceScale: { borderColor: CHART_COLORS.grid },
      timeScale: { borderColor: CHART_COLORS.grid, timeVisible: true },
    });
    const candles = chart.addSeries(CandlestickSeries, {
      upColor: CHART_COLORS.up, downColor: CHART_COLORS.down, borderVisible: false, wickUpColor: CHART_COLORS.up, wickDownColor: CHART_COLORS.down,
    });

    fetchKlines(symbol, interval, 300).then((data) => {
      if (cancelled) return;
      const t = (ms: number) => Math.floor(ms / 1000) as UTCTimestamp;
      candles.setData(data.map((c) => ({ time: t(c.openTime), open: c.open, high: c.high, low: c.low, close: c.close })));
      const closes = data.map((c) => c.close);
      for (const [period, color] of [[50, CHART_COLORS.ema50], [200, CHART_COLORS.ema200]] as const) {
        const s = chart.addSeries(LineSeries, { color, lineWidth: 2, priceLineVisible: false, lastValueVisible: false });
        s.setData(ema(closes, period).flatMap((v, i) => (Number.isFinite(v) ? [{ time: t(data[i]!.openTime), value: v }] : [])));
      }
      for (const l of lines) {
        candles.createPriceLine({ price: l.price, color: l.color, lineWidth: l.width, lineStyle: l.dashed ? LineStyle.Dashed : LineStyle.Solid, axisLabelVisible: true, title: l.title });
      }
      const first = data[0]?.openTime ?? 0;
      createSeriesMarkers(candles, markers.filter((m) => m.time * 1000 >= first).map((m) => ({ ...m, time: m.time as UTCTimestamp })));
      chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, data.length - 90), to: data.length + 4 });
      setState("ready");
    }).catch(() => { if (!cancelled) setState("error"); });

    return () => { cancelled = true; chart.remove(); };
  }, [symbol, interval, lines, markers]);

  return (
    <div className="relative">
      <div ref={host} role="img" aria-label={`شارت ${symbol} على ${interval}`} className="h-[420px] w-full overflow-hidden rounded-lg border border-line" />
      {state !== "ready" && (
        <p className={"absolute inset-0 flex items-center justify-center text-sm " + (state === "error" ? "text-down" : "text-mute")}>
          {state === "error" ? "تعذّر تحميل الشموع من Binance من متصفحك." : "جارٍ تحميل الشارت…"}
        </p>
      )}
    </div>
  );
}
