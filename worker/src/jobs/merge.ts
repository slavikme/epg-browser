import { pool } from "../db.js";
import { normName } from "../normalize.js";
import { enqueue, type TaskCtx } from "../tasks.js";

/**
 * Rebuild the merged channel list. Variants that share a canonical id (country + normalised
 * name) collapse into one channel; the primary is the variant with the best 24h coverage,
 * then one with an icon, then the higher-priority source. The rest become "alternatives".
 */
export async function merge(ctx: TaskCtx) {
  await ctx.stage("merge", "Merging channels across sources");
  const client = await pool.connect();
  try {
    // Recompute merge keys from the *current* source country + normaliser, so editing a
    // source's country (or improving normalisation) never needs a re-download.
    await ctx.progress(0.05, "Normalising channel names", true);
    const { rows: all } = await client.query(
      `SELECT c.id, c.name, coalesce(s.country, 'xx') country FROM src_channels c JOIN sources s ON s.id=c.source_id`,
    );
    const ids: string[] = [], keys: string[] = [], countries: string[] = [];
    for (const r of all) {
      const k = normName(r.name, r.country);
      ids.push(r.id);
      keys.push(k);
      countries.push(r.country);
    }
    await ctx.progress(0.1, `Updating ${all.length.toLocaleString()} variants`, true);
    await client.query("BEGIN");
    await client.query(
      `UPDATE src_channels c SET norm_key=x.k, country=x.cc, canonical_id = x.cc || '|' || x.k
         FROM unnest($1::bigint[], $2::text[], $3::text[]) AS x(id, k, cc)
        WHERE c.id = x.id AND (c.canonical_id IS DISTINCT FROM x.cc || '|' || x.k)`,
      [ids, keys, countries],
    );
    await ctx.progress(0.2, "Choosing primary variants", true);
    await client.query("TRUNCATE channels");
    const { rowCount } = await client.query(`
      INSERT INTO channels (id, name, icon, country, primary_variant, variant_count, rank)
      SELECT DISTINCT ON (c.canonical_id)
             c.canonical_id, c.name,
             coalesce(c.icon, (SELECT i.icon FROM src_channels i JOIN sources si ON si.id=i.source_id
                                WHERE si.enabled AND i.canonical_id=c.canonical_id AND i.icon IS NOT NULL LIMIT 1)),
             c.country, c.id,
             count(*) OVER (PARTITION BY c.canonical_id),
             CASE WHEN c.coverage > 0 THEN 0 ELSE 1 END
        FROM src_channels c JOIN sources s ON s.id = c.source_id
       WHERE s.enabled
       ORDER BY c.canonical_id, c.coverage DESC, (c.icon IS NOT NULL) DESC, s.priority, s.id, c.id`);
    await client.query("COMMIT");
    await enqueue("reindex", null, "Queued after merge");
    return `${(rowCount ?? 0).toLocaleString()} merged channels`;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
