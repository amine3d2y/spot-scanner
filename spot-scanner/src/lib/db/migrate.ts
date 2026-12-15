import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { sql } from "drizzle-orm";
import { getEnv } from "../env";

/** Applies SQL migrations and makes sure the single settings row exists. */
export async function runMigrations() {
  const client = postgres(getEnv().DATABASE_URL, { max: 1, onnotice: () => {} });
  const db = drizzle(client);
  await migrate(db, { migrationsFolder: "./drizzle" });
  await db.execute(sql`INSERT INTO settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING`);
  await client.end({ timeout: 5 });
}

if (process.argv[1]?.endsWith("migrate.ts")) {
  runMigrations()
    .then(() => { console.log("✔ migrations applied"); process.exit(0); })
    .catch((e) => { console.error(e); process.exit(1); });
}
