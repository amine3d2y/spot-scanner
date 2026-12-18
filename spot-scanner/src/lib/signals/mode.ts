import type { SignalMode } from "../stats/compute";

export type { SignalMode };

/** User-facing names of the two analysis modes (badge, export, alerts, settings). */
export const MODE_LABEL: Record<SignalMode, string> = {
  CODE_REVIEW: "كود + مراجعة",
  FREE: "تحليل حر",
};

export const MODES: readonly SignalMode[] = ["CODE_REVIEW", "FREE"];

/** Query-string value -> mode. Anything else (missing, "all", junk) -> null, i.e. "both modes". */
export function parseMode(v: string | null | undefined): SignalMode | null {
  return v === "CODE_REVIEW" || v === "FREE" ? v : null;
}

export const modeLabel = (m: SignalMode | null | undefined): string => MODE_LABEL[m ?? "CODE_REVIEW"];
