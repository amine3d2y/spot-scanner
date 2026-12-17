import { z } from "zod";

export const SCAN_TOP_N_MAX = 600;
export const SCAN_CONCURRENCY_MAX = 20;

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
  telegramEnabled: z.boolean(),
  fillModel: z.enum(["MID", "TOUCH"]),
  feePct: z.number().min(0).max(1),
  slippagePct: z.number().min(0).max(1),
  alertsEnabled: z.object(Object.fromEntries(ALERT_TYPES.map((t) => [t, z.boolean()])) as Record<(typeof ALERT_TYPES)[number], z.ZodBoolean>).partial().strict(),
}).partial().strict();

export type SettingsPatch = z.infer<typeof settingsPatchSchema>;
