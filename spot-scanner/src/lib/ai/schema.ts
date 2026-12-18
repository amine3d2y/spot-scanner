import { z } from "zod";

const price = z.number().finite().positive().nullable();

/** What the model must return (see prompts/v1.system.md). Strict: unknown keys are tolerated but dropped. */
export const aiOutputSchema = z.object({
  verdict: z.enum(["BUY_ZONE", "WATCH", "NO_TRADE"]),
  confidence: z.number().int().min(0).max(100),
  entry_low: price,
  entry_high: price,
  stop_loss: price,
  t1: price,
  t2: price,
  t3: price,
  rr: z.number().finite().nullable(),
  conditions_met: z.array(z.string()).default([]),
  conditions_missing: z.array(z.string()).default([]),
  reasoning: z.string().min(1),
  invalidation: z.string().default(""),
  wait_for: z.string().default(""),
  /** Item 2: which payload items the model relied on (max 4). Optional so older replies still parse. */
  evidence: z.array(z.string()).max(4).default([]),
  /** Item 2: the model's reservations about the setup. Optional, same reason. */
  concerns: z.array(z.string()).default([]),
});
export type AiOutput = z.infer<typeof aiOutputSchema>;

/** Models sometimes wrap JSON in ```json fences or add a sentence; take the first balanced {...}. */
export function extractJson(text: string): unknown {
  const start = text.indexOf("{");
  if (start < 0) throw new Error("لا يوجد JSON في الرد");
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return JSON.parse(text.slice(start, i + 1));
  }
  throw new Error("JSON غير مكتمل في الرد");
}

export function parseAiText(text: string): AiOutput {
  const r = aiOutputSchema.safeParse(extractJson(text));
  if (!r.success) {
    throw new Error(r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  }
  return r.data;
}