import { describe, expect, it } from "vitest";
import { ema, lastValid } from "@/lib/indicators/ema";
import { atr } from "@/lib/indicators/atr";
import { classifyStructure, findPivots } from "@/lib/indicators/swings";
import { fromCloses } from "./helpers";
import type { Candle } from "@/lib/candles/types";

describe("ema", () => {
  it("seeds with SMA then applies alpha", () => {
    const e = ema([1, 2, 3, 4, 5], 3);
    expect(e.slice(0, 2).every(Number.isNaN)).toBe(true);
    expect(e[2]).toBeCloseTo(2, 10);   // SMA(1,2,3)
    expect(e[3]).toBeCloseTo(3, 10);   // 4*0.5 + 2*0.5
    expect(e[4]).toBeCloseTo(4, 10);
  });
  it("returns all NaN when too short", () => {
    expect(ema([1, 2], 5).every(Number.isNaN)).toBe(true);
    expect(lastValid(ema([1, 2], 5))).toBeNull();
  });
  it("is flat on constant input", () => {
    expect(lastValid(ema(new Array(100).fill(7), 50))).toBeCloseTo(7, 10);
  });
});

describe("atr", () => {
  const mk = (h: number, l: number, c: number, i: number): Candle => ({
    openTime: i, closeTime: i + 1, open: c, high: h, low: l, close: c, volume: 1, quoteVolume: 1,
  });
  it("equals the range on constant-range candles", () => {
    const cs = Array.from({ length: 30 }, (_, i) => mk(102, 98, 100, i));
    expect(lastValid(atr(cs, 14))).toBeCloseTo(4, 10);
  });
  it("accounts for gaps via previous close", () => {
    const cs = [mk(101, 99, 100, 0), mk(111, 109, 110, 1)]; // gap: TR = 111-100 = 11
    const a = atr(cs, 2);
    expect(a[1]).toBeCloseTo((2 + 11) / 2, 10);
  });
});

describe("pivots & structure", () => {
  // highs: peak at index 3 (110) and 9 (120); lows: trough at 6 (90) and 12 (95)
  const closes = [100, 104, 108, 110, 106, 100, 92, 100, 108, 116, 112, 104, 96, 100, 104, 108, 110];
  const cs = fromCloses(closes, { rangePct: 0.001 });

  it("finds confirmed pivots only", () => {
    const { highs, lows } = findPivots(cs, 3, 3);
    expect(highs.map((p) => p.index)).toEqual([3, 9]);
    expect(lows.map((p) => p.index)).toEqual([6, 12]);
  });
  it("never reports a pivot in the last `right` candles", () => {
    const spike = fromCloses([100, 101, 102, 103, 104, 105, 150], { rangePct: 0.001 });
    expect(findPivots(spike, 3, 3).highs).toHaveLength(0);
  });
  it("classifies HH+HL as UP", () => {
    const { highs, lows } = findPivots(cs, 3, 3);
    // highs 110 -> 116 (HH), lows 92 -> 96 (HL)
    expect(classifyStructure(highs, lows)).toBe("UP");
  });
  it("classifies LH+LL as DOWN", () => {
    const down = fromCloses([...closes].map((c) => 220 - c), { rangePct: 0.001 });
    const { highs, lows } = findPivots(down, 3, 3);
    expect(classifyStructure(highs, lows)).toBe("DOWN");
  });
  it("is RANGE with insufficient pivots", () => {
    expect(classifyStructure([], [])).toBe("RANGE");
  });
});
