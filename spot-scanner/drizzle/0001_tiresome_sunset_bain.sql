ALTER TABLE "settings" ALTER COLUMN "telegram_enabled" SET DEFAULT true;
--> statement-breakpoint
UPDATE "settings" SET "telegram_enabled" = true;
