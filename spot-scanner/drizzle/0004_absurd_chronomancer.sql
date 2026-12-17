CREATE TYPE "public"."signal_mode" AS ENUM('CODE_REVIEW', 'FREE');--> statement-breakpoint
ALTER TYPE "public"."strategy" ADD VALUE 'E';--> statement-breakpoint
ALTER TYPE "public"."strategy" ADD VALUE 'X';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_usage_free" (
	"day" date PRIMARY KEY NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	"tokens_in" integer DEFAULT 0 NOT NULL,
	"tokens_out" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_watch" (
	"symbol" text PRIMARY KEY NOT NULL,
	"next_review_close_time" timestamp with time zone NOT NULL,
	"last_analyzed_close_time" timestamp with time zone NOT NULL,
	"wake_conditions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"last_reason" text,
	"last_low_since" double precision,
	"last_high_since" double precision,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX IF EXISTS "signals_symbol_tf_close_strategy_uq";--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "free_mode_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "free_daily_ai_cap" integer DEFAULT 60 NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "free_chart_bars" integer DEFAULT 80 NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "prefilter_level" text DEFAULT 'LOOSE' NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "free_default_recheck_candles" integer DEFAULT 2 NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "free_max_recheck_candles" integer DEFAULT 6 NOT NULL;--> statement-breakpoint
ALTER TABLE "signals" ADD COLUMN "mode" "signal_mode" DEFAULT 'CODE_REVIEW' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "signals_symbol_tf_close_strategy_mode_uq" ON "signals" USING btree ("symbol","timeframe","candle_close_time","strategy","mode");