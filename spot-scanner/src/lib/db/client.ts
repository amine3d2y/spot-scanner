import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";
import { getEnv } from "../env";

type Db = ReturnType<typeof drizzle<typeof schema>>;
const g = globalThis as unknown as { __db?: Db; __sql?: ReturnType<typeof postgres> };

/** Lazy singleton (survives Next.js hot reload). */
export function getDb(): Db {
  if (!g.__db) {
    g.__sql = postgres(getEnv().DATABASE_URL, { max: 10, idle_timeout: 20, prepare: false });
    g.__db = drizzle(g.__sql, { schema });
  }
  return g.__db;
}

export async function closeDb() {
  await g.__sql?.end({ timeout: 5 });
  g.__db = undefined;
  g.__sql = undefined;
}

export { schema };
