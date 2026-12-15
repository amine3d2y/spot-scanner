import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { sql } from "drizzle-orm";
import { readdirSync } from "node:fs";

// Applies the real generated SQL to an in-process Postgres (no server needed).
describe("migrations", () => {
  it("apply cleanly and enforce the one-analysis-per-candle rule", async () => {
    expect(readdirSync("./drizzle").some((f) => f.endsWith(".sql"))).toBe(true);
    const db = drizzle(new PGlite());
    await migrate(db, { migrationsFolder: "./drizzle" });

    await db.execute(sql`INSERT INTO settings (id) VALUES (1)`);
    const s = await db.execute(sql`SELECT min_quote_volume, min_rr, signal_expiry_days FROM settings WHERE id = 1`);
    expect(s.rows[0]).toMatchObject({ min_quote_volume: 1_000_000, min_rr: 2, signal_expiry_days: 7 });

    const ins = () => db.execute(sql`INSERT INTO signals (symbol, timeframe, candle_close_time, strategy)
      VALUES ('BTCUSDT', '4h', '2026-01-01T08:00:00Z', 'A')`);
    await ins();
    await expect(ins()).rejects.toThrow();
    // different strategy on the same candle is allowed
    await db.execute(sql`INSERT INTO signals (symbol, timeframe, candle_close_time, strategy)
      VALUES ('BTCUSDT', '4h', '2026-01-01T08:00:00Z', 'B')`);
  });
});
