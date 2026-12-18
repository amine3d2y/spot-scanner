import { and, eq, inArray } from "drizzle-orm";
import type { AiClient } from "../ai/analyze";
import { resolveAi } from "../ai/provider";
import { getBinance } from "../binance";
import type { BinanceClient } from "../binance/client";
import { getUniverse } from "../binance/universe";
import { lastClosed4hBoundary } from "../candles/closed";
import type { Candle } from "../candles/types";
import { getDb } from "../db/client";
import { scanRuns, signals } from "../db/schema";
import { getAlertDeps, notifyNewSignal, type NewSignalInfo } from "../alerts/notify";
import type { AnyDb } from "../db/types";
import { getEnv } from "../env";
import { getLatestRegime } from "../regime/service";
import { getSettings } from "../settings";
import { SCAN_CONCURRENCY_MAX, SCAN_TOP_N_MAX } from "../settings-schema";
import { analyzeFreeBatch, type FreeDeps, type FreeItem, type FreeSignalStore, type FreeSummary, type FreeSymbolResult } from "./pipeline";
import { prefilterSymbol, type PrefilterLevel, type PrefilterReason } from "./prefilter";
import { freeModePolicy } from "./policy";
import { loadFreePrompt } from "./prompt";
import { decideSchedule, loadWatch, nextReviewCloseTime, pruneWatch, upsertWatch, type WatchRow } from "./schedule";
import { createFreeDbStore } from "./store";

const MIN_CANDLES = 210;
const clampInt = (n: number, max: number) => Math.min(Math.max(Math.floor(n) || 1, 1), max);

/** Counters stored in scan_runs.free_stats for every FREE_4H run. */
export interface FreeScanStats {
  universe: number;
  fetched: number;
  fetchFailed: number;
  /** Fewer than 210 closed 4H candles, or the newest closed candle is not the current one. */
  noData: number;
  /** Skipped: a FREE signal for the symbol is still PENDING/OPEN. */
  activeSignal: number;
  /** Skipped by the schedule (next review in the future and no wake condition met). */
  scheduleSkipped: number;
  /** Of those analysed: because the review date arrived / because a wake condition fired / first time seen. */
  due: number; woken: number; fresh: number;
  prefilter: Record<PrefilterReason, number>;
  queued: number;
  analyzed: number; ok: number; noTrade: number; rejected: number;
  duplicates: number; capped: number; errors: number;
  aiCalls: number; tokensIn: number; tokensOut: number;
  watchPruned: number;
}

export const emptyFreeStats = (): FreeScanStats => ({
  universe: 0, fetched: 0, fetchFailed: 0, noData: 0, activeSignal: 0, scheduleSkipped: 0, due: 0, woken: 0, fresh: 0,
  prefilter: { FREEFALL: 0, DEAD_VOLUME: 0, FAR_FROM_SUPPORT: 0 },
  queued: 0, analyzed: 0, ok: 0, noTrade: 0, rejected: 0, duplicates: 0, capped: 0, errors: 0,
  aiCalls: 0, tokensIn: 0, tokensOut: 0, watchPruned: 0,
});

export interface FreeQueueItem { symbol: string; c4h: Candle[]; rvol: number; distFromSupportPct: number }

export interface PlanInput {
  symbols: Array<{ symbol: string; c4h: Candle[] }>;
  /** Symbols with a FREE signal in PENDING/OPEN. */
  active: ReadonlySet<string>;
  watch: ReadonlyMap<string, WatchRow>;
  level: PrefilterLevel;
  /** closeTime of the 4H candle that just closed. */
  expectedCloseTime: number;
}

/**
 * Pure decision step, in the order the plan requires:
 *  1) active FREE signal -> skip; 2) schedule (ai_watch + wake conditions) -> skip; 3) prefilter -> skip.
 * What is left is returned unranked. No I/O and no model call.
 */
export function planFreeScan(i: PlanInput): { queue: FreeQueueItem[]; stats: Pick<FreeScanStats, "noData" | "activeSignal" | "scheduleSkipped" | "due" | "woken" | "fresh" | "prefilter"> } {
  const stats = { noData: 0, activeSignal: 0, scheduleSkipped: 0, due: 0, woken: 0, fresh: 0, prefilter: { FREEFALL: 0, DEAD_VOLUME: 0, FAR_FROM_SUPPORT: 0 } as Record<PrefilterReason, number> };
  const queue: FreeQueueItem[] = [];
  for (const { symbol, c4h } of i.symbols) {
    if (c4h.length < MIN_CANDLES || c4h[c4h.length - 1]!.closeTime !== i.expectedCloseTime) { stats.noData++; continue; }
    if (i.active.has(symbol)) { stats.activeSignal++; continue; }
    const d = decideSchedule(i.watch.get(symbol) ?? null, c4h, i.expectedCloseTime);
    if (!d.analyze) { stats.scheduleSkipped++; continue; }
    const p = prefilterSymbol(c4h, i.level);
    if (p.skip) { stats.prefilter[p.skip]++; continue; }
    if (d.why === "DUE") stats.due++; else if (d.why === "WOKEN") stats.woken++; else stats.fresh++;
    queue.push({ symbol, c4h, rvol: p.rvol, distFromSupportPct: p.distFromSupportPct });
  }
  return { queue, stats };
}

/** Highest RVOL first, then the closest to a support: a tight daily cap is spent on the best-looking symbols. */
export function rankFreeQueue<T extends { rvol: number; distFromSupportPct: number }>(q: T[]): T[] {
  const r = (x: number) => (Number.isFinite(x) ? x : -1);
  return [...q].sort((a, b) => r(b.rvol) - r(a.rvol) || a.distFromSupportPct - b.distFromSupportPct);
}

/** Symbols that already carry a FREE signal under tracking: not re-analysed until it is resolved or expires. */
export async function loadActiveFreeSymbols(db: AnyDb): Promise<Set<string>> {
  const rows = await db.selectDistinct({ symbol: signals.symbol }).from(signals)
    .where(and(eq(signals.mode, "FREE"), inArray(signals.status, ["PENDING", "OPEN"])));
  return new Set(rows.map((r) => r.symbol));
}

/** True when this 4H candle already has a finished (OK) or still-running FREE scan. SKIPPED/FAILED runs are retried. */
export async function hasFreeScanForBoundary(db: AnyDb, boundary: Date): Promise<boolean> {
  const done = await db.select({ id: scanRuns.id }).from(scanRuns)
    .where(and(eq(scanRuns.kind, "FREE_4H"), eq(scanRuns.candleCloseTime, boundary), inArray(scanRuns.status, ["OK", "RUNNING"])))
    .limit(1);
  return done.length > 0;
}

/** At most `concurrency` calls in flight; results keep the order of `items`; a failure yields null instead of stopping the rest. */
async function mapLimit<T, R>(items: T[], concurrency: number, fn: (x: T) => Promise<R>, onError: (x: T, e: unknown) => void): Promise<Array<R | null>> {
  const out: Array<R | null> = items.map(() => null);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try { out[i] = await fn(items[i]!); } catch (e) { onError(items[i]!, e); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return out;
}

export interface FreeScanOptions {
  ai?: AiClient; client?: BinanceClient; store?: FreeSignalStore;
  /** Overrides the default alert wiring (NEW_SIGNAL with the same thresholds as CODE_REVIEW). Tests pass their own. */
  onSignal?: FreeDeps["onSignal"];
}

/**
 * NEW_SIGNAL alert for a stored FREE signal: same thresholds, cooldown and 1H-confirmation lines as CODE_REVIEW, and one
 * merged "اتفاق الوضعين" alert when CODE_REVIEW already found a BUY_ZONE for the symbol (see findAgreement).
 */
export function freeSignalAlert(db: AnyDb, regimeState: string): NonNullable<FreeDeps["onSignal"]> {
  return async ({ id, symbol, signal: g }) => {
    if (g.entryLow === null || g.entryHigh === null || g.stopLoss === null || g.t1 === null || g.t2 === null || g.t3 === null) return;
    // The 1H confirmation was stored with the signal (code_levels.confirmation), so the alert can show it.
    const [row] = await db.select({ codeLevels: signals.codeLevels }).from(signals).where(eq(signals.id, id));
    const info: NewSignalInfo = {
      id, verdict: g.verdict, symbol, strategy: g.dbStrategy ?? "X", strategyName: g.strategyName, confidence: g.confidence,
      rr: g.rr, entryLow: g.entryLow, entryHigh: g.entryHigh, stopLoss: g.stopLoss, t1: g.t1, t2: g.t2, t3: g.t3,
      regimeState, codeLevels: row?.codeLevels ?? undefined, mode: "FREE",
    };
    await notifyNewSignal(await getAlertDeps(), info);
  };
}

/** Wraps a store to total the tokens of this run (the DB only keeps per-day totals). */
function tallyStore(inner: FreeSignalStore, t: { tokensIn: number; tokensOut: number }): FreeSignalStore {
  return { ...inner, addUsage: async (calls, tin, tout) => { t.tokensIn += tin; t.tokensOut += tout; await inner.addUsage(calls, tin, tout); } };
}

/**
 * FREE mode, once per 4H close (after the CODE_REVIEW scan): universe -> schedule -> prefilter -> rank -> model, within the
 * FREE daily cap. Disabled (freeModeEnabled=false) => returns at once and writes nothing.
 */
export async function runFreeScan4h(opts: FreeScanOptions = {}) {
  const db = getDb();
  const settings = await getSettings();
  if (!settings.freeModeEnabled) return { skipped: "disabled" as const };

  const boundary = new Date(lastClosed4hBoundary());
  const expectedCloseTime = boundary.getTime() - 1;
  const [run] = await db.insert(scanRuns).values({ kind: "FREE_4H", candleCloseTime: boundary }).returning();
  const stats = emptyFreeStats();
  const finish = (status: "OK" | "FAILED" | "SKIPPED", extra: Partial<typeof scanRuns.$inferInsert> = {}) =>
    db.update(scanRuns).set({ finishedAt: new Date(), status, freeStats: stats as unknown as Record<string, unknown>, ...extra }).where(eq(scanRuns.id, run!.id));

  try {
    const env = getEnv();
    const resolved = opts.ai ? null : resolveAi(env);
    if (!opts.ai && !resolved) {
      await finish("SKIPPED", { error: "اضبط ANTHROPIC_API_KEY+ANTHROPIC_MODEL أو GEMINI_API_KEY+GEMINI_MODEL" });
      return { skipped: "no-ai-config" as const };
    }
    const regime = await getLatestRegime();
    if (!regime) { await finish("SKIPPED", { error: "لا توجد حالة سوق محسوبة بعد" }); return { skipped: "no-regime" as const }; }
    const policy = freeModePolicy(regime.state);
    if (!policy.newSignals) { await finish("SKIPPED", { error: `حالة السوق ${regime.state}: لا إشارات جديدة` }); return { skipped: "regime" as const }; }

    const client = opts.client ?? getBinance();
    const universe = await getUniverse(client, { minQuoteVolume: settings.minQuoteVolume });
    const symbols = universe.symbols.slice(0, clampInt(settings.scanTopN, SCAN_TOP_N_MAX)).map((s) => s.symbol);
    const concurrency = clampInt(settings.scanConcurrency, SCAN_CONCURRENCY_MAX);
    stats.universe = universe.symbols.length;

    // Same limits as the CODE_REVIEW scan (250 x 4h, 100 x 1h): the client cache serves what that scan already loaded.
    const previousLimit = client.setMaxConcurrent(concurrency);
    const fetched = await mapLimit(symbols, concurrency, async (symbol) => ({ symbol, c4h: await client.getClosedKlines(symbol, "4h", 250) }),
      (symbol, e) => { stats.fetchFailed++; console.warn(`[free-4h] ${symbol} failed:`, e instanceof Error ? e.message : e); },
    ).finally(() => client.setMaxConcurrent(previousLimit));
    const loaded = fetched.filter((x): x is { symbol: string; c4h: Candle[] } => x !== null);
    stats.fetched = loaded.length;

    const [active, watch] = await Promise.all([loadActiveFreeSymbols(db), loadWatch(db)]);
    const { queue, stats: planned } = planFreeScan({
      symbols: loaded, active, watch, level: settings.prefilterLevel as PrefilterLevel, expectedCloseTime,
    });
    Object.assign(stats, planned);
    stats.watchPruned = await pruneWatch(db, symbols);

    const ranked = rankFreeQueue(queue);
    stats.queued = ranked.length;
    // Stored before the AI phase, so coverage is known even if that phase fails.
    await db.update(scanRuns).set({
      symbolsPassed: universe.symbols.length, symbolsScanned: loaded.length, symbolsFailed: stats.fetchFailed,
      candidates: ranked.length, freeStats: stats as unknown as Record<string, unknown>,
    }).where(eq(scanRuns.id, run!.id));

    // 1H candles are needed only by symbols that really go to the model.
    const withC1h = await mapLimit(ranked, concurrency, async (q) => ({ symbol: q.symbol, c4h: q.c4h, c1h: await client.getClosedKlines(q.symbol, "1h", 100) } as FreeItem),
      (q, e) => { stats.fetchFailed++; console.warn(`[free-4h] ${q.symbol} 1h failed:`, e instanceof Error ? e.message : e); },
    );
    const items = withC1h.filter((x): x is FreeItem => x !== null);

    const tally = { tokensIn: 0, tokensOut: 0 };
    const store = tallyStore(opts.store ?? createFreeDbStore(), tally);
    const model = resolved?.model ?? env.ANTHROPIC_MODEL ?? env.GEMINI_MODEL ?? "";
    const onResult = async (r: FreeSymbolResult) => {
      // Every real analysis (also NO_TRADE and REJECTED) decides when the symbol is looked at next.
      if (r.status !== "PENDING" && r.status !== "NO_TRADE" && r.status !== "REJECTED") return;
      if (r.candleCloseTime === null) return;
      const recheck = r.recheckAfterCandles ?? settings.freeDefaultRecheckCandles;
      await upsertWatch(db, {
        symbol: r.symbol, lastAnalyzedCloseTime: r.candleCloseTime, nextReviewCloseTime: nextReviewCloseTime(r.candleCloseTime, recheck),
        wakeConditions: r.wakeConditions ?? [], lastReason: r.note ?? null,
      });
    };
    const { summary } = await analyzeFreeBatch(items, {
      store, ai: opts.ai ?? resolved!.client, model, prompt: loadFreePrompt(),
      regime: { state: regime.state, reducedRisk: policy.reducedRisk },
      minRr: settings.minRr, dailyCap: settings.freeDailyAiCap, chartBars: settings.freeChartBars,
      defaultRecheckCandles: settings.freeDefaultRecheckCandles, maxRecheckCandles: settings.freeMaxRecheckCandles,
      onResult,
      onSignal: opts.onSignal ?? freeSignalAlert(db, regime.state),
    });
    applySummary(stats, summary, tally);
    await finish("OK", { symbolsScanned: loaded.length, candidates: ranked.length, aiCalls: summary.aiCalls });
    return { scanned: loaded.length, queued: ranked.length, summary, stats };
  } catch (e) {
    await finish("FAILED", { error: e instanceof Error ? e.message : String(e) });
    throw e;
  }
}

function applySummary(stats: FreeScanStats, s: FreeSummary, t: { tokensIn: number; tokensOut: number }) {
  stats.analyzed = s.analyzed; stats.ok = s.ok; stats.noTrade = s.noTrade; stats.rejected = s.rejected;
  stats.duplicates = s.duplicates; stats.capped = s.capped; stats.errors = s.errors;
  stats.aiCalls = s.aiCalls; stats.tokensIn = t.tokensIn; stats.tokensOut = t.tokensOut;
}
