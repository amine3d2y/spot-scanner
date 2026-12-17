import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { renderToStaticMarkup } from "react-dom/server";
import * as schema from "@/lib/db/schema";
import type { AnyDb } from "@/lib/db/types";
import { buildUserPayload } from "@/lib/ai/analyze";
import { confirmBullish1h } from "@/lib/detectors/confirm";
import type { Candidate, Strategy } from "@/lib/detectors/types";
import * as M from "@/lib/alerts/messages";
import { checkEntryZones, notifyNewSignal, notifyOutcomeEvents } from "@/lib/alerts/notify";
import type { DispatchDeps } from "@/lib/alerts/dispatcher";
import { confirmLines, isAlertableSignal, readConfirm1h, NOT_MET_LABEL } from "@/lib/signals/confirm-1h";
import { listSignals } from "@/lib/signals/queries";
import { getStats } from "@/lib/stats/queries";
import SignalCard from "@/components/SignalCard";
import StatsPanel from "@/components/StatsPanel";
import type { Ticker } from "@/lib/binance/types";
import { bullish1h, fromCloses } from "./helpers";

const ok = confirmBullish1h(bullish1h(100, true), 100);
const notOk = confirmBullish1h(bullish1h(100, false), 100);
const levels = (confirmation: unknown, conditionsMissing: string[] = ["تأكيد 1H"], strategy: Strategy = "A") =>
  ({ strategy, confirmation, conditionsMissing });
const view = { symbol: "AAAUSDT", strategy: "A", confidence: 80, rr: 2.5, entryLow: 98, entryHigh: 100, stopLoss: 95, t1: 105, t2: 110, t3: 115 };

describe("confirmation threshold", () => {
  it("records the reference level and the last closed 1H high", () => {
    const c = bullish1h(100, false), last = c[c.length - 1]!;
    expect(notOk).toMatchObject({ ok: false, refLevel: 100, lastHigh: last.high, lastCloseTime: last.closeTime });
  });
  it("keeps the reference level when there is not enough 1H data", () => {
    expect(confirmBullish1h([], 42)).toEqual({ tf: "1h", ok: false, detail: "بيانات 1H غير كافية", refLevel: 42 });
    expect(confirmLines(readConfirm1h(levels(confirmBullish1h([], 42)))).join(" ")).toContain("42.0000");
  });
  for (const [name, ref, lastHigh] of [["the previous high binds", 100, 104], ["the reference level binds", 110, 104]] as const) {
    it(`the displayed level is exactly the one confirmBullish1h applies (${name})`, () => {
      const base = fromCloses(Array(15).fill(102), { step: 3600_000, rangePct: 0.002 });
      base[14]!.high = lastHigh;
      expect(confirmBullish1h(base, ref).ok).toBe(false);
      const threshold = Math.max(ref, lastHigh);
      const next = (close: number) => [...base, { ...base[14]!, open: 101, low: 100, high: close, close }];
      expect(confirmBullish1h(next(threshold), ref).ok).toBe(false);
      expect(confirmBullish1h(next(threshold + 0.01), ref).ok).toBe(true);
      expect(confirmLines(readConfirm1h(levels(confirmBullish1h(base, ref))))[1]).toContain(`فوق ${threshold.toFixed(4)}`);
    });
  }
  it("does not leak the new fields into the model payload", () => {
    const c = {
      confirmation: notOk, rr: 2, rvol: 1, distFromSupportPct: 1, price: 101, entryLow: 98, entryHigh: 100, stopLoss: 95, targets: [105, 110, 115],
      levels: { supports: [], resistances: [], ema50: 99, ema200: 90, atr: 2 },
    } as unknown as Candidate;
    expect(buildUserPayload(c, { state: "BULL", reducedRisk: false }).confirmation_1h).toEqual({ tf: "1h", ok: false, detail: notOk.detail });
  });
});

describe("messages", () => {
  it("labels an unconfirmed signal and includes prices and threshold", () => {
    const m = M.newSignal({ ...view, confirm1h: readConfirm1h(levels(notOk)) });
    expect(m.body).toContain(NOT_MET_LABEL);
    expect(m.body).toContain("يتحقق التأكيد بإغلاق شمعة 1H صاعدة فوق");
    expect(m.body).toContain("منطقة الدخول");
  });
  it("has no label when confirmed", () => {
    expect(M.newSignal({ ...view, confirm1h: readConfirm1h(levels(ok)) }).body).not.toContain(NOT_MET_LABEL);
  });
  it("labels the entry-zone message too", () => {
    expect(M.entryZone({ ...view, confirm1h: readConfirm1h(levels(notOk)) }, 99).body).toContain(NOT_MET_LABEL);
  });
});

describe("isAlertableSignal", () => {
  for (const s of ["A", "B", "C", "D"] as const) {
    it(`strategy ${s}: unconfirmed pages as BUY_ZONE and as WATCH held back only by 1H`, () => {
      expect(isAlertableSignal("BUY_ZONE", levels(notOk, ["تأكيد 1H"], s))).toBe(true);
      expect(isAlertableSignal("WATCH", levels(notOk, ["تأكيد 1H"], s))).toBe(true);
    });
  }
  it("a WATCH with anything else missing stays silent", () => {
    expect(isAlertableSignal("WATCH", levels(notOk, ["تأكيد 1H", "لم يحدث Retest بعد"]))).toBe(false);
    expect(isAlertableSignal("WATCH", levels(ok, []))).toBe(false);
    expect(isAlertableSignal("WATCH", null)).toBe(false);
  });
  it("NO_TRADE never pages", () => expect(isAlertableSignal("NO_TRADE", levels(notOk))).toBe(false));
});

describe("with a database", () => {
  const pg = new PGlite();
  const db = drizzle(pg, { schema }) as unknown as AnyDb;
  const sent: string[] = [];
  let deps: DispatchDeps;
  let n = 0;
  const insert = async (verdict: "BUY_ZONE" | "WATCH", codeLevels: Record<string, unknown> | null, r: number | null = null) => {
    const [row] = await db.insert(schema.signals).values({
      symbol: `S${++n}USDT`, timeframe: "4h", candleCloseTime: new Date(n * 1000), strategy: "A",
      verdict, status: r === null ? "PENDING" : "WON", codeLevels, confidence: 80, rr: 2.5,
      entryLow: 98, entryHigh: 100, stopLoss: 95, t1: 105, t2: 110, t3: 115,
    }).returning();
    if (r !== null) await db.insert(schema.signalOutcomes).values({ signalId: row!.id, enteredZoneAt: new Date(), rResult: r });
    return row!;
  };

  beforeAll(async () => {
    await migrate(drizzle(pg), { migrationsFolder: "drizzle" });
    const [settings] = await db.insert(schema.settings).values({ id: 1 }).returning();
    deps = { db, settings: settings!, sendTelegram: async (t) => { sent.push(t); return true; } };
  });
  afterAll(() => pg.close());
  beforeEach(async () => {
    sent.length = 0;
    await db.delete(schema.signals);
    await db.delete(schema.alerts);
    await db.delete(schema.alertCooldowns);
  });

  it("sends an unconfirmed WATCH to Telegram with the label", async () => {
    const s = await insert("WATCH", levels(notOk));
    const res = await notifyNewSignal(deps, { ...view, id: s.id, symbol: s.symbol, verdict: "WATCH", codeLevels: s.codeLevels });
    expect(res?.status).toBe("created");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(NOT_MET_LABEL);
    expect(sent[0]).toContain("(مراقبة)");
  });
  it("the confidence threshold still applies", async () => {
    const s = await insert("BUY_ZONE", levels(notOk));
    expect(await notifyNewSignal(deps, { ...view, confidence: 10, id: s.id, verdict: "BUY_ZONE", codeLevels: s.codeLevels })).toBeNull();
  });
  it("stores the signal unchanged: no verdict or status rewrite", async () => {
    const s = await insert("WATCH", levels(notOk));
    await notifyNewSignal(deps, { ...view, id: s.id, verdict: "WATCH", codeLevels: s.codeLevels });
    const [after] = await listSignals(db);
    expect(after!.signal).toMatchObject({ verdict: "WATCH", status: "PENDING" });
  });
  it("entry-zone alerts (live check) follow the same rule", async () => {
    const a = await insert("WATCH", levels(notOk));
    const b = await insert("WATCH", levels(notOk, ["تأكيد 1H", "حجم الاختراق ضعيف"]));
    await checkEntryZones(deps, [a, b].map((x) => ({ symbol: x.symbol, lastPrice: 99 }) as Ticker));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(NOT_MET_LABEL);
  });
  it("entry-zone alerts (tracker event) follow the same rule", async () => {
    const a = await insert("WATCH", levels(notOk));
    const b = await insert("WATCH", levels(ok, []));
    await notifyOutcomeEvents(deps, [a, b].map((x) => ({ signalId: x.id, type: "ENTERED" }) as Parameters<typeof notifyOutcomeEvents>[1][number]));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(NOT_MET_LABEL);
  });
  it("shows the badge on the card, and none for unknown", async () => {
    await insert("BUY_ZONE", levels(ok, []));
    let [x] = await listSignals(db);
    expect(renderToStaticMarkup(<SignalCard item={x!} />).replace(/<!-- -->/g, "")).toContain("تأكيد 1H: متحقق");
    expect(renderToStaticMarkup(<SignalCard item={{ ...x!, signal: { ...x!.signal, codeLevels: levels(notOk) } }} />).replace(/<!-- -->/g, "")).toContain("تأكيد 1H: غير متحقق");
    expect(renderToStaticMarkup(<SignalCard item={{ ...x!, signal: { ...x!.signal, codeLevels: null } }} />)).not.toContain("تأكيد 1H");
  });
  it("splits the statistics by confirmation", async () => {
    await insert("BUY_ZONE", levels(ok, []), 2);
    await insert("BUY_ZONE", levels(notOk), -1);
    await insert("WATCH", levels(notOk), 1);
    await insert("BUY_ZONE", null, 0.5);
    const st = await getStats(db);
    expect(st.byConfirm1h["مع تأكيد 1H"]).toMatchObject({ n: 1, avgR: 2 });
    expect(st.byConfirm1h["بدون تأكيد 1H"]).toMatchObject({ n: 2, avgR: 0 });
    expect(st.byConfirm1h["غير معروف"]).toMatchObject({ n: 1, avgR: 0.5 });
    expect(renderToStaticMarkup(<StatsPanel stats={st} />)).toContain("حسب تأكيد 1H");
  });
});
