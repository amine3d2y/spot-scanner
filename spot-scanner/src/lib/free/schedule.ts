import { notInArray } from "drizzle-orm";
import { aiWatch } from "../db/schema";
import type { AnyDb } from "../db/types";
import type { Candle } from "../candles/types";
import { rvolAt } from "../indicators/volume";
import { sanitizeWakeConditions, type WakeCondition } from "./schema";

export const H4_MS = 4 * 60 * 60 * 1000;

export interface WatchRow {
  symbol: string;
  nextReviewCloseTime: number;
  lastAnalyzedCloseTime: number;
  wakeConditions: WakeCondition[];
  lastReason: string | null;
}

/** Close time (ms) of the 4H candle at which a symbol is due again: analysed candle + N candles. */
export const nextReviewCloseTime = (analyzedCloseTime: number, recheckCandles: number) =>
  analyzedCloseTime + Math.max(1, Math.round(recheckCandles)) * H4_MS;

/**
 * First wake condition met by the CLOSED candles that closed after the last analysis (up to and including `asOfCloseTime`).
 * A wick counts as a touch: PRICE_BELOW compares with the lowest low, PRICE_ABOVE with the highest high.
 * CLOSE_* compare closes; RVOL_ABOVE compares the relative volume of each of those candles.
 */
export function evaluateWake(conds: WakeCondition[], c4h: Candle[], sinceCloseTime: number, asOfCloseTime: number): WakeCondition | null {
  const idx: number[] = [];
  c4h.forEach((c, i) => { if (c.closeTime > sinceCloseTime && c.closeTime <= asOfCloseTime) idx.push(i); });
  if (!idx.length) return null;
  const lowest = Math.min(...idx.map((i) => c4h[i]!.low)), highest = Math.max(...idx.map((i) => c4h[i]!.high));
  for (const w of conds) {
    switch (w.type) {
      case "PRICE_BELOW": if (lowest <= w.value) return w; break;
      case "PRICE_ABOVE": if (highest >= w.value) return w; break;
      case "CLOSE_ABOVE": if (idx.some((i) => c4h[i]!.close > w.value)) return w; break;
      case "CLOSE_BELOW": if (idx.some((i) => c4h[i]!.close < w.value)) return w; break;
      case "RVOL_ABOVE": if (idx.some((i) => rvolAt(c4h, i) > w.value)) return w; break;
    }
  }
  return null;
}

export type ScheduleDecision =
  | { analyze: true; why: "NEW" | "DUE" | "WOKEN"; woken?: WakeCondition }
  | { analyze: false; why: "NOT_DUE" };

/** Whether a symbol must be looked at on the 4H candle that just closed. No model call is made here. */
export function decideSchedule(watch: WatchRow | null, c4h: Candle[], asOfCloseTime: number): ScheduleDecision {
  if (!watch) return { analyze: true, why: "NEW" };
  if (watch.nextReviewCloseTime <= asOfCloseTime) return { analyze: true, why: "DUE" };
  const woken = evaluateWake(watch.wakeConditions, c4h, watch.lastAnalyzedCloseTime, asOfCloseTime);
  return woken ? { analyze: true, why: "WOKEN", woken } : { analyze: false, why: "NOT_DUE" };
}

export async function loadWatch(db: AnyDb): Promise<Map<string, WatchRow>> {
  const rows = await db.select().from(aiWatch);
  return new Map(rows.map((r) => [r.symbol, {
    symbol: r.symbol,
    nextReviewCloseTime: r.nextReviewCloseTime.getTime(),
    lastAnalyzedCloseTime: r.lastAnalyzedCloseTime.getTime(),
    wakeConditions: sanitizeWakeConditions(r.wakeConditions),
    lastReason: r.lastReason,
  }]));
}

export async function upsertWatch(db: AnyDb, w: WatchRow): Promise<void> {
  const values = {
    symbol: w.symbol,
    nextReviewCloseTime: new Date(w.nextReviewCloseTime),
    lastAnalyzedCloseTime: new Date(w.lastAnalyzedCloseTime),
    wakeConditions: w.wakeConditions,
    lastReason: w.lastReason,
    updatedAt: new Date(),
  };
  await db.insert(aiWatch).values(values).onConflictDoUpdate({
    target: aiWatch.symbol,
    set: {
      nextReviewCloseTime: values.nextReviewCloseTime, lastAnalyzedCloseTime: values.lastAnalyzedCloseTime,
      wakeConditions: values.wakeConditions, lastReason: values.lastReason, updatedAt: values.updatedAt,
    },
  });
}

/** Drops watch rows of symbols that left the universe. An empty list is ignored (never wipe the table on a bad universe). */
export async function pruneWatch(db: AnyDb, keep: string[]): Promise<number> {
  if (!keep.length) return 0;
  const rows = await db.delete(aiWatch).where(notInArray(aiWatch.symbol, keep)).returning({ symbol: aiWatch.symbol });
  return rows.length;
}
