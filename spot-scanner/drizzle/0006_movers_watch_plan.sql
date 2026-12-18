ALTER TABLE "movers" ADD COLUMN "watch_plan" jsonb;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "movers_ai_review" boolean DEFAULT false NOT NULL;