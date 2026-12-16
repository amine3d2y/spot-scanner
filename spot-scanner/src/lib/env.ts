import { z } from "zod";

const bool = z
  .enum(["true", "false", "1", "0"])
  .transform((v) => v === "true" || v === "1");

const schema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL مطلوب"),
  // Anthropic (needed from phase 6; optional until then)
  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_MODEL: z.string().optional(),
  // Google Gemini (alternative to Anthropic; model must support images)
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().optional(),
  /** Force a provider when both are configured. */
  AI_PROVIDER: z.enum(["anthropic", "gemini"]).optional(),
  PROMPT_VERSION: z.string().default("v2"),
  // Binance public API
  BINANCE_BASE_URL: z.string().url().default("https://api.binance.com"),
  // Telegram (optional)
  TELEGRAM_BOT_TOKEN: z.string().optional(),
  TELEGRAM_CHAT_ID: z.string().optional(),
  /** Public URL of the web UI (Netlify); used for links in Telegram messages. */
  APP_URL: z.string().url().optional(),
  // Worker
  WORKER_ENABLED: bool.default("true"),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
});

export type Env = z.infer<typeof schema>;

export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = schema.safeParse(source);
  if (!result.success) {
    const msg = result.error.issues
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("; ");
    throw new Error(`متغيرات البيئة غير صحيحة: ${msg}`);
  }
  return result.data;
}

let cached: Env | null = null;
/** Lazy so that `next build` does not require runtime secrets. */
export function getEnv(): Env {
  if (!cached) cached = parseEnv(process.env);
  return cached;
}
