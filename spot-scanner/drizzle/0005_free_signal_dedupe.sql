-- Existing FREE duplicates are collapsed before adding the mode-specific idempotency guard.
-- Keep the oldest row (and its outcome/review references) for each symbol/candle.
DELETE FROM "signals" older
USING "signals" newer
WHERE older."mode" = 'FREE'
  AND newer."mode" = 'FREE'
  AND older."symbol" = newer."symbol"
  AND older."timeframe" = newer."timeframe"
  AND older."candle_close_time" = newer."candle_close_time"
  AND older."id" > newer."id";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "signals_free_symbol_tf_close_uq"
ON "signals" USING btree ("symbol", "timeframe", "candle_close_time")
WHERE "mode" = 'FREE';
