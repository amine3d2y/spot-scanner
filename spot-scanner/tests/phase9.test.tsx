import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { renderToStaticMarkup } from "react-dom/server";
import * as schema from "@/lib/db/schema";
import type { AnyDb } from "@/lib/db/types";
import { buildOverlay, fetchKlines, parseKlines, KLINE_HOSTS } from "@/lib/chart/model";
import { settingsPatchSchema } from "@/lib/settings-schema";
import { updateSettings } from "@/lib/settings";
import { getSystemStatus } from "@/lib/status";
import { getSignal, listSignals } from "@/lib/signals/queries";
import { toText } from "@/lib/export/format";
import SettingsForm, { type SettingsValues } from "@/components/SettingsForm";
import SignalCard from "@/components/SignalCard";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));

const H4 = 4 * 3_600_000;
const D = (ms: number) => new Date(ms);
const T0 = Date.UTC(2026, 0, 1, 8, 0, 0);

describe("buildOverlay", () => {
  const base = { entryLow: 98, entryHigh: 100, stopLoss: 95, t1: 105, t2: 110, t3: 115, outcome: null };
  it("draws entry zone, stop and three targets", () => {
    const { lines } = buildOverlay(base, H4);
    expect(lines.map((l) => l.price)).toEqual([100, 98, 95, 105, 110, 115]);
    expect(lines.find((l) => l.title === "الوقف")!.width).toBe(2);
  });
  it("draws nothing for a NO_TRADE signal", () => {
    expect(buildOverlay({ ...base, entryLow: null, entryHigh: null, stopLoss: null, t1: null, t2: null, t3: null }, H4).lines).toEqual([]);
  });
  it("snaps event markers to the 4H candle that contains them, sorted by time", () => {
    const { markers } = buildOverlay({
      ...base,
      outcome: { enteredZoneAt: D(T0 + 5 * 60_000), hitT1At: D(T0 + 3 * H4 + 1000), hitT2At: null, hitT3At: null, hitSlAt: D(T0 + 5 * H4 + 9) },
    }, H4);
    expect(markers.map((m) => m.text)).toEqual(["دخول", "T1", "وقف"]);
    expect(markers[0]!.time).toBe(T0 / 1000);
    expect(markers[1]!.time).toBe((T0 + 3 * H4) / 1000);
    expect(markers.every((m) => m.time % (H4 / 1000) === 0)).toBe(true);
  });
});

describe("klines", () => {
  const row = (open: number, close: number) => [open, "1", "2", "0.5", "1.5", "10", close, "15", 1, "0", "0", "0"];
  it("drops the forming candle", () => {
    const now = 10_000;
    const c = parseKlines([row(0, 4_999), row(5_000, 14_999)], now);
    expect(c).toHaveLength(1);
    expect(c[0]!.close).toBe(1.5);
  });
  it("rejects malformed payloads", () => {
    expect(() => parseKlines({})).toThrow();
    expect(() => parseKlines([[1, 2]])).toThrow();
  });
  it("falls back to the second host when the first fails", async () => {
    const calls: string[] = [];
    const f = (async (url: string) => {
      calls.push(url);
      return url.startsWith(KLINE_HOSTS[0]) ? new Response("blocked", { status: 451 }) : new Response(JSON.stringify([row(0, 1)]));
    }) as unknown as typeof fetch;
    const c = await fetchKlines("BTCUSDT", "4h", 10, f);
    expect(c).toHaveLength(1);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toContain("data-api.binance.vision");
    expect(calls[1]).toContain("symbol=BTCUSDT&interval=4h&limit=10");
  });
  it("throws when every host fails", async () => {
    const f = (async () => new Response("x", { status: 500 })) as unknown as typeof fetch;
    await expect(fetchKlines("BTCUSDT", "4h", 10, f)).rejects.toThrow();
  });
});

describe("settingsPatchSchema", () => {
  it("accepts partial valid patches", () => {
    expect(settingsPatchSchema.safeParse({ minRr: 2.5 }).success).toBe(true);
    expect(settingsPatchSchema.safeParse({ alertsEnabled: { NEW_MOVER: false } }).success).toBe(true);
  });
  it("rejects out-of-range, wrong type and unknown keys", () => {
    for (const bad of [{ minRr: 0.5 }, { dailyAiCap: 9999 }, { signalExpiryDays: 0 }, { minConfidenceAlert: 101 }, { moversIntervalMinutes: 0 }, { cooldownMinutes: -1 }, { minRr: "2" }, { hack: 1 }, { alertsEnabled: { BOGUS: true } }]) {
      expect(settingsPatchSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
  it("rejects NaN from an empty number input", () => {
    expect(settingsPatchSchema.safeParse({ minRr: NaN }).success).toBe(false);
  });
});

let db: AnyDb;
beforeAll(async () => {
  const pg = drizzle(new PGlite(), { schema });
  await migrate(pg, { migrationsFolder: "./drizzle" });
  db = pg as unknown as AnyDb;
  await db.insert(schema.settings).values({ id: 1 });
});

describe("updateSettings (SQL)", () => {
  it("updates only the given fields and merges alert switches", async () => {
    const before = (await db.select().from(schema.settings))[0]!;
    const row = await updateSettings(db, { minRr: 3, alertsEnabled: { NEW_MOVER: false } });
    expect(row.minRr).toBe(3);
    expect(row.minQuoteVolume).toBe(before.minQuoteVolume);
    expect(row.alertsEnabled.NEW_MOVER).toBe(false);
    expect(row.alertsEnabled.NEW_SIGNAL).toBe(true);
    expect(row.updatedAt.getTime()).toBeGreaterThanOrEqual(before.updatedAt.getTime());
  });
  it("creates the row if it is missing", async () => {
    await db.delete(schema.settings);
    const row = await updateSettings(db, { cooldownMinutes: 30 });
    expect(row.cooldownMinutes).toBe(30);
    expect(row.minRr).toBe(2);
  });
});

describe("system status", () => {
  it("is empty before the worker has run", async () => {
    const s = await getSystemStatus(db);
    expect(s.lastScan4h).toBeNull();
    expect(s.lastMovers).toBeNull();
    expect(s.aiCallsToday).toBe(0);
    expect(s.aiCap).toBe(40);
  });
  it("reports the latest run per kind and today's AI usage", async () => {
    await db.insert(schema.scanRuns).values([
      { kind: "4H", status: "FAILED", error: "boom", startedAt: D(T0) },
      { kind: "4H", status: "OK", candidates: 3, startedAt: D(T0 + H4) },
      { kind: "MOVERS", status: "OK", startedAt: D(T0) },
    ]);
    await db.insert(schema.aiUsage).values({ day: new Date().toISOString().slice(0, 10), calls: 7 });
    const s = await getSystemStatus(db);
    expect(s.lastScan4h).toMatchObject({ status: "OK", candidates: 3 });
    expect(s.lastMovers?.status).toBe("OK");
    expect(s.aiCallsToday).toBe(7);
  });
});

describe("signal lookup / export / cards", () => {
  const mk = (symbol: string, o: Partial<typeof schema.signals.$inferInsert> = {}) => ({
    symbol, timeframe: "4h", candleCloseTime: D(T0 - 1), strategy: "A" as const, status: "PENDING" as const, verdict: "BUY_ZONE" as const,
    confidence: 75, entryLow: 98, entryHigh: 100, stopLoss: 95, t1: 105, t2: 110, t3: 115, rr: 2.75, ...o,
  });
  it("getSignal returns one signal with outcome and review, or null", async () => {
    const [a, b] = await db.insert(schema.signals).values([mk("AAAUSDT"), mk("BBBUSDT", { strategy: "B" })]).returning();
    const got = await getSignal(db, a!.id);
    expect(got?.signal.symbol).toBe("AAAUSDT");
    expect(got?.outcome).toBeNull();
    expect(await getSignal(db, 999_999)).toBeNull();
    const only = await listSignals(db, { id: b!.id });
    expect(only.map((i) => i.signal.symbol)).toEqual(["BBBUSDT"]);
    expect(toText(only)).not.toContain("AAAUSDT");
  });
  it("home card links to the detail page", async () => {
    const [x] = await listSignals(db, { limit: 1 });
    const html = renderToStaticMarkup(<SignalCard item={x!} />);
    expect(html).toContain(`href="/signals/${x!.signal.id}"`);
    expect(html).toContain("RR 2.75");
  });
});

describe("SettingsForm", () => {
  const initial: SettingsValues = {
    minQuoteVolume: 1_000_000, minRr: 2, minConfidenceAlert: 70, dailyAiCap: 40, signalExpiryDays: 7, cooldownMinutes: 240,
    moversIntervalMinutes: 3, telegramEnabled: true, alertsEnabled: { NEW_SIGNAL: true, NEW_MOVER: false },
  };
  it("renders every field with its current value and the alert switches", () => {
    const html = renderToStaticMarkup(<SettingsForm initial={initial} />);
    expect(html).toContain('value="1000000"');
    expect(html).toContain("الحد اليومي لاستدعاءات الذكاء الاصطناعي");
    expect(html).toContain("عملة صاعدة");
    expect(html).toContain("تيليجرام");
    expect((html.match(/type="checkbox"/g) ?? []).length).toBe(9); // +1: moversAiReview (item 4)
  });
});
