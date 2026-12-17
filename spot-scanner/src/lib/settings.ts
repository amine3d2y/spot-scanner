import { eq } from "drizzle-orm";
import { getDb } from "./db/client";
import { settings } from "./db/schema";
import type { AnyDb } from "./db/types";
import { RECHECK_ORDER_ERROR, type SettingsPatch } from "./settings-schema";

export type Settings = typeof settings.$inferSelect;

export async function getSettings(): Promise<Settings> {
  const db = getDb();
  const [row] = await db.select().from(settings).where(eq(settings.id, 1));
  if (row) return row;
  const [created] = await db.insert(settings).values({ id: 1 }).onConflictDoNothing().returning();
  if (created) return created;
  const [again] = await db.select().from(settings).where(eq(settings.id, 1));
  if (!again) throw new Error("تعذّر تحميل الإعدادات");
  return again;
}

/** Partial update of the single settings row; `alertsEnabled` is merged key by key. */
export async function updateSettings(db: AnyDb, patch: SettingsPatch): Promise<Settings> {
  await db.insert(settings).values({ id: 1 }).onConflictDoNothing();
  const [current] = await db.select().from(settings).where(eq(settings.id, 1));
  if ((patch.freeDefaultRecheckCandles ?? current!.freeDefaultRecheckCandles) > (patch.freeMaxRecheckCandles ?? current!.freeMaxRecheckCandles)) {
    throw new Error(RECHECK_ORDER_ERROR);
  }
  const { alertsEnabled, ...rest } = patch;
  const [row] = await db.update(settings).set({
    ...rest,
    ...(alertsEnabled ? { alertsEnabled: { ...current!.alertsEnabled, ...alertsEnabled } } : {}),
    updatedAt: new Date(),
  }).where(eq(settings.id, 1)).returning();
  return row!;
}
