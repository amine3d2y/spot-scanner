import { and, desc, gte } from "drizzle-orm";
import { getDb } from "../db/client";
import { movers } from "../db/schema";

/**
 * Read-only mover queries. Kept apart from service.ts on purpose: the web app (page + API route) imports this file,
 * and it must stay free of the worker-only code (AI review, chart rendering with a native canvas addon).
 */

/** Latest row per symbol within `hours`, strongest first. */
export async function getRecentMovers(hours = 24) {
  const rows = await getDb().select().from(movers)
    .where(and(gte(movers.detectedAt, new Date(Date.now() - hours * 3_600_000))))
    .orderBy(desc(movers.detectedAt));
  const seen = new Map<string, (typeof rows)[number]>();
  for (const r of rows) if (!seen.has(r.symbol)) seen.set(r.symbol, r);
  return [...seen.values()].sort((a, b) => b.tier - a.tier || b.changePct - a.changePct);
}
