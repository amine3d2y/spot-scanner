import { describe, expect, it } from "vitest";
import { parseFreeAiText } from "@/lib/free/schema";
import { freeModePolicy } from "@/lib/free/policy";
import { validateFreeOutput } from "@/lib/free/validate";
import { buildFreeAnchors } from "@/lib/free/anchors";
import { toStoredFreeStrategy } from "@/lib/free/strategy-map";
import { loadFreePrompt } from "@/lib/free/prompt-loader";
import type { Candle } from "@/lib/candles/types";

const H = 3_600_000;
const candles: Candle[] = Array.from({ length: 240 }, (_, i) => {
  const close = 100 + i * 0.08 + Math.sin(i / 4) * 0.4;
  return { openTime: i * 4 * H, closeTime: (i + 1) * 4 * H - 1, open: close - 0.1, high: close + 1, low: close - 1, close, volume: 1000 + i, quoteVolume: 1e6 };
});
const anchors = buildFreeAnchors(candles);
const last = candles.at(-1)!;
const previous = candles.at(-2)!;
const valid = (over: Record<string, unknown> = {}) => parseFreeAiText(JSON.stringify({
  verdict: "BUY_ZONE", strategy: "PULLBACK", confidence: 80,
  entry_low: last.low, entry_high: last.close, stop_loss: previous.low,
  t1: null, t2: null, t3: null, rr: null,
  reasoning: "إعداد اختباري من أسعار الشموع.", ...over,
}));

describe("FREE schema", () => {
  it("leaves recheck optional for the scheduler setting to supply", () => {
    const x = parseFreeAiText(JSON.stringify({
      verdict:"WATCH", strategy:"OTHER", confidence:40,
      entry_low:null, entry_high:null, stop_loss:null, t1:null, t2:null, t3:null, rr:null, reasoning:"انتظار",
    }));
    expect(x.recheck_after_candles).toBeUndefined();
    expect(x.wake_conditions).toEqual([]);
  });
  it("parses escaped braces inside strings", () => {
    expect(parseFreeAiText(JSON.stringify({ ...valid(), reasoning:"منطقة {مراقبة}" })).reasoning).toContain("{مراقبة}");
  });
});

describe("FREE prompt loader", () => {
  it("loads free-v1 without using the CODE_REVIEW vN loader", () => {
    const prompt = loadFreePrompt("free-v1");
    expect(prompt.version).toBe("free-v1");
    expect(prompt.marketSnapshot).toBe(true);
    expect(prompt.system).toContain("أعد JSON فقط");
  });
  it("rejects path traversal", () => expect(() => loadFreePrompt("../secret")).toThrow());
});

describe("FREE strategy mapping", () => {
  it.each([
    ["PULLBACK","A"],["SWEEP","B"],["BREAKOUT_RETEST","C"],
    ["REVERSAL","D"],["BOUNCE","E"],["OTHER","X"],
  ] as const)("maps %s to database enum %s", (from,to) => expect(toStoredFreeStrategy(from)).toBe(to));
});

describe("FREE policy", () => {
  it("allows all categories in BULL/NEUTRAL", () => expect(freeModePolicy("BULL").allowedStrategies).toContain("PULLBACK"));
  it("limits BEAR to SWEEP, REVERSAL and BOUNCE", () => expect(freeModePolicy("BEAR").allowedStrategies).toEqual(["SWEEP", "REVERSAL", "BOUNCE"]));
  it("blocks RISKY", () => expect(freeModePolicy("RISKY").newSignals).toBe(false));
});

describe("FREE anchors and validation", () => {
  it("excludes bullish FVGs after a later candle fully fills them", () => {
    const series: Candle[] = Array.from({ length: 240 }, (_, i) => {
      const close = 100 + i;
      return { openTime:i*4*H, closeTime:(i+1)*4*H-1, open:close-0.2, high:close+1, low:close-1, close, volume:1000, quoteVolume:1e6 };
    });
    series[202] = { ...series[202]!, low: series[200]!.high + 4, close: series[200]!.high + 5, open: series[200]!.high + 4.5 };
    const unfilled = buildFreeAnchors(series);
    expect(unfilled.activeZones.some(z => z.kind === "FVG" && z.low === series[200]!.high)).toBe(true);
    series[210] = { ...series[210]!, low: series[200]!.high - 0.1 };
    const filled = buildFreeAnchors(series);
    expect(filled.activeZones.some(z => z.kind === "FVG" && z.low === series[200]!.high)).toBe(false);
  });
  it("builds structural anchors from closed candles", () => {
    expect(anchors.values.length).toBeGreaterThan(0);
    expect(anchors.atr).toBeGreaterThan(0);
  });
  it("accepts a valid BUY_ZONE and creates missing targets in code", () => {
    const r = validateFreeOutput(valid(), { regime:"BULL", anchors, candles, minRr:1 });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.signal.targetsSource).toBe("CODE");
      expect(r.signal.t1).toBeGreaterThan(r.signal.entryHigh!);
      expect(r.signal.t2).toBeGreaterThan(r.signal.t1!);
      expect(r.signal.t3).toBeGreaterThan(r.signal.t2!);
      expect(r.signal.rr).toBeGreaterThanOrEqual(1);
    }
  });
  it("rejects when the recomputed RR is below the configured minimum", () => {
    const r = validateFreeOutput(valid(), { regime:"BULL", anchors, candles, minRr:10_000 });
    expect(r).toMatchObject({ ok:false, reason:expect.stringContaining("أقل من الحد") });
  });
  it("rejects invented entry price", () => {
    const r = validateFreeOutput(valid({ entry_low:999999 }), { regime:"BULL", anchors, candles, minRr:1 });
    expect(r.ok).toBe(false);
  });
  it("rejects stop above entry", () => {
    const r = validateFreeOutput(valid({ stop_loss:last.high }), { regime:"BULL", anchors, candles, minRr:1 });
    expect(r.ok).toBe(false);
  });
  it("does not reject NO_TRADE with OTHER in BEAR", () => {
    const r = validateFreeOutput(valid({
      verdict:"NO_TRADE", strategy:"OTHER", entry_low:null, entry_high:null, stop_loss:null,
      t1:null, t2:null, t3:null, rr:null,
    }), { regime:"BEAR", anchors, candles, minRr:1 });
    expect(r.ok).toBe(true);
  });
  it("rejects disallowed BUY_ZONE PULLBACK in BEAR", () => {
    const r = validateFreeOutput(valid({ strategy:"PULLBACK" }), { regime:"BEAR", anchors, candles, minRr:1 });
    expect(r.ok).toBe(false);
  });
  it("caps BEAR REVERSAL confidence", () => {
    const r = validateFreeOutput(valid({ strategy:"REVERSAL", confidence:95, verdict:"WATCH" }), { regime:"BEAR", anchors, candles, minRr:1 });
    expect(r.ok && r.signal.confidence).toBeLessThanOrEqual(65);
  });
});
