ALTER TABLE "scan_runs" ADD COLUMN "symbols_passed" integer;--> statement-breakpoint
ALTER TABLE "scan_runs" ADD COLUMN "symbols_failed" integer;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "scan_top_n" integer DEFAULT 150 NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "scan_concurrency" integer DEFAULT 10 NOT NULL;