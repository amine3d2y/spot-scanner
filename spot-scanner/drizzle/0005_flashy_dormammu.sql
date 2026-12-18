ALTER TYPE "public"."scan_kind" ADD VALUE 'FREE_4H';--> statement-breakpoint
ALTER TABLE "scan_runs" ADD COLUMN "free_stats" jsonb;