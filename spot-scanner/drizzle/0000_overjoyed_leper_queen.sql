CREATE TYPE "public"."alert_type" AS ENUM('NEW_SIGNAL', 'ENTRY_ZONE', 'TARGET_HIT', 'STOP_HIT', 'NEW_MOVER', 'REGIME_CHANGE');--> statement-breakpoint
CREATE TYPE "public"."mover_class" AS ENUM('EARLY', 'EXTENDED');--> statement-breakpoint
CREATE TYPE "public"."regime_state" AS ENUM('BULL', 'NEUTRAL', 'BEAR', 'RISKY');--> statement-breakpoint
CREATE TYPE "public"."review_action" AS ENUM('ENTERED', 'IGNORED');--> statement-breakpoint
CREATE TYPE "public"."scan_kind" AS ENUM('4H', 'MOVERS', 'OUTCOMES');--> statement-breakpoint
CREATE TYPE "public"."scan_status" AS ENUM('RUNNING', 'OK', 'FAILED', 'SKIPPED');--> statement-breakpoint
CREATE TYPE "public"."signal_status" AS ENUM('PENDING', 'OPEN', 'WON', 'LOST', 'EXPIRED', 'REJECTED', 'NO_TRADE');--> statement-breakpoint
CREATE TYPE "public"."strategy" AS ENUM('A', 'B', 'C', 'D', 'MOVER');--> statement-breakpoint
CREATE TYPE "public"."tradeable" AS ENUM('YES', 'CAUTION', 'NO');--> statement-breakpoint
CREATE TYPE "public"."verdict" AS ENUM('BUY_ZONE', 'WATCH', 'NO_TRADE');--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_usage" (
	"day" date PRIMARY KEY NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	"tokens_in" integer DEFAULT 0 NOT NULL,
	"tokens_out" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "alert_cooldowns" (
	"symbol" text NOT NULL,
	"type" "alert_type" NOT NULL,
	"last_sent_at" timestamp with time zone NOT NULL,
	CONSTRAINT "alert_cooldowns_symbol_type_pk" PRIMARY KEY("symbol","type")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "alerts" (
	"id" serial PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"type" "alert_type" NOT NULL,
	"symbol" text,
	"signal_id" integer,
	"title" text NOT NULL,
	"body" text,
	"read_at" timestamp with time zone,
	"sent_telegram" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "candle_cache" (
	"symbol" text NOT NULL,
	"interval" text NOT NULL,
	"open_time" bigint NOT NULL,
	"open" double precision NOT NULL,
	"high" double precision NOT NULL,
	"low" double precision NOT NULL,
	"close" double precision NOT NULL,
	"volume" double precision NOT NULL,
	"quote_volume" double precision NOT NULL,
	"close_time" bigint NOT NULL,
	CONSTRAINT "candle_cache_symbol_interval_open_time_pk" PRIMARY KEY("symbol","interval","open_time")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "market_regimes" (
	"id" serial PRIMARY KEY NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"state" "regime_state" NOT NULL,
	"score" integer NOT NULL,
	"tradeable" "tradeable" NOT NULL,
	"reason" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "movers" (
	"id" serial PRIMARY KEY NOT NULL,
	"detected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"symbol" text NOT NULL,
	"window" text NOT NULL,
	"change_pct" double precision NOT NULL,
	"tier" integer NOT NULL,
	"rvol" double precision,
	"class" "mover_class" NOT NULL,
	"pullback_zone" jsonb,
	"note" text,
	"regime_state" "regime_state"
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "scan_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"kind" "scan_kind" NOT NULL,
	"candle_close_time" timestamp with time zone,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"symbols_scanned" integer DEFAULT 0 NOT NULL,
	"candidates" integer DEFAULT 0 NOT NULL,
	"ai_calls" integer DEFAULT 0 NOT NULL,
	"status" "scan_status" DEFAULT 'RUNNING' NOT NULL,
	"error" text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"min_quote_volume" double precision DEFAULT 1000000 NOT NULL,
	"min_rr" double precision DEFAULT 2 NOT NULL,
	"min_confidence_alert" integer DEFAULT 70 NOT NULL,
	"main_timeframe" text DEFAULT '4h' NOT NULL,
	"confirm_timeframe" text DEFAULT '1h' NOT NULL,
	"daily_ai_cap" integer DEFAULT 40 NOT NULL,
	"signal_expiry_days" integer DEFAULT 7 NOT NULL,
	"cooldown_minutes" integer DEFAULT 240 NOT NULL,
	"movers_interval_minutes" integer DEFAULT 3 NOT NULL,
	"alerts_enabled" jsonb DEFAULT '{"NEW_SIGNAL":true,"ENTRY_ZONE":true,"TARGET_HIT":true,"STOP_HIT":true,"NEW_MOVER":true,"REGIME_CHANGE":true}'::jsonb NOT NULL,
	"telegram_enabled" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "signal_outcomes" (
	"signal_id" integer PRIMARY KEY NOT NULL,
	"entered_zone_at" timestamp with time zone,
	"hit_t1_at" timestamp with time zone,
	"hit_t2_at" timestamp with time zone,
	"hit_t3_at" timestamp with time zone,
	"hit_sl_at" timestamp with time zone,
	"first_event" text,
	"duration_minutes" integer,
	"max_favorable_pct" double precision,
	"max_adverse_pct" double precision,
	"r_result" double precision,
	"closed_at" timestamp with time zone,
	"last_checked_candle" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "signal_reviews" (
	"id" serial PRIMARY KEY NOT NULL,
	"signal_id" integer NOT NULL,
	"action" "review_action" NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "signals" (
	"id" serial PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"symbol" text NOT NULL,
	"timeframe" text NOT NULL,
	"candle_close_time" timestamp with time zone NOT NULL,
	"strategy" "strategy" NOT NULL,
	"strategy_name" text,
	"regime_id" integer,
	"regime_state" "regime_state",
	"reduced_risk" boolean DEFAULT false NOT NULL,
	"prompt_version" text,
	"model" text,
	"status" "signal_status" DEFAULT 'PENDING' NOT NULL,
	"code_levels" jsonb,
	"ai_json" jsonb,
	"verdict" "verdict",
	"entry_low" double precision,
	"entry_high" double precision,
	"stop_loss" double precision,
	"t1" double precision,
	"t2" double precision,
	"t3" double precision,
	"rr" double precision,
	"confidence" integer,
	"conditions_met" jsonb,
	"conditions_missing" jsonb,
	"reasoning" text,
	"invalidation" text,
	"wait_for" text,
	"reject_reason" text,
	"rvol" double precision,
	"dist_from_support" double precision
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "alerts" ADD CONSTRAINT "alerts_signal_id_signals_id_fk" FOREIGN KEY ("signal_id") REFERENCES "public"."signals"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "signal_outcomes" ADD CONSTRAINT "signal_outcomes_signal_id_signals_id_fk" FOREIGN KEY ("signal_id") REFERENCES "public"."signals"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "signal_reviews" ADD CONSTRAINT "signal_reviews_signal_id_signals_id_fk" FOREIGN KEY ("signal_id") REFERENCES "public"."signals"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "signals" ADD CONSTRAINT "signals_regime_id_market_regimes_id_fk" FOREIGN KEY ("regime_id") REFERENCES "public"."market_regimes"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "alerts_created_at_idx" ON "alerts" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "market_regimes_computed_at_idx" ON "market_regimes" USING btree ("computed_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "movers_detected_at_idx" ON "movers" USING btree ("detected_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "movers_symbol_idx" ON "movers" USING btree ("symbol");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "scan_runs_kind_started_idx" ON "scan_runs" USING btree ("kind","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "signals_symbol_tf_close_strategy_uq" ON "signals" USING btree ("symbol","timeframe","candle_close_time","strategy");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "signals_status_idx" ON "signals" USING btree ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "signals_created_at_idx" ON "signals" USING btree ("created_at");