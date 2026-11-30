import pg from "pg";
import { readFileSync } from "node:fs";
import { env } from "./env.js";

export const pool = new pg.Pool({ connectionString: env.databaseUrl, max: 8 });

export async function migrate() {
  const sql = readFileSync(new URL("./schema.sql", import.meta.url), "utf8");
  await pool.query(sql);
}

/** First run: add a couple of small iptv-epg.org countries so the app isn't empty. */
export async function seed() {
  const { rows } = await pool.query("SELECT count(*)::int AS n FROM sources");
  if (rows[0].n > 0) return false;
  const seeds = (process.env.SEED_COUNTRIES ?? "il,gb").split(",").map((s) => s.trim()).filter(Boolean);
  for (const c of seeds) {
    await pool.query(
      "INSERT INTO sources(name,url,country) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
      [`IPTV-EPG.org ${c.toUpperCase()}`, `https://iptv-epg.org/files/epg-${c}.xml.gz`, c],
    );
  }
  return true;
}
