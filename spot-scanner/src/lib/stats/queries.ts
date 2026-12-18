import { and, count, eq, inArray, sql } from "drizzle-orm";
import { aiUsage, aiUsageFree, signals } from "../db/schema";
import type { AnyDb } from "../db/types";
import { listSignals, type SignalListItem } from "../signals/queries";
import { readConfirm1h } from "../signals/confirm-1h";
import { computeStats, type SignalMode, type StatRow } from "./compute";
import {
  computeModeSummary, computeOverlap, tokenPricing, type ModeComparison, type ModeStatRow, type Pricing, type TokenUsage,
} from "./modes";

type Outcome = SignalListItem["outcome"];

/**
 * Legacy-model baseline of one outcome. Rows written before the execution-model columns existed (TOUCH, no costs)
 * ARE the baseline; newer rows carry it in touch_entered_at / touch_r_gross.
 */
export function touchBaseline(o: Outcome): Pick<StatRow, "touchEntered" | "rResultTouchGross"> {
  if (!o) return { touchEntered: false, rResultTouchGross: null };
  if (o.fillModel === "TOUCH" && o.costPct === 0) return { touchEntered: !!o.enteredZoneAt, rResultTouchGross: o.rResult };
  return { touchEntered: !!o.touchEnteredAt, rResultTouchGross: o.touchRGross };
}

export function toStatRow({ signal: s, outcome: o, review: r }: SignalListItem): StatRow {
  return {
    mode: s.mode, status: s.status, verdict: s.verdict, strategy: s.strategy, regimeState: s.regimeState, confidence: s.confidence,
    entered: !!o?.enteredZoneAt, rResult: o?.rResult ?? null, durationMinutes: o?.durationMinutes ?? null,
    review: r?.action ?? null,
    confirmed1h: readConfirm1h(s.codeLevels)?.ok ?? null,
    ...touchBaseline(o),
  };
}

export async function getStats(db: AnyDb, mode: SignalMode = "CODE_REVIEW") {
  // The mode filter must run in SQL: otherwise newer rows of the other mode would push this mode's rows past the limit.
  const items = await listSignals(db, { limit: 5000, mode });
  return computeStats(items.map(toStatRow), mode);
}

async function modeCounts(db: AnyDb, mode: SignalMode) {
  const [all] = await db.select({ n: count() }).from(signals).where(eq(signals.mode, mode));
  const [tracked] = await db.select({ n: count() }).from(signals)
    .where(and(eq(signals.mode, mode), inArray(signals.verdict, ["BUY_ZONE", "WATCH"])));
  return { analyzed: Number(all?.n ?? 0), tracked: Number(tracked?.n ?? 0) };
}

/** All-time token totals of one usage table (CODE_REVIEW: ai_usage, FREE: ai_usage_free). */
async function usageOf(db: AnyDb, table: typeof aiUsage): Promise<TokenUsage> {
  const [r] = await db.select({
    calls: sql<number>`coalesce(sum(${table.calls}), 0)::double precision`,
    tokensIn: sql<number>`coalesce(sum(${table.tokensIn}), 0)::double precision`,
    tokensOut: sql<number>`coalesce(sum(${table.tokensOut}), 0)::double precision`,
  }).from(table);
  return { calls: Number(r?.calls ?? 0), tokensIn: Number(r?.tokensIn ?? 0), tokensOut: Number(r?.tokensOut ?? 0) };
}

/**
 * Side-by-side figures of the two modes (each computed on its own rows, never mixed) plus the overlap table.
 * Token totals are all-time per mode; they include retries and failed calls, so the cost is an approximation.
 */
export async function getModeComparison(db: AnyDb, pricing: Pricing | null = tokenPricing()): Promise<ModeComparison> {
  const cr = await listSignals(db, { limit: 5000, mode: "CODE_REVIEW" });
  const free = await listSignals(db, { limit: 5000, mode: "FREE" });
  const rows = [...cr, ...free].map((i) => ({ ...toStatRow(i), symbol: i.signal.symbol, candleCloseTime: i.signal.candleCloseTime.getTime(), mode: i.signal.mode }) as ModeStatRow);

  const [crCounts, freeCounts] = [await modeCounts(db, "CODE_REVIEW"), await modeCounts(db, "FREE")];
  const [crUsage, freeUsage] = [await usageOf(db, aiUsage), await usageOf(db, aiUsageFree as unknown as typeof aiUsage)];
  return {
    codeReview: computeModeSummary(rows, "CODE_REVIEW", crCounts, crUsage, pricing),
    free: computeModeSummary(rows, "FREE", freeCounts, freeUsage, pricing),
    overlap: computeOverlap(rows),
    pricing,
  };
}
