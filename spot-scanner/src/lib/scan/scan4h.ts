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
import { getAlertDeps, notifyNewSignal } from "../alerts/notify";
import { analyzeCandidates, type PipelineItem } from "./pipeline";
import { createDbStore } from "./store";

const SCAN_TOP_N = 150;

/** Code-only phase: fetch closed candles and run the A/B/C/D detectors. No AI, no DB. */
export async function collectCandidates(client: BinanceClient, symbols: string[], policy: ReturnType<typeof regimePolicy>, minRr: number) {
  const items: PipelineItem[] = [];
  let scanned = 0;
  await Promise.all(symbols.map(async (symbol) => {
    try {
      const [c4h, c1h] = await Promise.all([client.getClosedKlines(symbol, "4h", 250), client.getClosedKlines(symbol, "1h", 100)]);
      scanned++;
      for (const candidate of detectCandidates({ symbol, c4h, c1h, policy, minRr }).candidates) items.push({ candidate, c4h, c1h });
    } catch { /* one failing symbol must not stop the scan */ }
  }));
  return { items, scanned };
}

export interface Scan4hOptions { ai?: AiClient; client?: BinanceClient }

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
    const { items, scanned } = await collectCandidates(client, universe.symbols.slice(0, SCAN_TOP_N).map((s) => s.symbol), policy, settings.minRr);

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
        await notifyNewSignal(await getAlertDeps(), {
          id, verdict: g.verdict, symbol: c.symbol, strategy: c.strategy, strategyName: c.strategyName, confidence: g.confidence,
          rr: g.rr, entryLow: g.entryLow, entryHigh: g.entryHigh, stopLoss: g.stopLoss, t1: g.t1, t2: g.t2, t3: g.t3, regimeState: regime.state,
          codeLevels: c,
        });
      },
    });
    await finish("OK", { symbolsScanned: scanned, candidates: items.length, aiCalls: summary.aiCalls });
    return { scanned, candidates: items.length, summary };
  } catch (e) {
    await finish("FAILED", { error: e instanceof Error ? e.message : String(e) });
    throw e;
  }
}
