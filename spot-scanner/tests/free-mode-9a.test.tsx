import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { renderToStaticMarkup } from "react-dom/server";
import * as schema from "@/lib/db/schema";
import type { AnyDb } from "@/lib/db/types";

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db/client", () => ({ getDb: () => h.db }));

import SettingsForm from "@/components/SettingsForm";
import { getTodayCalls, recordUsage } from "@/lib/ai/usage";
import { createDbStore } from "@/lib/scan/store";
import type { Candidate } from "@/lib/detectors/types";
import { getSettings, updateSettings } from "@/lib/settings";
import { settingsPatchSchema } from "@/lib/settings-schema";
import { listSignals } from "@/lib/signals/queries";
import { computeStats, type StatRow } from "@/lib/stats/compute";
import { getStats } from "@/lib/stats/queries";

describe("migration 0004 on a database with existing data", () => {
  const pg = new PGlite();
  let dir = "";
  beforeAll(async () => {
    // Build the database as it is in production today (migrations 0000-0003), fill it, then upgrade.
    dir = mkdtempSync(path.join(tmpdir(), "drizzle-pre-9a-"));
    cpSync("drizzle", dir, { recursive: true });
    const journalPath = path.join(dir, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: Array<{ idx: number }> };
    writeFileSync(journalPath, JSON.stringify({ ...journal, entries: journal.entries.filter((e) => e.idx <= 3) }));
    await migrate(drizzle(pg), { migrationsFolder: dir });
    await pg.exec(`
      INSERT INTO settings (id, min_rr, daily_ai_cap, scan_top_n) VALUES (1, 3.5, 17, 300);
      INSERT INTO signals (symbol, timeframe, candle_close_time, strategy, status, verdict) VALUES
        ('BTCUSDT', '4h', '2026-12-01T04:00:00Z', 'A', 'WON', 'BUY_ZONE'),
        ('ETHUSDT', '4h', '2026-12-01T04:00:00Z', 'D', 'PENDING', 'WATCH');
      INSERT INTO signal_outcomes (signal_id, r_result) VALUES (1, 1.75);
      INSERT INTO ai_usage (day, calls) VALUES ('2026-12-01', 9);
    `);
    await migrate(drizzle(pg), { migrationsFolder: "drizzle" });
  });
  afterAll(async () => { await pg.close(); if (dir) rmSync(dir, { recursive: true, force: true }); });

  it("keeps every signal and marks it CODE_REVIEW", async () => {
    const { rows } = await pg.query("SELECT symbol, strategy, status, mode FROM signals ORDER BY id");
    expect(rows).toEqual([
      { symbol: "BTCUSDT", strategy: "A", status: "WON", mode: "CODE_REVIEW" },
      { symbol: "ETHUSDT", strategy: "D", status: "PENDING", mode: "CODE_REVIEW" },
    ]);
  });
  it("keeps outcomes and AI usage", async () => {
    expect((await pg.query("SELECT r_result FROM signal_outcomes")).rows).toEqual([{ r_result: 1.75 }]);
    expect((await pg.query("SELECT calls FROM ai_usage")).rows).toEqual([{ calls: 9 }]);
  });
  it("keeps the user's settings and fills the new ones with safe defaults", async () => {
    const [s] = await drizzle(pg, { schema }).select().from(schema.settings);
    expect(s).toMatchObject({
      minRr: 3.5, dailyAiCap: 17, scanTopN: 300,
      freeModeEnabled: false, freeDailyAiCap: 60, freeChartBars: 80, prefilterLevel: "LOOSE",
      freeDefaultRecheckCandles: 2, freeMaxRecheckCandles: 6,
    });
  });
  it("replaces the unique index", async () => {
    const { rows } = await pg.query<{ indexname: string }>("SELECT indexname FROM pg_indexes WHERE tablename = 'signals' AND indexname LIKE '%_uq'");
    expect(rows).toEqual([{ indexname: "signals_symbol_tf_close_strategy_mode_uq" }]);
  });
  it("accepts strategies E and X", async () => {
    await pg.exec(`INSERT INTO signals (symbol, timeframe, candle_close_time, strategy, mode) VALUES
      ('SOLUSDT', '4h', now(), 'E', 'FREE'), ('SOLUSDT', '4h', now(), 'X', 'FREE')`);
  });
  it("creates ai_watch with one row per symbol", async () => {
    const ins = "INSERT INTO ai_watch (symbol, next_review_close_time, last_analyzed_close_time) VALUES ('BTCUSDT', now(), now())";
    await pg.exec(ins);
    expect((await pg.query("SELECT wake_conditions, last_low_since, last_high_since FROM ai_watch")).rows)
      .toEqual([{ wake_conditions: [], last_low_since: null, last_high_since: null }]);
    await expect(pg.exec(ins)).rejects.toThrow();
  });
});

describe("9A on the new schema", () => {
  const pg = new PGlite();
  const db = drizzle(pg, { schema }) as unknown as AnyDb;
  beforeAll(async () => {
    h.db = db;
    await migrate(drizzle(pg), { migrationsFolder: "drizzle" });
  });
  afterAll(() => pg.close());
  beforeEach(async () => {
    await db.delete(schema.signals);
    await db.delete(schema.settings);
    await db.delete(schema.aiUsage);
    await db.delete(schema.aiUsageFree);
  });

  const row = (mode: "CODE_REVIEW" | "FREE", symbol = "BTCUSDT") => ({
    symbol, mode, timeframe: "4h", candleCloseTime: new Date("2026-12-01T04:00:00Z"), strategy: "A" as const,
  });

  describe("unique index", () => {
    it("allows both modes on the same symbol, candle and strategy", async () => {
      await db.insert(schema.signals).values([row("CODE_REVIEW"), row("FREE")]);
      expect(await listSignals(db)).toHaveLength(2);
    });
    for (const mode of ["CODE_REVIEW", "FREE"] as const) {
      it(`still rejects a duplicate inside ${mode}`, async () => {
        await db.insert(schema.signals).values(row(mode));
        await expect(db.insert(schema.signals).values(row(mode))).rejects.toThrow();
      });
    }
    it("the existing store is unchanged: claims as CODE_REVIEW, next to a FREE row, once", async () => {
      await db.insert(schema.signals).values(row("FREE"));
      const c = { symbol: "BTCUSDT", timeframe: "4h", candleCloseTime: Date.parse("2026-12-01T04:00:00Z"), strategy: "A", strategyName: "t", rvol: 1, distFromSupportPct: 1 } as unknown as Candidate;
      const meta = { regimeState: "BULL", reducedRisk: false, promptVersion: "v2", model: "t" };
      expect(await createDbStore().claim(c, meta)).not.toBeNull();
      expect(await createDbStore().claim(c, meta)).toBeNull();
      expect(await listSignals(db, { mode: "CODE_REVIEW" })).toHaveLength(1);
    });
  });

  describe("daily usage", () => {
    it("FREE usage does not count against the existing cap, and vice versa", async () => {
      await recordUsage(10, 5, 3);
      await db.insert(schema.aiUsageFree).values({ day: new Date().toISOString().slice(0, 10), calls: 55 });
      expect(await getTodayCalls()).toBe(3);
      expect(await db.select({ calls: schema.aiUsageFree.calls }).from(schema.aiUsageFree)).toEqual([{ calls: 55 }]);
    });
  });

  describe("settings", () => {
    const ok = (p: unknown) => settingsPatchSchema.safeParse(p).success;
    it("has safe defaults", async () => {
      expect(await getSettings()).toMatchObject({
        freeModeEnabled: false, freeDailyAiCap: 60, freeChartBars: 80, prefilterLevel: "LOOSE",
        freeDefaultRecheckCandles: 2, freeMaxRecheckCandles: 6,
      });
    });
    for (const [key, good, bad] of [
      ["freeDailyAiCap", [0, 500], [-1, 501, 1.5]],
      ["freeChartBars", [40, 150], [39, 151, 80.5]],
      ["freeDefaultRecheckCandles", [1, 6], [0, 7]],
      ["freeMaxRecheckCandles", [1, 6], [0, 7]],
      ["prefilterLevel", ["OFF", "LOOSE", "STRICT"], ["MEDIUM", 1]],
    ] as const) {
      it(`${key} accepts ${good.join(", ")} and rejects ${bad.join(", ")}`, () => {
        for (const x of good) expect(ok({ [key]: x })).toBe(true);
        for (const x of bad) expect(ok({ [key]: x })).toBe(false);
      });
    }
    it("rejects default > max in one patch", () => {
      expect(ok({ freeDefaultRecheckCandles: 5, freeMaxRecheckCandles: 3 })).toBe(false);
      expect(ok({ freeDefaultRecheckCandles: 3, freeMaxRecheckCandles: 3 })).toBe(true);
    });
    it("rejects default > stored max when saved alone", async () => {
      await updateSettings(db, { freeMaxRecheckCandles: 3 });
      await expect(updateSettings(db, { freeDefaultRecheckCandles: 4 })).rejects.toThrow("لا يمكن أن تتجاوز");
      expect((await getSettings()).freeDefaultRecheckCandles).toBe(2);
    });
    it("rejects max < stored default when saved alone", async () => {
      await expect(updateSettings(db, { freeMaxRecheckCandles: 1 })).rejects.toThrow("لا يمكن أن تتجاوز");
      expect((await getSettings()).freeMaxRecheckCandles).toBe(6);
    });
    it("saves and reads back", async () => {
      await updateSettings(db, { freeModeEnabled: true, prefilterLevel: "STRICT", freeChartBars: 120 });
      expect(await getSettings()).toMatchObject({ freeModeEnabled: true, prefilterLevel: "STRICT", freeChartBars: 120 });
    });
    it("the form shows the section, unchecked by default", () => {
      const html = renderToStaticMarkup(<SettingsForm initial={{
        minQuoteVolume: 1e6, minRr: 2, minConfidenceAlert: 70, dailyAiCap: 40, signalExpiryDays: 7,
        cooldownMinutes: 240, moversIntervalMinutes: 3, telegramEnabled: false, alertsEnabled: {},
      }} />);
      expect(html).toContain("التحليل الحر (تجريبي)");
      expect(html).toContain("يُقيَّم بنتائجه الحية فقط");
      expect(html.match(/<input type="checkbox"[^>]*>(?=تفعيل وضع التحليل الحر)/)?.[0]).not.toContain("checked");
    });
  });

  describe("statistics per mode", () => {
    const insert = async (mode: "CODE_REVIEW" | "FREE", n: number, r: number, offset = 0) => {
      const rows = await db.insert(schema.signals).values(Array.from({ length: n }, (_, i) => ({
        ...row(mode, `S${offset + i}USDT`), verdict: "BUY_ZONE" as const, status: "WON" as const, confidence: 80,
      }))).returning({ id: schema.signals.id });
      await db.insert(schema.signalOutcomes).values(rows.map((x) => ({ signalId: x.id, enteredZoneAt: new Date(), rResult: r })));
    };

    it("CODE_REVIEW numbers are identical after FREE signals appear", async () => {
      await insert("CODE_REVIEW", 4, 1.5);
      const before = await getStats(db);
      expect(before.overall).toMatchObject({ n: 4, avgR: 1.5 });
      await insert("FREE", 7, -1, 100);
      expect(await getStats(db)).toEqual(before);
    });
    it("FREE gets its own numbers", async () => {
      await insert("CODE_REVIEW", 4, 1.5);
      await insert("FREE", 7, -1, 100);
      const free = await getStats(db, "FREE");
      expect(free.funnel.total).toBe(7);
      expect(free.overall).toMatchObject({ n: 7, avgR: -1 });
    });
    it("5000 newer FREE signals do not push CODE_REVIEW rows out of the query limit", async () => {
      await insert("CODE_REVIEW", 4, 1.5);
      const before = await getStats(db);
      for (let k = 0; k < 5; k++) await insert("FREE", 1000, -1, 1000 + k * 1000);
      expect(await getStats(db)).toEqual(before);
    });
    it("computeStats treats rows without a mode as CODE_REVIEW", () => {
      const r: StatRow = { status: "WON", verdict: "BUY_ZONE", strategy: "A", regimeState: null, confidence: 80, entered: true, rResult: 2, durationMinutes: 60, review: null };
      expect(computeStats([r, { ...r, mode: "FREE" }]).overall.n).toBe(1);
      expect(computeStats([r], "FREE").overall.n).toBe(0);
    });
  });
});
