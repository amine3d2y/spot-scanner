import { dropUnclosed } from "../candles/closed";
import type { Candle } from "../candles/types";
import { TtlCache } from "./cache";
import {
  exchangeInfoSchema, INTERVAL_MS, klinesSchema, tickerSchema,
  type ExchangeSymbol, type Interval, type Ticker,
} from "./types";

export class BinanceError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "BinanceError";
  }
}

export interface BinanceClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  maxConcurrent?: number;
  maxRetries?: number;
  /** Used-weight (1m) above which new requests wait for the next minute. Binance limit is 6000 on spot; stay far below. */
  weightSoftLimit?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  random?: () => number;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class BinanceClient {
  private baseUrl: string;
  private fetchImpl: typeof fetch;
  private maxConcurrent: number;
  private maxRetries: number;
  private weightSoftLimit: number;
  private sleep: (ms: number) => Promise<void>;
  private now: () => number;
  private random: () => number;

  private active = 0;
  private waiters: Array<() => void> = [];
  /** Global back-off: set after 429/418 or when weight is high. */
  private pausedUntil = 0;
  usedWeight = 0;

  private cache: TtlCache<unknown>;

  constructor(opts: BinanceClientOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? "https://api.binance.com").replace(/\/$/, "");
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.maxConcurrent = opts.maxConcurrent ?? 4;
    this.maxRetries = opts.maxRetries ?? 4;
    this.weightSoftLimit = opts.weightSoftLimit ?? 4800;
    this.sleep = opts.sleep ?? defaultSleep;
    this.now = opts.now ?? Date.now;
    this.random = opts.random ?? Math.random;
    this.cache = new TtlCache<unknown>(this.now);
  }

  // ---- concurrency -------------------------------------------------------
  private async acquire() {
    if (this.active < this.maxConcurrent) { this.active++; return; }
    await new Promise<void>((resolve) => this.waiters.push(resolve));
  }
  private release() {
    // After the limit was lowered, excess slots are retired instead of handed over.
    const next = this.active <= this.maxConcurrent ? this.waiters.shift() : undefined;
    if (next) next(); // slot is handed over, active stays the same
    else this.active--;
  }

  /** Change the in-flight request limit at runtime. Returns the previous limit so callers can restore it. */
  setMaxConcurrent(n: number): number {
    const previous = this.maxConcurrent;
    this.maxConcurrent = Math.max(1, Math.floor(n));
    while (this.active < this.maxConcurrent && this.waiters.length) {
      this.active++;
      this.waiters.shift()!();
    }
    return previous;
  }

  // ---- raw request with retry/backoff -------------------------------------
  async request(path: string, params: Record<string, string | number> = {}): Promise<unknown> {
    await this.acquire();
    try {
      const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
      const url = `${this.baseUrl}${path}${qs ? `?${qs}` : ""}`;
      let lastErr: unknown;

      for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
        const wait = this.pausedUntil - this.now();
        if (wait > 0) await this.sleep(wait);

        try {
          const res = await this.fetchImpl(url, { headers: { Accept: "application/json" } });
          this.trackWeight(res);

          if (res.ok) return await res.json();

          if (res.status === 429 || res.status === 418) {
            const retryAfter = Number(res.headers.get("retry-after"));
            const ms = Number.isFinite(retryAfter) && retryAfter > 0
              ? retryAfter * 1000
              : this.backoff(attempt, res.status === 418 ? 60_000 : 2_000);
            this.pausedUntil = Math.max(this.pausedUntil, this.now() + ms);
            lastErr = new BinanceError(`Rate limited (${res.status})`, res.status);
            continue;
          }
          if (res.status >= 500) {
            lastErr = new BinanceError(`Binance server error ${res.status}`, res.status);
            await this.sleep(this.backoff(attempt, 500));
            continue;
          }
          const body = await res.text().catch(() => "");
          throw new BinanceError(`Binance ${res.status} on ${path}: ${body.slice(0, 200)}`, res.status);
        } catch (e) {
          if (e instanceof BinanceError && e.status && e.status < 500 && e.status !== 429 && e.status !== 418) throw e;
          // network error / thrown by fetch
          lastErr = e;
          if (attempt < this.maxRetries) await this.sleep(this.backoff(attempt, 500));
        }
      }
      throw lastErr instanceof Error ? lastErr : new BinanceError("Binance request failed");
    } finally {
      this.release();
    }
  }

  private backoff(attempt: number, base: number) {
    const exp = base * 2 ** attempt;
    return Math.min(exp, 120_000) + Math.floor(this.random() * 250);
  }

  private trackWeight(res: Response) {
    const w = Number(res.headers.get("x-mbx-used-weight-1m"));
    if (Number.isFinite(w) && w > 0) {
      this.usedWeight = w;
      if (w >= this.weightSoftLimit) {
        const nextMinute = (Math.floor(this.now() / 60_000) + 1) * 60_000;
        this.pausedUntil = Math.max(this.pausedUntil, nextMinute + 1_000);
      }
    }
  }

  // ---- typed endpoints (cached) -------------------------------------------
  async getExchangeSymbols(): Promise<ExchangeSymbol[]> {
    return this.cache.getOrLoad("exchangeInfo", () => 60 * 60_000, async () => {
      const raw = await this.request("/api/v3/exchangeInfo", { permissions: "SPOT" });
      return exchangeInfoSchema.parse(raw).symbols;
    }) as Promise<ExchangeSymbol[]>;
  }

  async getTickers(): Promise<Ticker[]> {
    return this.cache.getOrLoad("tickers", () => 60_000, async () => {
      const raw = tickerSchema.parse(await this.request("/api/v3/ticker/24hr"));
      return raw.map((t) => ({
        symbol: t.symbol,
        lastPrice: Number(t.lastPrice),
        priceChangePercent: Number(t.priceChangePercent),
        quoteVolume: Number(t.quoteVolume),
      }));
    }) as Promise<Ticker[]>;
  }

  /**
   * Closed candles only (the forming candle is always dropped), oldest -> newest.
   * Cached until the next candle boundary, so the same closed candle is never re-fetched.
   */
  async getClosedKlines(symbol: string, interval: Interval, limit = 250): Promise<Candle[]> {
    const key = `klines:${symbol}:${interval}:${limit}`;
    const ms = INTERVAL_MS[interval];
    return this.cache.getOrLoad(
      key,
      () => (Math.floor(this.now() / ms) + 1) * ms - this.now() + 2_000,
      async () => {
        // +1 because the forming candle will be dropped
        const raw = klinesSchema.parse(await this.request("/api/v3/klines", { symbol, interval, limit: limit + 1 }));
        const candles: Candle[] = raw.map((r) => ({
          openTime: r[0], open: Number(r[1]), high: Number(r[2]), low: Number(r[3]),
          close: Number(r[4]), volume: Number(r[5]), closeTime: r[6], quoteVolume: Number(r[7]),
        }));
        return dropUnclosed(candles, this.now()).slice(-limit);
      },
    ) as Promise<Candle[]>;
  }

  /**
   * Closed candles in [startTime, endTime], oldest -> newest, fetched in pages of 1000 (not cached; meant for one-off
   * historical jobs such as outcome recomputation, where the 800-candle window of getClosedKlines is too short).
   */
  async getClosedKlinesRange(symbol: string, interval: Interval, startTime: number, endTime: number): Promise<Candle[]> {
    const ms = INTERVAL_MS[interval];
    const out: Candle[] = [];
    let from = startTime;
    for (let guard = 0; guard < 200 && from <= endTime; guard++) {
      const raw = klinesSchema.parse(await this.request("/api/v3/klines", { symbol, interval, startTime: from, endTime, limit: 1000 }));
      if (!raw.length) break;
      for (const r of raw) {
        out.push({
          openTime: r[0], open: Number(r[1]), high: Number(r[2]), low: Number(r[3]),
          close: Number(r[4]), volume: Number(r[5]), closeTime: r[6], quoteVolume: Number(r[7]),
        });
      }
      const next = raw[raw.length - 1]![0] + ms;
      if (raw.length < 1000 || next <= from) break;
      from = next;
    }
    return dropUnclosed(out, this.now());
  }
}
