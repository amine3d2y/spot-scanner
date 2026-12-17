import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { renderToStaticMarkup } from "react-dom/server";
import * as schema from "@/lib/db/schema";
import type { AnyDb } from "@/lib/db/types";

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db/client", () => ({ getDb: () => h.db }));
vi.mock("@/lib/health", () => ({ checkHealth: async () => ({ ok: true, db: true, settings: true }) }));
vi.mock("@/components/RegimeCard", () => ({ default: () => null }));

import Home from "@/app/page";
import SettingsForm from "@/components/SettingsForm";
import { BinanceClient } from "@/lib/binance/client";
import { collectCandidates, runScan4h } from "@/lib/scan/scan4h";
import { regimePolicy } from "@/lib/regime/score";
import { settingsPatchSchema } from "@/lib/settings-schema";
import { updateSettings } from "@/lib/settings";
import { getSystemStatus } from "@/lib/status";
import { fromCloses } from "./helpers";

const policy = regimePolicy("BULL");
const flat = fromCloses(Array(20).fill(100));
const tick = () => new Promise((r) => setTimeout(r, 3));
const names = (n: number) => Array.from({ length: n }, (_, i) => `C${i}USDT`);
afterEach(() => vi.restoreAllMocks());

describe("collectCandidates", () => {
  for (const limit of [1, 3, 10]) {
    it(`never has more than ${limit} kline requests in flight, and uses all ${limit}`, async () => {
      let active = 0, peak = 0;
      const client = { getClosedKlines: async () => { peak = Math.max(peak, ++active); await tick(); active--; return flat; } };
      const r = await collectCandidates(client, names(40), policy, 2, limit);
      expect(peak).toBe(limit);
      expect(r).toMatchObject({ scanned: 40, failed: 0 });
    });
  }
  it("does not start the whole universe at once", async () => {
    const started = new Set<string>();
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    const client = { getClosedKlines: async (s: string) => { started.add(s); await gate; return flat; } };
    const p = collectCandidates(client, names(600), policy, 2, 10);
    await tick();
    expect(started.size).toBe(10);
    open();
    expect((await p).scanned).toBe(600);
  });
  for (const bad of ["4h", "1h"]) {
    it(`a failing ${bad} request is counted and does not stop the scan`, async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const client = { getClosedKlines: async (s: string, tf: string) => { if (s === "C2USDT" && tf === bad) throw new Error("boom"); return flat; } };
      expect(await collectCandidates(client, names(8), policy, 2, 3)).toMatchObject({ scanned: 7, failed: 1 });
    });
  }
  it("handles an empty universe", async () => {
    const client = { getClosedKlines: vi.fn() };
    expect(await collectCandidates(client, [], policy, 2, 10)).toEqual({ items: [], scanned: 0, failed: 0 });
  });
});

describe("BinanceClient.setMaxConcurrent", () => {
  const setup = (maxConcurrent: number) => {
    const open: Array<() => void> = [];
    const fetchImpl = (() => new Promise<Response>((res) => open.push(() => res(new Response("{}"))))) as unknown as typeof fetch;
    return { open, c: new BinanceClient({ fetchImpl, baseUrl: "https://x.test", maxConcurrent }) };
  };
  it("raising the limit releases queued requests immediately", async () => {
    const { open, c } = setup(2);
    const all = Array.from({ length: 6 }, () => c.request("/p"));
    await tick();
    expect(open).toHaveLength(2);
    expect(c.setMaxConcurrent(5)).toBe(2);
    await tick();
    expect(open).toHaveLength(5);
    open.splice(0).forEach((f) => f());
    await tick();
    open.splice(0).forEach((f) => f());
    await Promise.all(all);
  });
  it("lowering the limit drains down to it before admitting new requests", async () => {
    const { open, c } = setup(4);
    const all = Array.from({ length: 7 }, () => c.request("/p"));
    await tick();
    expect(open).toHaveLength(4);
    c.setMaxConcurrent(2);
    open.shift()!(); await tick();
    open.shift()!(); await tick();
    expect(open).toHaveLength(2);
    open.shift()!(); await tick();
    expect(open).toHaveLength(2);
    for (let i = 0; i < 4; i++) { open.splice(0).forEach((f) => f()); await tick(); }
    await Promise.all(all);
  });
});

describe("settings: scanTopN / scanConcurrency", () => {
  it("enforces the ranges", () => {
    const ok = (p: unknown) => settingsPatchSchema.safeParse(p).success;
    expect(ok({ scanTopN: 1 }) && ok({ scanTopN: 600 })).toBe(true);
    for (const n of [0, 601, 150.5]) expect(ok({ scanTopN: n })).toBe(false);
    expect(ok({ scanConcurrency: 1 }) && ok({ scanConcurrency: 20 })).toBe(true);
    for (const n of [0, 21]) expect(ok({ scanConcurrency: n })).toBe(false);
  });
  it("both fields are in the form", () => {
    const html = renderToStaticMarkup(<SettingsForm initial={{
      minQuoteVolume: 1e6, minRr: 2, minConfidenceAlert: 70, dailyAiCap: 40, signalExpiryDays: 7,
      cooldownMinutes: 240, moversIntervalMinutes: 3, telegramEnabled: true, alertsEnabled: {},
    }} />);
    expect(html).toContain("عدد العملات في مسح 4H");
    expect(html).toContain("طلبات Binance المتزامنة أثناء المسح");
  });
});

describe("runScan4h against a real schema", () => {
  const pg = new PGlite();
  const db = drizzle(pg, { schema }) as unknown as AnyDb;
  const ai = { complete: async () => { throw new Error("no candidates expected"); } };
  const fakeClient = (total: number, failing: string[] = []) => {
    const c = new BinanceClient({ maxConcurrent: 4 });
    vi.spyOn(c, "getExchangeSymbols").mockResolvedValue(names(total).map((symbol) => ({ symbol, baseAsset: symbol.replace("USDT", ""), quoteAsset: "USDT", status: "TRADING" })) as never);
    vi.spyOn(c, "getTickers").mockResolvedValue(names(total).map((symbol, i) => ({ symbol, lastPrice: 1, priceChangePercent: 0, quoteVolume: 1e9 - i })));
    const klines = vi.spyOn(c, "getClosedKlines").mockImplementation(async (s) => { if (failing.includes(s)) throw new Error("boom"); return flat; });
    return { c, klines };
  };

  beforeAll(async () => {
    h.db = db;
    vi.stubEnv("DATABASE_URL", "postgres://unused@localhost/unused");
    await migrate(drizzle(pg), { migrationsFolder: "drizzle" });
    await db.insert(schema.marketRegimes).values({ state: "BULL", score: 80, tradeable: "YES", reason: "t", details: { policy } });
  });
  afterAll(async () => { vi.unstubAllEnvs(); await pg.close(); });
  beforeEach(async () => { await db.delete(schema.scanRuns); await db.delete(schema.settings); });

  it("defaults keep the old coverage: 150 symbols", async () => {
    const { c, klines } = fakeClient(200);
    expect(await runScan4h({ client: c, ai })).toMatchObject({ scanned: 150 });
    expect(new Set(klines.mock.calls.map((x) => x[0])).size).toBe(150);
  });
  it("uses scanTopN from settings and stores passed / scanned / failed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await updateSettings(db, { scanTopN: 40 });
    const { c } = fakeClient(90, ["C3USDT", "C7USDT"]);
    await runScan4h({ client: c, ai });
    const [run] = await db.select().from(schema.scanRuns);
    expect(run).toMatchObject({ status: "OK", symbolsPassed: 90, symbolsScanned: 38, symbolsFailed: 2 });
  });
  it("caps at 600 even if the database holds a larger value", async () => {
    await db.insert(schema.settings).values({ id: 1, scanTopN: 5000 });
    const { c } = fakeClient(700);
    expect(await runScan4h({ client: c, ai })).toMatchObject({ scanned: 600 });
  });
  it("raises the shared client's limit for the fetch phase and restores it", async () => {
    await updateSettings(db, { scanTopN: 5, scanConcurrency: 12 });
    const { c } = fakeClient(5);
    const spy = vi.spyOn(c, "setMaxConcurrent");
    await runScan4h({ client: c, ai });
    expect(spy.mock.calls).toEqual([[12], [4]]);
  });
  it("the home page shows the coverage, and hides it for runs without one", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await updateSettings(db, { scanTopN: 10 });
    await runScan4h({ client: fakeClient(25, ["C1USDT"]).c, ai });
    expect((await getSystemStatus(db)).lastScan4h?.coverage).toEqual({ passed: 25, scanned: 9, failed: 1 });
    const text = renderToStaticMarkup(await Home()).replace(/<[^>]+>/g, "");
    expect(text).toContain("تجاوزت الفلتر 25 · مُسحت 9 · فشلت 1");

    await db.delete(schema.scanRuns);
    await db.insert(schema.scanRuns).values({ kind: "4H", status: "SKIPPED" });
    expect((await getSystemStatus(db)).lastScan4h?.coverage).toBeNull();
    expect(renderToStaticMarkup(await Home())).not.toContain("تغطية آخر مسح");
  });
});
