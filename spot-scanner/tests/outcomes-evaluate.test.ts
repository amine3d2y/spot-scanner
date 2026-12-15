import { describe, expect, it } from "vitest";
import { evaluateSignal, type TrackedSignal } from "@/lib/outcomes/evaluate";
import type { Candle } from "@/lib/candles/types";

const M15 = 15 * 60_000;
const T0 = Date.UTC(2026, 0, 1, 8, 0, 0);
const sig: TrackedSignal = { createdAt: T0 + 20_000, candleCloseTime: T0 - 1, entryLow: 98, entryHigh: 100, stopLoss: 95, t1: 105, t2: 110, t3: 115 };
// mid = 99, R = 4  => T1 = 1.5R, T2 = 2.75R, T3 = 4R

/** candle i closes at T0 + (i+1)*15m - 1 */
const k = (i: number, low: number, high: number, close = (low + high) / 2): Candle => ({
  openTime: T0 + i * M15, open: close, high, low, close, volume: 1, quoteVolume: 1, closeTime: T0 + (i + 1) * M15 - 1,
});
const NOW = T0 + 3 * 86_400_000;
const ev = (c: Candle[], now = NOW) => evaluateSignal(sig, c, now, 7);

describe("evaluateSignal", () => {
  it("stays PENDING while price is away from the zone", () => {
    const r = ev([k(0, 101, 103), k(1, 102, 104)]);
    expect(r.status).toBe("PENDING");
    expect(r.enteredAt).toBeNull();
    expect(r.lastCheckedCandle).toBe(k(1, 0, 0).closeTime);
  });
  it("opens when a candle trades into the zone", () => {
    const r = ev([k(0, 101, 103), k(1, 99, 102)]);
    expect(r.status).toBe("OPEN");
    expect(r.enteredAt).toBe(k(1, 0, 0).closeTime);
  });
  it("ignores candles before or at the signal candle", () => {
    const old = { ...k(0, 90, 120), closeTime: sig.candleCloseTime };
    expect(ev([old]).status).toBe("PENDING");
  });
  it("targets hit in order: T1 then T2, still OPEN", () => {
    const r = ev([k(0, 99, 101), k(1, 100, 106), k(2, 104, 111)]);
    expect(r.status).toBe("OPEN");
    expect(r.hitT1).toBe(k(1, 0, 0).closeTime);
    expect(r.hitT2).toBe(k(2, 0, 0).closeTime);
    expect(r.hitT3).toBeNull();
    expect(r.firstEvent).toBe("T1");
  });
  it("all targets => WON with the average R of the three exits", () => {
    const r = ev([k(0, 99, 101), k(1, 100, 116)]);
    expect(r.status).toBe("WON");
    expect(r.firstEvent).toBe("T1"); // first event chronologically; all three hit on the same candle
    expect(r.hitT3).not.toBeNull();
    expect(r.rResult).toBeCloseTo((1.5 + 2.75 + 4) / 3, 3);
    expect(r.durationMinutes).toBe(15);
  });
  it("stop after entry => LOST at -1R", () => {
    const r = ev([k(0, 99, 101), k(1, 94, 99)]);
    expect(r.status).toBe("LOST");
    expect(r.rResult).toBe(-1);
    expect(r.firstEvent).toBe("SL");
  });
  it("a candle that touches both stop and target counts as the stop (conservative)", () => {
    const r = ev([k(0, 99, 101), k(1, 94, 106)]);
    expect(r.status).toBe("LOST");
    expect(r.hitT1).toBeNull();
  });
  it("the entry candle cannot hit targets, only the stop", () => {
    const r = ev([k(0, 99, 112)]);
    expect(r.status).toBe("OPEN");
    expect(r.hitT1).toBeNull();
    expect(ev([k(0, 94, 112)]).status).toBe("LOST");
  });
  it("T1 then stop: partial win (1/3 at 1.5R, 2/3 at -1R => negative) is LOST; T1+T2 then stop is WON", () => {
    const a = ev([k(0, 99, 101), k(1, 100, 106), k(2, 94, 100)]);
    expect(a.rResult).toBeCloseTo((1.5 - 1 - 1) / 3, 3);
    expect(a.status).toBe("LOST");
    expect(a.firstEvent).toBe("T1");
    const b = ev([k(0, 99, 101), k(1, 100, 111), k(2, 94, 100)]);
    expect(b.rResult).toBeCloseTo((1.5 + 2.75 - 1) / 3, 3);
    expect(b.status).toBe("WON");
  });
  it("price runs to T1 without entering => MISSED (expired)", () => {
    const r = ev([k(0, 101, 103), k(1, 103, 106)]);
    expect(r.status).toBe("EXPIRED");
    expect(r.firstEvent).toBe("MISSED");
    expect(r.rResult).toBeNull();
  });
  it("price breaks the stop without entering => INVALIDATED", () => {
    const r = ev([k(0, 101, 103), k(1, 93, 94)]);
    expect(r.status).toBe("EXPIRED");
    expect(r.firstEvent).toBe("INVALIDATED");
  });
  it("expires after N days; entered positions are marked to market", () => {
    const entered = [k(0, 99, 101), k(1, 100, 106), k(2, 101, 104, 103)];
    const late = T0 + 8 * 86_400_000;
    const r = ev(entered, late);
    expect(r.status).toBe("EXPIRED");
    // T1 hit (1.5R) + two parts at last close 103 => (103-99)/4 = 1R
    expect(r.rResult).toBeCloseTo((1.5 + 1 + 1) / 3, 3);
    expect(r.firstEvent).toBe("T1");
  });
  it("expiry without entry has no R", () => {
    const r = ev([k(0, 101, 103)], T0 + 8 * 86_400_000);
    expect(r.status).toBe("EXPIRED");
    expect(r.firstEvent).toBe("EXPIRED");
    expect(r.rResult).toBeNull();
  });
  it("ignores candles after the expiry moment", () => {
    const after = { ...k(0, 99, 101), closeTime: sig.createdAt + 8 * 86_400_000 };
    expect(ev([after], T0 + 9 * 86_400_000).enteredAt).toBeNull();
  });
  it("tracks max favorable / adverse excursion from the entry midpoint", () => {
    const r = ev([k(0, 97, 101), k(1, 96, 108)]);
    expect(r.maxFavorablePct).toBeCloseTo(((108 - 99) / 99) * 100, 1);
    expect(r.maxAdversePct).toBeCloseTo(((96 - 99) / 99) * 100, 1);
  });
  it("is deterministic when replayed with the same candles", () => {
    const c = [k(0, 99, 101), k(1, 100, 106)];
    expect(ev(c)).toEqual(ev(c));
  });
});
