import { validateAiOutput } from "../ai/validate";
import { analyzeCandidate, type AiClient, type RegimeInfo } from "../ai/analyze";
import { renderChartPng } from "../ai/chart-image";
import { buildMarketSnapshot } from "../ai/market-snapshot";
import type { LoadedPrompt } from "../ai/prompt-loader";
import type { Candle } from "../candles/types";
import type { Candidate } from "../detectors/types";
import type { ValidatedSignal } from "../ai/validate";

export type SignalStatus = "PENDING" | "NO_TRADE" | "REJECTED";

export interface SignalPatch {
  status: SignalStatus;
  verdict?: "BUY_ZONE" | "WATCH" | "NO_TRADE" | null;
  entryLow?: number | null; entryHigh?: number | null; stopLoss?: number | null;
  t1?: number | null; t2?: number | null; t3?: number | null;
  rr?: number | null; confidence?: number | null;
  conditionsMet?: string[]; conditionsMissing?: string[];
  reasoning?: string; invalidation?: string; waitFor?: string;
  rejectReason?: string | null;
  aiJson?: Record<string, unknown> | null;
}

/** Persistence seam (Postgres in production, in-memory in tests). */
export interface SignalStore {
  /** Reserve the (symbol, 4h, candle, strategy) slot. null => already analysed on this candle. */
  claim(c: Candidate, meta: { regimeState: string; reducedRisk: boolean; promptVersion: string; model: string }): Promise<number | null>;
  complete(id: number, patch: SignalPatch): Promise<void>;
  /** Give the slot back (transient failure: nothing useful was stored). */
  release(id: number): Promise<void>;
  todayCalls(): Promise<number>;
  addUsage(calls: number, tokensIn: number, tokensOut: number): Promise<void>;
}

export interface PipelineDeps {
  store: SignalStore;
  ai: AiClient;
  model: string;
  prompt: LoadedPrompt;
  regime: RegimeInfo;
  minRr: number;
  dailyCap: number;
  /** Called after a BUY_ZONE/WATCH signal is stored. Errors are swallowed: notifications never break a scan. */
  onSignal?: (info: { id: number; candidate: Candidate; signal: ValidatedSignal }) => Promise<void>;
}

export interface PipelineItem { candidate: Candidate; c4h: Candle[]; c1h: Candle[] }

export interface PipelineSummary {
  analyzed: number; ok: number; noTrade: number; rejected: number;
  duplicates: number; capped: number; errors: number; aiCalls: number;
}

/** Best candidates first, so a tight daily cap is spent on the strongest setups. */
export function rankCandidates<T extends { candidate: Candidate }>(items: T[]): T[] {
  return [...items].sort((a, b) => b.candidate.rvol - a.candidate.rvol || b.candidate.rr - a.candidate.rr);
}

export async function analyzeCandidates(items: PipelineItem[], d: PipelineDeps): Promise<PipelineSummary> {
  const s: PipelineSummary = { analyzed: 0, ok: 0, noTrade: 0, rejected: 0, duplicates: 0, capped: 0, errors: 0, aiCalls: 0 };
  let used = await d.store.todayCalls();

  for (const { candidate: c, c4h, c1h } of rankCandidates(items)) {
    if (used >= d.dailyCap) { s.capped++; continue; }
    const id = await d.store.claim(c, {
      regimeState: d.regime.state, reducedRisk: d.regime.reducedRisk, promptVersion: d.prompt.version, model: d.model,
    });
    if (id === null) { s.duplicates++; continue; }

    try {
      const png = renderChartPng(c4h, c);
      const snapshot = d.prompt.marketSnapshot ? buildMarketSnapshot(c4h, c1h) : undefined;
      const r = await analyzeCandidate(d.ai, d.model, d.prompt, c, d.regime, png, 2, snapshot);
      used += r.attempts; s.aiCalls += r.attempts; s.analyzed++;
      await d.store.addUsage(r.attempts, r.tokensIn, r.tokensOut);

      const v = validateAiOutput(r.output, c, d.minRr);
      const aiJson = { ...r.output, _attempts: r.attempts } as Record<string, unknown>;
      if (!v.ok) {
        s.rejected++;
        await d.store.complete(id, { status: "REJECTED", rejectReason: v.reason, aiJson, verdict: r.output.verdict, confidence: r.output.confidence, reasoning: r.output.reasoning });
        continue;
      }
      const g = v.signal;
      if (g.verdict === "NO_TRADE") s.noTrade++; else s.ok++;
      await d.store.complete(id, {
        status: g.verdict === "NO_TRADE" ? "NO_TRADE" : "PENDING",
        verdict: g.verdict, confidence: g.confidence,
        entryLow: g.entryLow, entryHigh: g.entryHigh, stopLoss: g.stopLoss, t1: g.t1, t2: g.t2, t3: g.t3, rr: g.rr,
        conditionsMet: g.conditionsMet, conditionsMissing: g.conditionsMissing,
        reasoning: g.reasoning, invalidation: g.invalidation, waitFor: g.waitFor, aiJson,
      });
      if (g.verdict !== "NO_TRADE" && d.onSignal) {
        try { await d.onSignal({ id, candidate: c, signal: g }); } catch (err) { console.error("[scan] onSignal failed:", err instanceof Error ? err.message : err); }
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      s.errors++;
      // An unusable reply after retries is a real (paid) result: keep it as REJECTED. Network/API errors: release the slot.
      if (msg.startsWith("رد النموذج غير صالح")) {
        used += 2; s.aiCalls += 2; s.rejected++;
        await d.store.addUsage(2, 0, 0);
        await d.store.complete(id, { status: "REJECTED", rejectReason: msg });
      } else {
        await d.store.release(id);
      }
    }
  }
  return s;
}
