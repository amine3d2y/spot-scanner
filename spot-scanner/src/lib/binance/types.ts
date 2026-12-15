import { z } from "zod";

export const INTERVALS = ["15m", "1h", "4h", "1d"] as const;
export type Interval = (typeof INTERVALS)[number];

export const INTERVAL_MS: Record<Interval, number> = {
  "15m": 15 * 60_000,
  "1h": 60 * 60_000,
  "4h": 4 * 60 * 60_000,
  "1d": 24 * 60 * 60_000,
};

export const exchangeInfoSchema = z.object({
  symbols: z.array(
    z.object({
      symbol: z.string(),
      status: z.string(),
      baseAsset: z.string(),
      quoteAsset: z.string(),
      isSpotTradingAllowed: z.boolean().optional(),
    }),
  ),
});
export type ExchangeSymbol = z.infer<typeof exchangeInfoSchema>["symbols"][number];

export const tickerSchema = z.array(
  z.object({
    symbol: z.string(),
    lastPrice: z.string(),
    priceChangePercent: z.string(),
    quoteVolume: z.string(),
  }),
);
export interface Ticker {
  symbol: string;
  lastPrice: number;
  priceChangePercent: number;
  quoteVolume: number;
}

/** Raw Binance kline row: [openTime, o, h, l, c, vol, closeTime, quoteVol, ...] */
export const klineRowSchema = z.tuple([
  z.number(), z.string(), z.string(), z.string(), z.string(), z.string(),
  z.number(), z.string(),
]).rest(z.unknown());
export const klinesSchema = z.array(klineRowSchema);
