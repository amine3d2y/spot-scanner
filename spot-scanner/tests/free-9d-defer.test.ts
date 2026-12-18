import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/lib/db/schema";
import type { AnyDb } from "@/lib/db/types";

const h = vi.hoisted(() => ({ db: null as unknown, notify: vi.fn(), analyze: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ getDb: () => h.db }));
vi.mock("@/lib/alerts/notify", () => ({ getAlertDeps: async () => ({}), notifyNewSignal: h.notify }));
vi.mock("@/lib/scan/pipeline", () => ({ analyzeCandidates: h.analyze }));

import type { AiClient } from "@/lib/ai/analyze";
import { BinanceClient } from "@/lib/binance/client";
import { runScan4h } from "@/lib/scan/scan4h";
import { fromCloses } from "./helpers";

const pg = new PGlite();
const db = drizzle(pg, { schema }) as unknown as AnyDb;
const ai: AiClient = { complete: async () => ({ text: "{}", tokensIn: 0, tokensOut: 0 }) };
const flat = fromCloses(Array(250).fill(100));
const client = () => {
  const c = new BinanceClient({ maxConcurrent: 4 });
  vi.spyOn(c, "getExchangeSymbols").mockResolvedValue([{ symbol: "AAAUSDT", baseAsset: "AAA", quoteAsset: "USDT", status: "TRADING" }] as never);
  vi.spyOn(c, "getTickers").mockResolvedValue([{ symbol: "AAAUSDT", lastPrice: 1, priceChangePercent: 0, quoteVolume: 1e9 }]);
  vi.spyOn(c, "getClosedKlines").mockResolvedValue(flat);
  return c;
};
const candidate = { symbol: "AAAUSDT", strategy: "A", strategyName: "Pullback" };
const signal = { verdict: "BUY_ZONE", confidence: 80, rr: 2.5, entryLow: 98, entryHigh: 100, stopLoss: 95, t1: 105, t2: 110, t3: 115 };

beforeAll(async () => {
  h.db = db;
  vi.stubEnv("DATABASE_URL", "postgres://unused@localhost/unused");
  await migrate(drizzle(pg), { migrationsFolder: "drizzle" });
});
afterAll(async () => { vi.unstubAllEnvs(); await pg.close(); });
beforeEach(async () => {
  vi.clearAllMocks();
  for (const t of [schema.scanRuns, schema.settings, schema.marketRegimes]) await db.delete(t);
  await db.insert(schema.marketRegimes).values({ state: "BULL", score: 80, tradeable: "YES", reason: "t", details: {} });
  await db.insert(schema.settings).values({ id: 1 });
  h.analyze.mockImplementation(async (_items: unknown, d: { onSignal: (i: unknown) => Promise<void> }) => {
    await d.onSignal({ id: 5, candidate, signal });
    return { aiCalls: 1 };
  });
});

describe("runScan4h alert deferral", () => {
  it("sends the NEW_SIGNAL alert itself by default, marked CODE_REVIEW", async () => {
    await runScan4h({ client: client(), ai });
    expect(h.notify).toHaveBeenCalledTimes(1);
    expect(h.notify.mock.calls[0]![1]).toMatchObject({ id: 5, symbol: "AAAUSDT", strategy: "A", mode: "CODE_REVIEW", verdict: "BUY_ZONE", regimeState: "BULL" });
  });
  it("hands the alert to the caller instead when deferAlerts is given", async () => {
    const deferred: unknown[] = [];
    await runScan4h({ client: client(), ai, deferAlerts: deferred as never });
    expect(h.notify).not.toHaveBeenCalled();
    expect(deferred).toEqual([expect.objectContaining({ id: 5, symbol: "AAAUSDT", strategy: "A", mode: "CODE_REVIEW", confidence: 80 })]);
  });
});
