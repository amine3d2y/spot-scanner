import { describe, expect, it } from "vitest";
import { parseFreeAiText } from "@/lib/free/schema";
import { freeModePolicy } from "@/lib/free/policy";
import { validateFreeOutput } from "@/lib/free/validate";
import { buildFreeAnchors } from "@/lib/free/anchors";
import type { Candle } from "@/lib/candles/types";

const H = 3_600_000;
const candles: Candle[] = Array.from({ length: 240 }, (_, i) => {
  const close = 100 + i * 0.08 + Math.sin(i / 4) * 0.4;
  return { openTime: i * 4 * H, closeTime: (i + 1) * 4 * H - 1, open: close - 0.1, high: close + 1, low: close - 1, close, volume: 1000 + i, quoteVolume: 1e6 };
});
const valid = (over: Record<string, unknown> = {}) => parseFreeAiText(JSON.stringify({
  verdict: "BUY_ZONE", strategy: "PULLBACK", confidence: 80, entry_low: 117.5, entry_high: 118,
  stop_loss: 116.8, t1: 119, t2: 120, t3: 121, rr: null,
  reasoning: "إعداد افتراضي للاختبار من شموع اصطناعية.", ...over,
}));

describe("FREE schema", () => {
  it("defaults missing recheck and wake fields", () => {
    const x = parseFreeAiText(JSON.stringify({ verdict:"WATCH", strategy:"OTHER", confidence:40, entry_low:null, entry_high:null, stop_loss:null, t1:null, t2:null, t3:null, rr:null, reasoning:"انتظار", }));
    expect(x.recheck_after_candles).toBe(2);
    expect(x.wake_conditions).toEqual([]);
  });
});

describe("FREE policy", () => {
  it("allows all categories in BULL/NEUTRAL", () => expect(freeModePolicy("BULL").allowedStrategies).toContain("PULLBACK"));
  it("limits BEAR to SWEEP, REVERSAL and BOUNCE", () => expect(freeModePolicy("BEAR").allowedStrategies).toEqual(["SWEEP", "REVERSAL", "BOUNCE"]));
  it("blocks RISKY", () => expect(freeModePolicy("RISKY").newSignals).toBe(false));
});

describe("FREE anchors and validation", () => {
  const anchors = buildFreeAnchors(candles);
  const exact = anchors.values.find(v => v > 117 && v < 120) ?? candles.at(-10)!.close;
  const close = candles.at(-1)!.close;
  const near = (n: number) => anchors.values.find(v => Math.abs(v - n) < 1.5) ?? n;
  const make = (o: Record<string, unknown> = {}) => {
    const e1 = near(close - 2), e2 = near(close - 1), sl = near(close - 4);
    const t1 = near(close + 1), t2 = near(close + 3), t3 = near(close + 5);
    return valid({ entry_low:e1, entry_high:Math.max(e2,e1+0.01), stop_loss:sl, t1, t2, t3, ...o });
  };
  it("builds structural anchors from closed candles", () => {
    expect(anchors.values.length).toBeGreaterThan(0);
    expect(anchors.atr).toBeGreaterThan(0);
  });
  it("rejects invented entry price", () => {
    const out = make({ entry_low: 999999 });
    const r = validateFreeOutput(out, { regime:"BULL", anchors, candles, minRr:1, maxRiskPct:0.2 });
    expect(r.ok).toBe(false);
  });
  it("rejects stop above entry", () => {
    const out = make({ stop_loss: candles.at(-1)!.high });
    const r = validateFreeOutput(out, { regime:"BULL", anchors, candles, minRr:1, maxRiskPct:0.2 });
    expect(r.ok).toBe(false);
  });
  it("rejects disallowed PULLBACK in BEAR", () => {
    const r = validateFreeOutput(valid({ strategy:"PULLBACK" }), { regime:"BEAR", anchors, candles, minRr:1, maxRiskPct:0.2 });
    expect(r.ok).toBe(false);
  });
  it("caps BEAR REVERSAL confidence", () => {
    const r = validateFreeOutput(valid({ strategy:"REVERSAL", confidence:95, verdict:"WATCH" }), { regime:"BEAR", anchors, candles, minRr:1, maxRiskPct:0.2 });
    expect(r.ok && r.signal.confidence).toBeLessThanOrEqual(65);
  });
});
