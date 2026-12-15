import { count, desc, inArray, isNull } from "drizzle-orm";
import type { AnyDb } from "../db/types";
import { alerts } from "../db/schema";

export async function listAlerts(db: AnyDb, opts: { limit?: number; unreadOnly?: boolean } = {}) {
  const q = db.select().from(alerts).orderBy(desc(alerts.createdAt), desc(alerts.id)).limit(Math.min(Math.max(opts.limit ?? 30, 1), 500));
  return opts.unreadOnly ? q.where(isNull(alerts.readAt)) : q;
}

export async function countUnread(db: AnyDb): Promise<number> {
  const [r] = await db.select({ n: count() }).from(alerts).where(isNull(alerts.readAt));
  return Number(r?.n ?? 0);
}

/** `ids` omitted => mark every unread alert. */
export async function markRead(db: AnyDb, ids?: number[]) {
  const q = db.update(alerts).set({ readAt: new Date() });
  if (ids) {
    if (!ids.length) return;
    await q.where(inArray(alerts.id, ids));
  } else {
    await q.where(isNull(alerts.readAt));
  }
}

