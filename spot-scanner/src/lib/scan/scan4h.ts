import { eq } from "drizzle-orm";
import type { AiClient } from "../ai/analyze";
import { resolveAi } from "../ai/provider";
import { loadPrompt } from "../ai/prompt-loader";
import { getBinance } from "../binance";
import type { BinanceClient } from "../binance/client";
import { getUniverse } from "../binance/universe";
import { lastClosed4hBoundary } from "../candles/closed";
import { getDb } from "../db/client";
import { scanRuns } from "../db/schema";
import { detectCandidates } from "../detectors";
import { getEnv } from "../env";
import { getLatestRegime } from "../regime/service";
import { regimePolicy } from "../regime/score";
import { getSettings } from "../settings";
import { SCAN_CONCURRENCY_MAX, SCAN_TOP_N_MAX } from "../settings-schema";
import { getAlertDeps, notifyNewSignal, type NewSignalInfo } from "../alerts/notify";
import { analyzeCandidates, type PipelineItem } from "./pipeline";
import { createDbStore } from "./store";

const clampInt = (n: number, max: number) => Math.min(Math.max(Math.floor(n) || 1, 1), max);

/**
 * Code-only phase: fetch closed candles and run the A/B/C/D detectors. No AI, no DB.
 * At most `concurrency` symbols are in progress (one kline request each at a time), so a large universe
 * never floods the shared client's queue. Results keep the order of `symbols`.
 */
export async function collectCandidates(
  client: Pick<BinanceClient, "getClosedKlines">, symbols: string[], policy: ReturnType<typeof regimePolicy>, minRr: number, concurrency = 10,
) {
  const perSymbol: PipelineItem[][] = symbols.map(() => []);
  let scanned = 0, failed = 0, next = 0;
  const worker = async () => {
    while (next < symbols.length) {
      const i = next++, symbol = symbols[i]!;
      try {
        const c4h = await client.getClosedKlines(symbol, "4h", 250);
        const c1h = await client.getClosedKlines(symbol, "1h", 100);
        perSymbol[i] = detectCandidates({ symbol, c4h, c1h, policy, minRr }).candidates.map((candidate) => ({ candidate, c4h, c1h }));
        scanned++;
      } catch (e) {
        // one failing symbol must not stop the scan
        failed++;
        console.warn(`[scan-4h] ${symbol} failed:`, e instanceof Error ? e.message : e);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, symbols.length) }, worker));
  return { items: perSymbol.flat(), scanned, failed };
}

export interface Scan4hOptions {
  ai?: AiClient; client?: BinanceClient;
  /**
   * When given, NEW_SIGNAL alerts are pushed here instead of being sent. The worker sends them after the FREE scan, so a
   * symbol both modes like gets ONE "اتفاق الوضعين" alert. The caller MUST flush the list (flushNewSignalAlerts).
   */
  deferAlerts?: NewSignalInfo[];
}

export async function runScan4h(opts: Scan4hOptions = {}) {
  const db = getDb();
  const boundary = new Date(lastClosed4hBoundary());
  const [run] = await db.insert(scanRuns).values({ kind: "4H", candleCloseTime: boundary }).returning();
  const finish = (status: "OK" | "FAILED" | "SKIPPED", extra: Partial<typeof scanRuns.$inferInsert> = {}) =>
    db.update(scanRuns).set({ finishedAt: new Date(), status, ...extra }).where(eq(scanRuns.id, run!.id));

  try {
    const env = getEnv();
    const resolved = opts.ai ? null : resolveAi(env);
    if (!opts.ai && !resolved) {
      await finish("SKIPPED", { error: "اضبط ANTHROPIC_API_KEY+ANTHROPIC_MODEL أو GEMINI_API_KEY+GEMINI_MODEL" });
      return { skipped: "no-ai-config" as const };
    }
    const regime = await getLatestRegime();
    if (!regime) { await finish("SKIPPED", { error: "لا توجد حالة سوق محسوبة بعد" }); return { skipped: "no-regime" as const }; }
    const policy = regimePolicy(regime.state);
    if (!policy.newSignals) { await finish("SKIPPED", { error: `حالة السوق ${regime.state}: لا إشارات جديدة` }); return { skipped: "regime" as const }; }

    const settings = await getSettings();
    const client = opts.client ?? getBinance();
    const universe = await getUniverse(client, { minQuoteVolume: settings.minQuoteVolume });
    const symbols = universe.symbols.slice(0, clampInt(settings.scanTopN, SCAN_TOP_N_MAX)).map((s) => s.symbol);
    const concurrency = clampInt(settings.scanConcurrency, SCAN_CONCURRENCY_MAX);
    // The client is shared with movers/outcomes: raise its limit for the fetch phase only.
    const previousLimit = client.setMaxConcurrent(concurrency);
    const { items, scanned, failed } = await collectCandidates(client, symbols, policy, settings.minRr, concurrency)
      .finally(() => client.setMaxConcurrent(previousLimit));
    // Stored before the AI phase, so coverage is known even if that phase fails.
    await db.update(scanRuns).set({
      symbolsPassed: universe.symbols.length, symbolsScanned: scanned, symbolsFailed: failed, candidates: items.length,
    }).where(eq(scanRuns.id, run!.id));

    const summary = await analyzeCandidates(items, {
      store: createDbStore(),
      ai: opts.ai ?? resolved!.client,
      model: resolved?.model ?? env.ANTHROPIC_MODEL ?? "",
      prompt: loadPrompt(env.PROMPT_VERSION),
      regime: { state: regime.state, reducedRisk: policy.reducedRisk },
      minRr: settings.minRr,
      dailyCap: settings.dailyAiCap,
      onSignal: async ({ id, candidate: c, signal: g }) => {
        if (g.entryLow === null || g.entryHigh === null || g.stopLoss === null || g.t1 === null || g.t2 === null || g.t3 === null) return;
        const info: NewSignalInfo = {
          id, verdict: g.verdict, symbol: c.symbol, strategy: c.strategy, strategyName: c.strategyName, confidence: g.confidence,
          rr: g.rr, entryLow: g.entryLow, entryHigh: g.entryHigh, stopLoss: g.stopLoss, t1: g.t1, t2: g.t2, t3: g.t3, regimeState: regime.state,
          codeLevels: c, mode: "CODE_REVIEW",
        };
        if (opts.deferAlerts) { opts.deferAlerts.push(info); return; }
        await notifyNewSignal(await getAlertDeps(), info);
      },
    });
    await finish("OK", { symbolsScanned: scanned, candidates: items.length, aiCalls: summary.aiCalls });
    return { scanned, candidates: items.length, summary };
  } catch (e) {
    await finish("FAILED", { error: e instanceof Error ? e.message : String(e) });
    throw e;
  }
}
