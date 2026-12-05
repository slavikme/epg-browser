import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import type pg from "pg";

/**
 * File migrations: src/migrations/NNNN_name.sql, applied in order, each in its own transaction,
 * recorded in schema_migrations with a checksum. Applied files must never be edited (the checksum
 * check refuses to start) — add a new file instead. An advisory lock makes concurrent starts safe.
 */
const DIR = new URL("./migrations/", import.meta.url);
const LOCK = 727_001;

export function migrationFiles() {
  return readdirSync(DIR)
    .filter((f) => /^\d{4}_[\w-]+\.sql$/.test(f))
    .sort()
    .map((f) => {
      const sql = readFileSync(new URL(f, DIR), "utf8");
      return { version: f.slice(0, 4), name: f, sql, checksum: createHash("sha256").update(sql).digest("hex") };
    });
}

export async function runMigrations(pool: pg.Pool, log: (m: string) => void = console.log) {
  const c = await pool.connect();
  try {
    await c.query("SELECT pg_advisory_lock($1)", [LOCK]);
    await c.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY, name text NOT NULL, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    const { rows } = await c.query<{ version: string; checksum: string; name: string }>("SELECT version, checksum, name FROM schema_migrations");
    const done = new Map(rows.map((r) => [r.version, r]));
    const applied: string[] = [];
    for (const m of migrationFiles()) {
      const prev = done.get(m.version);
      if (prev) {
        if (prev.checksum !== m.checksum) throw new Error(`Migration ${m.name} was edited after being applied (checksum mismatch). Add a new migration instead.`);
        continue;
      }
      const t0 = Date.now();
      await c.query("BEGIN");
      try {
        await c.query(m.sql);
        await c.query("INSERT INTO schema_migrations(version, name, checksum) VALUES ($1,$2,$3)", [m.version, m.name, m.checksum]);
        await c.query("COMMIT");
      } catch (e) {
        await c.query("ROLLBACK");
        throw new Error(`Migration ${m.name} failed: ${(e as Error).message}`);
      }
      log(`migration ${m.name} applied in ${Date.now() - t0} ms`);
      applied.push(m.name);
    }
    return applied;
  } finally {
    await c.query("SELECT pg_advisory_unlock($1)", [LOCK]).catch(() => {});
    c.release();
  }
}
