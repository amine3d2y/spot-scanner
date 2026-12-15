import type { Candle } from "./types";

/**
 * The single central guard: no decision may use a candle that has not closed.
 * A candle is closed only when its closeTime is strictly in the past.
 */
export function dropUnclosed(candles: Candle[], now: number = Date.now()): Candle[] {
  return candles.filter((c) => c.closeTime < now);
}

const FOUR_HOURS = 4 * 60 * 60 * 1000;

/** Open time (ms) of the most recent fully closed 4H candle's successor boundary. */
export function lastClosed4hBoundary(now: number = Date.now()): number {
  return Math.floor(now / FOUR_HOURS) * FOUR_HOURS;
}
