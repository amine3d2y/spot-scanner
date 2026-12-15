import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import * as schema from "@/lib/db/schema";
import type { AnyDb } from "@/lib/db/types";
import { sendTelegram } from "@/lib/alerts/telegram";
import * as M from "@/lib/alerts/messages";
import { dispatchAlert, type AlertInput, type DispatchDeps } from "@/lib/alerts/dispatcher";
import {
  checkEntryZones, isAlertWorthyMover, notifyNewMovers, notifyNewSignal, notifyOutcomeEvents, notifyRegimeChange,
} from "@/lib/alerts/notify";
import { countUnread, listAlerts, markRead } from "@/lib/alerts/queries";
import { ago } from "@/lib/alerts/labels";
import { saveReview } from "@/lib/signals/queries";
import AlertsBell from "@/components/AlertsBell";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));

const noSleep = async () => {};
const tgOpts = { token: "T", chatId: "C", sleep: noSleep };
const res = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });

describe("sendTelegram", () => {
  it("posts plain text to the bot API", async () => {
    const f = vi.fn(async () => res(200));
    expect(await sendTelegram("مرحبا", { ...tgOpts, fetchImpl: f as unknown as typeof fetch })).toBe(true);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.telegram.org/botT/sendMessage");
    expect(JSON.parse(init.body as string)).toMatchObject({ chat_id: "C", text: "مرحبا" });
    expect(JSON.parse(init.body as string).parse_mode).toBeUndefined();
  });
  it("retries once on 429 honouring retry_after", async () => {
    const sleep = vi.fn(async () => {});
    const f = vi.fn().mockResolvedValueOnce(res(429, { parameters: { retry_after: 3 } })).mockResolvedValueOnce(res(200));
    expect(await sendTelegram("x", { ...tgOpts, sleep, fetchImpl: f as unknown as typeof fetch })).toBe(true);
    expect(sleep).toHaveBeenCalledWith(3000);
    expect(f).toHaveBeenCalledTimes(2);
  });
  it("does not retry a 4xx (bad token / chat)", async () => {
    const f = vi.fn(async () => res(401));
    expect(await sendTelegram("x", { ...tgOpts, fetchImpl: f as unknown as typeof fetch })).toBe(false);
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("retries a network error once, then returns false without throwing", async () => {
    const f = vi.fn(async () => { throw new Error("ECONNRESET"); });
    expect(await sendTelegram("x", { ...tgOpts, fetchImpl: f as unknown as typeof fetch })).toBe(false);
    expect(f).toHaveBeenCalledTimes(2);
  });
  it("truncates to Telegram's limit", async () => {
    const f = vi.fn(async () => res(200));
    await sendTelegram("a".repeat(9000), { ...tgOpts, fetchImpl: f as unknown as typeof fetch });
    expect(JSON.parse(((f.mock.calls[0] as unknown) as [string, RequestInit])[1].body as string).text.length).toBe(4000);
  });
});

describe("messages", () => {
  const sig: M.SignalView = { symbol: "SOLUSDT", strategy: "A", confidence: 78, rr: 2.75, entryLow: 98, entryHigh: 100, stopLoss: 95, t1: 105, t2: 110, t3: 115, regimeState: "BULL" };
  it("new signal has levels, rr and confidence", () => {
    const m = M.newSignal(sig);
    expect(m.title).toContain("SOL/USDT");
    expect(m.body).toContain("2.75");
    expect(m.body).toContain("78");
  });
  it("telegram text carries the disclaimer and a history link", () => {
    const t = M.telegramText(M.stopHit("SOLUSDT", 95), "https://x.netlify.app/");
    expect(t).toContain("أداة مساعدة وليست نصيحة مالية");
    expect(t).toContain("https://x.netlify.app/history");
    expect(M.telegramText(M.stopHit("SOLUSDT", 95))).not.toContain("http");
  });
  it("extended movers are told not to chase", () => {
    const m = M.newMover({ symbol: "AAAUSDT", window: "1h", changePct: 16.2, tier: 15, class: "EXTENDED", rvol: 3, pullbackZone: { low: 1, high: 2 } });
    expect(m.title).toContain("متمدد");
    expect(m.body).toContain("لا تطارد");
  });
});

let db: AnyDb;
let settings: typeof schema.settings.$inferSelect;
beforeAll(async () => {
  const pg = drizzle(new PGlite(), { schema });
  await migrate(pg, { migrationsFolder: "./drizzle" });
  db = pg as unknown as AnyDb;
  await db.insert(schema.settings).values({ id: 1 });
});
beforeEach(async () => {
  await db.delete(schema.alerts);
  await db.delete(schema.alertCooldowns);
  await db.delete(schema.signals);
  settings = (await db.select().from(schema.settings))[0]!;
});

const deps = (over: Partial<DispatchDeps> = {}): DispatchDeps => ({ db, settings, ...over });
const input = (o: Partial<AlertInput> = {}): AlertInput => ({
  type: "NEW_MOVER", symbol: "AAAUSDT", title: "t", body: "b", key: "AAAUSDT", mode: "cooldown", ...o,
});

describe("settings defaults", () => {
  it("telegram is enabled by default after migrations", () => expect(settings.telegramEnabled).toBe(true));
});

describe("dispatchAlert", () => {
  it("stores an unread alert", async () => {
    const r = await dispatchAlert(input(), deps());
    expect(r.status).toBe("created");
    expect(await countUnread(db)).toBe(1);
  });
  it("respects the per-type switch", async () => {
    const s = { ...settings, alertsEnabled: { ...settings.alertsEnabled, NEW_MOVER: false } };
    expect((await dispatchAlert(input(), deps({ settings: s }))).status).toBe("disabled");
    expect(await countUnread(db)).toBe(0);
  });
  it("cooldown suppresses the same key, then allows it after the window", async () => {
    let now = 1_800_000_000_000;
    const d = deps({ now: () => now });
    expect((await dispatchAlert(input(), d)).status).toBe("created");
    now += 10 * 60_000;
    expect((await dispatchAlert(input(), d)).status).toBe("suppressed");
    now += settings.cooldownMinutes * 60_000;
    expect((await dispatchAlert(input(), d)).status).toBe("created");
    expect((await listAlerts(db)).length).toBe(2);
  });
  it("cooldown is per key and per type", async () => {
    const d = deps();
    await dispatchAlert(input(), d);
    expect((await dispatchAlert(input({ key: "BBBUSDT", symbol: "BBBUSDT" }), d)).status).toBe("created");
    expect((await dispatchAlert(input({ type: "NEW_SIGNAL" }), d)).status).toBe("created");
  });
  it("'once' never repeats, even much later", async () => {
    let now = 1_800_000_000_000;
    const d = deps({ now: () => now });
    await dispatchAlert(input({ type: "TARGET_HIT", key: "A#1#T1", mode: "once" }), d);
    now += 30 * 86_400_000;
    expect((await dispatchAlert(input({ type: "TARGET_HIT", key: "A#1#T1", mode: "once" }), d)).status).toBe("suppressed");
  });
  it("'none' always creates", async () => {
    const d = deps();
    await dispatchAlert(input({ type: "REGIME_CHANGE", key: "REGIME", mode: "none" }), d);
    expect((await dispatchAlert(input({ type: "REGIME_CHANGE", key: "REGIME", mode: "none" }), d)).status).toBe("created");
  });
  it("sends to Telegram and records it", async () => {
    const send = vi.fn(async () => true);
    const r = await dispatchAlert(input({ telegramText: "نص تيليجرام" }), deps({ sendTelegram: send }));
    expect(send).toHaveBeenCalledWith("نص تيليجرام");
    expect(r).toMatchObject({ status: "created", telegram: true });
    expect((await listAlerts(db))[0]!.sentTelegram).toBe(true);
  });
  it("does not send when telegram is switched off in settings", async () => {
    const send = vi.fn(async () => true);
    await dispatchAlert(input(), deps({ settings: { ...settings, telegramEnabled: false }, sendTelegram: send }));
    expect(send).not.toHaveBeenCalled();
  });
  it("keeps the in-app alert when Telegram fails or throws", async () => {
    const r1 = await dispatchAlert(input({ key: "1" }), deps({ sendTelegram: async () => false }));
    const r2 = await dispatchAlert(input({ key: "2" }), deps({ sendTelegram: async () => { throw new Error("x"); } }));
    expect(r1).toMatchObject({ status: "created", telegram: false });
    expect(r2).toMatchObject({ status: "created", telegram: false });
    expect((await listAlerts(db)).every((a) => !a.sentTelegram)).toBe(true);
  });
});

const sigRow = (o: Partial<typeof schema.signals.$inferInsert> = {}): typeof schema.signals.$inferInsert => ({
  symbol: "SOLUSDT", timeframe: "4h", candleCloseTime: new Date(1_700_000_000_000), strategy: "A", status: "PENDING", verdict: "BUY_ZONE",
  confidence: 80, entryLow: 98, entryHigh: 100, stopLoss: 95, t1: 105, t2: 110, t3: 115, rr: 2.75, ...o,
});
const view = (o: Partial<Parameters<typeof notifyNewSignal>[1]> = {}) => ({
  id: 1, verdict: "BUY_ZONE" as const, symbol: "SOLUSDT", strategy: "A", confidence: 80, rr: 2.75, entryLow: 98, entryHigh: 100, stopLoss: 95, t1: 105, t2: 110, t3: 115, ...o,
});

describe("notifyNewSignal", () => {
  it("alerts for BUY_ZONE at or above the confidence threshold", async () => {
    const [s] = await db.insert(schema.signals).values(sigRow()).returning();
    expect((await notifyNewSignal(deps(), view({ id: s!.id, confidence: 70 })))?.status).toBe("created");
  });
  it("skips low confidence and WATCH", async () => {
    expect(await notifyNewSignal(deps(), view({ confidence: 69 }))).toBeNull();
    expect(await notifyNewSignal(deps(), view({ verdict: "WATCH" }))).toBeNull();
    expect(await countUnread(db)).toBe(0);
  });
  it("one alert per symbol inside the cooldown", async () => {
    const [a] = await db.insert(schema.signals).values(sigRow()).returning();
    const [b] = await db.insert(schema.signals).values(sigRow({ strategy: "C" })).returning();
    await notifyNewSignal(deps(), view({ id: a!.id }));
    expect((await notifyNewSignal(deps(), view({ id: b!.id, strategy: "C" })))?.status).toBe("suppressed");
  });
});

describe("movers alerts", () => {
  const mv = (o: Partial<M.MoverView> = {}): M.MoverView => ({ symbol: "AAAUSDT", window: "1h", changePct: 6, tier: 5, class: "EARLY", rvol: 1, pullbackZone: null, ...o });
  it("worthy: 10%+, or 5% EARLY with strong volume", () => {
    expect(isAlertWorthyMover(mv({ tier: 10 }))).toBe(true);
    expect(isAlertWorthyMover(mv({ rvol: 2.5 }))).toBe(true);
    expect(isAlertWorthyMover(mv())).toBe(false);
    expect(isAlertWorthyMover(mv({ class: "EXTENDED", rvol: 5 }))).toBe(false);
  });
  it("only worthy movers create alerts", async () => {
    await notifyNewMovers(deps(), [mv(), mv({ symbol: "BBBUSDT", tier: 10 }), mv({ symbol: "CCCUSDT", rvol: 3 })]);
    expect((await listAlerts(db)).map((a) => a.symbol).sort()).toEqual(["BBBUSDT", "CCCUSDT"]);
  });
});

describe("regime change", () => {
  it("is always delivered", async () => {
    await notifyRegimeChange(deps(), "BULL", "BEAR", "هبط BTC تحت EMA200");
    await notifyRegimeChange(deps(), "BEAR", "BULL", "تعافى");
    const a = await listAlerts(db);
    expect(a).toHaveLength(2);
    expect(a.map((x) => x.type)).toEqual(["REGIME_CHANGE", "REGIME_CHANGE"]);
  });
});

describe("notifyOutcomeEvents", () => {
  const ev = (signalId: number, type: Parameters<typeof notifyOutcomeEvents>[1][number]["type"]) => ({ signalId, symbol: "SOLUSDT", type, at: 1 });

  it("maps events to alert types, once each", async () => {
    const [s] = await db.insert(schema.signals).values(sigRow()).returning();
    const events = [ev(s!.id, "ENTERED"), ev(s!.id, "T1"), ev(s!.id, "T2"), ev(s!.id, "SL"), ev(s!.id, "EXPIRED")];
    await notifyOutcomeEvents(deps(), events);
    await notifyOutcomeEvents(deps(), events); // replay: nothing new
    const types = (await listAlerts(db)).map((a) => a.type).sort();
    expect(types).toEqual(["ENTRY_ZONE", "STOP_HIT", "TARGET_HIT", "TARGET_HIT"]);
  });
  it("no entry-zone alert for WATCH signals", async () => {
    const [s] = await db.insert(schema.signals).values(sigRow({ verdict: "WATCH" })).returning();
    await notifyOutcomeEvents(deps(), [ev(s!.id, "ENTERED")]);
    expect(await countUnread(db)).toBe(0);
  });
  it("skips target and stop alerts for signals I ignored", async () => {
    const [s] = await db.insert(schema.signals).values(sigRow()).returning();
    await saveReview(db, s!.id, "IGNORED");
    await notifyOutcomeEvents(deps(), [ev(s!.id, "T1"), ev(s!.id, "SL")]);
    expect(await countUnread(db)).toBe(0);
  });
  it("target number and price come from the signal", async () => {
    const [s] = await db.insert(schema.signals).values(sigRow()).returning();
    await notifyOutcomeEvents(deps(), [ev(s!.id, "T3")]);
    const a = (await listAlerts(db))[0]!;
    expect(a.title).toContain("الهدف 3");
    expect(a.body).toContain("115");
    expect(a.signalId).toBe(s!.id);
  });
});

describe("checkEntryZones (live price)", () => {
  const tick = (symbol: string, lastPrice: number) => ({ symbol, lastPrice, priceChangePercent: 0, quoteVolume: 1e7 });
  it("alerts when price is inside or just above the zone, once per signal", async () => {
    await db.insert(schema.signals).values(sigRow());
    await checkEntryZones(deps(), [tick("SOLUSDT", 100.2)]);
    await checkEntryZones(deps(), [tick("SOLUSDT", 99)]);
    expect(await listAlerts(db)).toHaveLength(1);
  });
  it("ignores price far above the zone, below the stop, or missing", async () => {
    await db.insert(schema.signals).values(sigRow());
    await checkEntryZones(deps(), [tick("SOLUSDT", 103)]);
    await checkEntryZones(deps(), [tick("SOLUSDT", 94)]);
    await checkEntryZones(deps(), [tick("OTHERUSDT", 99)]);
    expect(await countUnread(db)).toBe(0);
  });
  it("ignores signals that are no longer PENDING", async () => {
    await db.insert(schema.signals).values(sigRow({ status: "OPEN" }));
    await checkEntryZones(deps(), [tick("SOLUSDT", 99)]);
    expect(await countUnread(db)).toBe(0);
  });
});

describe("alert queries", () => {
  it("lists newest first and marks read by id or all", async () => {
    const d = deps();
    for (const k of ["a", "b", "c"]) await dispatchAlert(input({ key: k }), d);
    const all = await listAlerts(db);
    expect(all[0]!.createdAt.getTime()).toBeGreaterThanOrEqual(all[2]!.createdAt.getTime());
    await markRead(db, [all[0]!.id]);
    expect(await countUnread(db)).toBe(2);
    expect(await listAlerts(db, { unreadOnly: true })).toHaveLength(2);
    await markRead(db, []);
    expect(await countUnread(db)).toBe(2);
    await markRead(db);
    expect(await countUnread(db)).toBe(0);
    expect((await db.select().from(schema.alerts).where(eq(schema.alerts.id, all[0]!.id)))[0]!.readAt).not.toBeNull();
  });
});

describe("UI helpers", () => {
  it("ago formats minutes, hours and days", () => {
    const now = Date.UTC(2026, 0, 2);
    expect(ago(new Date(now - 20_000), now)).toBe("الآن");
    expect(ago(new Date(now - 5 * 60_000), now)).toBe("منذ 5 د");
    expect(ago(new Date(now - 3 * 3_600_000), now)).toBe("منذ 3 س");
    expect(ago(new Date(now - 2 * 86_400_000), now)).toBe("منذ 2 يوم");
  });
  it("bell renders a labelled button", () => {
    const html = renderToStaticMarkup(<AlertsBell />);
    expect(html).toContain("التنبيهات");
    expect(html).toContain("aria-haspopup");
  });
});
