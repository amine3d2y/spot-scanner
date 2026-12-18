import { z } from "zod";

export const SCAN_TOP_N_MAX = 600;
export const SCAN_CONCURRENCY_MAX = 20;

export const PREFILTER_LEVELS = ["OFF", "LOOSE", "STRICT"] as const;
export const FREE_CHART_BARS = { min: 40, max: 150 };
export const FREE_RECHECK = { min: 1, max: 6 };
export const FREE_DAILY_AI_CAP_MAX = 500;
export const RECHECK_ORDER_ERROR = "إعادة الفحص الافتراضية لا يمكن أن تتجاوز أقصى إعادة فحص";

export const ALERT_TYPES = ["NEW_SIGNAL", "ENTRY_ZONE", "TARGET_HIT", "STOP_HIT", "NEW_MOVER", "REGIME_CHANGE"] as const;

/** One schema for the form (client) and the API (server). Ranges keep the scanner inside sane, affordable limits. */
export const settingsPatchSchema = z.object({
  minQuoteVolume: z.number().min(100_000).max(1_000_000_000),
  minRr: z.number().min(1).max(10),
  minConfidenceAlert: z.number().int().min(0).max(100),
  dailyAiCap: z.number().int().min(0).max(500),
  signalExpiryDays: z.number().int().min(1).max(30),
  cooldownMinutes: z.number().int().min(0).max(1440),
  moversIntervalMinutes: z.number().int().min(1).max(60),
  scanTopN: z.number().int().min(1).max(SCAN_TOP_N_MAX),
  scanConcurrency: z.number().int().min(1).max(SCAN_CONCURRENCY_MAX),
  freeModeEnabled: z.boolean(),
  freeDailyAiCap: z.number().int().min(0).max(FREE_DAILY_AI_CAP_MAX),
  freeChartBars: z.number().int().min(FREE_CHART_BARS.min).max(FREE_CHART_BARS.max),
  prefilterLevel: z.enum(PREFILTER_LEVELS),
  freeDefaultRecheckCandles: z.number().int().min(FREE_RECHECK.min).max(FREE_RECHECK.max),
  freeMaxRecheckCandles: z.number().int().min(FREE_RECHECK.min).max(FREE_RECHECK.max),
  moversAiReview: z.boolean(),
  telegramEnabled: z.boolean(),
  fillModel: z.enum(["MID", "TOUCH"]),
  feePct: z.number().min(0).max(1),
  slippagePct: z.number().min(0).max(1),
  alertsEnabled: z.object(Object.fromEntries(ALERT_TYPES.map((t) => [t, z.boolean()])) as Record<(typeof ALERT_TYPES)[number], z.ZodBoolean>).partial().strict(),
}).partial().strict().superRefine((p, ctx) => {
  // Only when both are in the patch; updateSettings() re-checks against the stored row for single-field patches.
  if (p.freeDefaultRecheckCandles !== undefined && p.freeMaxRecheckCandles !== undefined && p.freeDefaultRecheckCandles > p.freeMaxRecheckCandles) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["freeDefaultRecheckCandles"], message: RECHECK_ORDER_ERROR });
  }
});

export type SettingsPatch = z.infer<typeof settingsPatchSchema>;
