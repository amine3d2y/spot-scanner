import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/lib/db/schema";
import type { AnyDb } from "@/lib/db/types";
import { trackOutcomes } from "@/lib/outcomes/tracker";
import { clearReview, listSignals, saveReview } from "@/lib/signals/queries";
import { getStats } from "@/lib/stats/queries";
import { computeStats, type StatRow } from "@/lib/stats/compute";
import { toCsv, toJson, toText } from "@/lib/export/format";
import type { Candle } from "@/lib/candles/types";
import SignalHistoryCard from "@/components/SignalHistoryCard";
import StatsPanel from "@/components/StatsPanel";
import { renderToStaticMarkup } from "react-dom/server";

const M15 = 15 * 60_000;
const T0 = Date.UTC(2026, 0, 1, 8, 0, 0);
const k = (i: number, low: number, high: number): Candle => ({
  openTime: T0 + i * M15, open: low, high, low, close: (low + high) / 2, volume: 1, quoteVolume: 1, closeTime: T0 + (i + 1) * M15 - 1,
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

describe("trackOutcomes (real SQL on PGlite)", () => {
  it("moves signals through PENDING -> OPEN -> WON/LOST and reports events", async () => {
    const [win] = await db.insert(schema.signals).values(base("WINUSDT")).returning();
    const [lose] = await db.insert(schema.signals).values(base("LOSEUSDT")).returning();
    const [wait] = await db.insert(schema.signals).values(base("WAITUSDT")).returning();
    const [nt] = await db.insert(schema.signals).values(base("NOTRADEUSDT", { status: "NO_TRADE", verdict: "NO_TRADE", entryLow: null, entryHigh: null, stopLoss: null, t1: null, t2: null, t3: null })).returning();

    const candles: Record<string, Candle[]> = {
      WINUSDT: [k(0, 99, 101), k(1, 100, 116)],
      LOSEUSDT: [k(0, 99, 101), k(1, 94, 99)],
      WAITUSDT: [k(0, 101, 103)],
      NOTRADEUSDT: [k(0, 90, 120)],
    };
    const asked: string[] = [];
    const now = T0 + 3_600_000;
    const r = await trackOutcomes(db, async (s) => { asked.push(s); return candles[s]!; }, 7, now);

    expect(asked).not.toContain("NOTRADEUSDT");
    expect(r.checked).toBe(3);
    const status = async (id: number) => (await db.select().from(schema.signals).where(eq(schema.signals.id, id)))[0]!.status;
    expect(await status(win!.id)).toBe("WON");
    expect(await status(lose!.id)).toBe("LOST");
    expect(await status(wait!.id)).toBe("PENDING");
    expect(await status(nt!.id)).toBe("NO_TRADE");

    const [wo] = await db.select().from(schema.signalOutcomes).where(eq(schema.signalOutcomes.signalId, win!.id));
    expect(wo!.rResult).toBeCloseTo((1.5 + 2.75 + 4) / 3, 2);
    expect(wo!.hitT3At).not.toBeNull();
    expect(r.events.filter((e) => e.signalId === win!.id).map((e) => e.type).sort()).toEqual(["ENTERED", "T1", "T2", "T3"]);
    expect(r.events.filter((e) => e.signalId === lose!.id).map((e) => e.type).sort()).toEqual(["ENTERED", "SL"]);
  });

  it("is idempotent: a second run reports no new events and closed signals are not revisited", async () => {
    const r = await trackOutcomes(db, async () => [k(0, 101, 103)], 7, T0 + 3_600_000);
    expect(r.checked).toBe(1); // only WAIT is still open
    expect(r.events).toEqual([]);
  });

  it("expires a waiting signal after the configured days and emits one EXPIRED event", async () => {
    const late = T0 + 8 * 86_400_000;
    const r = await trackOutcomes(db, async () => [k(0, 101, 103)], 7, late);
    expect(r.events.map((e) => e.type)).toEqual(["EXPIRED"]);
    const [row] = await db.select().from(schema.signals).where(eq(schema.signals.symbol, "WAITUSDT"));
    expect(row!.status).toBe("EXPIRED");
  });

  it("skips a symbol whose candles cannot be fetched and retries next time", async () => {
    await db.insert(schema.signals).values(base("FLAKYUSDT", { candleCloseTime: new Date(T0 + 1000) }));
    const r = await trackOutcomes(db, async () => { throw new Error("429"); }, 7, T0 + 3_600_000);
    expect(r.checked).toBe(0);
    const [row] = await db.select().from(schema.signals).where(eq(schema.signals.symbol, "FLAKYUSDT"));
    expect(row!.status).toBe("PENDING");
  });
});

describe("reviews, list and stats", () => {
  it("saveReview keeps one review per signal and can be cleared", async () => {
    const items = await listSignals(db, { limit: 100 });
    const win = items.find((i) => i.signal.symbol === "WINUSDT")!;
    await saveReview(db, win.signal.id, "ENTERED", "  دخلت من الحد الأعلى ");
    await saveReview(db, win.signal.id, "IGNORED");
    const after = (await listSignals(db)).find((i) => i.signal.id === win.signal.id)!;
    expect(after.review?.action).toBe("IGNORED");
    expect(await db.select().from(schema.signalReviews).where(eq(schema.signalReviews.signalId, win.signal.id))).toHaveLength(1);
    await clearReview(db, win.signal.id);
    expect((await listSignals(db)).find((i) => i.signal.id === win.signal.id)!.review).toBeNull();
  });
  it("rejects a review for an unknown signal", async () => {
    await expect(saveReview(db, 99999, "ENTERED")).rejects.toThrow("الإشارة غير موجودة");
  });
  it("filters by status and returns newest first", async () => {
    const won = await listSignals(db, { statuses: ["WON"] });
    expect(won.map((i) => i.signal.symbol)).toEqual(["WINUSDT"]);
  });
  it("getStats reads real rows", async () => {
    await saveReview(db, (await listSignals(db)).find((i) => i.signal.symbol === "WINUSDT")!.signal.id, "ENTERED");
    const st = await getStats(db);
    expect(st.funnel.noTrade).toBe(1);
    expect(st.overall.n).toBe(2); // WIN + LOSE
    expect(st.overall.wins).toBe(1);
    expect(st.byReview.ENTERED.n).toBe(1);
    expect(st.funnel.neverEntered).toBe(1); // WAIT expired
  });
});

const row = (o: Partial<StatRow>): StatRow => ({
  status: "WON", verdict: "BUY_ZONE", strategy: "A", regimeState: "BULL", confidence: 75,
  entered: true, rResult: 2, durationMinutes: 60, review: null, ...o,
});

describe("computeStats", () => {
  const rows = [
    row({ rResult: 3 }), row({ rResult: -1, status: "LOST", strategy: "B", confidence: 55 }),
    row({ rResult: 0.5, status: "EXPIRED", durationMinutes: 180 }),
    row({ status: "EXPIRED", entered: false, rResult: null }),
    row({ status: "OPEN", rResult: null }),
    row({ status: "REJECTED", verdict: "BUY_ZONE", entered: false, rResult: null }),
    row({ status: "NO_TRADE", verdict: "NO_TRADE", entered: false, rResult: null }),
  ];
  const s = computeStats(rows);
  it("counts only entered, resolved signals as results", () => {
    expect(s.overall.n).toBe(3);
    expect(s.overall.wins).toBe(2);
    expect(s.overall.winRate).toBeCloseTo(2 / 3, 3);
    expect(s.overall.avgR).toBeCloseTo((3 - 1 + 0.5) / 3, 3);
    expect(s.overall.avgDurationMinutes).toBe(100);
  });
  it("builds the funnel", () => {
    expect(s.funnel).toMatchObject({ total: 7, noTrade: 1, rejected: 1, open: 1, neverEntered: 1 });
  });
  it("groups by strategy and confidence band", () => {
    expect(s.byStrategy.B!.n).toBe(1);
    expect(s.byConfidence["<60"]!.n).toBe(1);
    expect(s.byConfidence["70-79"]!.n).toBe(2);
  });
  it("handles an empty set", () => {
    const e = computeStats([]);
    expect(e.overall.winRate).toBeNull();
    expect(e.overall.avgR).toBeNull();
  });
  it("compares signals I entered vs ignored", () => {
    const c = computeStats([row({ review: "ENTERED", rResult: 2 }), row({ review: "IGNORED", rResult: -1, status: "LOST" }), row({ review: null })]);
    expect(c.byReview.ENTERED.avgR).toBe(2);
    expect(c.byReview.IGNORED.avgR).toBe(-1);
    expect(c.byReview.NONE.n).toBe(1);
  });
});

describe("export", () => {
  it("csv escapes quotes/commas and starts with a BOM", async () => {
    await db.insert(schema.signals).values(base("CSVUSDT", { reasoning: 'سبب، فيه "اقتباس"\nوسطر', candleCloseTime: new Date(T0 + 5000) }));
    const items = await listSignals(db, { limit: 100 });
    const csv = toCsv(items);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv.split("\r\n")[0]).toContain("symbol,strategy,status");
    expect(toCsv([])).toContain("id,created_at");
  });
  it("json is valid and keeps outcome/review", async () => {
    const parsed = JSON.parse(toJson(await listSignals(db, { limit: 100 })));
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed.find((p: { symbol: string }) => p.symbol === "WINUSDT").outcome.rResult).toBeGreaterThan(0);
  });
  it("txt is readable Arabic per signal", async () => {
    const txt = toText(await listSignals(db, { limit: 100 }));
    expect(txt).toContain("WINUSDT");
    expect(txt).toContain("الدخول: 98 – 100");
    expect(txt).toContain("مراجعتي: دخلت");
  });
});

describe("history UI", () => {
  it("renders a signal card with review buttons and the outcome", async () => {
    const item = (await listSignals(db, { limit: 100 })).find((i) => i.signal.symbol === "WINUSDT")!;
    const html = renderToStaticMarkup(<SignalHistoryCard item={item} />);
    expect(html).toContain("دخلت");
    expect(html).toContain("تجاهلت");
    expect(html).toContain("رابحة");
    expect(html).toContain("R");
  });
  it("hides review buttons for NO_TRADE", async () => {
    const item = (await listSignals(db, { limit: 100 })).find((i) => i.signal.symbol === "NOTRADEUSDT")!;
    expect(renderToStaticMarkup(<SignalHistoryCard item={item} />)).not.toContain("تجاهلت");
  });
  it("stats panel warns on a small sample", async () => {
    expect(renderToStaticMarkup(<StatsPanel stats={await getStats(db)} />)).toContain("العيّنة صغيرة");
  });
});
