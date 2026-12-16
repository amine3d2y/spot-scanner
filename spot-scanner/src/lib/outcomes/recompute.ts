import { and, inArray, isNotNull } from "drizzle-orm";
import type { Candle } from "../candles/types";
import type { AnyDb } from "../db/types";
import { signals } from "../db/schema";
import type { ExecOptions } from "./evaluate";
import { evaluateAndStore } from "./tracker";

const DAY = 86_400_000;
const M15 = 15 * 60_000;

export interface RecomputeSummary { total: number; recomputed: number; failed: number; statusChanged: number; failedSymbols: string[] }

/**
 * Re-evaluates EVERY signal that has a full trade plan (open and closed) with the given execution model.
 * Deterministic and idempotent: it replays closed candles from the signal's candle until its expiry, so running it
 * twice gives the same rows. It does not emit alerts. `getCandles` must return 15m candles for [fromMs, toMs].
 */
export async function recomputeOutcomes(
  db: AnyDb,
  getCandles: (symbol: string, fromMs: number, toMs: number) => Promise<Candle[]>,
  expiryDays: number,
  exec: ExecOptions,
  now = Date.now(),
  log: (msg: string) => void = () => {},
): Promise<RecomputeSummary> {
  const rows = await db.select().from(signals).where(and(
    inArray(signals.verdict, ["BUY_ZONE", "WATCH"]),
    inArray(signals.status, ["PENDING", "OPEN", "WON", "LOST", "EXPIRED"]),
    isNotNull(signals.entryLow), isNotNull(signals.entryHigh), isNotNull(signals.stopLoss),
    isNotNull(signals.t1), isNotNull(signals.t2), isNotNull(signals.t3),
  ));

  const sum: RecomputeSummary = { total: rows.length, recomputed: 0, failed: 0, statusChanged: 0, failedSymbols: [] };
  for (const sg of rows) {
    const from = sg.candleCloseTime.getTime() + 1;
    const to = Math.min(now, sg.createdAt.getTime() + expiryDays * DAY + M15);
    try {
      const candles = await getCandles(sg.symbol, from, to);
      const res = await evaluateAndStore(db, sg, candles, expiryDays, now, exec);
      if (!res) continue;
      sum.recomputed++;
      if (res.next.status !== sg.status) sum.statusChanged++;
      log(`${sg.symbol}#${sg.id}: ${sg.status} -> ${res.next.status} R=${res.next.rResult ?? "—"}`);
    } catch (e) {
      sum.failed++;
      sum.failedSymbols.push(`${sg.symbol}#${sg.id}`);
      log(`${sg.symbol}#${sg.id}: FAILED ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return sum;
}
