import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import * as schema from "@/lib/db/schema";
import type { AnyDb } from "@/lib/db/types";

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db/client", () => ({ getDb: () => h.db }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));

import ModeBadge from "@/components/ModeBadge";
import ModeComparisonPanel from "@/components/ModeComparisonPanel";
import ModeFilter from "@/components/ModeFilter";
import SignalCard from "@/components/SignalCard";
import SignalHistoryCard from "@/components/SignalHistoryCard";
import StatsPanel from "@/components/StatsPanel";
import * as M from "@/lib/alerts/messages";
import { findAgreement, notifyNewSignal, type NewSignalInfo } from "@/lib/alerts/notify";
import type { DispatchDeps } from "@/lib/alerts/dispatcher";
import { toCsv, toJson, toText } from "@/lib/export/format";
import { freeSignalAlert } from "@/lib/free/scan";
import type { FreeValidatedSignal } from "@/lib/free/validate";
import { MODE_LABEL, parseMode } from "@/lib/signals/mode";
import { NOT_MET_LABEL } from "@/lib/signals/confirm-1h";
import { listSignals } from "@/lib/signals/queries";
import type { StatRow } from "@/lib/stats/compute";
import { computeModeSummary, computeOverlap, tokenPricing, type ModeStatRow } from "@/lib/stats/modes";
import { getModeComparison, getStats } from "@/lib/stats/queries";

const flat = (s: string) => s.replace(/<!-- -->/g, "");

// ---------------------------------------------------------------------------------------------------------------- pure
const row = (o: Partial<StatRow> = {}): StatRow => ({
  mode: "CODE_REVIEW", status: "WON", verdict: "BUY_ZONE", strategy: "A", regimeState: "BULL", confidence: 80,
  entered: true, rResult: 2, durationMinutes: 60, review: null, ...o,
});

describe("mode helpers", () => {
  it("parses the query value; anything unknown means both modes", () => {
    expect(parseMode("FREE")).toBe("FREE");
    expect(parseMode("CODE_REVIEW")).toBe("CODE_REVIEW");
    for (const v of [null, undefined, "", "all", "free", "X"]) expect(parseMode(v)).toBeNull();
  });
  it("names the modes", () => {
    expect(MODE_LABEL).toEqual({ CODE_REVIEW: "كود + مراجعة", FREE: "تحليل حر" });
  });
});

describe("tokenPricing", () => {
  it("needs both prices", () => {
    expect(tokenPricing({ AI_PRICE_IN_PER_MTOK: "3", AI_PRICE_OUT_PER_MTOK: "15" })).toEqual({ inPerMTok: 3, outPerMTok: 15 });
    expect(tokenPricing({ AI_PRICE_IN_PER_MTOK: "3" })).toBeNull();
    expect(tokenPricing({ AI_PRICE_IN_PER_MTOK: "", AI_PRICE_OUT_PER_MTOK: "" })).toBeNull();
    expect(tokenPricing({ AI_PRICE_IN_PER_MTOK: "abc", AI_PRICE_OUT_PER_MTOK: "15" })).toBeNull();
    expect(tokenPricing({ AI_PRICE_IN_PER_MTOK: "-1", AI_PRICE_OUT_PER_MTOK: "15" })).toBeNull();
    expect(tokenPricing({})).toBeNull();
  });
});

describe("computeModeSummary", () => {
  const rows: StatRow[] = [
    row({ status: "WON", rResult: 2 }),
    row({ status: "LOST", rResult: -1 }),
    row({ status: "EXPIRED", entered: false, rResult: null }),
    row({ status: "PENDING", entered: false, rResult: null }),
    row({ status: "NO_TRADE", verdict: "NO_TRADE", entered: false, rResult: null }),
    row({ mode: "FREE", status: "WON", rResult: 9 }), // another mode: must not leak in
  ];
  const usage = { calls: 10, tokensIn: 100_000, tokensOut: 20_000 };
  const s = computeModeSummary(rows, "CODE_REVIEW", { analyzed: 10, tracked: 4 }, usage, { inPerMTok: 3, outPerMTok: 15 });

  it("counts entry rate over signals that are no longer waiting, results and R", () => {
    expect(s).toMatchObject({ analyzed: 10, tracked: 4, resolved: 3, entered: 2, entryRate: 0.6667, results: 2, winRate: 0.5, avgR: 0.5 });
  });
  it("derives tokens per analysis and the cost of one tracked signal", () => {
    expect(s.tokens).toEqual({ in: 100_000, out: 20_000, total: 120_000 });
    expect(s.tokensPerAnalysis).toBe(12_000);
    expect(s.costUsd).toBe(0.6);          // 0.1M*3 + 0.02M*15
    expect(s.costPerSignalUsd).toBe(0.15); // 0.6 / 4 tracked
  });
  it("shows no cost without prices, and no tokens without usage", () => {
    expect(computeModeSummary(rows, "CODE_REVIEW", { analyzed: 10, tracked: 4 }, usage, null)).toMatchObject({ costUsd: null, costPerSignalUsd: null, tokensPerAnalysis: 12_000 });
    expect(computeModeSummary(rows, "CODE_REVIEW", { analyzed: 10, tracked: 4 }, { calls: 0, tokensIn: 0, tokensOut: 0 }, null)).toMatchObject({ tokens: null, tokensPerAnalysis: null });
  });
  it("rows without a mode belong to CODE_REVIEW; the other mode is computed separately", () => {
    const legacy = [row({ mode: undefined, rResult: 1.5 })];
    expect(computeModeSummary(legacy, "CODE_REVIEW", { analyzed: 1, tracked: 1 }, null, null).avgR).toBe(1.5);
    expect(computeModeSummary(legacy, "FREE", { analyzed: 0, tracked: 0 }, null, null)).toMatchObject({ results: 0, avgR: null, entryRate: null });
    expect(computeModeSummary(rows, "FREE", { analyzed: 1, tracked: 1 }, null, null).avgR).toBe(9);
  });
});

describe("computeOverlap", () => {
  const T = 1_700_000_000_000;
  const r = (symbol: string, mode: "CODE_REVIEW" | "FREE", o: Partial<ModeStatRow> = {}): ModeStatRow => ({ ...row({ mode }), symbol, candleCloseTime: T, mode, ...o });
  const o = computeOverlap([
    r("BTCUSDT", "CODE_REVIEW", { rResult: 2 }), r("BTCUSDT", "CODE_REVIEW", { strategy: "C", rResult: 1 }), r("BTCUSDT", "FREE", { status: "LOST", rResult: -1 }),
    r("ETHUSDT", "CODE_REVIEW", { rResult: 1 }),
    r("SOLUSDT", "FREE", { rResult: 3 }),
    r("ADAUSDT", "CODE_REVIEW", { verdict: "NO_TRADE", status: "NO_TRADE", entered: false, rResult: null }), r("ADAUSDT", "FREE", { rResult: 1 }),
    r("BTCUSDT", "FREE", { candleCloseTime: T + 14_400_000, rResult: 4 }), // same symbol, another candle: a separate cell
  ]);
  it("finds what both modes found on the same symbol and candle (NO_TRADE does not count)", () => {
    expect(o.both.cells).toBe(1);
    expect(o.both.codeReview).toMatchObject({ n: 2, avgR: 1.5 }); // two CODE_REVIEW signals in the same cell
    expect(o.both.free).toMatchObject({ n: 1, avgR: -1 });
  });
  it("finds what only one mode found", () => {
    expect(o.onlyCodeReview).toMatchObject({ cells: 1, result: { n: 1, avgR: 1 } });
    expect(o.onlyFree).toMatchObject({ cells: 3, result: { n: 3 } }); // SOL, ADA and BTC on the later candle
    expect(o.onlyFree.result.avgR).toBeCloseTo((3 + 1 + 4) / 3, 2);
  });
});

// ------------------------------------------------------------------------------------------------------------ with a DB
describe("with a database", () => {
  const pg = new PGlite();
  const db = drizzle(pg, { schema }) as unknown as AnyDb;
  const T = new Date("2026-12-10T08:00:00Z");
  let n = 0;
  const add = async (
    mode: "CODE_REVIEW" | "FREE", o: Partial<typeof schema.signals.$inferInsert> = {}, out: { r: number; entered?: boolean } | null = null,
  ) => {
    const [s] = await db.insert(schema.signals).values({
      symbol: `S${++n}USDT`, timeframe: "4h", candleCloseTime: T, strategy: mode === "FREE" ? "E" : "A", mode,
      verdict: "BUY_ZONE", status: "WON", confidence: 80, rr: 2.5, entryLow: 98, entryHigh: 100, stopLoss: 95, t1: 105, t2: 110, t3: 115,
      regimeState: "BULL", ...o,
    }).returning();
    if (out) await db.insert(schema.signalOutcomes).values({ signalId: s!.id, enteredZoneAt: out.entered === false ? null : T, rResult: out.r });
    return s!;
  };
  const clear = async () => {
    for (const t of [schema.alerts, schema.alertCooldowns, schema.signals, schema.aiUsage, schema.aiUsageFree]) await db.delete(t);
  };

  beforeAll(async () => {
    h.db = db;
    vi.stubEnv("DATABASE_URL", "postgres://unused@localhost/unused");
    await migrate(drizzle(pg), { migrationsFolder: "drizzle" });
    await db.insert(schema.settings).values({ id: 1 });
  });
  afterAll(async () => { vi.unstubAllEnvs(); await pg.close(); });
  beforeEach(async () => { await clear(); n = 0; });

  describe("statistics per mode", () => {
    it("adding FREE signals does not change the CODE_REVIEW statistics", async () => {
      await add("CODE_REVIEW", {}, { r: 2 });
      await add("CODE_REVIEW", { status: "LOST" }, { r: -1 });
      await add("CODE_REVIEW", { verdict: "NO_TRADE", status: "NO_TRADE" });
      const before = await getStats(db);
      await add("FREE", {}, { r: 5 });
      await add("FREE", { verdict: "WATCH", status: "PENDING" });
      expect(await getStats(db)).toEqual(before);
      expect(before.overall).toMatchObject({ n: 2, avgR: 0.5 });
    });
    it("FREE has its own statistics", async () => {
      await add("CODE_REVIEW", {}, { r: 2 });
      await add("FREE", {}, { r: 5 });
      await add("FREE", { status: "LOST" }, { r: -1 });
      const free = await getStats(db, "FREE");
      expect(free.funnel.total).toBe(2);
      expect(free.overall).toMatchObject({ n: 2, avgR: 2 });
      expect(Object.keys(free.byStrategy)).toEqual(["E"]);
    });
    it("lists signals of one mode only when asked", async () => {
      await add("CODE_REVIEW"); await add("FREE"); await add("FREE");
      expect((await listSignals(db, {})).length).toBe(3);
      expect((await listSignals(db, { mode: "FREE" })).map((i) => i.signal.mode)).toEqual(["FREE", "FREE"]);
      expect((await listSignals(db, { mode: "CODE_REVIEW" })).length).toBe(1);
    });
  });

  describe("getModeComparison", () => {
    it("puts the two modes side by side with tokens, cost and overlap", async () => {
      // CODE_REVIEW: BTC won; one NO_TRADE. FREE: the same BTC cell (lost), a WATCH still pending, a NO_TRADE.
      await add("CODE_REVIEW", { symbol: "BTCUSDT" }, { r: 2 });
      await add("CODE_REVIEW", { symbol: "XRPUSDT", verdict: "NO_TRADE", status: "NO_TRADE" });
      await add("FREE", { symbol: "BTCUSDT", status: "LOST" }, { r: -1 });
      await add("FREE", { symbol: "DOGEUSDT", verdict: "WATCH", status: "PENDING" });
      await add("FREE", { symbol: "LTCUSDT", verdict: "NO_TRADE", status: "NO_TRADE" });
      await db.insert(schema.aiUsage).values({ day: "2026-12-09", calls: 3, tokensIn: 20_000, tokensOut: 4_000 });
      await db.insert(schema.aiUsage).values({ day: "2026-12-10", calls: 2, tokensIn: 30_000, tokensOut: 6_000 });
      await db.insert(schema.aiUsageFree).values({ day: "2026-12-10", calls: 3, tokensIn: 90_000, tokensOut: 30_000 });

      const c = await getModeComparison(db, { inPerMTok: 3, outPerMTok: 15 });
      expect(c.codeReview).toMatchObject({
        analyzed: 2, tracked: 1, resolved: 1, entered: 1, entryRate: 1, results: 1, avgR: 2,
        tokens: { in: 50_000, out: 10_000, total: 60_000 }, tokensPerAnalysis: 30_000, costUsd: 0.3, costPerSignalUsd: 0.3,
      });
      expect(c.free).toMatchObject({
        analyzed: 3, tracked: 2, resolved: 1, entered: 1, entryRate: 1, results: 1, avgR: -1,
        tokens: { in: 90_000, out: 30_000, total: 120_000 }, tokensPerAnalysis: 40_000, costUsd: 0.72, costPerSignalUsd: 0.36,
      });
      expect(c.overlap).toMatchObject({ both: { cells: 1 }, onlyCodeReview: { cells: 0 }, onlyFree: { cells: 1 } });
    });
    it("works on an empty database and without prices", async () => {
      const c = await getModeComparison(db, null);
      expect(c.free).toMatchObject({ analyzed: 0, tracked: 0, tokens: null, costUsd: null, avgR: null });
      expect(c.overlap.both.cells).toBe(0);
    });
  });

  describe("display", () => {
    it("shows the mode on the home card and on the history card", async () => {
      await add("CODE_REVIEW", { status: "PENDING" }); await add("FREE", { status: "PENDING" });
      const items = await listSignals(db, {});
      const html = items.map((i) => flat(renderToStaticMarkup(<SignalCard item={i} />) + renderToStaticMarkup(<SignalHistoryCard item={i} />)));
      expect(html.filter((x) => x.includes('data-mode="FREE"') && x.includes("تحليل حر"))).toHaveLength(1);
      expect(html.filter((x) => x.includes('data-mode="CODE_REVIEW"') && x.includes("كود + مراجعة"))).toHaveLength(1);
    });
    it("renders the comparison panel with the experimental warning, the overlap table and the missing-price hint", async () => {
      await add("CODE_REVIEW", { symbol: "BTCUSDT" }, { r: 2 });
      await add("FREE", { symbol: "BTCUSDT" }, { r: 1 });
      const html = flat(renderToStaticMarkup(<ModeComparisonPanel cmp={await getModeComparison(db, null)} />));
      expect(html).toContain("مقارنة الوضعين");
      expect(html).toContain("وضع التحليل الحر تجريبي: يُقيَّم بنتائجه الحية فقط");
      expect(html).toContain("وجدها الوضعان");
      expect(html).toContain("وجدها التحليل الحر فقط");
      expect(html).toContain("AI_PRICE_IN_PER_MTOK");
      expect(html).toContain("العيّنة صغيرة");
    });
    it("the stats panel takes a title and labels the FREE strategies", async () => {
      await add("FREE", {}, { r: 1 });
      const html = flat(renderToStaticMarkup(<StatsPanel stats={await getStats(db, "FREE")} title="الإحصائيات: تحليل حر" id="x" />));
      expect(html).toContain("الإحصائيات: تحليل حر");
      expect(html).toContain("E — ارتداد (حر)");
    });
    it("the filter marks the current mode", () => {
      const html = flat(renderToStaticMarkup(<ModeFilter current="FREE" />));
      expect(html).toMatch(/href="\/history\?mode=FREE"[^>]*aria-current="page"|aria-current="page"[^>]*href="\/history\?mode=FREE"/);
      expect(html).toContain('href="/history"');
      expect(html).toContain('href="/history?mode=CODE_REVIEW"');
      expect(html.match(/aria-current/g)).toHaveLength(1);
    });
    it("the badge names the mode", () => {
      expect(renderToStaticMarkup(<ModeBadge mode="FREE" />)).toContain("تحليل حر");
    });
  });

  describe("export", () => {
    it("labels the mode in CSV, TXT and JSON", async () => {
      await add("CODE_REVIEW"); await add("FREE");
      const items = await listSignals(db, {});
      const csv = toCsv(items);
      const head = csv.split("\r\n")[0]!;
      expect(head.endsWith(",review_note,mode,mode_label")).toBe(true);
      expect(head).toContain("symbol,strategy,status"); // older columns keep their order
      expect(csv).toContain("FREE,تحليل حر");
      expect(csv).toContain("CODE_REVIEW,كود + مراجعة");
      const txt = toText(items);
      expect(txt).toContain("الوضع: تحليل حر");
      expect(txt).toContain("الوضع: كود + مراجعة");
      expect(JSON.parse(toJson(items)).map((x: { mode: string }) => x.mode).sort()).toEqual(["CODE_REVIEW", "FREE"]);
    });
  });

  describe("alerts when both modes agree", () => {
    let settings: typeof schema.settings.$inferSelect;
    let now: number;
    const deps = (): DispatchDeps => ({ db, settings, now: () => now });
    // alerts.signal_id is a foreign key: `id` must be a stored signal (the tests add one per mode first).
    const info = (mode: "CODE_REVIEW" | "FREE", o: Partial<NewSignalInfo> & { id: number }): NewSignalInfo => ({
      verdict: "BUY_ZONE", symbol: "BTCUSDT", strategy: mode === "FREE" ? "E" : "A", confidence: 80, rr: 2.5,
      entryLow: 98, entryHigh: 100, stopLoss: 95, t1: 105, t2: 110, t3: 115, mode, ...o,
    });
    const alerts = () => db.select().from(schema.alerts);

    beforeEach(async () => {
      const [row] = await db.select().from(schema.settings).where(eq(schema.settings.id, 1));
      settings = row!;
      now = Date.now();
    });

    it("sends ONE alert naming both modes, whichever mode notifies first", async () => {
      const cr = await add("CODE_REVIEW", { symbol: "BTCUSDT", confidence: 75 });
      const fr = await add("FREE", { symbol: "BTCUSDT", confidence: 82 });
      const first = await notifyNewSignal(deps(), info("FREE", { id: fr.id, confidence: 82 }));
      expect(first?.status).toBe("created");
      expect((await notifyNewSignal(deps(), info("CODE_REVIEW", { id: cr.id, confidence: 75 })))?.status).toBe("suppressed");
      const [a, ...rest] = await alerts();
      expect(rest).toEqual([]);
      expect(a!.title).toContain("اتفاق الوضعين");
      expect(a!.body).toContain("كود + مراجعة (سيناريو A، ثقة 75)");
      expect(a!.body).toContain("تحليل حر (سيناريو E، ثقة 82)");
    });
    it("the CODE_REVIEW side can carry the merged alert too", async () => {
      const cr = await add("CODE_REVIEW", { symbol: "BTCUSDT" }); const fr = await add("FREE", { symbol: "BTCUSDT" });
      await notifyNewSignal(deps(), info("CODE_REVIEW", { id: cr.id }));
      expect((await notifyNewSignal(deps(), info("FREE", { id: fr.id })))?.status).toBe("suppressed");
      const all = await alerts();
      expect(all).toHaveLength(1);
      expect(all[0]!.title).toContain("اتفاق الوضعين");
    });
    it("uses the same threshold: a weak, rejected, WATCH, old or same-mode signal is not an agreement", async () => {
      const other = (o: Partial<typeof schema.signals.$inferInsert>) => add("CODE_REVIEW", { symbol: "BTCUSDT", ...o });
      for (const o of [{ confidence: 69 }, { status: "REJECTED" as const }, { verdict: "WATCH" as const }, { status: "NO_TRADE" as const }]) {
        await db.delete(schema.signals);
        await other(o);
        expect(await findAgreement(deps(), { symbol: "BTCUSDT", verdict: "BUY_ZONE", mode: "FREE" })).toBeNull();
      }
      await db.delete(schema.signals);
      await other({ createdAt: new Date(now - (settings.cooldownMinutes + 5) * 60_000) });
      expect(await findAgreement(deps(), { symbol: "BTCUSDT", verdict: "BUY_ZONE", mode: "FREE" })).toBeNull();
      await db.delete(schema.signals);
      await add("FREE", { symbol: "BTCUSDT" });
      expect(await findAgreement(deps(), { symbol: "BTCUSDT", verdict: "BUY_ZONE", mode: "FREE" })).toBeNull(); // same mode
      expect(await findAgreement(deps(), { symbol: "ETHUSDT", verdict: "BUY_ZONE", mode: "CODE_REVIEW" })).toBeNull(); // other symbol
    });
    it("a WATCH alert never claims agreement", async () => {
      await add("CODE_REVIEW", { symbol: "BTCUSDT" });
      expect(await findAgreement(deps(), { symbol: "BTCUSDT", verdict: "WATCH", mode: "FREE" })).toBeNull();
    });
    it("without agreement the alert is as before; FREE alone says so in the title", async () => {
      const cr = await add("CODE_REVIEW", { symbol: "BTCUSDT" });
      const fr = await add("FREE", { symbol: "ETHUSDT" });
      await notifyNewSignal(deps(), info("CODE_REVIEW", { id: cr.id }));
      await notifyNewSignal(deps(), info("FREE", { id: fr.id, symbol: "ETHUSDT" }));
      const t = (await alerts()).map((a) => a.title).sort();
      expect(t).toEqual(["إشارة شراء: BTC/USDT — سيناريو A", "إشارة شراء: ETH/USDT — سيناريو E (تحليل حر)"]);
    });
    it("a signal that never reaches the threshold stays silent in both modes", async () => {
      await add("CODE_REVIEW", { symbol: "BTCUSDT" });
      const fr = await add("FREE", { symbol: "BTCUSDT", confidence: 69 });
      expect(await notifyNewSignal(deps(), info("FREE", { id: fr.id, confidence: 69 }))).toBeNull();
      expect(await alerts()).toEqual([]);
    });
    it("message text is plain for a single mode", () => {
      expect(M.newSignal({ ...info("CODE_REVIEW", { id: 1 }), entryLow: 98 }).body).not.toContain("اتفاق");
    });

    describe("FREE signals reach the alert pipeline (freeSignalAlert)", () => {
      const g = (o: Partial<FreeValidatedSignal> = {}) => ({
        verdict: "BUY_ZONE", dbStrategy: "E", strategyName: "ارتداد", confidence: 80, rr: 2.75,
        entryLow: 98, entryHigh: 100, stopLoss: 95, t1: 105, t2: 110, t3: 115, ...o,
      }) as unknown as FreeValidatedSignal;
      const confirmation = { tf: "1h", ok: false, detail: "x", refLevel: 99, lastHigh: 99.5, lastCloseTime: Date.UTC(2026, 11, 10, 7, 59, 59, 999) };

      it("alerts with the stored 1H confirmation and the FREE tag", async () => {
        const s = await add("FREE", { symbol: "SOLUSDT", status: "PENDING", codeLevels: { mode: "FREE", confirmation } });
        await freeSignalAlert(db, "BULL")({ id: s.id, symbol: "SOLUSDT", signal: g() });
        const [a] = await alerts();
        expect(a!.title).toBe("إشارة شراء: SOL/USDT — سيناريو E (تحليل حر)");
        expect(a!.body).toContain(NOT_MET_LABEL);
        expect(a!.body).toContain("السوق: صاعد");
      });
      it("merges with an agreeing CODE_REVIEW signal", async () => {
        await add("CODE_REVIEW", { symbol: "SOLUSDT", status: "PENDING" });
        const s = await add("FREE", { symbol: "SOLUSDT", status: "PENDING" });
        await freeSignalAlert(db, "BULL")({ id: s.id, symbol: "SOLUSDT", signal: g() });
        expect((await alerts())[0]!.title).toContain("اتفاق الوضعين");
      });
      it("does nothing for a signal without prices (NO_TRADE)", async () => {
        const s = await add("FREE", { symbol: "SOLUSDT", verdict: "NO_TRADE", status: "NO_TRADE" });
        await freeSignalAlert(db, "BULL")({ id: s.id, symbol: "SOLUSDT", signal: g({ verdict: "NO_TRADE", entryLow: null, entryHigh: null, stopLoss: null, t1: null, t2: null, t3: null, rr: null }) });
        expect(await alerts()).toEqual([]);
      });
    });
  });
});
