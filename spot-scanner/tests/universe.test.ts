import { describe, expect, it } from "vitest";
import { filterUniverse, isLeveragedToken } from "@/lib/binance/universe";
import type { ExchangeSymbol, Ticker } from "@/lib/binance/types";

const sym = (base: string, quote = "USDT", status = "TRADING"): ExchangeSymbol => ({
  symbol: base + quote, status, baseAsset: base, quoteAsset: quote, isSpotTradingAllowed: true,
});
const tk = (base: string, qv: number): Ticker => ({
  symbol: base + "USDT", lastPrice: 1, priceChangePercent: 0, quoteVolume: qv,
});

const exchange: ExchangeSymbol[] = [
  sym("BTC"), sym("ETH"), sym("SOL"), sym("JUP"), sym("SUPER"),
  sym("USDC"), sym("FDUSD"), sym("EUR"),
  sym("BTCUP"), sym("BTCDOWN"), sym("ETHBULL"), sym("ETHBEAR"),
  sym("OLD", "USDT", "BREAK"), sym("LOW"), sym("BTC", "BUSD"), sym("NOTICK"),
];
const tickers: Ticker[] = [
  tk("BTC", 9e9), tk("ETH", 5e9), tk("SOL", 2e9), tk("JUP", 3e6), tk("SUPER", 1_000_001),
  tk("USDC", 9e9), tk("FDUSD", 9e9), tk("EUR", 9e9),
  tk("BTCUP", 9e9), tk("BTCDOWN", 9e9), tk("ETHBULL", 9e9), tk("ETHBEAR", 9e9),
  tk("OLD", 9e9), tk("LOW", 999_999),
];

describe("filterUniverse", () => {
  const r = filterUniverse(exchange, tickers, { minQuoteVolume: 1_000_000 });

  it("keeps real coins sorted by volume", () => {
    expect(r.symbols.map((s) => s.symbol)).toEqual(["BTCUSDT", "ETHUSDT", "SOLUSDT", "JUPUSDT", "SUPERUSDT"]);
  });
  it("excludes stablecoins and fiat", () => {
    expect(r.symbols.some((s) => ["USDC", "FDUSD", "EUR"].includes(s.base))).toBe(false);
    expect(r.excluded.stable).toBe(3);
  });
  it("excludes leveraged tokens but not JUP/SUPER", () => {
    expect(r.excluded.leveraged).toBe(4);
    expect(r.symbols.map((s) => s.base)).toContain("JUP");
  });
  it("excludes non-trading pairs", () => {
    expect(r.excluded.inactive).toBe(1);
  });
  it("applies the volume threshold strictly (> not >=)", () => {
    const edge = filterUniverse([sym("EDGE")], [tk("EDGE", 1_000_000)], { minQuoteVolume: 1_000_000 });
    expect(edge.symbols).toHaveLength(0);
    expect(edge.excluded.lowVolume).toBe(1);
  });
  it("threshold is configurable", () => {
    const low = filterUniverse(exchange, tickers, { minQuoteVolume: 100_000 });
    expect(low.symbols.map((s) => s.base)).toContain("LOW");
  });
  it("ignores non-USDT quotes", () => {
    expect(r.symbols.every((s) => s.symbol.endsWith("USDT"))).toBe(true);
  });
  it("counts pairs with no ticker", () => {
    expect(r.excluded.noTicker).toBe(1);
  });
});

describe("isLeveragedToken", () => {
  const bases = new Set(["BTC", "ETH", "J", "SUPER"]);
  it("needs a listed prefix", () => {
    expect(isLeveragedToken("BTCUP", bases)).toBe(true);
    expect(isLeveragedToken("JUP", new Set(["BTC"]))).toBe(false);
  });
});
