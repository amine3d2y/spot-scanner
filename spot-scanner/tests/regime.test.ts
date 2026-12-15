import { describe, expect, it } from "vitest";
import { analyzeTimeframe } from "@/lib/regime/btc-structure";
import { computeBreadth, isAboveEma50 } from "@/lib/regime/breadth";
import { computeRegime, regimePolicy, THRESHOLDS } from "@/lib/regime/score";
import type { Breadth, TfAnalysis } from "@/lib/regime/types";
import { fromCloses, zigzag } from "./helpers";

const tf = (over: Partial<TfAnalysis> = {}): TfAnalysis => ({
  structure: "UP", close: 100, ema50: 95, ema200: 90, atr: 1, atrPct: 1, lastRange: 1,
  aboveEma50: true, aboveEma200: true, ema50AboveEma200: true,
  lastSwingHigh: 101, lastSwingLow: 97, candleCloseTime: 0, ...over,
});
const bearTf = (over: Partial<TfAnalysis> = {}) =>
  tf({ structure: "DOWN", aboveEma50: false, aboveEma200: false, ema50AboveEma200: false, ...over });
const breadth = (a: number, u: number): Breadth => ({ pctAboveEma50: a, pctUp24h: u, sample: 100, universe: 150 });

describe("analyzeTimeframe", () => {
  it("uptrend fixture: UP structure, above both EMAs", () => {
    const t = analyzeTimeframe(fromCloses(zigzag(300, 100, 0.004), { rangePct: 0.004 }));
    expect(t.structure).toBe("UP");
    expect(t.aboveEma50 && t.aboveEma200 && t.ema50AboveEma200).toBe(true);
  });
  it("downtrend fixture: DOWN structure, below both EMAs", () => {
    const t = analyzeTimeframe(fromCloses(zigzag(300, 100, -0.004), { rangePct: 0.004 }));
    expect(t.structure).toBe("DOWN");
    expect(t.aboveEma50 || t.aboveEma200).toBe(false);
  });
  it("needs 200 candles", () => {
    expect(() => analyzeTimeframe(fromCloses(zigzag(150, 100, 0)))).toThrow(/200/);
  });
});

describe("breadth", () => {
  it("counts symbols above EMA50 and ignores short histories", () => {
    const up = fromCloses(Array.from({ length: 80 }, (_, i) => 100 + i));
    const down = fromCloses(Array.from({ length: 80 }, (_, i) => 200 - i));
    const tiny = fromCloses([1, 2, 3]);
    expect(isAboveEma50(tiny)).toBeNull();
    const b = computeBreadth(new Map([["A", up], ["B", up], ["C", down], ["D", tiny]]), [5, -1, 2, 0]);
    expect(b.sample).toBe(3);
    expect(b.pctAboveEma50).toBeCloseTo(2 / 3);
    expect(b.pctUp24h).toBeCloseTo(2 / 4);
  });
});

describe("computeRegime", () => {
  it("BULL: strong everything => YES, all strategies", () => {
    const r = computeRegime({ btc1d: tf(), btc4h: tf(), breadth: breadth(0.8, 0.75) });
    expect(r.state).toBe("BULL");
    expect(r.score).toBeGreaterThanOrEqual(THRESHOLDS.bull);
    expect(r.tradeable).toBe("YES");
    expect(r.details.policy).toEqual({ allowedStrategies: ["A", "B", "C", "D"], reducedRisk: false, newSignals: true });
  });
  it("max score is 100, min is 0", () => {
    expect(computeRegime({ btc1d: tf(), btc4h: tf(), breadth: breadth(1, 1) }).score).toBe(100);
    expect(computeRegime({ btc1d: bearTf(), btc4h: bearTf(), breadth: breadth(0, 0) }).score).toBe(0);
  });
  it("NEUTRAL => CAUTION", () => {
    const r = computeRegime({ btc1d: tf({ structure: "RANGE" }), btc4h: bearTf({ structure: "RANGE" }), breadth: breadth(0.5, 0.5) });
    expect(r.state).toBe("NEUTRAL");
    expect(r.tradeable).toBe("CAUTION");
  });
  it("BEAR => only B and D with reduced risk", () => {
    const r = computeRegime({ btc1d: bearTf(), btc4h: bearTf(), breadth: breadth(0.15, 0.2) });
    expect(r.state).toBe("BEAR");
    expect(r.tradeable).toBe("CAUTION");
    expect(r.details.policy).toEqual({ allowedStrategies: ["B", "D"], reducedRisk: true, newSignals: true });
    expect(r.reason).toContain("الارتداد");
  });
  it.each([
    ["4H ATR", { btc4h: tf({ atrPct: 3.2 }) }],
    ["1D ATR", { btc1d: tf({ atrPct: 6.5 }) }],
    ["range spike", { btc4h: tf({ atr: 1, lastRange: 3.5 }) }],
  ])("RISKY override on %s even when score is bullish", (_n, over) => {
    const r = computeRegime({ btc1d: tf(), btc4h: tf(), breadth: breadth(0.9, 0.9), ...over });
    expect(r.state).toBe("RISKY");
    expect(r.tradeable).toBe("NO");
    expect(r.details.policy.newSignals).toBe(false);
    expect(r.details.policy.allowedStrategies).toEqual([]);
    expect(r.details.riskyTriggers.length).toBeGreaterThan(0);
    expect(r.reason).toContain("لا إشارات جديدة");
  });
  it("score is always within 0..100", () => {
    for (const a of [0, 0.3, 1]) for (const u of [0, 0.5, 1]) {
      const s = computeRegime({ btc1d: tf(), btc4h: bearTf(), breadth: breadth(a, u) }).score;
      expect(s).toBeGreaterThanOrEqual(0); expect(s).toBeLessThanOrEqual(100);
    }
  });
});

describe("regimePolicy", () => {
  it("RISKY blocks new signals", () => expect(regimePolicy("RISKY").newSignals).toBe(false));
});
