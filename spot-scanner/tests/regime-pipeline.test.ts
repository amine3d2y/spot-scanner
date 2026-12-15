import { describe, expect, it } from "vitest";
import { calculateMarketRegime } from "@/lib/regime/service";
import type { BinanceClient } from "@/lib/binance/client";
import { fromCloses, zigzag } from "./helpers";

// Fake client: BTC + 40 alt coins, all in a clean uptrend.
function fakeClient(drift: number) {
  const coins = Array.from({ length: 40 }, (_, i) => `C${i}`);
  const asked: string[] = [];
  const client = {
    getExchangeSymbols: async () => [
      { symbol: "BTCUSDT", status: "TRADING", baseAsset: "BTC", quoteAsset: "USDT", isSpotTradingAllowed: true },
      ...coins.map((c) => ({ symbol: `${c}USDT`, status: "TRADING", baseAsset: c, quoteAsset: "USDT", isSpotTradingAllowed: true })),
    ],
    getTickers: async () => [
      { symbol: "BTCUSDT", lastPrice: 1, priceChangePercent: drift > 0 ? 2 : -2, quoteVolume: 9e9 },
      ...coins.map((c) => ({ symbol: `${c}USDT`, lastPrice: 1, priceChangePercent: drift > 0 ? 3 : -3, quoteVolume: 5e6 })),
    ],
    getClosedKlines: async (symbol: string, interval: string, limit: number) => {
      asked.push(`${symbol}:${interval}`);
      return fromCloses(zigzag(Math.max(limit, 300), 100, drift), { rangePct: 0.004 }).slice(-limit);
    },
  } as unknown as BinanceClient;
  return { client, asked };
}

describe("calculateMarketRegime (pipeline, fake Binance)", () => {
  it("uptrend market => BULL / YES", async () => {
    const { client, asked } = fakeClient(0.004);
    const r = await calculateMarketRegime(client, 1_000_000);
    expect(r.state).toBe("BULL");
    expect(r.tradeable).toBe("YES");
    expect(r.details.breadth.sample).toBe(41);
    expect(asked).toContain("BTCUSDT:1d");
    expect(asked).toContain("BTCUSDT:4h");
  });
  it("downtrend market => BEAR", async () => {
    const { client } = fakeClient(-0.004);
    const r = await calculateMarketRegime(client, 1_000_000);
    expect(r.state).toBe("BEAR");
    expect(r.details.policy.allowedStrategies).toEqual(["B", "D"]);
  });
  it("refuses to decide when the breadth sample is too small", async () => {
    const { client } = fakeClient(0.004);
    (client as unknown as { getTickers: () => Promise<unknown[]> }).getTickers = async () => [
      { symbol: "BTCUSDT", lastPrice: 1, priceChangePercent: 1, quoteVolume: 9e9 },
    ];
    await expect(calculateMarketRegime(client, 1_000_000)).rejects.toThrow(/عيّنة الاتساع/);
  });
});
