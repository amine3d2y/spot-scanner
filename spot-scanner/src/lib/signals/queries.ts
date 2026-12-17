import { and, desc, eq, inArray, type SQL } from "drizzle-orm";
import type { AnyDb } from "../db/types";
import { signalOutcomes, signalReviews, signals } from "../db/schema";

export type SignalListItem = {
  signal: typeof signals.$inferSelect;
  outcome: typeof signalOutcomes.$inferSelect | null;
  review: typeof signalReviews.$inferSelect | null;
};

export interface ListOptions {
  id?: number; limit?: number; statuses?: Array<(typeof signals.$inferSelect)["status"]>;
  /** Omitted => both modes. Applied in SQL, i.e. before `limit`. */
  mode?: (typeof signals.$inferSelect)["mode"];
}

/** Newest first. One review per signal (saveReview replaces the previous one). */
export async function listSignals(db: AnyDb, opts: ListOptions = {}): Promise<SignalListItem[]> {
  const q = db.select({ signal: signals, outcome: signalOutcomes, review: signalReviews })
    .from(signals)
    .leftJoin(signalOutcomes, eq(signalOutcomes.signalId, signals.id))
    .leftJoin(signalReviews, eq(signalReviews.signalId, signals.id))
    .orderBy(desc(signals.createdAt), desc(signals.id))
    .limit(Math.min(Math.max(opts.limit ?? 50, 1), 5000));
  const conds: SQL[] = [];
  if (opts.id !== undefined) conds.push(eq(signals.id, opts.id));
  if (opts.mode) conds.push(eq(signals.mode, opts.mode));
  if (opts.statuses?.length) conds.push(inArray(signals.status, opts.statuses));
  return conds.length ? await q.where(and(...conds)) : await q;
}

export async function getSignal(db: AnyDb, id: number): Promise<SignalListItem | null> {
  return (await listSignals(db, { id, limit: 1 }))[0] ?? null;
}

export async function saveReview(db: AnyDb, signalId: number, action: "ENTERED" | "IGNORED", note?: string | null) {
  const [sg] = await db.select({ id: signals.id }).from(signals).where(eq(signals.id, signalId));
  if (!sg) throw new Error("الإشارة غير موجودة");
  await db.transaction(async (tx) => {
    await tx.delete(signalReviews).where(eq(signalReviews.signalId, signalId));
    await tx.insert(signalReviews).values({ signalId, action, note: note?.trim() || null });
  });
}

export async function clearReview(db: AnyDb, signalId: number) {
  await db.delete(signalReviews).where(eq(signalReviews.signalId, signalId));
}
