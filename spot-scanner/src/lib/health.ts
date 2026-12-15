import { sql } from "drizzle-orm";
import { getDb } from "./db/client";

export interface Health {
  ok: boolean;
  db: boolean;
  settings: boolean;
  error?: string;
}

export async function checkHealth(): Promise<Health> {
  try {
    const db = getDb();
    await db.execute(sql`select 1`);
    const rows = await db.execute(sql`select 1 from settings where id = 1`);
    return { ok: rows.length > 0, db: true, settings: rows.length > 0 };
  } catch (e) {
    return { ok: false, db: false, settings: false, error: e instanceof Error ? e.message : String(e) };
  }
}
