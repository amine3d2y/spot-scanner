import type { Candle } from "@/lib/candles/types";

export const H4 = 4 * 3600_000;

/** Build candles from close prices; range = `rangePct` of close around the body. */
export function fromCloses(closes: number[], opts: { rangePct?: number; startTime?: number; step?: number } = {}): Candle[] {
  const { rangePct = 0.01, startTime = 0, step = H4 } = opts;
  return closes.map((close, i) => {
    const open = i === 0 ? close : closes[i - 1]!;
    const hi = Math.max(open, close) * (1 + rangePct / 2);
    const lo = Math.min(open, close) * (1 - rangePct / 2);
    return {
      openTime: startTime + i * step, open, high: hi, low: lo, close,
      volume: 100, quoteVolume: 100 * close, closeTime: startTime + (i + 1) * step - 1,
    };
  });
}

/** Zig-zag with a drift: `drift` per leg, `amp` swing size, leg of `legLen` candles. */
export function zigzag(n: number, start: number, drift: number, amp = 0.04, legLen = 8): number[] {
  const out: number[] = [];
  let base = start;
  for (let i = 0; i < n; i++) {
    const phase = (i % (legLen * 2)) / legLen; // 0..2
    const wave = phase < 1 ? phase : 2 - phase; // 0..1..0
    base *= 1 + drift;
    out.push(base * (1 + amp * wave));
  }
  return out;
}

/** Closes following linear segments: waypoints = [[targetPrice, steps], ...] starting from `from`. */
export function path(from: number, waypoints: Array<[number, number]>): number[] {
  const out: number[] = [];
  let p = from;
  for (const [target, steps] of waypoints) {
    for (let i = 1; i <= steps; i++) out.push(p + ((target - p) * i) / steps);
    p = target;
  }
  return out;
}

export function setVolume(candles: Candle[], from: number, volume: number, to = candles.length) {
  for (let i = from; i < to; i++) candles[i]!.volume = volume;
}

export const REGIME_ALL = { allowedStrategies: ["A", "B", "C", "D"] as Array<"A" | "B" | "C" | "D">, reducedRisk: false, newSignals: true };

/** 1H candles that end with a strong bullish candle closing above `level`. */
export function bullish1h(level: number, confirmed = true): Candle[] {
  const base = fromCloses(Array.from({ length: 30 }, (_, i) => level * (0.99 + 0.0005 * i)), { step: 3600_000, rangePct: 0.002 });
  const last = base[base.length - 1]!;
  if (confirmed) {
    base.push({ ...last, openTime: last.openTime + 3600_000, closeTime: last.closeTime + 3600_000, open: last.close, close: level * 1.012, high: level * 1.013, low: last.close * 0.999 });
  } else {
    base.push({ ...last, openTime: last.openTime + 3600_000, closeTime: last.closeTime + 3600_000, open: last.close, close: level * 0.97, high: last.close, low: level * 0.965 });
  }
  return base;
}
