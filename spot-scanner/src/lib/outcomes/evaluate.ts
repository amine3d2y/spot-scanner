import type { Candle } from "../candles/types";

/**
 * Pure outcome evaluation. The whole history is replayed from closed candles after the signal's
 * candle, so the result is deterministic and idempotent (no incremental state to corrupt).
 *
 * Conventions (all conservative):
 *  - Entry happens when a candle trades into the entry zone. On that same candle only the stop is
 *    checked (targets are checked from the next candle), because the intra-candle order is unknown.
 *  - If one candle touches both the stop and a target, the stop is assumed to come first.
 *  - R is measured from the entry-zone midpoint (same convention as computeRR).
 *  - The position is split in 3 equal parts that exit at T1/T2/T3; parts still open exit at the stop (-1R)
 *    or, on expiry, at the last close.
 *  - Not entered and price hits the stop first => INVALIDATED; hits T1 first => MISSED. Both close as EXPIRED.
 */
export interface TrackedSignal {
  createdAt: number;        // ms
  candleCloseTime: number;  // ms: candles after this one are "the future"
  entryLow: number; entryHigh: number; stopLoss: number;
  t1: number; t2: number; t3: number;
}

export type OutcomeStatus = "PENDING" | "OPEN" | "WON" | "LOST" | "EXPIRED";
export type FirstEvent = "T1" | "T2" | "T3" | "SL" | "EXPIRED" | "MISSED" | "INVALIDATED";

export interface OutcomeState {
  status: OutcomeStatus;
  enteredAt: number | null;
  hitT1: number | null; hitT2: number | null; hitT3: number | null; hitSl: number | null;
  firstEvent: FirstEvent | null;
  closedAt: number | null;
  durationMinutes: number | null;
  maxFavorablePct: number | null;
  maxAdversePct: number | null;
  rResult: number | null;
  lastCheckedCandle: number | null;
}

export function evaluateSignal(sig: TrackedSignal, candles: Candle[], now: number, expiryDays: number): OutcomeState {
  const { entryLow: eL, entryHigh: eH, stopLoss: sl } = sig;
  const mid = (eL + eH) / 2;
  const R = mid - sl;
  const targets = [sig.t1, sig.t2, sig.t3];
  const rOf = (p: number) => (p - mid) / R;
  const expiresAt = sig.createdAt + expiryDays * 86_400_000;

  const s: OutcomeState = {
    status: "PENDING", enteredAt: null, hitT1: null, hitT2: null, hitT3: null, hitSl: null,
    firstEvent: null, closedAt: null, durationMinutes: null, maxFavorablePct: null, maxAdversePct: null,
    rResult: null, lastCheckedCandle: null,
  };
  const hits: Array<number | null> = [null, null, null];
  let maxHigh = -Infinity, minLow = Infinity, lastClose = mid;
  let closed = false;

  const close = (status: OutcomeStatus, at: number, event: FirstEvent, r: number | null) => {
    s.status = status; s.closedAt = at; s.rResult = r === null ? null : Math.round(r * 1000) / 1000;
    if (!s.firstEvent) s.firstEvent = event;
    closed = true;
  };
  const rWithSl = () => {
    // hit parts exit at their targets, the rest at -1R
    let sum = 0;
    for (let i = 0; i < 3; i++) sum += hits[i] !== null ? rOf(targets[i]!) : -1;
    return sum / 3;
  };

  const future = candles.filter((c) => c.closeTime > sig.candleCloseTime).sort((a, b) => a.closeTime - b.closeTime);
  for (const c of future) {
    if (c.closeTime > expiresAt) break;
    s.lastCheckedCandle = c.closeTime;
    lastClose = c.close;

    if (s.enteredAt === null) {
      const touches = c.low <= eH && c.high >= eL;
      if (touches) {
        s.enteredAt = c.closeTime; s.status = "OPEN";
        minLow = c.low;
        if (c.low <= sl) { s.hitSl = c.closeTime; s.firstEvent = "SL"; close("LOST", c.closeTime, "SL", -1); break; }
        continue;
      }
      if (c.low <= sl) { close("EXPIRED", c.closeTime, "INVALIDATED", null); break; }
      if (c.high >= sig.t1) { close("EXPIRED", c.closeTime, "MISSED", null); break; }
      continue;
    }

    maxHigh = Math.max(maxHigh, c.high); minLow = Math.min(minLow, c.low);
    if (c.low <= sl) {
      s.hitSl = c.closeTime;
      if (!s.firstEvent) s.firstEvent = "SL";
      const r = rWithSl();
      close(r > 0 ? "WON" : "LOST", c.closeTime, "SL", r);
      break;
    }
    targets.forEach((t, i) => {
      if (hits[i] === null && c.high >= t) {
        hits[i] = c.closeTime;
        if (!s.firstEvent) s.firstEvent = (["T1", "T2", "T3"] as const)[i]!;
      }
    });
    s.hitT1 = hits[0] ?? null; s.hitT2 = hits[1] ?? null; s.hitT3 = hits[2] ?? null;
    if (hits[2] !== null) {
      close("WON", c.closeTime, "T3", (rOf(sig.t1) + rOf(sig.t2) + rOf(sig.t3)) / 3);
      break;
    }
  }

  if (!closed && now >= expiresAt) {
    const at = s.lastCheckedCandle ?? expiresAt;
    if (s.enteredAt === null) close("EXPIRED", at, "EXPIRED", null);
    else {
      let sum = 0;
      for (let i = 0; i < 3; i++) sum += hits[i] !== null ? rOf(targets[i]!) : rOf(lastClose);
      close("EXPIRED", at, "EXPIRED", sum / 3);
    }
  }

  if (s.enteredAt !== null) {
    if (Number.isFinite(maxHigh)) s.maxFavorablePct = Math.round(((maxHigh - mid) / mid) * 10_000) / 100;
    if (Number.isFinite(minLow)) s.maxAdversePct = Math.round(((minLow - mid) / mid) * 10_000) / 100;
    if (s.closedAt !== null) s.durationMinutes = Math.round((s.closedAt - s.enteredAt) / 60_000);
  }
  return s;
}
