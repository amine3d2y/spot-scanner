import { describe, expect, it } from "vitest";
import { dropUnclosed, lastClosed4hBoundary } from "@/lib/candles/closed";
import type { Candle } from "@/lib/candles/types";

const mk = (openTime: number, closeTime: number): Candle => ({
  openTime, closeTime, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10, quoteVolume: 15,
});

describe("dropUnclosed", () => {
  it("drops the candle still forming", () => {
    const now = 1_000_000;
    const out = dropUnclosed([mk(0, 499_999), mk(500_000, 999_999), mk(1_000_000, 1_499_999)], now);
    expect(out.map((c) => c.openTime)).toEqual([0, 500_000]);
  });
  it("treats closeTime === now as not closed", () => {
    expect(dropUnclosed([mk(0, 1000)], 1000)).toHaveLength(0);
  });
  it("keeps everything when all are closed", () => {
    expect(dropUnclosed([mk(0, 1), mk(2, 3)], 10)).toHaveLength(2);
  });
});

describe("lastClosed4hBoundary", () => {
  it("floors to the 4H UTC boundary", () => {
    const t = Date.UTC(2026, 0, 1, 9, 30);
    expect(new Date(lastClosed4hBoundary(t)).toISOString()).toBe("2026-01-01T08:00:00.000Z");
  });
});
