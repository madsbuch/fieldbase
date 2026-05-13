/**
 * CLI entry: `bun src/db/migrate.ts` — applies pending Drizzle migrations
 * using whatever config the env resolves to right now. Intended for ops
 * use; the in-app migration is /api/migrations/run.
 */
import { resolveDatabaseConfig } from "../config.ts";
import { runMigrations } from "../services/migration.service.ts";

async function main() {
  const cfg = resolveDatabaseConfig();
  if (cfg === null) {
    console.error("No DATABASE_URL / FIELDBASE_DATABASE_URL / SQLITE_PATH / config file set.");
    process.exit(2);
  }
  const result = await runMigrations(cfg);
  console.log(`[migrate] applied ${result.appliedNow.length} migration(s) to ${cfg.dialect}`);
  for (const name of result.appliedNow) console.log(`  + ${name}`);
}

void main().catch((err: unknown) => {
  console.error("[migrate] failed:", err);
  process.exit(1);
});
