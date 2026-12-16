import type { Candle } from "../candles/types";

/**
 * Pure outcome evaluation. The whole history is replayed from closed candles after the signal's
 * candle, so the result is deterministic and idempotent (no incremental state to corrupt).
 *
 * Conventions (all conservative):
 *  - Entry happens per `exec.fillModel`:
 *      MID   = a candle trades down to the zone midpoint or below (a limit buy at the midpoint fills; the
 *              default for new evaluations, because R is measured from the midpoint);
 *      TOUCH = a candle trades into any part of the zone (the legacy, optimistic model, kept for comparison).
 *    On the entry candle only the stop is checked (targets are checked from the next candle), because the
 *    intra-candle order is unknown.
 *  - If one candle touches both the stop and a target, the stop is assumed to come first.
 *  - R is measured from the entry-zone midpoint (same convention as computeRR).
 *  - The position is split in 3 equal parts that exit at T1/T2/T3; parts still open exit at the stop (-1R)
 *    or, on expiry, at the last close.
 *  - Not entered and price hits the stop first => INVALIDATED; hits T1 first => MISSED. Both close as EXPIRED.
 *  - Costs: each of the 3 parts pays fee+slippage on entry and on its exit (targets, stop and expiry mark-to-market):
 *    net R of a part = (exit*(1-c) - mid*(1+c)) / (mid - stop), c = (feePct + slippagePct) / 100 (percent -> fraction).
 *    The R denominator stays nominal (mid - stop), so a stop exit is slightly worse than -1R.
 */
export type FillModel = "MID" | "TOUCH";
export interface ExecOptions {
  fillModel: FillModel;
  /** Percent per side, e.g. 0.1 = 0.1%. */
  feePct: number;
  /** Percent per side, e.g. 0.05 = 0.05%. */
  slippagePct: number;
}
/** The pre-fix behaviour (touch entry, no costs). Used as the default of the pure function and as the comparison baseline. */
export const LEGACY_EXEC: ExecOptions = { fillModel: "TOUCH", feePct: 0, slippagePct: 0 };
export const isLegacyExec = (e: ExecOptions) => e.fillModel === "TOUCH" && e.feePct === 0 && e.slippagePct === 0;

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
  /** Execution model this result was computed with. */
  fillModel: FillModel;
  /** Total cost per side in percent (fee + slippage). */
  costPct: number;
}

export function evaluateSignal(
  sig: TrackedSignal, candles: Candle[], now: number, expiryDays: number, exec: ExecOptions = LEGACY_EXEC,
): OutcomeState {
  const { entryLow: eL, entryHigh: eH, stopLoss: sl } = sig;
  const mid = (eL + eH) / 2;
  const R = mid - sl;
  const targets = [sig.t1, sig.t2, sig.t3];
  const costPct = exec.feePct + exec.slippagePct;
  const cost = costPct / 100;
  /** Net R of one part that exits at price p (entry at the midpoint). With no costs this is (p - mid) / R. */
  const rOf = (p: number) => (p * (1 - cost) - mid * (1 + cost)) / R;
  const rStop = rOf(sl); // exactly -1 when there are no costs
  const expiresAt = sig.createdAt + expiryDays * 86_400_000;

  const s: OutcomeState = {
    status: "PENDING", enteredAt: null, hitT1: null, hitT2: null, hitT3: null, hitSl: null,
    firstEvent: null, closedAt: null, durationMinutes: null, maxFavorablePct: null, maxAdversePct: null,
    rResult: null, lastCheckedCandle: null, fillModel: exec.fillModel, costPct: Math.round(costPct * 1e6) / 1e6,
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
    for (let i = 0; i < 3; i++) sum += hits[i] !== null ? rOf(targets[i]!) : rStop;
    return sum / 3;
  };

  const future = candles.filter((c) => c.closeTime > sig.candleCloseTime).sort((a, b) => a.closeTime - b.closeTime);
  for (const c of future) {
    if (c.closeTime > expiresAt) break;
    s.lastCheckedCandle = c.closeTime;
    lastClose = c.close;

    if (s.enteredAt === null) {
      const touches = exec.fillModel === "MID" ? c.low <= mid : c.low <= eH && c.high >= eL;
      if (touches) {
        s.enteredAt = c.closeTime; s.status = "OPEN";
        minLow = c.low;
        if (c.low <= sl) { s.hitSl = c.closeTime; s.firstEvent = "SL"; close("LOST", c.closeTime, "SL", rStop); break; }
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
