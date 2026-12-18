import { z } from "zod";
import { extractJson } from "../ai/schema";

/** Fixed classification the FREE model must pick from (see prompts/free-v1.system.md). */
export const FREE_STRATEGIES = ["PULLBACK", "SWEEP", "BREAKOUT_RETEST", "REVERSAL", "BOUNCE", "OTHER"] as const;
export type FreeStrategy = (typeof FREE_STRATEGIES)[number];

/** Value stored in signals.strategy. A-D match the CODE_REVIEW detectors; E and X exist only in FREE. */
export type FreeDbStrategy = "A" | "B" | "C" | "D" | "E" | "X";
export const FREE_TO_DB: Record<FreeStrategy, FreeDbStrategy> = {
  PULLBACK: "A", SWEEP: "B", BREAKOUT_RETEST: "C", REVERSAL: "D", BOUNCE: "E", OTHER: "X",
};
export const FREE_STRATEGY_NAME_AR: Record<Exclude<FreeStrategy, "OTHER">, string> = {
  PULLBACK: "Pullback",
  SWEEP: "Liquidity Sweep",
  BREAKOUT_RETEST: "اختراق وإعادة اختبار",
  REVERSAL: "انعكاس",
  BOUNCE: "ارتداد من دعم/منطقة طلب",
};

export const WAKE_TYPES = ["PRICE_BELOW", "PRICE_ABOVE", "CLOSE_ABOVE", "CLOSE_BELOW", "RVOL_ABOVE"] as const;
export type WakeType = (typeof WAKE_TYPES)[number];
export interface WakeCondition { type: WakeType; value: number; tf: "4h" }
export const MAX_WAKE_CONDITIONS = 3;

const price = z.number().finite().positive().nullable();

/**
 * What the FREE model must return. Lenient on purpose where the code can repair or drop a field
 * (recheck_after_candles, wake_conditions): a flawed optional field must not cost a paid reply.
 */
export const freeOutputSchema = z.object({
  verdict: z.enum(["BUY_ZONE", "WATCH", "NO_TRADE"]),
  strategy: z.enum(FREE_STRATEGIES).nullable().default(null),
  strategy_label: z.string().default(""),
  confidence: z.number().int().min(0).max(100),
  entry_low: price.default(null),
  entry_high: price.default(null),
  stop_loss: price.default(null),
  t1: price.default(null),
  t2: price.default(null),
  t3: price.default(null),
  rr: z.number().finite().nullable().default(null),
  conditions_met: z.array(z.string()).default([]),
  conditions_missing: z.array(z.string()).default([]),
  reasoning: z.string().min(1),
  invalidation: z.string().default(""),
  wait_for: z.string().default(""),
  evidence: z.array(z.string()).max(4).default([]),
  concerns: z.array(z.string()).default([]),
  recheck_after_candles: z.number().finite().nullable().default(null),
  wake_conditions: z.array(z.unknown()).default([]),
});
export type FreeAiOutput = z.infer<typeof freeOutputSchema>;

export function parseFreeText(text: string): FreeAiOutput {
  const r = freeOutputSchema.safeParse(extractJson(text));
  if (!r.success) throw new Error(r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return r.data;
}

/**
 * Keeps only well-formed wake conditions (max 3). Anything else is silently dropped.
 * With `lastClose`, price conditions must also be plausible (0.2x - 5x of the last close).
 */
export function sanitizeWakeConditions(raw: unknown, lastClose?: number): WakeCondition[] {
  if (!Array.isArray(raw)) return [];
  const out: WakeCondition[] = [];
  for (const item of raw) {
    if (out.length === MAX_WAKE_CONDITIONS) break;
    if (!item || typeof item !== "object") continue;
    const { type, value, tf } = item as { type?: unknown; value?: unknown; tf?: unknown };
    if (!WAKE_TYPES.includes(type as WakeType)) continue;
    if (tf !== undefined && tf !== "4h") continue;
    if (typeof value !== "number" || !Number.isFinite(value) || !(value > 0)) continue;
    if (type === "RVOL_ABOVE") {
      if (value > 20) continue;
    } else if (lastClose !== undefined && (value < lastClose * 0.2 || value > lastClose * 5)) {
      continue;
    }
    out.push({ type: type as WakeType, value, tf: "4h" });
  }
  return out;
}
