import type { BinanceClient } from "./client";
import type { ExchangeSymbol, Ticker } from "./types";

/** Stablecoins and fiat-pegged assets: a USDT pair on them is not a tradable idea. */
export const STABLE_BASES = new Set([
  "USDC", "FDUSD", "TUSD", "USDP", "DAI", "BUSD", "USDD", "USDE", "USDS", "USD1", "PYUSD",
  "RLUSD", "BFUSD", "AEUR", "EURI", "UST", "USTC", "XUSD", "SUSD", "GUSD", "FRAX", "LUSD",
  "EUR", "GBP", "TRY", "BRL", "ARS", "AUD", "RUB", "UAH", "PLN", "RON", "CZK", "JPY", "MXN", "COP", "ZAR", "NGN",
]);

const LEVERAGED_SUFFIX = /^(.+?)(UP|DOWN|BULL|BEAR)$/;

export interface UniverseOptions {
  minQuoteVolume: number;
}

export interface UniverseItem {
  symbol: string;
  base: string;
  quoteVolume: number;
  lastPrice: number;
  priceChangePercent: number;
}

export interface UniverseResult {
  symbols: UniverseItem[];
  excluded: { inactive: number; stable: number; leveraged: number; lowVolume: number; noTicker: number };
}

/**
 * A base like BTCUP / ETHDOWN / BNBBULL is a leveraged token ONLY IF the prefix is itself
 * a listed base asset. This keeps real coins such as JUP or SUPER.
 */
export function isLeveragedToken(base: string, allBases: ReadonlySet<string>): boolean {
  const m = LEVERAGED_SUFFIX.exec(base);
  return !!m && !!m[1] && allBases.has(m[1]);
}

/** Pure function (no I/O) so it can be tested with fixtures. */
export function filterUniverse(
  exchange: ExchangeSymbol[],
  tickers: Ticker[],
  opts: UniverseOptions,
): UniverseResult {
  const excluded = { inactive: 0, stable: 0, leveraged: 0, lowVolume: 0, noTicker: 0 };
  const tickerBySymbol = new Map(tickers.map((t) => [t.symbol, t]));
  const allBases = new Set(exchange.map((s) => s.baseAsset));
  const out: UniverseItem[] = [];

  for (const s of exchange) {
    if (s.quoteAsset !== "USDT") continue;
    if (s.status !== "TRADING" || s.isSpotTradingAllowed === false) { excluded.inactive++; continue; }
    if (STABLE_BASES.has(s.baseAsset)) { excluded.stable++; continue; }
    if (isLeveragedToken(s.baseAsset, allBases)) { excluded.leveraged++; continue; }

    const t = tickerBySymbol.get(s.symbol);
    if (!t) { excluded.noTicker++; continue; }
    if (!(t.quoteVolume > opts.minQuoteVolume)) { excluded.lowVolume++; continue; }

    out.push({
      symbol: s.symbol,
      base: s.baseAsset,
      quoteVolume: t.quoteVolume,
      lastPrice: t.lastPrice,
      priceChangePercent: t.priceChangePercent,
    });
  }
  out.sort((a, b) => b.quoteVolume - a.quoteVolume);
  return { symbols: out, excluded };
}

export async function getUniverse(client: BinanceClient, opts: UniverseOptions): Promise<UniverseResult> {
  const [exchange, tickers] = await Promise.all([client.getExchangeSymbols(), client.getTickers()]);
  return filterUniverse(exchange, tickers, opts);
}
