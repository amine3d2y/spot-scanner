import { eq, and } from "drizzle-orm";
import type { AnyDb } from "../db/types";
import { alertCooldowns, alerts, type settings } from "../db/schema";
import type { AlertType } from "./messages";

export type Settings = typeof settings.$inferSelect;

export type DedupMode =
  | "cooldown"  // suppress the same key for `cooldownMinutes`
  | "once"      // suppress the same key forever (one-off events: target N hit, stop hit)
  | "none";     // never suppress (rare events: regime change)

export interface AlertInput {
  type: AlertType;
  symbol?: string | null;
  signalId?: number | null;
  title: string;
  body: string;
  /** Dedup key, e.g. "BTCUSDT" or "BTCUSDT#12#T1". Stored in alert_cooldowns.symbol. */
  key: string;
  mode: DedupMode;
  /** Telegram text (defaults to title + body). */
  telegramText?: string;
}

export interface DispatchDeps {
  db: AnyDb;
  settings: Settings;
  /** Present only when token + chat id are configured. */
  sendTelegram?: (text: string) => Promise<boolean>;
  now?: () => number;
}

export type DispatchResult =
  | { status: "created"; alertId: number; telegram: boolean }
  | { status: "disabled" | "suppressed" };

/**
 * One entry point for every alert: per-type switch, dedup (cooldown/once), in-app record, then Telegram.
 * A Telegram failure never loses the in-app alert.
 */
export async function dispatchAlert(a: AlertInput, d: DispatchDeps): Promise<DispatchResult> {
  const now = (d.now ?? Date.now)();
  if (d.settings.alertsEnabled?.[a.type] === false) return { status: "disabled" };

  if (a.mode !== "none") {
    const [cd] = await d.db.select().from(alertCooldowns)
      .where(and(eq(alertCooldowns.symbol, a.key), eq(alertCooldowns.type, a.type)));
    if (cd && (a.mode === "once" || now - cd.lastSentAt.getTime() < d.settings.cooldownMinutes * 60_000)) {
      return { status: "suppressed" };
    }
  }

  const [row] = await d.db.insert(alerts).values({
    type: a.type, symbol: a.symbol ?? null, signalId: a.signalId ?? null, title: a.title, body: a.body,
  }).returning({ id: alerts.id });

  if (a.mode !== "none") {
    const at = new Date(now);
    await d.db.insert(alertCooldowns).values({ symbol: a.key, type: a.type, lastSentAt: at })
      .onConflictDoUpdate({ target: [alertCooldowns.symbol, alertCooldowns.type], set: { lastSentAt: at } });
  }

  let telegram = false;
  if (d.settings.telegramEnabled && d.sendTelegram) {
    try { telegram = await d.sendTelegram(a.telegramText ?? `${a.title}\n\n${a.body}`); } catch { telegram = false; }
    if (telegram) await d.db.update(alerts).set({ sentTelegram: true }).where(eq(alerts.id, row!.id));
  }
  return { status: "created", alertId: row!.id, telegram };
}
