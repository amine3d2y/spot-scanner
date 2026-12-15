// One-off: npm run regime:run
import { runMigrations } from "../lib/db/migrate";
import { runRegimeJob } from "./jobs/regime";
import { closeDb } from "../lib/db/client";

runMigrations().then(runRegimeJob).then(() => closeDb()).then(() => process.exit(0))
  .catch((e) => { console.error(e); process.exit(1); });
