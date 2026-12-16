import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq, sql } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import * as schema from "@/lib/db/schema";
import type { AnyDb } from "@/lib/db/types";
import type { Candle } from "@/lib/candles/types";
import { evaluateSignal, LEGACY_EXEC, type ExecOptions, type TrackedSignal } from "@/lib/outcomes/evaluate";
import { trackOutcomes } from "@/lib/outcomes/tracker";
import { recomputeOutcomes } from "@/lib/outcomes/recompute";
import { computeStats, type StatRow } from "@/lib/stats/compute";
import { getStats } from "@/lib/stats/queries";
import { settingsPatchSchema } from "@/lib/settings-schema";
import { BinanceClient } from "@/lib/binance/client";
import StatsPanel from "@/components/StatsPanel";

const M15 = 15 * 60_000;
const T0 = Date.UTC(2026, 0, 1, 8, 0, 0);
const sig: TrackedSignal = { createdAt: T0 + 20_000, candleCloseTime: T0 - 1, entryLow: 98, entryHigh: 100, stopLoss: 95, t1: 105, t2: 110, t3: 115 };
// mid = 99, R = 4
const k = (i: number, low: number, high: number, close = (low + high) / 2): Candle => ({
  openTime: T0 + i * M15, open: close, high, low, close, volume: 1, quoteVolume: 1, closeTime: T0 + (i + 1) * M15 - 1,
});
const NOW = T0 + 3 * 86_400_000;

const MID0: ExecOptions = { fillModel: "MID", feePct: 0, slippagePct: 0 };
const MIDFEES: ExecOptions = { fillModel: "MID", feePct: 0.1, slippagePct: 0.05 }; // 0.15% per side
const ev = (c: Candle[], exec: ExecOptions, now = NOW) => evaluateSignal(sig, c, now, 7, exec);
/** Net R of one part exiting at p, entry at the midpoint 99, R = 4, cost 0.15% per side. */
const net = (p: number) => (p * (1 - 0.0015) - 99 * (1 + 0.0015)) / 4;

describe("fill model", () => {
  it("MID: a touch of the top of the zone does not enter; TOUCH (legacy) does", () => {
    const c = [k(0, 99.5, 103)];
    expect(ev(c, MID0).status).toBe("PENDING");
    expect(ev(c, MID0).enteredAt).toBeNull();
    expect(ev(c, LEGACY_EXEC).status).toBe("OPEN");
  });
  it("MID: enters exactly at the midpoint and when price trades through it", () => {
    expect(ev([k(0, 99, 103)], MID0).status).toBe("OPEN");
    expect(ev([k(0, 97, 99.2)], MID0).enteredAt).toBe(k(0, 0, 0).closeTime);
  });
  it("MID: price runs to T1 after only touching the top of the zone => MISSED, not a trade", () => {
    const r = ev([k(0, 99.5, 106)], MID0);
    expect(r.status).toBe("EXPIRED");
    expect(r.firstEvent).toBe("MISSED");
    expect(r.rResult).toBeNull();
    expect(ev([k(0, 99.5, 106)], LEGACY_EXEC).status).toBe("OPEN"); // the optimistic model counted a trade
  });
  it("MID: the entry candle checks only the stop, and a candle with stop and target is a stop", () => {
    expect(ev([k(0, 99, 112)], MID0).hitT1).toBeNull();
    expect(ev([k(0, 94, 112)], MID0).status).toBe("LOST");
    const r = ev([k(0, 99, 101), k(1, 94, 106)], MID0);
    expect(r.status).toBe("LOST");
    expect(r.hitT1).toBeNull();
  });
  it("the pure function defaults to the legacy model (no costs)", () => {
    const r = evaluateSignal(sig, [k(0, 99, 101), k(1, 94, 99)], NOW, 7);
    expect(r).toMatchObject({ fillModel: "TOUCH", costPct: 0, rResult: -1 });
  });
});

describe("fees and slippage", () => {
  it("stop after entry is worse than -1R by the round-trip cost", () => {
    const r = ev([k(0, 99, 101), k(1, 94, 99)], MIDFEES);
    expect(r.status).toBe("LOST");
    expect(r.rResult).toBeCloseTo(-1.07275, 3);
    expect(r.rResult).toBeCloseTo(net(95), 3);
    expect(r).toMatchObject({ fillModel: "MID", costPct: 0.15 });
  });
  it("entry-candle stop pays costs too", () => {
    expect(ev([k(0, 94, 112)], MIDFEES).rResult).toBeCloseTo(net(95), 3);
  });
  it("all targets: each of the three parts pays costs", () => {
    const r = ev([k(0, 99, 101), k(1, 100, 116)], MIDFEES);
    expect(r.status).toBe("WON");
    expect(r.rResult).toBeCloseTo((net(105) + net(110) + net(115)) / 3, 3);
    expect(r.rResult!).toBeLessThan((1.5 + 2.75 + 4) / 3);
  });
  it("partial exits: T1 then stop => one part at T1, two at the stop, all net of costs", () => {
    const r = ev([k(0, 99, 101), k(1, 100, 106), k(2, 94, 100)], MIDFEES);
    expect(r.rResult).toBeCloseTo((net(105) + 2 * net(95)) / 3, 3);
    expect(r.status).toBe("LOST");
  });
  it("expiry marks the open parts to the last close, net of costs", () => {
    const r = ev([k(0, 99, 101), k(1, 100, 106), k(2, 101, 104, 103)], MIDFEES, T0 + 8 * 86_400_000);
    expect(r.status).toBe("EXPIRED");
    expect(r.rResult).toBeCloseTo((net(105) + 2 * net(103)) / 3, 3);
  });
  it("zero costs reproduce the gross numbers", () => {
    const r = ev([k(0, 99, 101), k(1, 100, 116)], MID0);
    expect(r.rResult).toBeCloseTo((1.5 + 2.75 + 4) / 3, 3);
  });
  it("is deterministic when replayed", () => {
    const c = [k(0, 99, 101), k(1, 100, 106)];
    expect(ev(c, MIDFEES)).toEqual(ev(c, MIDFEES));
  });
});

let db: AnyDb;
beforeAll(async () => {
  const pg = drizzle(new PGlite(), { schema });
  await migrate(pg, { migrationsFolder: "./drizzle" });
  db = pg as unknown as AnyDb;
});

const base = (symbol: string, over: Partial<typeof schema.signals.$inferInsert> = {}): typeof schema.signals.$inferInsert => ({
  symbol, timeframe: "4h", candleCloseTime: new Date(T0 - 1), strategy: "A", status: "PENDING", verdict: "BUY_ZONE",
  regimeState: "BULL", confidence: 75, entryLow: 98, entryHigh: 100, stopLoss: 95, t1: 105, t2: 110, t3: 115, rr: 2.75,
  createdAt: new Date(T0 + 20_000), ...over,
});
const outcome = async (id: number) => (await db.select().from(schema.signalOutcomes).where(eq(schema.signalOutcomes.signalId, id)))[0]!;
const status = async (id: number) => (await db.select().from(schema.signals).where(eq(schema.signals.id, id)))[0]!.status;

describe("trackOutcomes with an execution model (PGlite)", () => {
  it("stores the model, the costs and the legacy baseline side by side", async () => {
    const [win] = await db.insert(schema.signals).values(base("TWINUSDT")).returning();
    const [top] = await db.insert(schema.signals).values(base("TTOPUSDT")).returning();
    const candles: Record<string, Candle[]> = {
      TWINUSDT: [k(0, 98, 101), k(1, 100, 116)],
      TTOPUSDT: [k(0, 99.5, 103)], // touches only the top of the zone
    };
    await trackOutcomes(db, async (s) => candles[s]!, 7, T0 + 3_600_000, MIDFEES);

    const w = await outcome(win!.id);
    expect(await status(win!.id)).toBe("WON");
    expect(w.fillModel).toBe("MID");
    expect(w.costPct).toBeCloseTo(0.15, 6);
    expect(w.rResult).toBeCloseTo((net(105) + net(110) + net(115)) / 3, 3);
    expect(w.touchRGross).toBeCloseTo((1.5 + 2.75 + 4) / 3, 3);
    expect(w.touchEnteredAt).not.toBeNull();

    const t = await outcome(top!.id);
    expect(await status(top!.id)).toBe("PENDING"); // MID: not entered
    expect(t.enteredZoneAt).toBeNull();
    expect(t.touchEnteredAt).not.toBeNull();         // the old model would have entered
  });

  it("defaults to the legacy model when no model is passed (existing callers)", async () => {
    const [s] = await db.insert(schema.signals).values(base("TLEGUSDT")).returning();
    await trackOutcomes(db, async () => [k(0, 99.5, 103)], 7, T0 + 3_600_000);
    expect((await outcome(s!.id)).fillModel).toBe("TOUCH");
    expect(await status(s!.id)).toBe("OPEN");
  });
});

describe("recomputeOutcomes (PGlite)", () => {
  it("re-evaluates closed and open signals, skips non-trades, and is idempotent", async () => {
    // closed under the optimistic model (wrongly WON), plus an open one and a non-trade
    const [a] = await db.insert(schema.signals).values(base("RAUSDT", { status: "WON" })).returning();
    const [b] = await db.insert(schema.signals).values(base("RBUSDT", { status: "OPEN" })).returning();
    const [c] = await db.insert(schema.signals).values(base("RCUSDT", { status: "REJECTED" })).returning();
    const candles: Record<string, Candle[]> = {
      RAUSDT: [k(0, 99.5, 106)],            // only the zone top, then T1: not a trade under MID
      RBUSDT: [k(0, 98, 101), k(1, 100, 116)],
      RCUSDT: [k(0, 90, 120)],
    };
    const asked: Array<[string, number, number]> = [];
    const get = async (s: string, from: number, to: number) => { asked.push([s, from, to]); return candles[s]!; };
    const sum = await recomputeOutcomes(db, get, 7, MIDFEES, NOW);

    expect(asked.map((x) => x[0])).not.toContain("RCUSDT");
    expect(asked.find((x) => x[0] === "RAUSDT")![1]).toBe(T0); // starts right after the signal candle
    expect(sum.recomputed).toBeGreaterThanOrEqual(2);
    expect(await status(a!.id)).toBe("EXPIRED");            // MISSED
    expect((await outcome(a!.id)).firstEvent).toBe("MISSED");
    expect(await status(b!.id)).toBe("WON");
    expect(await status(c!.id)).toBe("REJECTED");
    expect(sum.statusChanged).toBeGreaterThanOrEqual(2);

    const snap = async () => JSON.stringify([await outcome(a!.id), await outcome(b!.id)]);
    const first = await snap();
    await recomputeOutcomes(db, get, 7, MIDFEES, NOW);
    expect(await snap()).toBe(first);
  });

  it("a failing symbol does not stop the run and is reported", async () => {
    const [x] = await db.insert(schema.signals).values(base("RXUSDT")).returning();
    const [y] = await db.insert(schema.signals).values(base("RYUSDT")).returning();
    const sum = await recomputeOutcomes(db, async (s) => { if (s === "RXUSDT") throw new Error("429"); return [k(0, 98, 101)]; }, 7, MIDFEES, NOW);
    expect(sum.failedSymbols).toContain(`RXUSDT#${x!.id}`);
    expect(await status(y!.id)).toBe("OPEN");
  });
});

describe("stats comparison", () => {
  const row = (o: Partial<StatRow>): StatRow => ({
    status: "WON", verdict: "BUY_ZONE", strategy: "A", regimeState: "BULL", confidence: 75,
    entered: true, rResult: 2, durationMinutes: 60, review: null, touchEntered: true, rResultTouchGross: 2.5, ...o,
  });
  it("shows MID+costs next to TOUCH gross and the bias", () => {
    const s = computeStats([
      row({ rResult: 1, rResultTouchGross: 1.5 }),
      row({ rResult: -1.07, status: "LOST", rResultTouchGross: -1 }),
      row({ status: "EXPIRED", entered: false, rResult: null, touchEntered: true, rResultTouchGross: -1 }), // only the old model entered
    ]);
    expect(s.comparison.overall.adjusted.n).toBe(2);
    expect(s.comparison.overall.touchGross.n).toBe(3);
    expect(s.comparison.overall.adjusted.avgR).toBeCloseTo((1 - 1.07) / 2, 3);
    expect(s.comparison.overall.touchGross.avgR).toBeCloseTo((1.5 - 1 - 1) / 3, 3);
    expect(s.comparison.byStrategy.A!.biasR).not.toBeNull();
  });
  it("rows without a baseline give an empty touch bucket and a null bias", () => {
    const s = computeStats([row({ touchEntered: undefined, rResultTouchGross: undefined })]);
    expect(s.comparison.overall.touchGross.n).toBe(0);
    expect(s.comparison.overall.biasR).toBeNull();
  });
  it("legacy outcome rows (TOUCH, no costs) are their own baseline when read from SQL", async () => {
    const [s] = await db.insert(schema.signals).values(base("SLEGUSDT", { status: "WON" })).returning();
    await db.insert(schema.signalOutcomes).values({ signalId: s!.id, enteredZoneAt: new Date(T0), rResult: 1.2 });
    const st = await getStats(db);
    expect(st.comparison.overall.touchGross.n).toBeGreaterThanOrEqual(1);
    expect(renderToStaticMarkup(<StatsPanel stats={st} />)).toContain("حجم التحيّز المتفائل");
  });
});

describe("settings and migration", () => {
  it("validates the execution model settings", () => {
    expect(settingsPatchSchema.safeParse({ fillModel: "MID", feePct: 0.1, slippagePct: 0.05 }).success).toBe(true);
    expect(settingsPatchSchema.safeParse({ fillModel: "TOUCH", feePct: 0, slippagePct: 0 }).success).toBe(true);
    expect(settingsPatchSchema.safeParse({ fillModel: "OTHER" }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ feePct: 2 }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ slippagePct: -0.1 }).success).toBe(false);
  });
  it("migration defaults: MID + 0.1% + 0.05% in settings, legacy TOUCH / 0 cost in outcomes", async () => {
    const pg = drizzle(new PGlite());
    await migrate(pg, { migrationsFolder: "./drizzle" });
    await pg.execute(sql`INSERT INTO settings (id) VALUES (1)`);
    expect((await pg.execute(sql`SELECT fill_model, fee_pct, slippage_pct FROM settings`)).rows[0]).toMatchObject({ fill_model: "MID", fee_pct: 0.1, slippage_pct: 0.05 });
    await pg.execute(sql`INSERT INTO signals (symbol, timeframe, candle_close_time, strategy) VALUES ('BTCUSDT','4h','2026-01-01T08:00:00Z','A')`);
    await pg.execute(sql`INSERT INTO signal_outcomes (signal_id) SELECT id FROM signals`);
    expect((await pg.execute(sql`SELECT fill_model, cost_pct, touch_entered_at, touch_r_gross FROM signal_outcomes`)).rows[0])
      .toMatchObject({ fill_model: "TOUCH", cost_pct: 0, touch_entered_at: null, touch_r_gross: null });
  });
});

describe("BinanceClient.getClosedKlinesRange", () => {
  const H = 15 * 60_000;
  const row = (i: number) => [i * H, "1", "2", "0.5", "1.5", "10", (i + 1) * H - 1, "15"];
  it("pages through 1000-candle responses, drops the unclosed candle and returns oldest first", async () => {
    const page1 = Array.from({ length: 1000 }, (_, i) => row(i));
    const page2 = Array.from({ length: 5 }, (_, i) => row(1000 + i));
    const f = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(page1))).mockResolvedValueOnce(new Response(JSON.stringify(page2)));
    const now = 1004 * H + 1000; // candle 1004 is still forming
    const client = new BinanceClient({ fetchImpl: f as unknown as typeof fetch, baseUrl: "https://x.test", now: () => now, sleep: async () => {} });
    const out = await client.getClosedKlinesRange("BTCUSDT", "15m", 0, 1_100 * H);
    expect(out).toHaveLength(1004);
    expect(out[0]!.openTime).toBe(0);
    expect(out.at(-1)!.openTime).toBe(1003 * H);
    expect(f).toHaveBeenCalledTimes(2);
    expect(String(f.mock.calls[1]![0])).toContain(`startTime=${1000 * H}`);
  });
});
