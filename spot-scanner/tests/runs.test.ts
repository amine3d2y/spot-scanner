import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/lib/db/schema";
import type { AnyDb } from "@/lib/db/types";
import { hasScanForBoundary, markStaleRuns, STALE_RUN_MINUTES } from "@/lib/scan/runs";

let db: AnyDb;
beforeAll(async () => {
  const pg = drizzle(new PGlite(), { schema });
  await migrate(pg, { migrationsFolder: "./drizzle" });
  db = pg as unknown as AnyDb;
});
beforeEach(async () => { await db.delete(schema.scanRuns); });

const NOW = Date.UTC(2026, 0, 1, 12, 0, 30);
const B = new Date(Date.UTC(2026, 0, 1, 12, 0, 0));
const run = (o: Partial<typeof schema.scanRuns.$inferInsert>) => db.insert(schema.scanRuns).values({ kind: "4H", candleCloseTime: B, ...o });

describe("markStaleRuns", () => {
  it("closes RUNNING rows older than the threshold, leaves fresh ones", async () => {
    await run({ status: "RUNNING", startedAt: new Date(NOW - (STALE_RUN_MINUTES + 1) * 60_000) });
    await run({ status: "RUNNING", startedAt: new Date(NOW - 5 * 60_000), kind: "MOVERS" });
    expect(await markStaleRuns(db, NOW)).toBe(1);
    const rows = await db.select().from(schema.scanRuns).orderBy(schema.scanRuns.id);
    expect(rows[0]).toMatchObject({ status: "FAILED" });
    expect(rows[0]!.error).toContain("انقطع");
    expect(rows[1]!.status).toBe("RUNNING");
  });
  it("does not touch finished rows", async () => {
    await run({ status: "OK", startedAt: new Date(NOW - 99 * 60_000) });
    expect(await markStaleRuns(db, NOW)).toBe(0);
  });
});

describe("hasScanForBoundary", () => {
  it("false when nothing ran", async () => expect(await hasScanForBoundary(db, B)).toBe(false));
  it("true for OK and for a live RUNNING scan of that candle", async () => {
    await run({ status: "OK" });
    expect(await hasScanForBoundary(db, B)).toBe(true);
    await db.delete(schema.scanRuns);
    await run({ status: "RUNNING" });
    expect(await hasScanForBoundary(db, B)).toBe(true);
  });
  it("false for SKIPPED/FAILED (they are retried) and for another candle or kind", async () => {
    await run({ status: "SKIPPED" });
    await run({ status: "FAILED" });
    await run({ status: "OK", kind: "MOVERS" });
    await run({ status: "OK", candleCloseTime: new Date(B.getTime() - 4 * 3_600_000) });
    expect(await hasScanForBoundary(db, B)).toBe(false);
  });
  it("the crashed-worker scenario: stale RUNNING is closed first, so the candle is rescanned", async () => {
    await run({ status: "RUNNING", startedAt: new Date(NOW - 2 * 3_600_000) });
    await markStaleRuns(db, NOW);
    expect(await hasScanForBoundary(db, B)).toBe(false);
    expect((await db.select().from(schema.scanRuns).where(eq(schema.scanRuns.status, "FAILED"))).length).toBe(1);
  });
});
