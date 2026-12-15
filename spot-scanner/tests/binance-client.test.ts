import { describe, expect, it, vi } from "vitest";
import { BinanceClient } from "@/lib/binance/client";
import { TtlCache } from "@/lib/binance/cache";

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

function make(fetchImpl: typeof fetch, extra: Partial<ConstructorParameters<typeof BinanceClient>[0]> = {}) {
  const sleeps: number[] = [];
  const client = new BinanceClient({
    fetchImpl, baseUrl: "https://x.test", random: () => 0,
    sleep: async (ms) => { sleeps.push(ms); },
    ...extra,
  });
  return { client, sleeps };
}

describe("retry / backoff", () => {
  it("retries 429 honoring Retry-After then succeeds", async () => {
    const f = vi.fn()
      .mockResolvedValueOnce(json({}, 429, { "retry-after": "3" }))
      .mockResolvedValueOnce(json({ ok: 1 }));
    let t = 1_000_000;
    const waits: number[] = [];
    const c = new BinanceClient({
      fetchImpl: f as unknown as typeof fetch, baseUrl: "https://x.test", random: () => 0,
      now: () => t, sleep: async (ms) => { waits.push(ms); t += ms; },
    });
    expect(await c.request("/p")).toEqual({ ok: 1 });
    expect(f).toHaveBeenCalledTimes(2);
    expect(waits[0]).toBeGreaterThanOrEqual(3000);
  });

  it("418 (IP ban) backs off for a long time", async () => {
    const f = vi.fn().mockResolvedValueOnce(json({}, 418)).mockResolvedValueOnce(json([]));
    let t = 0;
    const waits: number[] = [];
    const c = new BinanceClient({ fetchImpl: f as unknown as typeof fetch, baseUrl: "https://x.test", random: () => 0, now: () => t, sleep: async (ms) => { waits.push(ms); t += ms; } });
    await c.request("/p");
    expect(waits[0]).toBeGreaterThanOrEqual(60_000);
  });

  it("retries 5xx with exponential backoff", async () => {
    const f = vi.fn()
      .mockResolvedValueOnce(json({}, 503))
      .mockResolvedValueOnce(json({}, 502))
      .mockResolvedValueOnce(json({ ok: true }));
    const { client, sleeps } = make(f as unknown as typeof fetch);
    expect(await client.request("/p")).toEqual({ ok: true });
    expect(sleeps).toEqual([500, 1000]);
  });

  it("retries network errors", async () => {
    const f = vi.fn().mockRejectedValueOnce(new Error("ECONNRESET")).mockResolvedValueOnce(json({ ok: 1 }));
    const { client } = make(f as unknown as typeof fetch);
    expect(await client.request("/p")).toEqual({ ok: 1 });
  });

  it("does not retry other 4xx", async () => {
    const f = vi.fn().mockResolvedValue(json({ msg: "bad" }, 400));
    const { client } = make(f as unknown as typeof fetch);
    await expect(client.request("/p")).rejects.toThrow(/400/);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("gives up after maxRetries", async () => {
    const f = vi.fn().mockImplementation(async () => json({}, 500));
    const { client } = make(f as unknown as typeof fetch, { maxRetries: 2 });
    await expect(client.request("/p")).rejects.toThrow();
    expect(f).toHaveBeenCalledTimes(3);
  });

  it("pauses until next minute when used weight is high", async () => {
    let t = 60_000 * 10 + 5_000;
    const waits: number[] = [];
    const f = vi.fn()
      .mockResolvedValueOnce(json({}, 200, { "x-mbx-used-weight-1m": "5000" }))
      .mockResolvedValueOnce(json({}));
    const c = new BinanceClient({ fetchImpl: f as unknown as typeof fetch, baseUrl: "https://x.test", now: () => t, sleep: async (ms) => { waits.push(ms); t += ms; } });
    await c.request("/a");
    await c.request("/b");
    expect(c.usedWeight).toBe(5000);
    expect(waits[0]).toBeGreaterThan(55_000);
  });
});

describe("concurrency", () => {
  it("never exceeds maxConcurrent in flight", async () => {
    let inFlight = 0, peak = 0;
    const f = vi.fn().mockImplementation(async () => {
      inFlight++; peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return json({});
    });
    const { client } = make(f as unknown as typeof fetch, { maxConcurrent: 3 });
    await Promise.all(Array.from({ length: 12 }, (_, i) => client.request("/p", { i })));
    expect(peak).toBe(3);
    expect(f).toHaveBeenCalledTimes(12);
  });
});

describe("klines", () => {
  const H4 = 4 * 3600_000;
  const row = (open: number) => [open, "1", "2", "0.5", "1.5", "10", open + H4 - 1, "15", 5, "0", "0", "0"];

  it("drops the forming candle and returns closed ones only", async () => {
    const now = 10 * H4 + 3600_000; // 1h into candle #10
    const f = vi.fn().mockResolvedValue(json([row(8 * H4), row(9 * H4), row(10 * H4)]));
    const { client } = make(f as unknown as typeof fetch, { now: () => now });
    const out = await client.getClosedKlines("BTCUSDT", "4h", 2);
    expect(out.map((c) => c.openTime)).toEqual([8 * H4, 9 * H4]);
    expect(out[0]).toMatchObject({ open: 1, high: 2, low: 0.5, close: 1.5, volume: 10, quoteVolume: 15 });
    expect(f.mock.calls[0]![0]).toContain("limit=3");
  });

  it("serves the same closed candles from cache until the next boundary", async () => {
    let now = 10 * H4 + 1000;
    const f = vi.fn().mockImplementation(async () => json([row(9 * H4), row(10 * H4)]));
    const { client } = make(f as unknown as typeof fetch, { now: () => now });
    await client.getClosedKlines("BTCUSDT", "4h", 1);
    await client.getClosedKlines("BTCUSDT", "4h", 1);
    expect(f).toHaveBeenCalledTimes(1);
    now = 11 * H4 + 10_000; // next candle closed -> refetch
    await client.getClosedKlines("BTCUSDT", "4h", 1);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("rejects malformed payloads", async () => {
    const f = vi.fn().mockResolvedValue(json([["bad"]]));
    const { client } = make(f as unknown as typeof fetch);
    await expect(client.getClosedKlines("BTCUSDT", "4h")).rejects.toThrow();
  });
});

describe("TtlCache", () => {
  it("de-duplicates concurrent loads", async () => {
    const cache = new TtlCache<number>(() => 0);
    const load = vi.fn().mockResolvedValue(7);
    const [a, b] = await Promise.all([
      cache.getOrLoad("k", () => 1000, load),
      cache.getOrLoad("k", () => 1000, load),
    ]);
    expect([a, b]).toEqual([7, 7]);
    expect(load).toHaveBeenCalledTimes(1);
  });
  it("expires", async () => {
    let t = 0;
    const cache = new TtlCache<number>(() => t);
    const load = vi.fn().mockResolvedValue(1);
    await cache.getOrLoad("k", () => 100, load);
    t = 101;
    await cache.getOrLoad("k", () => 100, load);
    expect(load).toHaveBeenCalledTimes(2);
  });
  it("does not cache failures", async () => {
    const cache = new TtlCache<number>(() => 0);
    const load = vi.fn().mockRejectedValueOnce(new Error("x")).mockResolvedValueOnce(2);
    await expect(cache.getOrLoad("k", () => 100, load)).rejects.toThrow();
    expect(await cache.getOrLoad("k", () => 100, load)).toBe(2);
  });
});
