/** Item 2: the model's `evidence` / `concerns` (both modes), read back from the stored ai_json. */
export interface ReviewNotes { evidence: string[]; concerns: string[] }

export const MAX_EVIDENCE = 4;
export const MAX_CONCERNS = 4;

const strings = (v: unknown, max: number): string[] =>
  Array.isArray(v)
    ? v.filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter(Boolean).slice(0, max)
    : [];

/** Tolerates anything: null, old rows without the fields, or malformed values. Never throws. */
export function readReviewNotes(aiJson: unknown): ReviewNotes {
  if (!aiJson || typeof aiJson !== "object") return { evidence: [], concerns: [] };
  const o = aiJson as { evidence?: unknown; concerns?: unknown };
  return { evidence: strings(o.evidence, MAX_EVIDENCE), concerns: strings(o.concerns, MAX_CONCERNS) };
}