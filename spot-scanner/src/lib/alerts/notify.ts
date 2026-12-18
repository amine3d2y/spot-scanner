import { and, desc, eq, gte, inArray, ne } from "drizzle-orm";
import type { Ticker } from "../binance/types";
import { getDb } from "../db/client";
import { signalReviews, signals } from "../db/schema";
import { getEnv } from "../env";
import type { OutcomeEvent } from "../outcomes/tracker";
import { getSettings } from "../settings";
import { isAlertableSignal, readConfirm1h } from "../signals/confirm-1h";
import type { SignalMode } from "../signals/mode";
import { dispatchAlert, type DispatchDeps } from "./dispatcher";
import * as M from "./messages";
import { sendTelegram } from "./telegram";

/** Production deps: current settings + Telegram only when token and chat id are configured. */
export async function getAlertDeps(): Promise<DispatchDeps> {
  const env = getEnv();
  const settings = await getSettings();
  const sender = env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID
    ? (text: string) => sendTelegram(text, { token: env.TELEGRAM_BOT_TOKEN!, chatId: env.TELEGRAM_CHAT_ID! })
    : undefined;
  return { db: getDb(), settings, sendTelegram: sender };
}

/** Alerts must never break a job. */
export async function safeNotify(name: string, fn: () => Promise<unknown>) {
  try { await fn(); } catch (e) { console.error(`[alerts:${name}] failed:`, e instanceof Error ? e.message : e); }
}

const tg = (m: M.Msg) => M.telegramText(m, process.env.APP_URL);

export interface NewSignalInfo extends Omit<M.SignalView, "confirm1h" | "agreement"> {
  id: number; verdict: "BUY_ZONE" | "WATCH" | "NO_TRADE";
  /** Which mode produced it. Absent => CODE_REVIEW. */
  mode?: SignalMode;
  /** The candidate as stored in signals.code_levels (carries the 1H confirmation). */
  codeLevels?: unknown;
}

const LIVE_STATUSES = ["PENDING", "OPEN", "WON", "LOST", "EXPIRED"] as const;

/**
 * Did the OTHER mode also produce a BUY_ZONE for this symbol within the cooldown, strong enough to alert on its own
 * (same confidence threshold)? Rejected / NO_TRADE rows never count. Only BUY_ZONE agrees with BUY_ZONE.
 */
export async function findAgreement(d: DispatchDeps, s: Pick<NewSignalInfo, "symbol" | "verdict" | "mode">): Promise<M.Agreement | null> {
  if (s.verdict !== "BUY_ZONE") return null;
  const since = new Date((d.now ?? Date.now)() - d.settings.cooldownMinutes * 60_000);
  const rows = await d.db.select().from(signals)
    .where(and(
      eq(signals.symbol, s.symbol), ne(signals.mode, s.mode ?? "CODE_REVIEW"), eq(signals.verdict, "BUY_ZONE"),
      inArray(signals.status, [...LIVE_STATUSES]), gte(signals.createdAt, since),
    ))
    .orderBy(desc(signals.confidence), desc(signals.createdAt))
    .limit(5);
  const other = rows.find((r) => (r.confidence ?? 0) >= d.settings.minConfidenceAlert);
  return other ? { mode: other.mode, strategy: other.strategy, strategyName: other.strategyName, confidence: other.confidence } : null;
}

/**
 * BUY_ZONE signals (and WATCH held back only by 1H) at or above the configured confidence page the user.
 * Both modes share ONE cooldown key per symbol; when the other mode agrees (see findAgreement) the single alert says so.
 */
export async function notifyNewSignal(d: DispatchDeps, s: NewSignalInfo) {
  if (!isAlertableSignal(s.verdict, s.codeLevels) || (s.confidence ?? 0) < d.settings.minConfidenceAlert) return null;
  const m = M.newSignal({ ...s, confirm1h: readConfirm1h(s.codeLevels), agreement: await findAgreement(d, s) });
  return dispatchAlert({ type: "NEW_SIGNAL", symbol: s.symbol, signalId: s.id, ...m, key: s.symbol, mode: "cooldown", telegramText: tg(m) }, d);
}

/** Sends alerts held back during the 4H job (see runScan4h `deferAlerts`). One failing alert never blocks the rest. */
export async function flushNewSignalAlerts(infos: NewSignalInfo[]) {
  if (!infos.length) return;
  const d = await getAlertDeps();
  for (const info of infos) await safeNotify("new-signal", () => notifyNewSignal(d, info));
}

/** Movers are frequent: alert for 10%+ moves, or 5%+ EARLY moves on strong volume (RVOL >= 2). */
export const isAlertWorthyMover = (m: M.MoverView) => m.tier >= 10 || (m.class === "EARLY" && (m.rvol ?? 0) >= 2);

export async function notifyNewMovers(d: DispatchDeps, movers: M.MoverView[]) {
  for (const mv of movers.filter(isAlertWorthyMover)) {
    const m = M.newMover(mv);
    await dispatchAlert({ type: "NEW_MOVER", symbol: mv.symbol, ...m, key: mv.symbol, mode: "cooldown", telegramText: tg(m) }, d);
  }
}

export async function notifyRegimeChange(d: DispatchDeps, from: string, to: string, reason: string) {
  const m = M.regimeChange(from, to, reason);
  return dispatchAlert({ type: "REGIME_CHANGE", ...m, key: "REGIME", mode: "none", telegramText: tg(m) }, d);
}

const mid = (s: { entryLow: number; entryHigh: number }) => (s.entryLow + s.entryHigh) / 2;

/**
 * Turns tracker events into alerts, once per signal event. Target/stop alerts are skipped for signals the user
 * marked IGNORED; entry-zone alerts only for alertable signals (see isAlertableSignal).
 */
export async function notifyOutcomeEvents(d: DispatchDeps, events: OutcomeEvent[]) {
  const wanted = events.filter((e) => ["ENTERED", "T1", "T2", "T3", "SL"].includes(e.type));
  if (!wanted.length) return;
  const ids = [...new Set(wanted.map((e) => e.signalId))];
  const rows = await d.db.select().from(signals).where(inArray(signals.id, ids));
  const reviews = await d.db.select().from(signalReviews).where(inArray(signalReviews.signalId, ids));
  const ignored = new Set(reviews.filter((r) => r.action === "IGNORED").map((r) => r.signalId));
  const byId = new Map(rows.map((r) => [r.id, r]));

  for (const e of wanted) {
    const s = byId.get(e.signalId);
    if (!s || s.entryLow === null || s.entryHigh === null || s.stopLoss === null || s.t1 === null || s.t2 === null || s.t3 === null) continue;
    const view: M.SignalView = {
      symbol: s.symbol, strategy: s.strategy, confidence: s.confidence, rr: s.rr, entryLow: s.entryLow, entryHigh: s.entryHigh,
      stopLoss: s.stopLoss, t1: s.t1, t2: s.t2, t3: s.t3, confirm1h: readConfirm1h(s.codeLevels),
    };
    const key = `${s.symbol}#${s.id}`;
    if (e.type === "ENTERED") {
      if (!isAlertableSignal(s.verdict, s.codeLevels)) continue;
      const m = M.entryZone(view, mid(view));
      await dispatchAlert({ type: "ENTRY_ZONE", symbol: s.symbol, signalId: s.id, ...m, key, mode: "once", telegramText: tg(m) }, d);
    } else if (!ignored.has(s.id)) {
      if (e.type === "SL") {
        const m = M.stopHit(s.symbol, s.stopLoss);
        await dispatchAlert({ type: "STOP_HIT", symbol: s.symbol, signalId: s.id, ...m, key: `${key}#SL`, mode: "once", telegramText: tg(m) }, d);
      } else {
        const n = Number(e.type[1]) as 1 | 2 | 3;
        const m = M.targetHit(s.symbol, n, [s.t1, s.t2, s.t3][n - 1]!);
        await dispatchAlert({ type: "TARGET_HIT", symbol: s.symbol, signalId: s.id, ...m, key: `${key}#T${n}`, mode: "once", telegramText: tg(m) }, d);
      }
    }
  }
}

export const ENTRY_NEAR_PCT = 0.003; // alert when price is within 0.3% above the zone top

/** Live check (ticker price, not closed candles) so the user hears about the zone before the next candle closes. */
export async function checkEntryZones(d: DispatchDeps, tickers: Ticker[]) {
  const pending = await d.db.select().from(signals)
    .where(and(eq(signals.status, "PENDING"), inArray(signals.verdict, ["BUY_ZONE", "WATCH"])));
  const price = new Map(tickers.map((t) => [t.symbol, t.lastPrice]));
  for (const s of pending) {
    if (!isAlertableSignal(s.verdict, s.codeLevels)) continue;
    const p = price.get(s.symbol);
    if (p === undefined || s.entryLow === null || s.entryHigh === null || s.stopLoss === null || s.t1 === null) continue;
    if (!(p <= s.entryHigh * (1 + ENTRY_NEAR_PCT) && p > s.stopLoss)) continue;
    const m = M.entryZone({
      symbol: s.symbol, strategy: s.strategy, confidence: s.confidence, rr: s.rr, entryLow: s.entryLow, entryHigh: s.entryHigh,
      stopLoss: s.stopLoss, t1: s.t1, t2: s.t2 ?? s.t1, t3: s.t3 ?? s.t1, confirm1h: readConfirm1h(s.codeLevels),
    }, p);
    await dispatchAlert({ type: "ENTRY_ZONE", symbol: s.symbol, signalId: s.id, ...m, key: `${s.symbol}#${s.id}`, mode: "once", telegramText: tg(m) }, d);
  }
}
