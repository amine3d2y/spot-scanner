import {
  bigint,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
  date,
} from "drizzle-orm/pg-core";
import type { WatchPlan } from "../movers/plan-view";

export const regimeState = pgEnum("regime_state", ["BULL", "NEUTRAL", "BEAR", "RISKY"]);
export const tradeable = pgEnum("tradeable", ["YES", "CAUTION", "NO"]);
// E (BOUNCE) and X (OTHER) are used only by the FREE mode.
export const strategyEnum = pgEnum("strategy", ["A", "B", "C", "D", "MOVER", "E", "X"]);
export const signalMode = pgEnum("signal_mode", ["CODE_REVIEW", "FREE"]);
export const verdictEnum = pgEnum("verdict", ["BUY_ZONE", "WATCH", "NO_TRADE"]);
export const signalStatus = pgEnum("signal_status", [
  "PENDING", "OPEN", "WON", "LOST", "EXPIRED", "REJECTED", "NO_TRADE",
]);
export const scanKind = pgEnum("scan_kind", ["4H", "MOVERS", "OUTCOMES", "FREE_4H"]);
export const scanStatus = pgEnum("scan_status", ["RUNNING", "OK", "FAILED", "SKIPPED"]);
export const moverClass = pgEnum("mover_class", ["EARLY", "EXTENDED"]);
export const reviewAction = pgEnum("review_action", ["ENTERED", "IGNORED"]);
export const alertType = pgEnum("alert_type", [
  "NEW_SIGNAL", "ENTRY_ZONE", "TARGET_HIT", "STOP_HIT", "NEW_MOVER", "REGIME_CHANGE",
]);

/** Single-row table (id is always 1). */
export const settings = pgTable("settings", {
  id: integer("id").primaryKey().default(1),
  minQuoteVolume: doublePrecision("min_quote_volume").notNull().default(1_000_000),
  minRr: doublePrecision("min_rr").notNull().default(2),
  minConfidenceAlert: integer("min_confidence_alert").notNull().default(70),
  mainTimeframe: text("main_timeframe").notNull().default("4h"),
  confirmTimeframe: text("confirm_timeframe").notNull().default("1h"),
  dailyAiCap: integer("daily_ai_cap").notNull().default(40),
  signalExpiryDays: integer("signal_expiry_days").notNull().default(7),
  cooldownMinutes: integer("cooldown_minutes").notNull().default(240),
  moversIntervalMinutes: integer("movers_interval_minutes").notNull().default(3),
  alertsEnabled: jsonb("alerts_enabled")
    .$type<Record<string, boolean>>()
    .notNull()
    .default({
      NEW_SIGNAL: true, ENTRY_ZONE: true, TARGET_HIT: true,
      STOP_HIT: true, NEW_MOVER: true, REGIME_CHANGE: true,
    }),
  telegramEnabled: boolean("telegram_enabled").notNull().default(true),
  // Outcome execution model (item 5): MID entry + costs by default. TOUCH/0/0 reproduces the legacy evaluation.
  fillModel: text("fill_model").$type<"MID" | "TOUCH">().notNull().default("MID"),
  feePct: doublePrecision("fee_pct").notNull().default(0.1),
  slippagePct: doublePrecision("slippage_pct").notNull().default(0.05),
  // 4H scan coverage (item 3): how many symbols (by volume) are scanned, and how many kline requests run at once.
  scanTopN: integer("scan_top_n").notNull().default(150),
  scanConcurrency: integer("scan_concurrency").notNull().default(10),
  // FREE analysis mode (item 9). Off by default.
  freeModeEnabled: boolean("free_mode_enabled").notNull().default(false),
  freeDailyAiCap: integer("free_daily_ai_cap").notNull().default(60),
  freeChartBars: integer("free_chart_bars").notNull().default(80),
  prefilterLevel: text("prefilter_level").$type<"OFF" | "LOOSE" | "STRICT">().notNull().default("LOOSE"),
  freeDefaultRecheckCandles: integer("free_default_recheck_candles").notNull().default(2),
  freeMaxRecheckCandles: integer("free_max_recheck_candles").notNull().default(6),
  // Item 4: model review of Mover watch plans. Off by default.
  moversAiReview: boolean("movers_ai_review").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const marketRegimes = pgTable("market_regimes", {
  id: serial("id").primaryKey(),
  computedAt: timestamp("computed_at", { withTimezone: true }).notNull().defaultNow(),
  state: regimeState("state").notNull(),
  score: integer("score").notNull(),
  tradeable: tradeable("tradeable").notNull(),
  reason: text("reason").notNull(),
  details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
}, (t) => [index("market_regimes_computed_at_idx").on(t.computedAt)]);

export const scanRuns = pgTable("scan_runs", {
  id: serial("id").primaryKey(),
  kind: scanKind("kind").notNull(),
  candleCloseTime: timestamp("candle_close_time", { withTimezone: true }),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  symbolsScanned: integer("symbols_scanned").notNull().default(0),
  // null => the run never reached the fetch phase, or predates these columns.
  symbolsPassed: integer("symbols_passed"),
  symbolsFailed: integer("symbols_failed"),
  candidates: integer("candidates").notNull().default(0),
  aiCalls: integer("ai_calls").notNull().default(0),
  status: scanStatus("status").notNull().default("RUNNING"),
  error: text("error"),
  // FREE_4H runs only: scheduling / prefilter / AI counters (see FreeScanStats). null for every other kind.
  freeStats: jsonb("free_stats").$type<Record<string, unknown>>(),
}, (t) => [index("scan_runs_kind_started_idx").on(t.kind, t.startedAt)]);

export const signals = pgTable("signals", {
  id: serial("id").primaryKey(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  symbol: text("symbol").notNull(),
  timeframe: text("timeframe").notNull(),
  candleCloseTime: timestamp("candle_close_time", { withTimezone: true }).notNull(),
  strategy: strategyEnum("strategy").notNull(),
  strategyName: text("strategy_name"),
  mode: signalMode("mode").notNull().default("CODE_REVIEW"),
  regimeId: integer("regime_id").references(() => marketRegimes.id),
  regimeState: regimeState("regime_state"),
  reducedRisk: boolean("reduced_risk").notNull().default(false),
  promptVersion: text("prompt_version"),
  model: text("model"),
  status: signalStatus("status").notNull().default("PENDING"),
  codeLevels: jsonb("code_levels").$type<Record<string, unknown>>(),
  aiJson: jsonb("ai_json").$type<Record<string, unknown>>(),
  verdict: verdictEnum("verdict"),
  entryLow: doublePrecision("entry_low"),
  entryHigh: doublePrecision("entry_high"),
  stopLoss: doublePrecision("stop_loss"),
  t1: doublePrecision("t1"),
  t2: doublePrecision("t2"),
  t3: doublePrecision("t3"),
  rr: doublePrecision("rr"),
  confidence: integer("confidence"),
  conditionsMet: jsonb("conditions_met").$type<string[]>(),
  conditionsMissing: jsonb("conditions_missing").$type<string[]>(),
  reasoning: text("reasoning"),
  invalidation: text("invalidation"),
  waitFor: text("wait_for"),
  rejectReason: text("reject_reason"),
  rvol: doublePrecision("rvol"),
  distFromSupport: doublePrecision("dist_from_support"),
}, (t) => [
  // Never analyse the same symbol/strategy twice on the same closed candle within one mode.
  uniqueIndex("signals_symbol_tf_close_strategy_mode_uq").on(t.symbol, t.timeframe, t.candleCloseTime, t.strategy, t.mode),
  index("signals_status_idx").on(t.status),
  index("signals_created_at_idx").on(t.createdAt),
]);

export const signalOutcomes = pgTable("signal_outcomes", {
  signalId: integer("signal_id").primaryKey().references(() => signals.id, { onDelete: "cascade" }),
  enteredZoneAt: timestamp("entered_zone_at", { withTimezone: true }),
  hitT1At: timestamp("hit_t1_at", { withTimezone: true }),
  hitT2At: timestamp("hit_t2_at", { withTimezone: true }),
  hitT3At: timestamp("hit_t3_at", { withTimezone: true }),
  hitSlAt: timestamp("hit_sl_at", { withTimezone: true }),
  firstEvent: text("first_event"), // T1 | T2 | T3 | SL | EXPIRED
  durationMinutes: integer("duration_minutes"),
  maxFavorablePct: doublePrecision("max_favorable_pct"),
  maxAdversePct: doublePrecision("max_adverse_pct"),
  rResult: doublePrecision("r_result"),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  lastCheckedCandle: timestamp("last_checked_candle", { withTimezone: true }),
  // Execution model used for this row. Rows written before item 5 are legacy: TOUCH entry, no costs.
  fillModel: text("fill_model").$type<"MID" | "TOUCH">().notNull().default("TOUCH"),
  costPct: doublePrecision("cost_pct").notNull().default(0), // fee + slippage per side, in percent
  // Side-by-side baseline: the same signal evaluated with the legacy model (TOUCH entry, no costs).
  touchEnteredAt: timestamp("touch_entered_at", { withTimezone: true }),
  touchRGross: doublePrecision("touch_r_gross"),
});

export const signalReviews = pgTable("signal_reviews", {
  id: serial("id").primaryKey(),
  signalId: integer("signal_id").notNull().references(() => signals.id, { onDelete: "cascade" }),
  action: reviewAction("action").notNull(),
  note: text("note"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const movers = pgTable("movers", {
  id: serial("id").primaryKey(),
  detectedAt: timestamp("detected_at", { withTimezone: true }).notNull().defaultNow(),
  symbol: text("symbol").notNull(),
  window: text("window").notNull(), // 1h | 4h | 24h
  changePct: doublePrecision("change_pct").notNull(),
  tier: integer("tier").notNull(), // 5 | 10 | 15
  rvol: doublePrecision("rvol"),
  class: moverClass("class").notNull(),
  pullbackZone: jsonb("pullback_zone").$type<{ low: number; high: number; basis?: string } | null>(),
  note: text("note"),
  regimeState: regimeState("regime_state"),
  // Item 4: code-computed watch plan (EARLY movers only). null => no plan, as before.
  watchPlan: jsonb("watch_plan").$type<WatchPlan | null>(),
}, (t) => [index("movers_detected_at_idx").on(t.detectedAt), index("movers_symbol_idx").on(t.symbol)]);

export const alerts = pgTable("alerts", {
  id: serial("id").primaryKey(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  type: alertType("type").notNull(),
  symbol: text("symbol"),
  signalId: integer("signal_id").references(() => signals.id, { onDelete: "set null" }),
  title: text("title").notNull(),
  body: text("body"),
  readAt: timestamp("read_at", { withTimezone: true }),
  sentTelegram: boolean("sent_telegram").notNull().default(false),
}, (t) => [index("alerts_created_at_idx").on(t.createdAt)]);

export const alertCooldowns = pgTable("alert_cooldowns", {
  symbol: text("symbol").notNull(),
  type: alertType("type").notNull(),
  lastSentAt: timestamp("last_sent_at", { withTimezone: true }).notNull(),
}, (t) => [primaryKey({ columns: [t.symbol, t.type] })]);

export const aiUsage = pgTable("ai_usage", {
  day: date("day").primaryKey(),
  calls: integer("calls").notNull().default(0),
  tokensIn: integer("tokens_in").notNull().default(0),
  tokensOut: integer("tokens_out").notNull().default(0),
});

/** FREE mode usage. Separate from ai_usage so it never counts against the CODE_REVIEW daily cap. */
export const aiUsageFree = pgTable("ai_usage_free", {
  day: date("day").primaryKey(),
  calls: integer("calls").notNull().default(0),
  tokensIn: integer("tokens_in").notNull().default(0),
  tokensOut: integer("tokens_out").notNull().default(0),
});

/** FREE mode scheduling: when each symbol is due for another look, and what wakes it earlier. */
export const aiWatch = pgTable("ai_watch", {
  symbol: text("symbol").primaryKey(),
  nextReviewCloseTime: timestamp("next_review_close_time", { withTimezone: true }).notNull(),
  lastAnalyzedCloseTime: timestamp("last_analyzed_close_time", { withTimezone: true }).notNull(),
  wakeConditions: jsonb("wake_conditions")
    .$type<Array<{ type: "PRICE_BELOW" | "PRICE_ABOVE" | "CLOSE_ABOVE" | "CLOSE_BELOW" | "RVOL_ABOVE"; value: number; tf: "4h" }>>()
    .notNull()
    .default([]),
  lastReason: text("last_reason"),
  lastLowSince: doublePrecision("last_low_since"),
  lastHighSince: doublePrecision("last_high_since"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Closed candles only. */
export const candleCache = pgTable("candle_cache", {
  symbol: text("symbol").notNull(),
  interval: text("interval").notNull(),
  openTime: bigint("open_time", { mode: "number" }).notNull(),
  open: doublePrecision("open").notNull(),
  high: doublePrecision("high").notNull(),
  low: doublePrecision("low").notNull(),
  close: doublePrecision("close").notNull(),
  volume: doublePrecision("volume").notNull(),
  quoteVolume: doublePrecision("quote_volume").notNull(),
  closeTime: bigint("close_time", { mode: "number" }).notNull(),
}, (t) => [primaryKey({ columns: [t.symbol, t.interval, t.openTime] })]);
