import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { parseAiText } from "@/lib/ai/schema";
import { allowedPrices, validateAiOutput } from "@/lib/ai/validate";
import { analyzeCandidates, type SignalPatch, type SignalStore } from "@/lib/scan/pipeline";
import { loadPrompt } from "@/lib/ai/prompt-loader";
import { parseFreeText } from "@/lib/free/schema";
import { readReviewNotes } from "@/lib/signals/review-notes";
import ReviewNotes from "@/components/ReviewNotes";
import type { AiClient } from "@/lib/ai/analyze";
import type { Candle } from "@/lib/candles/types";
import type { Candidate } from "@/lib/detectors/types";
import { computeRR } from "@/lib/detectors/levels";
import { fromCloses, zigzag } from "./helpers";

const cand = (): Candidate => ({
  strategy: "A", strategyName: "Pullback", zoneKind: "OB",
  entryLow: 98, entryHigh: 100, stopLoss: 95,
  conditionsMet: ["هيكل صاعد"], conditionsMissing: [],
  confirmation: { tf: "1h", ok: true, detail: "ok" }, baseConfidence: "NORMAL",
  symbol: "AAAUSDT", timeframe: "4h", candleCloseTime: 1_700_000_000_000, price: 101,
  targets: [105, 110, 115], rr: computeRR(98, 100, 95, 110), rvol: 1.8, distFromSupportPct: 3, reducedRisk: false,
  levels: { supports: [95, 98], resistances: [105, 110, 115], ema50: 99, ema200: 90, atr: 2 },
});
const base = {
  verdict: "BUY_ZONE", confidence: 78, entry_low: 98, entry_high: 100, stop_loss: 95, t1: 105, t2: 110, t3: 115,
  rr: 2.75, conditions_met: ["a"], conditions_missing: [], reasoning: "سبب", invalidation: "كسر 95", wait_for: "",
};
const json = (o: Record<string, unknown> = {}) => JSON.stringify({ ...base, ...o });
const scripted = (text: string): AiClient => ({ complete: async () => ({ text, tokensIn: 10, tokensOut: 5 }) });

describe("item 2: evidence / concerns in CODE_REVIEW output", () => {
  it("old replies without the fields still parse, with empty defaults", () => {
    expect(parseAiText(json())).toMatchObject({ evidence: [], concerns: [] });
  });
  it("new replies keep both fields", () => {
    const r = parseAiText(json({ evidence: ["RVOL 1.8", "السعر فوق EMA200"], concerns: ["قرب مقاومة"] }));
    expect(r.evidence).toEqual(["RVOL 1.8", "السعر فوق EMA200"]);
    expect(r.concerns).toEqual(["قرب مقاومة"]);
  });
  it("rejects more than 4 evidence items and non-string items", () => {
    expect(() => parseAiText(json({ evidence: ["1", "2", "3", "4", "5"] }))).toThrow();
    expect(() => parseAiText(json({ concerns: [1] }))).toThrow();
  });
  it("accepts exactly 4 evidence items", () => {
    expect(parseAiText(json({ evidence: ["1", "2", "3", "4"] })).evidence).toHaveLength(4);
  });
  it("the validator passes them through and they never decide acceptance", () => {
    const withNotes = validateAiOutput(parseAiText(json({ evidence: ["x"], concerns: ["y"] })), cand(), 2);
    const without = validateAiOutput(parseAiText(json()), cand(), 2);
    expect(withNotes).toMatchObject({ ok: true, signal: { evidence: ["x"], concerns: ["y"] } });
    expect(without).toMatchObject({ ok: true, signal: { evidence: [], concerns: [] } });
    // Prices written inside evidence are not prices: a bad price still rejects, whatever the notes say.
    const bad = validateAiOutput(parseAiText(json({ t3: 130, evidence: ["t3=130 مسموح"] })), cand(), 2);
    expect(bad.ok).toBe(false);
  });
  it("evidence text never widens allowed_prices", () => {
    expect(allowedPrices(cand())).not.toContain(130);
  });
});

describe("item 2: persistence in ai_json", () => {
  const prompt = loadPrompt("v2");
  const candles: Candle[] = fromCloses(zigzag(260, 100, 0.001), { rangePct: 0.01 });
  const run = async (text: string) => {
    const patches: SignalPatch[] = [];
    const store: SignalStore = {
      claim: async () => 1, complete: async (_id, p) => { patches.push(p); }, release: async () => {},
      todayCalls: async () => 0, addUsage: async () => {},
    };
    await analyzeCandidates([{ candidate: cand(), c4h: candles, c1h: [] }], {
      store, ai: scripted(text), model: "m", prompt, regime: { state: "BULL", reducedRisk: false }, minRr: 2, dailyCap: 40,
    });
    return patches[0]!;
  };
  it("stores evidence and concerns inside ai_json", async () => {
    const p = await run(json({ evidence: ["RVOL 1.8"], concerns: ["مقاومة قريبة"] }));
    expect(p.status).toBe("PENDING");
    expect(readReviewNotes(p.aiJson)).toEqual({ evidence: ["RVOL 1.8"], concerns: ["مقاومة قريبة"] });
  });
  it("an old-style reply stores fine and reads back empty", async () => {
    const p = await run(json());
    expect(p.status).toBe("PENDING");
    expect(readReviewNotes(p.aiJson)).toEqual({ evidence: [], concerns: [] });
  });
  it("a rejected signal keeps its notes too", async () => {
    const p = await run(json({ t3: 130, evidence: ["e"] }));
    expect(p.status).toBe("REJECTED");
    expect(readReviewNotes(p.aiJson).evidence).toEqual(["e"]);
  });
});

describe("item 2: FREE mode shares the same shape", () => {
  it("FREE replies carry evidence/concerns that the shared reader understands", () => {
    const r = parseFreeText(JSON.stringify({ verdict: "NO_TRADE", confidence: 30, reasoning: "لا إعداد", evidence: ["e1"], concerns: ["c1"] }));
    expect(readReviewNotes(r)).toEqual({ evidence: ["e1"], concerns: ["c1"] });
  });
});

describe("readReviewNotes", () => {
  it("never throws on missing or malformed data", () => {
    for (const v of [null, undefined, 5, "x", [], {}, { evidence: "no", concerns: 3 }, { evidence: [1, null, "  ", "ok"] }]) {
      expect(() => readReviewNotes(v)).not.toThrow();
    }
    expect(readReviewNotes({ evidence: [1, null, "  ", " ok "] })).toEqual({ evidence: ["ok"], concerns: [] });
  });
  it("caps what is displayed", () => {
    const many = ["1", "2", "3", "4", "5", "6"];
    expect(readReviewNotes({ evidence: many, concerns: many })).toEqual({ evidence: many.slice(0, 4), concerns: many.slice(0, 4) });
  });
});

describe("ReviewNotes component", () => {
  it("renders nothing when both lists are empty (old signals)", () => {
    expect(renderToStaticMarkup(<ReviewNotes evidence={[]} concerns={[]} />)).toBe("");
  });
  it("renders each list under its own heading", () => {
    const html = renderToStaticMarkup(<ReviewNotes evidence={["RVOL 1.8"]} concerns={["مقاومة قريبة"]} />);
    expect(html).toContain("الأدلة المعتمدة");
    expect(html).toContain("RVOL 1.8");
    expect(html).toContain("مخاوف");
    expect(html).toContain("مقاومة قريبة");
  });
  it("omits the heading of an empty list", () => {
    const html = renderToStaticMarkup(<ReviewNotes evidence={["e"]} concerns={[]} />);
    expect(html).toContain("الأدلة المعتمدة");
    expect(html).not.toContain("مخاوف");
  });
});

describe("prompt v2 documents the new fields", () => {
  it("asks for evidence and concerns and keeps the reviewer framing", () => {
    const p = loadPrompt("v2");
    expect(p.system).toContain("evidence");
    expect(p.system).toContain("concerns");
    expect(p.system).toContain("allowed_prices");
  });
  it("v1 is untouched", () => {
    expect(loadPrompt("v1").system).not.toContain("evidence");
  });
});