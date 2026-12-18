import type { AiClient } from "../ai/analyze";
import { renderFreeChartPng } from "../ai/chart-image-free";
import type { LoadedPrompt } from "../ai/prompt-loader";
import { dropUnclosed } from "../candles/closed";
import type { Candle } from "../candles/types";
import { confirmBullish1h } from "../detectors/confirm";
import type { RegimeStateName } from "../regime/types";
import { computeFreeAnchors, type FreeAnchorSet } from "./anchors";
import { buildFreePayload } from "./payload";
import { freeModePolicy } from "./policy";
import { parseFreeText, sanitizeWakeConditions, type FreeAiOutput, type FreeDbStrategy, type WakeCondition } from "./schema";
import { normalizeRecheck, validateFreeOutput, type FreeValidatedSignal } from "./validate";

export type FreeSignalStatus = "PENDING" | "NO_TRADE" | "REJECTED";

export interface FreeSignalPatch {
  status: FreeSignalStatus;
  verdict?: "BUY_ZONE" | "WATCH" | "NO_TRADE" | null;
  /** Replaces the placeholder strategy (X) given at claim time. */
  strategy?: FreeDbStrategy | null;
  strategyName?: string | null;
  entryLow?: number | null; entryHigh?: number | null; stopLoss?: number | null;
  t1?: number | null; t2?: number | null; t3?: number | null;
  rr?: number | null; confidence?: number | null;
  conditionsMet?: string[]; conditionsMissing?: string[];
  reasoning?: string; invalidation?: string; waitFor?: string;
  rejectReason?: string | null;
  aiJson?: Record<string, unknown> | null;
  codeLevels?: Record<string, unknown> | null;
}

export interface FreeClaimMeta {
  symbol: string;
  candleCloseTime: number;
  regimeState: string;
  reducedRisk: boolean;
  promptVersion: string;
  model: string;
  rvol: number;
  distFromSupportPct: number;
  codeLevels: Record<string, unknown>;
}

/** Persistence seam (Postgres in production via free/store.ts, in-memory in tests). Always mode = FREE. */
export interface FreeSignalStore {
  /** Reserve the (symbol, 4h, candle) slot for FREE mode. null => this candle was already analysed. */
  claim(meta: FreeClaimMeta): Promise<number | null>;
  complete(id: number, patch: FreeSignalPatch): Promise<void>;
  /** Give the slot back (transient failure: nothing useful was stored). */
  release(id: number): Promise<void>;
  /** FREE calls made today (separate budget from CODE_REVIEW). */
  todayCalls(): Promise<number>;
  addUsage(calls: number, tokensIn: number, tokensOut: number): Promise<void>;
}

export interface FreeDeps {
  store: FreeSignalStore;
  ai: AiClient;
  model: string;
  prompt: LoadedPrompt;
  regime: { state: RegimeStateName; reducedRisk: boolean };
  minRr: number;
  dailyCap: number;
  chartBars: number;
  defaultRecheckCandles: number;
  maxRecheckCandles: number;
  /** Default false: the image never shows levels. */
  drawLevelsInFreeImage?: boolean;
  now?: number;
  /** Called right after each symbol has been handled (also on failures). Errors are swallowed: bookkeeping never breaks a scan. */
  onResult?: (r: FreeSymbolResult) => Promise<void>;
  /** Called after a BUY_ZONE/WATCH signal is stored. Errors are swallowed: notifications never break a scan. */
  onSignal?: (info: { id: number; symbol: string; signal: FreeValidatedSignal }) => Promise<void>;
}

export interface FreeItem { symbol: string; c4h: Candle[]; c1h: Candle[] }

export type FreeSymbolStatus = "PENDING" | "NO_TRADE" | "REJECTED" | "DUPLICATE" | "CAPPED" | "SKIPPED" | "ERROR";

export interface FreeSymbolResult {
  symbol: string;
  status: FreeSymbolStatus;
  candleCloseTime: number | null;
  signalId?: number;
  reason?: string;
  /** Short text for ai_watch.last_reason: the reject reason, or the start of the model's reasoning. */
  note?: string;
  verdict?: FreeAiOutput["verdict"];
  /** Present whenever the model's reply could be read (also REJECTED): feeds ai_watch scheduling (9C). */
  recheckAfterCandles?: number;
  wakeConditions?: WakeCondition[];
  aiCalls: number;
}

export interface FreeSummary {
  analyzed: number; ok: number; noTrade: number; rejected: number;
  duplicates: number; capped: number; skipped: number; errors: number; aiCalls: number;
}

const MIN_CANDLES = 210;
const shortNote = (t: string) => (t.length > 200 ? `${t.slice(0, 197)}...` : t);

interface FreeAnalysis { output: FreeAiOutput; tokensIn: number; tokensOut: number; attempts: number; rawText: string }

/** One call; on malformed/invalid JSON, one retry that quotes the error back to the model. */
export async function analyzeFree(
  ai: AiClient, model: string, prompt: LoadedPrompt, payload: unknown, imagePng: Buffer, maxAttempts = 2,
): Promise<FreeAnalysis> {
  const base = `حلّل هذه العملة بنفسك وأجب بـ JSON فقط.\n${JSON.stringify(payload)}`;
  let userText = base, tokensIn = 0, tokensOut = 0, lastErr = "";
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const res = await ai.complete({ model, system: prompt.system, userText, imagePng, maxTokens: 1800 });
    tokensIn += res.tokensIn; tokensOut += res.tokensOut;
    try {
      return { output: parseFreeText(res.text), tokensIn, tokensOut, attempts: attempt, rawText: res.text };
    } catch (e) {
      lastErr = e instanceof Error ? e.message : String(e);
      userText = `${base}\n\nردّك السابق لم يكن JSON صالحاً (${lastErr}). أعد الرد بـ JSON واحد مطابق للصيغة فقط.`;
    }
  }
  throw new Error(`رد النموذج غير صالح بعد ${maxAttempts} محاولات: ${lastErr}`);
}

/** The code-side facts stored beside the signal (signals.code_levels), in the shape the UI already reads. */
function buildCodeLevels(a: FreeAnchorSet, c1h: Candle[], s: FreeValidatedSignal, symbol: string, reducedRisk: boolean): Record<string, unknown> {
  const mid = s.entryLow !== null && s.entryHigh !== null ? (s.entryLow + s.entryHigh) / 2 : null;
  // Informational 1H confirmation at the middle of the model's entry zone (never sent to the model, never a gate here).
  const confirmation = mid !== null ? confirmBullish1h(c1h, mid) : undefined;
  const levels = [...a.anchors.levels];
  return {
    mode: "FREE", symbol, timeframe: "4h", candleCloseTime: a.closeTime, price: a.price,
    strategy: s.dbStrategy, strategyName: s.strategyName, strategyLabel: s.strategyLabel,
    entryLow: s.entryLow, entryHigh: s.entryHigh, stopLoss: s.stopLoss,
    targets: s.t1 !== null ? [s.t1, s.t2, s.t3] : null, targetsSource: s.targetsSource,
    rr: s.rr, rvol: a.rvol, distFromSupportPct: a.distFromSupportPct, reducedRisk,
    conditionsMet: s.conditionsMet, conditionsMissing: s.conditionsMissing,
    confirmation,
    levels: {
      supports: levels.filter((l) => l <= a.price).sort((x, y) => y - x).slice(0, 4),
      resistances: levels.filter((l) => l > a.price).sort((x, y) => x - y).slice(0, 4),
      ema50: a.anchors.ema50, ema200: a.anchors.ema200, atr: a.atr,
    },
    evidence: s.evidence, concerns: s.concerns,
  };
}

/** Full FREE flow for ONE symbol: closed candles -> anchors -> image + payload -> model -> code validation -> store. */
export async function analyzeFreeSymbol(item: FreeItem, d: FreeDeps, budget: { used: number }): Promise<FreeSymbolResult> {
  const { symbol } = item;
  const policy = freeModePolicy(d.regime.state);
  if (!policy.newSignals) return { symbol, status: "SKIPPED", candleCloseTime: null, reason: "حالة السوق لا تسمح بإشارات جديدة", aiCalls: 0 };

  // Last line of defence: only closed candles ever reach the model or the validator.
  const now = d.now ?? Date.now();
  const c4h = dropUnclosed(item.c4h, now), c1h = dropUnclosed(item.c1h, now);
  if (c4h.length < MIN_CANDLES) return { symbol, status: "SKIPPED", candleCloseTime: null, reason: `بيانات 4H غير كافية (${c4h.length})`, aiCalls: 0 };

  if (budget.used >= d.dailyCap) return { symbol, status: "CAPPED", candleCloseTime: null, aiCalls: 0 };

  const a = computeFreeAnchors(c4h);
  const out = (r: Omit<FreeSymbolResult, "symbol" | "candleCloseTime">): FreeSymbolResult => ({ symbol, candleCloseTime: a.closeTime, ...r });

  const id = await d.store.claim({
    symbol, candleCloseTime: a.closeTime, regimeState: d.regime.state, reducedRisk: policy.reducedRisk,
    promptVersion: d.prompt.version, model: d.model, rvol: a.rvol, distFromSupportPct: a.distFromSupportPct,
    codeLevels: { mode: "FREE", anchors: a.anchors, price: a.price },
  });
  if (id === null) return out({ status: "DUPLICATE", aiCalls: 0 });

  try {
    const png = renderFreeChartPng(c4h, d.chartBars, { drawLevelsInFreeImage: d.drawLevelsInFreeImage, levels: a.anchors.levels });
    const payload = buildFreePayload({
      symbol, c4h, c1h, regime: { state: d.regime.state, reducedRisk: policy.reducedRisk },
      allowedStrategies: policy.allowedStrategies, anchors: a.anchors, minRr: d.minRr,
    });
    const r = await analyzeFree(d.ai, d.model, d.prompt, payload, png, 2);
    budget.used += r.attempts;
    await d.store.addUsage(r.attempts, r.tokensIn, r.tokensOut);

    const recheck = normalizeRecheck(r.output.recheck_after_candles, d.defaultRecheckCandles, d.maxRecheckCandles);
    const wake = sanitizeWakeConditions(r.output.wake_conditions, a.price);
    const aiJson = { ...r.output, _attempts: r.attempts, _prompt: d.prompt.version } as Record<string, unknown>;

    const v = validateFreeOutput(r.output, {
      c4h, price: a.price, atr: a.atr, anchorPrices: a.prices, regimeState: d.regime.state, policy,
      minRr: d.minRr, defaultRecheckCandles: d.defaultRecheckCandles, maxRecheckCandles: d.maxRecheckCandles,
    });
    if (!v.ok) {
      await d.store.complete(id, {
        status: "REJECTED", rejectReason: v.reason, aiJson, verdict: r.output.verdict, confidence: r.output.confidence, reasoning: r.output.reasoning,
      });
      return out({ status: "REJECTED", signalId: id, reason: v.reason, note: shortNote(`مرفوض: ${v.reason}`), verdict: r.output.verdict, recheckAfterCandles: recheck, wakeConditions: wake, aiCalls: r.attempts });
    }

    const g = v.signal;
    await d.store.complete(id, {
      status: g.verdict === "NO_TRADE" ? "NO_TRADE" : "PENDING",
      verdict: g.verdict, strategy: g.dbStrategy, strategyName: g.strategyName, confidence: g.confidence,
      entryLow: g.entryLow, entryHigh: g.entryHigh, stopLoss: g.stopLoss, t1: g.t1, t2: g.t2, t3: g.t3, rr: g.rr,
      conditionsMet: g.conditionsMet, conditionsMissing: g.conditionsMissing,
      reasoning: g.reasoning, invalidation: g.invalidation, waitFor: g.waitFor,
      aiJson: { ...aiJson, _targets_source: g.targetsSource },
      codeLevels: buildCodeLevels(a, c1h, g, symbol, policy.reducedRisk),
    });
    if (g.verdict !== "NO_TRADE" && d.onSignal) {
      try { await d.onSignal({ id, symbol, signal: g }); } catch (err) { console.error("[free] onSignal failed:", err instanceof Error ? err.message : err); }
    }
    return out({
      status: g.verdict === "NO_TRADE" ? "NO_TRADE" : "PENDING", signalId: id, verdict: g.verdict, note: shortNote(g.reasoning),
      recheckAfterCandles: g.recheckAfterCandles, wakeConditions: g.wakeConditions, aiCalls: r.attempts,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // An unusable reply after retries is a real (paid) result: keep it as REJECTED. Network/API errors: release the slot.
    if (msg.startsWith("رد النموذج غير صالح")) {
      budget.used += 2;
      await d.store.addUsage(2, 0, 0);
      await d.store.complete(id, { status: "REJECTED", rejectReason: msg });
      return out({ status: "REJECTED", signalId: id, reason: msg, note: shortNote(msg), aiCalls: 2 });
    }
    await d.store.release(id);
    return out({ status: "ERROR", reason: msg, aiCalls: 0 });
  }
}

/** Runs the items in the given order (ranking and scheduling belong to 9C) until the FREE daily cap is spent. */
export async function analyzeFreeBatch(items: FreeItem[], d: FreeDeps): Promise<{ summary: FreeSummary; results: FreeSymbolResult[] }> {
  const s: FreeSummary = { analyzed: 0, ok: 0, noTrade: 0, rejected: 0, duplicates: 0, capped: 0, skipped: 0, errors: 0, aiCalls: 0 };
  const budget = { used: await d.store.todayCalls() };
  const results: FreeSymbolResult[] = [];
  for (const item of items) {
    const r = await analyzeFreeSymbol(item, d, budget);
    results.push(r);
    if (d.onResult) {
      try { await d.onResult(r); } catch (err) { console.error("[free] onResult failed:", err instanceof Error ? err.message : err); }
    }
    s.aiCalls += r.aiCalls;
    switch (r.status) {
      case "PENDING": s.analyzed++; s.ok++; break;
      case "NO_TRADE": s.analyzed++; s.noTrade++; break;
      case "REJECTED": s.analyzed++; s.rejected++; break;
      case "DUPLICATE": s.duplicates++; break;
      case "CAPPED": s.capped++; break;
      case "SKIPPED": s.skipped++; break;
      case "ERROR": s.errors++; break;
    }
  }
  return { summary: s, results };
}
