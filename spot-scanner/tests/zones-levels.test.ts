import { describe, expect, it } from "vitest";
import type { Candle } from "@/lib/candles/types";
import { activeZones, findDemandZones, findFVG, findOrderBlocks } from "@/lib/detectors/zones";
import { buildTargets, computeRR, resistancesAbove, supportsAtOrBelow } from "@/lib/detectors/levels";
import { clusterLevels } from "@/lib/detectors/context";
import { confirmBullish1h } from "@/lib/detectors/confirm";
import { rsi } from "@/lib/indicators/rsi";
import { rvolAt } from "@/lib/indicators/volume";
import { bullish1h, fromCloses } from "./helpers";

const mk = (i: number, o: number, h: number, l: number, c: number, v = 100): Candle => ({
  openTime: i * 1000, closeTime: i * 1000 + 999, open: o, high: h, low: l, close: c, volume: v, quoteVolume: v * c,
});
const flatAtr = (n: number, a = 1) => new Array<number>(n).fill(a);

describe("zones", () => {
  it("FVG: gap between candle[i-2].high and candle[i].low", () => {
    const c = [mk(0, 9, 10, 8, 9.5), mk(1, 9.5, 14, 9.4, 13.8), mk(2, 13.8, 15, 12, 14.5)];
    const z = findFVG(c, []);
    expect(z).toHaveLength(1);
    expect(z[0]).toMatchObject({ kind: "FVG", low: 10, high: 12, index: 1, formedAt: 2 });
  });
  it("FVG: no gap => none; tiny gap below min size is ignored", () => {
    expect(findFVG([mk(0, 9, 10, 8, 9), mk(1, 9, 11, 8.5, 10.5), mk(2, 10.5, 12, 9.5, 11)], [])).toHaveLength(0);
    const tiny = [mk(0, 9, 10, 8, 9.5), mk(1, 9.5, 14, 9.4, 13.8), mk(2, 13.8, 15, 10.1, 14.5)];
    expect(findFVG(tiny, flatAtr(3, 1))).toHaveLength(0);
  });
  it("Order block: last bearish candle before an impulse >= 1 ATR above its high", () => {
    const c = [mk(0, 9, 9.5, 8.5, 9.2), mk(1, 10, 10.2, 8.8, 9), mk(2, 9, 12, 8.9, 11.9), mk(3, 11.9, 13, 11.5, 12.8)];
    const ob = findOrderBlocks(c, flatAtr(4, 1));
    expect(ob).toHaveLength(1);
    expect(ob[0]).toMatchObject({ kind: "OB", low: 8.8, high: 10, index: 1, formedAt: 2 });
  });
  it("Order block: weak follow-through is not an OB", () => {
    const c = [mk(0, 10, 10.2, 8.8, 9), mk(1, 9, 10.5, 8.9, 10.4), mk(2, 10.4, 10.6, 10, 10.5)];
    expect(findOrderBlocks(c, flatAtr(3, 1))).toHaveLength(0);
  });
  it("Demand: swing-low candle that launched a >= 2 ATR rally", () => {
    const c = [mk(0, 10, 10.5, 9.5, 10), mk(1, 10, 10.2, 8, 8.5), mk(2, 8.5, 9.5, 8.4, 9.4), mk(3, 9.4, 11, 9.3, 10.9)];
    const d = findDemandZones(c, flatAtr(4, 1), [1]);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ kind: "DEMAND", low: 8, high: 10 });
    expect(findDemandZones(c, flatAtr(4, 3), [1])).toHaveLength(0); // rally < 2 ATR
  });
  describe("activeZones", () => {
    const z = { kind: "OB" as const, low: 10, high: 12, index: 1, formedAt: 2 };
    const base = [mk(0, 11, 11, 9, 10), mk(1, 12, 12, 10, 11), mk(2, 11, 20, 11, 19)];
    it("fresh: first return on the LAST candle is allowed", () => {
      expect(activeZones([z], [...base, mk(3, 19, 19, 16, 17), mk(4, 17, 17, 11.5, 12.5)])).toHaveLength(1);
    });
    it("touched earlier (not the last candle) => spent", () => {
      expect(activeZones([z], [...base, mk(3, 19, 19, 11.5, 17), mk(4, 17, 18, 16, 17.5)])).toHaveLength(0);
    });
    it("closed below the zone => invalid", () => {
      expect(activeZones([z], [...base, mk(3, 19, 19, 16, 17), mk(4, 17, 17, 9, 9.5)])).toHaveLength(0);
    });
  });
});

describe("levels & RR", () => {
  it("computeRR uses the entry midpoint", () => {
    expect(computeRR(99, 101, 95, 115)).toBeCloseTo(3, 10); // mid 100, risk 5, reward 15
    expect(computeRR(99, 101, 105, 115)).toBeNaN();           // stop above entry
  });
  it("buildTargets prefers real levels >= 1R, 0.5R apart, then R-multiples", () => {
    // entry 100, stop 95 => R=5. Levels: 103 (<1R, ignored), 106, 107 (too close to 106), 120
    const t = buildTargets(100, 95, [103, 106, 107, 120]);
    expect(t[0]).toBe(106);
    expect(t[1]).toBe(120);
    expect(t[2]).toBeGreaterThan(120);
  });
  it("buildTargets falls back to 1R/2R/3R when there are no levels", () => {
    expect(buildTargets(100, 95, [])).toEqual([105, 110, 115]);
  });
  it("targets are strictly ascending and never below entry+1R", () => {
    const t = buildTargets(50, 48, [51, 52.5, 60], [55]);
    expect(t[0]).toBeGreaterThanOrEqual(52);
    expect(t[1]).toBeGreaterThan(t[0]);
    expect(t[2]).toBeGreaterThan(t[1]);
  });
  it("clusterLevels merges nearby prices", () => {
    expect(clusterLevels([100, 100.2, 105, 105.1, 110], 0.5)).toEqual([100.1, 105.05, 110]);
  });
  it("resistance/support helpers", () => {
    expect(resistancesAbove([90, 100, 110, 120], 100)).toEqual([110, 120]);
    expect(supportsAtOrBelow([90, 100, 110], 105)).toEqual([100, 90]);
  });
});

describe("indicators used by detectors", () => {
  it("rsi: 100 on pure gains, low after a drop", () => {
    const up = Array.from({ length: 30 }, (_, i) => 100 + i);
    expect(rsi(up, 14)[29]).toBe(100);
    const mixed = [...up, ...Array.from({ length: 10 }, (_, i) => 129 - i * 3)];
    expect(rsi(mixed, 14)[mixed.length - 1]!).toBeLessThan(40);
  });
  it("rvolAt compares to the mean of the previous candles only", () => {
    const c = fromCloses(Array.from({ length: 25 }, () => 100));
    c[24]!.volume = 300;
    expect(rvolAt(c, 24)).toBeCloseTo(3, 10);
  });
});

describe("confirmBullish1h", () => {
  it("ok when the last 1H candle is a bullish breakout above the level", () => {
    expect(confirmBullish1h(bullish1h(100, true), 100).ok).toBe(true);
  });
  it("not ok when below the level, with a reason", () => {
    const r = confirmBullish1h(bullish1h(100, false), 100);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("تحت");
  });
  it("not ok without data", () => {
    expect(confirmBullish1h([], 100).ok).toBe(false);
  });
});
