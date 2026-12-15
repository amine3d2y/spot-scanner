import type { PgDatabase } from "drizzle-orm/pg-core";
import type * as schema from "./schema";

/** Any drizzle Postgres driver (postgres-js in production, PGlite in tests). */
export type AnyDb = PgDatabase<any, typeof schema>; // eslint-disable-line @typescript-eslint/no-explicit-any
