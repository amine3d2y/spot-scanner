import { z } from "zod";

export const freeStrategySchema = z.enum(["PULLBACK", "SWEEP", "BREAKOUT_RETEST", "REVERSAL", "BOUNCE", "OTHER"]);
export const wakeConditionSchema = z.object({
  type: z.enum(["PRICE_BELOW", "PRICE_ABOVE", "CLOSE_ABOVE", "CLOSE_BELOW", "RVOL_ABOVE"]),
  value: z.number().finite().positive(),
  tf: z.literal("4h"),
});

const price = z.number().finite().positive().nullable();

export const freeOutputSchema = z.object({
  verdict: z.enum(["BUY_ZONE", "WATCH", "NO_TRADE"]),
  strategy: freeStrategySchema,
  strategy_label: z.string().max(48).default(""),
  confidence: z.number().int().min(0).max(100),
  entry_low: price,
  entry_high: price,
  stop_loss: price,
  t1: price,
  t2: price,
  t3: price,
  rr: z.number().finite().nullable(),
  conditions_met: z.array(z.string().max(160)).max(12).default([]),
  conditions_missing: z.array(z.string().max(160)).max(12).default([]),
  reasoning: z.string().min(1).max(1200),
  invalidation: z.string().max(400).default(""),
  wait_for: z.string().max(400).default(""),
  evidence: z.array(z.string().max(180)).max(4).default([]),
  concerns: z.array(z.string().max(180)).max(4).default([]),
  recheck_after_candles: z.number().int().min(1).max(6).default(2),
  wake_conditions: z.array(wakeConditionSchema).max(3).default([]),
});
export type FreeAiOutput = z.infer<typeof freeOutputSchema>;

export function parseFreeAiText(text: string): FreeAiOutput {
  const start = text.indexOf("{");
  if (start < 0) throw new Error("لا يوجد JSON في رد FREE");
  let depth = 0, inString = false, escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) {
      const parsed = freeOutputSchema.safeParse(JSON.parse(text.slice(start, i + 1)));
      if (!parsed.success) throw new Error(parsed.error.issues.map(x => `${x.path.join(".")}: ${x.message}`).join("; "));
      return parsed.data;
    }
  }
  throw new Error("JSON غير مكتمل في رد FREE");
}
