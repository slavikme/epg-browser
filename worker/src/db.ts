import pg from "pg";
import { readFileSync } from "node:fs";
import { env } from "./env.js";

export const pool = new pg.Pool({ connectionString: env.databaseUrl, max: 8 });

export async function migrate() {
  const sql = readFileSync(new URL("./schema.sql", import.meta.url), "utf8");
  await pool.query(sql);
}

export const CATALOG =
  "al am ar at au ba be bg bo br bs by ca ch cr cz de dk do es fi fr gb ge gr gt hk hn hr hu id il in is it jm lt lu lv me mk mt mx my ni nl no nz pa pl pt py ro rs ru se sg sv th tr tt tw us ve za".split(" ");

/** First run: add every iptv-epg.org country (SEED_COUNTRIES="il,gb" for a small install). */
export async function seed() {
  const { rows } = await pool.query("SELECT count(*)::int AS n FROM sources");
  if (rows[0].n > 0) return false;
  const want = (process.env.SEED_COUNTRIES ?? "all").trim();
  const seeds = want === "all" ? CATALOG : want.split(",").map((s) => s.trim()).filter(Boolean);
  for (const c of seeds) {
    await pool.query(
      "INSERT INTO sources(name,url,country) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
      [`IPTV-EPG.org ${c.toUpperCase()}`, `https://iptv-epg.org/files/epg-${c}.xml.gz`, c],
    );
  }
  return true;
}
