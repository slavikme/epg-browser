// Run migrations against $DATABASE_URL and exit: `npx tsx src/migrate-cli.ts [--status]`.
import pg from "pg";
import { migrationFiles, runMigrations } from "./migrate.js";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
try {
  if (process.argv.includes("--status")) {
    const { rows } = await pool.query("SELECT version FROM schema_migrations").catch(() => ({ rows: [] as { version: string }[] }));
    const have = new Set(rows.map((r) => r.version));
    for (const m of migrationFiles()) console.log(`${have.has(m.version) ? "applied" : "PENDING"}  ${m.name}`);
  } else {
    const applied = await runMigrations(pool);
    console.log(applied.length ? `applied ${applied.length}: ${applied.join(", ")}` : "up to date");
  }
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
