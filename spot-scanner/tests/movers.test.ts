import { describe, expect, it } from "vitest";
import {
  classify, evaluateMover, hourlyRvol, pullbackZone, refIndex, shouldRecord, tierOf, windowChangePct,
} from "@/lib/movers/detect";
import { scanMovers } from "@/lib/movers/service";
import type { BinanceClient } from "@/lib/binance/client";
import { fromCloses } from "./helpers";

const M15 = 15 * 60_000;
/** 120 closed 15m candles ending exactly at `now` (last closeTime = now - 1). */
function series(closes: number[], now: number) {
  return fromCloses(closes, { step: M15, startTime: now - closes.length * M15, rangePct: 0.004 });
}
const NOW = Date.UTC(2026, 0, 10, 12, 0, 0);
const flat = (n: number, p = 100) => Array.from({ length: n }, () => p);

describe("tierOf", () => {
  it("maps thresholds", () => {
    expect([4.99, 5, 9.99, 10, 14.99, 15, 40].map(tierOf)).toEqual([null, 5, 5, 10, 10, 15, 15]);
  });
});

describe("window change", () => {
  const c = series(flat(120), NOW);
  it("uses the close of the candle that ended at/before now-window", () => {
    const i = refIndex(c, NOW, 3_600_000);
    expect(c[i]!.closeTime).toBeLessThanOrEqual(NOW - 3_600_000);
    expect(windowChangePct(c, 106, NOW, "1h")).toBeCloseTo(6, 5);
  });
  it("returns null when history does not reach back far enough", () => {
    expect(windowChangePct(series(flat(30), NOW), 110, NOW, "24h")).toBeNull();
  });
});

describe("hourlyRvol", () => {
  it("compares the last hour with previous hours", () => {
    const c = series(flat(120), NOW);
    for (let i = 116; i < 120; i++) c[i]!.volume = 300;
    expect(hourlyRvol(c)).toBeCloseTo(3, 5);
  });
  it("needs enough history", () => { expect(hourlyRvol(series(flat(10), NOW))).toBeNull(); });
});

describe("classify", () => {
  const base = { changePct: 6, change24h: 7, price: 106, ema96: 103, rsi15: 65 };
  it("early when nothing is stretched", () => expect(classify(base).class).toBe("EARLY"));
  it("extended on 15%+ window move", () => expect(classify({ ...base, changePct: 16 }).class).toBe("EXTENDED"));
  it("extended on 24h > 20%", () => expect(classify({ ...base, change24h: 21 }).class).toBe("EXTENDED"));
  it("extended when far above the 24h mean", () => expect(classify({ ...base, ema96: 95 }).class).toBe("EXTENDED"));
  it("extended on RSI >= 85 once the move is 10%+", () => expect(classify({ ...base, changePct: 10, rsi15: 86 }).class).toBe("EXTENDED"));
  it("RSI alone does not make a 6% move extended", () => expect(classify({ ...base, rsi15: 95 }).class).toBe("EARLY"));
  it("explains why", () => expect(classify({ ...base, changePct: 10, rsi15: 86 }).reasons.length).toBe(1));
});

describe("evaluateMover", () => {
  // quiet 24h, then a +6% jump in the last hour on strong volume
  const closes = [...flat(116), 102, 104, 105, 106];
  const candles = series(closes, NOW);
  for (let i = 116; i < 120; i++) candles[i]!.volume = 400;

  it("detects an early 1h mover with volume", () => {
    const d = evaluateMover("AAAUSDT", 106, candles, NOW)!;
    expect(d.window).toBe("1h");
    expect(d.tier).toBe(5);
    expect(d.class).toBe("EARLY");
    expect(d.rvol).toBeGreaterThan(3);
    expect(d.note).toContain("راقب فقط");
  });
  it("ignores quiet coins", () => {
    expect(evaluateMover("BBBUSDT", 100.5, series(flat(120), NOW), NOW)).toBeNull();
  });
  it("flags a huge run as EXTENDED with a pullback zone below price", () => {
    const run = series([...flat(100), ...Array.from({ length: 20 }, (_, i) => 100 + i * 1.5)], NOW);
    const d = evaluateMover("CCCUSDT", 130, run, NOW)!;
    expect(d.class).toBe("EXTENDED");
    expect(d.tier).toBeGreaterThanOrEqual(15);
    expect(d.note).toContain("لا تطارد");
    expect(d.pullbackZone).not.toBeNull();
    expect(d.pullbackZone!.high).toBeLessThan(130);
    expect(d.pullbackZone!.low).toBeLessThan(d.pullbackZone!.high);
  });
  it("needs a minimum amount of candles", () => {
    expect(evaluateMover("DDDUSDT", 110, series(flat(10), NOW), NOW)).toBeNull();
  });
});

describe("pullbackZone", () => {
  it("falls back to the 38.2-61.8% retracement", () => {
    const c = series([...flat(10, 100), 110, 120, 130, 140, 150, 150], NOW).map((k) => ({ ...k, high: k.high * 1.04, low: k.low * 0.96 }));
    const z = pullbackZone(c, 150, 0)!;
    const low = Math.min(...c.map((k) => k.low)), high = Math.max(...c.map((k) => k.high));
    expect(z.basis).toBe("FIB");
    expect(z.high).toBeCloseTo(high - 0.382 * (high - low), 6);
    expect(z.low).toBeCloseTo(high - 0.618 * (high - low), 6);
  });
});

describe("shouldRecord", () => {
  it("records the first sighting", () => expect(shouldRecord(undefined, { tier: 5, class: "EARLY" })).toBe(true));
  it("skips repeats", () => expect(shouldRecord({ tier: 5, class: "EARLY" }, { tier: 5, class: "EARLY" })).toBe(false));
  it("records an escalation", () => expect(shouldRecord({ tier: 5, class: "EARLY" }, { tier: 10, class: "EARLY" })).toBe(true));
  it("records EARLY -> EXTENDED", () => expect(shouldRecord({ tier: 10, class: "EARLY" }, { tier: 10, class: "EXTENDED" })).toBe(true));
  it("does not record a retreat", () => expect(shouldRecord({ tier: 10, class: "EXTENDED" }, { tier: 5, class: "EARLY" })).toBe(false));
});

describe("scanMovers (fake Binance)", () => {
  it("scans the top coins plus hot ones and survives a failing symbol", async () => {
    const tickers = [
      { symbol: "HOTUSDT", lastPrice: 106, priceChangePercent: 6, quoteVolume: 5e6 },
      { symbol: "BADUSDT", lastPrice: 1, priceChangePercent: 0, quoteVolume: 4e6 },
      { symbol: "QUIETUSDT", lastPrice: 100, priceChangePercent: 0, quoteVolume: 3e6 },
    ];
    const client = {
      getExchangeSymbols: async () => tickers.map((t) => ({ symbol: t.symbol, status: "TRADING", baseAsset: t.symbol.replace("USDT", ""), quoteAsset: "USDT", isSpotTradingAllowed: true })),
      getTickers: async () => tickers,
      getClosedKlines: async (s: string) => {
        if (s === "BADUSDT") throw new Error("boom");
        return series(s === "HOTUSDT" ? [...flat(116), 102, 104, 105, 106] : flat(120), NOW);
      },
    } as unknown as BinanceClient;
    const r = await scanMovers(client, 1_000_000, NOW);
    expect(r.failed).toBe(1);
    expect(r.scanned).toBe(2);
    expect(r.detections.map((d) => d.symbol)).toEqual(["HOTUSDT"]);
  });
});
