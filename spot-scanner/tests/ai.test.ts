import { describe, expect, it } from "vitest";
import { parseAiText, extractJson } from "@/lib/ai/schema";
import { loadPrompt } from "@/lib/ai/prompt-loader";
import { allowedPrices, validateAiOutput, LOW_CONFIDENCE_CAP } from "@/lib/ai/validate";
import { analyzeCandidate, buildUserPayload, type AiClient } from "@/lib/ai/analyze";
import { renderChartPng } from "@/lib/ai/chart-image";
import { analyzeCandidates, rankCandidates, type SignalPatch, type SignalStore } from "@/lib/scan/pipeline";
import type { Candidate } from "@/lib/detectors/types";
import { computeRR } from "@/lib/detectors/levels";
import { fromCloses, zigzag } from "./helpers";

const cand = (over: Partial<Candidate> = {}): Candidate => ({
  strategy: "A", strategyName: "Pullback", zoneKind: "OB",
  entryLow: 98, entryHigh: 100, stopLoss: 95,
  conditionsMet: ["هيكل صاعد"], conditionsMissing: [],
  confirmation: { tf: "1h", ok: true, detail: "ok" }, baseConfidence: "NORMAL",
  symbol: "AAAUSDT", timeframe: "4h", candleCloseTime: 1_700_000_000_000, price: 101,
  targets: [105, 110, 115], rr: computeRR(98, 100, 95, 110), rvol: 1.8, distFromSupportPct: 3, reducedRisk: false,
  levels: { supports: [95, 98], resistances: [105, 110, 115], ema50: 99, ema200: 90, atr: 2 },
  ...over,
});
const goodJson = (o: Record<string, unknown> = {}) => JSON.stringify({
  verdict: "BUY_ZONE", confidence: 78, entry_low: 98, entry_high: 100, stop_loss: 95, t1: 105, t2: 110, t3: 115,
  rr: 2.75, conditions_met: ["a"], conditions_missing: [], reasoning: "سبب", invalidation: "كسر 95", wait_for: "", ...o,
});

describe("schema / extractJson", () => {
  it("parses a clean reply", () => expect(parseAiText(goodJson()).verdict).toBe("BUY_ZONE"));
  it("handles markdown fences and chatter", () => {
    expect(parseAiText("إليك الرد:\n```json\n" + goodJson() + "\n```\nانتهى").confidence).toBe(78);
  });
  it("is not fooled by braces inside strings", () => {
    expect(extractJson('{"a":"x}y","b":1} tail')).toEqual({ a: "x}y", b: 1 });
  });
  it("rejects bad enums, out-of-range confidence and missing reasoning", () => {
    expect(() => parseAiText(goodJson({ verdict: "BUY" }))).toThrow();
    expect(() => parseAiText(goodJson({ confidence: 120 }))).toThrow();
    expect(() => parseAiText(goodJson({ reasoning: "" }))).toThrow();
  });
  it("throws when there is no JSON", () => expect(() => parseAiText("لا شيء")).toThrow());
});

describe("prompt loader", () => {
  it("loads v1 with its meta", () => {
    const p = loadPrompt("v1");
    expect(p.version).toBe("v1");
    expect(p.system).toContain("allowed_prices");
  });
  it("rejects path tricks", () => expect(() => loadPrompt("../x")).toThrow());
});

describe("validateAiOutput", () => {
  const run = (o: Record<string, unknown>, c = cand(), minRr = 2) => validateAiOutput(parseAiText(goodJson(o)), c, minRr);

  it("accepts a clean answer and recomputes RR in code", () => {
    const r = run({ rr: 2.9 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.signal.rr).toBeCloseTo(computeRR(98, 100, 95, 110), 8);
  });
  it("rejects a price that was not sent", () => {
    const r = run({ t3: 130 });
    expect(r).toEqual({ ok: false, reason: expect.stringContaining("t3") });
  });
  it("tolerates tiny rounding but not 1%", () => {
    expect(run({ entry_low: 98.05 }).ok).toBe(true);
    expect(run({ entry_low: 99.1 }).ok).toBe(false);
  });
  it("rejects stop not below entry", () => expect(run({ stop_loss: 98 }).ok).toBe(false));
  it("rejects non-ascending targets", () => expect(run({ t1: 110, t2: 105 }).ok).toBe(false));
  it("rejects when the model's RR disagrees with the code", () => {
    const r = run({ rr: 5 });
    expect(r).toEqual({ ok: false, reason: expect.stringContaining("RR") });
  });
  it("rejects when recomputed RR is under the minimum", () => expect(run({}, cand(), 4).ok).toBe(false));
  it("rejects an entry zone far above the current price", () => {
    expect(run({}, cand({ price: 90 })).ok).toBe(false);
  });
  it("rejects an entry zone far below the current price", () => {
    expect(run({}, cand({ price: 140 })).ok).toBe(false);
  });
  it("rejects missing prices on BUY_ZONE", () => expect(run({ t2: null }).ok).toBe(false));
  it("NO_TRADE needs no prices and clears them", () => {
    const r = run({ verdict: "NO_TRADE", entry_low: null, entry_high: null, stop_loss: null, t1: null, t2: null, t3: null, rr: null });
    expect(r.ok && r.signal.entryLow).toBeNull();
  });
  it("caps confidence for scenario D", () => {
    const r = run({ confidence: 95 }, cand({ strategy: "D", baseConfidence: "LOW" }));
    expect(r.ok && r.signal.confidence).toBe(LOW_CONFIDENCE_CAP);
  });
  it("allowedPrices is sorted and unique", () => {
    const a = allowedPrices(cand());
    expect(a).toEqual([...new Set(a)].sort((x, y) => x - y));
    expect(a).toContain(110);
  });
});

const png = Buffer.from("png");
function scripted(...replies: string[]): AiClient & { calls: number } {
  let i = 0;
  const c = { calls: 0, async complete() { c.calls++; return { text: replies[Math.min(i++, replies.length - 1)]!, tokensIn: 10, tokensOut: 5 }; } };
  return c;
}
const prompt = { version: "v1", schemaVersion: 1, system: "sys" };
const regime = { state: "BULL", reducedRisk: false };

describe("analyzeCandidate", () => {
  it("returns on the first valid reply", async () => {
    const ai = scripted(goodJson());
    const r = await analyzeCandidate(ai, "m", prompt, cand(), regime, png);
    expect(r.attempts).toBe(1);
    expect(r.tokensIn).toBe(10);
  });
  it("retries once after malformed output and sums tokens", async () => {
    const ai = scripted("ليس JSON", goodJson());
    const r = await analyzeCandidate(ai, "m", prompt, cand(), regime, png);
    expect(r.attempts).toBe(2);
    expect(r.tokensIn).toBe(20);
  });
  it("gives up after the attempts", async () => {
    await expect(analyzeCandidate(scripted("x", "y"), "m", prompt, cand(), regime, png)).rejects.toThrow(/رد النموذج غير صالح/);
  });
  it("payload carries the allowed price list", () => {
    expect(buildUserPayload(cand(), regime).allowed_prices).toContain(105);
  });
});

describe("renderChartPng", () => {
  it("produces a real PNG", () => {
    const candles = fromCloses(zigzag(260, 100, 0.001), { rangePct: 0.01 });
    const out = renderChartPng(candles, cand({ price: candles.at(-1)!.close }));
    expect([...out.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(out.length).toBeGreaterThan(2000);
  });
});

function memoryStore(startCalls = 0) {
  const rows = new Map<number, { key: string; patch?: SignalPatch }>();
  let nextId = 1, calls = startCalls, tokens = 0;
  const store: SignalStore = {
    async claim(c) {
      const key = `${c.symbol}|${c.candleCloseTime}|${c.strategy}`;
      if ([...rows.values()].some((r) => r.key === key)) return null;
      rows.set(nextId, { key }); return nextId++;
    },
    async complete(id, patch) { rows.get(id)!.patch = patch; },
    async release(id) { rows.delete(id); },
    async todayCalls() { return calls; },
    async addUsage(n, tin) { calls += n; tokens += tin; },
  };
  return { store, rows, get calls() { return calls; }, get tokens() { return tokens; } };
}
const deps = (m: ReturnType<typeof memoryStore>, ai: AiClient, over = {}) => ({
  store: m.store, ai, model: "m", prompt, regime, minRr: 2, dailyCap: 40, ...over,
});
const candles = fromCloses(zigzag(260, 100, 0.001), { rangePct: 0.01 });
const item = (o: Partial<Candidate> = {}) => ({ candidate: cand(o), c4h: candles });

describe("analyzeCandidates (pipeline)", () => {
  it("stores a valid signal as PENDING", async () => {
    const m = memoryStore();
    const s = await analyzeCandidates([item()], deps(m, scripted(goodJson())));
    expect(s).toMatchObject({ analyzed: 1, ok: 1, rejected: 0 });
    expect([...m.rows.values()][0]!.patch).toMatchObject({ status: "PENDING", verdict: "BUY_ZONE" });
  });
  it("keeps a validator-rejected candidate with its reason", async () => {
    const m = memoryStore();
    const s = await analyzeCandidates([item()], deps(m, scripted(goodJson({ t3: 130 }))));
    expect(s.rejected).toBe(1);
    expect([...m.rows.values()][0]!.patch).toMatchObject({ status: "REJECTED", rejectReason: expect.stringContaining("t3") });
  });
  it("stores NO_TRADE", async () => {
    const m = memoryStore();
    await analyzeCandidates([item()], deps(m, scripted(goodJson({ verdict: "NO_TRADE", entry_low: null, entry_high: null, stop_loss: null, t1: null, t2: null, t3: null, rr: null }))));
    expect([...m.rows.values()][0]!.patch!.status).toBe("NO_TRADE");
  });
  it("never analyses the same candle twice", async () => {
    const m = memoryStore();
    const ai = scripted(goodJson());
    await analyzeCandidates([item()], deps(m, ai));
    const s = await analyzeCandidates([item()], deps(m, ai));
    expect(s.duplicates).toBe(1);
    expect(ai.calls).toBe(1);
  });
  it("stops at the daily cap and spends it on the best candidates", async () => {
    const m = memoryStore(39);
    const ai = scripted(goodJson());
    const s = await analyzeCandidates([item({ symbol: "LOWUSDT", rvol: 1.1 }), item({ symbol: "HIGHUSDT", rvol: 4 })], deps(m, ai));
    expect(s.analyzed).toBe(1);
    expect(s.capped).toBe(1);
    expect([...m.rows.values()].map((r) => r.key)[0]).toContain("HIGHUSDT");
  });
  it("counts retries against the cap and the usage", async () => {
    const m = memoryStore();
    await analyzeCandidates([item()], deps(m, scripted("bad", goodJson())));
    expect(m.calls).toBe(2);
  });
  it("releases the slot when the API itself fails, so it can be retried", async () => {
    const m = memoryStore();
    const failing: AiClient = { async complete() { throw new Error("network down"); } };
    const s = await analyzeCandidates([item()], deps(m, failing));
    expect(s.errors).toBe(1);
    expect(m.rows.size).toBe(0);
  });
  it("keeps a REJECTED row when output stays malformed", async () => {
    const m = memoryStore();
    const s = await analyzeCandidates([item()], deps(m, scripted("x", "y")));
    expect(s.rejected).toBe(1);
    expect([...m.rows.values()][0]!.patch!.status).toBe("REJECTED");
  });
  it("calls onSignal for stored signals only, and survives it throwing", async () => {
    const m = memoryStore();
    const seen: number[] = [];
    await analyzeCandidates([item()], deps(m, scripted(goodJson()), { onSignal: async ({ id }: { id: number }) => { seen.push(id); throw new Error("telegram down"); } }));
    expect(seen).toEqual([1]);
    expect([...m.rows.values()][0]!.patch!.status).toBe("PENDING");
    const m2 = memoryStore();
    const nt = goodJson({ verdict: "NO_TRADE", entry_low: null, entry_high: null, stop_loss: null, t1: null, t2: null, t3: null, rr: null });
    await analyzeCandidates([item()], deps(m2, scripted(nt), { onSignal: async ({ id }: { id: number }) => { seen.push(id + 100); } }));
    expect(seen).toEqual([1]);
  });
  it("rankCandidates orders by rvol then rr", () => {
    const r = rankCandidates([item({ rvol: 1, rr: 5 }), item({ rvol: 3, rr: 2 }), item({ rvol: 3, rr: 4 })]);
    expect(r.map((x) => [x.candidate.rvol, x.candidate.rr])).toEqual([[3, 4], [3, 2], [1, 5]]);
  });
});
