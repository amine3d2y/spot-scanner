import { and, eq, inArray, isNotNull } from "drizzle-orm";
import type { Candle } from "../candles/types";
import type { AnyDb } from "../db/types";
import { signalOutcomes, signals } from "../db/schema";
import { evaluateSignal, isLegacyExec, LEGACY_EXEC, type ExecOptions, type OutcomeState, type TrackedSignal } from "./evaluate";

export type OutcomeEventType = "ENTERED" | "T1" | "T2" | "T3" | "SL" | "EXPIRED" | "MISSED" | "INVALIDATED";
export interface OutcomeEvent { signalId: number; symbol: string; type: OutcomeEventType; at: number }

const d = (ms: number | null) => (ms === null ? null : new Date(ms));

type SignalRow = typeof signals.$inferSelect;

/** A signal row that has every level needed for evaluation. */
export function toTracked(sg: SignalRow): TrackedSignal | null {
  if (sg.entryLow === null || sg.entryHigh === null || sg.stopLoss === null || sg.t1 === null || sg.t2 === null || sg.t3 === null) return null;
  return {
    createdAt: sg.createdAt.getTime(), candleCloseTime: sg.candleCloseTime.getTime(),
    entryLow: sg.entryLow, entryHigh: sg.entryHigh, stopLoss: sg.stopLoss, t1: sg.t1, t2: sg.t2, t3: sg.t3,
  };
}

/**
 * Evaluates one signal with `exec` (and, for the comparison columns, with the legacy model), stores the outcome
 * and the signal status, and returns the state plus the events that changed. Pure replay => idempotent.
 */
export async function evaluateAndStore(
  db: AnyDb, sg: SignalRow, candles: Candle[], expiryDays: number, now: number, exec: ExecOptions,
) {
  const tracked = toTracked(sg);
  if (!tracked) return null;
  const next = evaluateSignal(tracked, candles, now, expiryDays, exec);
  const touch = isLegacyExec(exec) ? next : evaluateSignal(tracked, candles, now, expiryDays, LEGACY_EXEC);

  const [prev] = await db.select().from(signalOutcomes).where(eq(signalOutcomes.signalId, sg.id));
  const events = diffEvents(sg.id, sg.symbol, prev, next);

  const row = {
    enteredZoneAt: d(next.enteredAt), hitT1At: d(next.hitT1), hitT2At: d(next.hitT2), hitT3At: d(next.hitT3),
    hitSlAt: d(next.hitSl), firstEvent: next.firstEvent, durationMinutes: next.durationMinutes,
    maxFavorablePct: next.maxFavorablePct, maxAdversePct: next.maxAdversePct, rResult: next.rResult,
    closedAt: d(next.closedAt), lastCheckedCandle: d(next.lastCheckedCandle),
    fillModel: next.fillModel, costPct: next.costPct,
    touchEnteredAt: d(touch.enteredAt), touchRGross: touch.rResult,
  };
  await db.insert(signalOutcomes).values({ signalId: sg.id, ...row })
    .onConflictDoUpdate({ target: signalOutcomes.signalId, set: row });
  if (next.status !== sg.status) await db.update(signals).set({ status: next.status }).where(eq(signals.id, sg.id));
  return { next, events };
}

/**
 * Re-evaluates every open signal (PENDING/OPEN with a BUY_ZONE/WATCH verdict) against closed candles,
 * stores the outcome and the signal status, and returns what changed (consumed by alerts in phase 8).
 * `exec` defaults to the legacy model so existing callers keep their behaviour; the worker passes the settings.
 */
export async function trackOutcomes(
  db: AnyDb,
  getCandles: (symbol: string) => Promise<Candle[]>,
  expiryDays: number,
  now = Date.now(),
  exec: ExecOptions = LEGACY_EXEC,
) {
  const open = await db.select().from(signals).where(and(
    inArray(signals.status, ["PENDING", "OPEN"]),
    inArray(signals.verdict, ["BUY_ZONE", "WATCH"]),
    isNotNull(signals.entryLow), isNotNull(signals.entryHigh), isNotNull(signals.stopLoss),
    isNotNull(signals.t1), isNotNull(signals.t2), isNotNull(signals.t3),
  ));

  const events: OutcomeEvent[] = [];
  const candleCache = new Map<string, Candle[]>();
  let checked = 0;

  for (const sg of open) {
    let candles = candleCache.get(sg.symbol);
    if (!candles) {
      try { candles = await getCandles(sg.symbol); candleCache.set(sg.symbol, candles); }
      catch { continue; } // transient fetch failure: try again next run
    }
    const res = await evaluateAndStore(db, sg, candles, expiryDays, now, exec);
    if (!res) continue;
    checked++;
    events.push(...res.events);
  }
  return { checked, events };
}

export function diffEvents(signalId: number, symbol: string, prev: typeof signalOutcomes.$inferSelect | undefined, next: OutcomeState): OutcomeEvent[] {
  const out: OutcomeEvent[] = [];
  const add = (type: OutcomeEventType, at: number | null) => { if (at !== null) out.push({ signalId, symbol, type, at }); };
  if (!prev?.enteredZoneAt) add("ENTERED", next.enteredAt);
  if (!prev?.hitT1At) add("T1", next.hitT1);
  if (!prev?.hitT2At) add("T2", next.hitT2);
  if (!prev?.hitT3At) add("T3", next.hitT3);
  if (!prev?.hitSlAt) add("SL", next.hitSl);
  if (!prev?.closedAt && next.closedAt !== null && ["EXPIRED", "MISSED", "INVALIDATED"].includes(next.firstEvent ?? "") && next.enteredAt === null) {
    add(next.firstEvent as OutcomeEventType, next.closedAt);
  } else if (!prev?.closedAt && next.status === "EXPIRED" && next.enteredAt !== null) {
    add("EXPIRED", next.closedAt);
  }
  return out;
}
