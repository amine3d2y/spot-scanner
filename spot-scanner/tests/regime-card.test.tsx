import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import RegimeCard from "@/components/RegimeCard";
import { computeRegime } from "@/lib/regime/score";
import type { TfAnalysis } from "@/lib/regime/types";

const tf = (o: Partial<TfAnalysis> = {}): TfAnalysis => ({
  structure: "DOWN", close: 100, ema50: 105, ema200: 110, atr: 1, atrPct: 1, lastRange: 1,
  aboveEma50: false, aboveEma200: false, ema50AboveEma200: false, lastSwingHigh: 1, lastSwingLow: 1, candleCloseTime: 0, ...o,
});

describe("RegimeCard", () => {
  it("shows a clear decision, state and score", () => {
    const r = computeRegime({ btc1d: tf(), btc4h: tf(), breadth: { pctAboveEma50: 0.1, pctUp24h: 0.2, sample: 100, universe: 150 } });
    const html = renderToStaticMarkup(
      <RegimeCard state={r.state} score={r.score} tradeable={r.tradeable} reason={r.reason} computedAt={new Date("2026-01-01T08:00:15Z")} details={r.details} />,
    );
    expect(html).toContain("تداول بحذر");
    expect(html).toContain("سوق هابط");
    expect(html).toContain(`${r.score} / 100`);
    expect(html).toContain("B و D");
    expect(html).toContain("UTC");
  });
  it("RISKY shows NO decision", () => {
    const r = computeRegime({ btc1d: tf(), btc4h: tf({ atrPct: 4 }), breadth: { pctAboveEma50: 0.5, pctUp24h: 0.5, sample: 100, universe: 150 } });
    const html = renderToStaticMarkup(
      <RegimeCard state={r.state} score={r.score} tradeable={r.tradeable} reason={r.reason} computedAt={new Date()} details={r.details} />,
    );
    expect(html).toContain("لا تتداول الآن");
  });
});
