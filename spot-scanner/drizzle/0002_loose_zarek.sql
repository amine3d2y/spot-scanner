ALTER TABLE "settings" ADD COLUMN "fill_model" text DEFAULT 'MID' NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "fee_pct" double precision DEFAULT 0.1 NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "slippage_pct" double precision DEFAULT 0.05 NOT NULL;--> statement-breakpoint
ALTER TABLE "signal_outcomes" ADD COLUMN "fill_model" text DEFAULT 'TOUCH' NOT NULL;--> statement-breakpoint
ALTER TABLE "signal_outcomes" ADD COLUMN "cost_pct" double precision DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "signal_outcomes" ADD COLUMN "touch_entered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "signal_outcomes" ADD COLUMN "touch_r_gross" double precision;