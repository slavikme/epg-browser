import { Meilisearch } from "meilisearch";
import { pool } from "../db.js";
import { env } from "../env.js";
import type { TaskCtx } from "../tasks.js";

export const meili = new Meilisearch({ host: env.meiliUrl, apiKey: env.meiliKey });
export const INDEX = "events";

/**
 * Builds a fresh Meilisearch index of programme documents in the window
 * [now - INDEX_PAST_H, now + INDEX_FUTURE_H] for every merged channel's primary variant,
 * then atomically swaps it in. "Currently playing" is a query-time filter
 * (start <= now < stop), so the index never needs touching as the clock moves; it is
 * rebuilt periodically only to slide the window forward.
 */
export async function reindex(ctx: TaskCtx) {
  await ctx.stage("index", "Preparing search index");
  const tmp = `${INDEX}_${Date.now()}`;
  await meili.createIndex(tmp, { primaryKey: "id" }).waitTask();
  const idx = meili.index(tmp);
  await idx
    .updateSettings({
      searchableAttributes: ["ch", "title", "desc"],
      filterableAttributes: ["start", "stop", "cid", "country"],
      sortableAttributes: ["start"],
      displayedAttributes: ["id", "cid", "ch", "title", "desc", "start", "stop", "country", "icon"],
      // Ranking: textual relevance first, then earlier events.
      rankingRules: ["words", "typo", "proximity", "attribute", "exactness", "start:asc"],
      pagination: { maxTotalHits: 20000 },
      faceting: { maxValuesPerFacet: 10 },
    })
    .waitTask();

  const client = await pool.connect();
  let sent = 0;
  const pending: Promise<number>[] = [];
  try {
    await client.query("BEGIN READ ONLY");
    const window = [`${env.indexPastH} hours`, `${env.indexFutureH} hours`];
    const { rows: cnt } = await client.query(
      `SELECT count(*)::int n FROM programmes p JOIN channels c ON c.primary_variant = p.variant_id
        WHERE p.stop_at > now() - $1::interval AND p.start_at < now() + $2::interval`,
      window,
    );
    const total = cnt[0].n || 1;
    await client.query(
      `DECLARE cur NO SCROLL CURSOR FOR
       SELECT p.variant_id, extract(epoch from p.start_at)::bigint s, extract(epoch from p.stop_at)::bigint e,
              p.title, left(p.descr, 400) d, c.id cid, c.name ch, c.country, c.icon
         FROM programmes p JOIN channels c ON c.primary_variant = p.variant_id
        WHERE p.stop_at > now() - $1::interval AND p.start_at < now() + $2::interval`,
      window,
    );
    for (;;) {
      const { rows } = await client.query("FETCH 20000 FROM cur");
      if (!rows.length) break;
      const docs = rows.map((r) => ({
        id: `${r.variant_id}_${r.s}`,
        cid: r.cid,
        ch: r.ch,
        title: r.title,
        desc: r.d,
        start: Number(r.s),
        stop: Number(r.e),
        country: r.country,
        icon: r.icon,
      }));
      pending.push(idx.addDocuments(docs).then((t) => t.taskUid));
      sent += docs.length;
      await ctx.checkCancel();
      await ctx.progress((sent / total) * 0.3, `Uploading ${sent.toLocaleString()} / ${total.toLocaleString()} events`);
    }
    await client.query("COMMIT");
  } finally {
    client.release();
  }
  const uids = await Promise.all(pending);

  // Wait for Meilisearch to process every batch, reporting its progress.
  await ctx.stage("index", "Indexing in Meilisearch");
  for (;;) {
    const open = uids.length
      ? (await meili.tasks.getTasks({ uids, statuses: ["enqueued", "processing"], limit: 1 })).total
      : 0;
    const failed = uids.length
      ? await meili.tasks.getTasks({ uids, statuses: ["failed"], limit: 1 })
      : null;
    if (failed?.results[0]) throw new Error(`Meilisearch: ${failed.results[0].error?.message}`);
    const done = uids.length - open;
    await ctx.progress(
      0.3 + 0.7 * (done / Math.max(uids.length, 1)),
      `Indexed ${done} / ${uids.length} batches (${sent.toLocaleString()} events)`,
    );
    if (open === 0) break;
    try {
      await ctx.checkCancel();
    } catch (e) {
      await meili.deleteIndexIfExists(tmp);
      throw e;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }

  // Atomic swap; the old index ends up under the tmp name and is dropped.
  const exists = await meili
    .getIndex(INDEX)
    .then(() => true)
    .catch(() => false);
  // With rename=true the first index is renamed to the second (target must not exist).
  const swap = await meili
    .swapIndexes([{ indexes: exists ? [INDEX, tmp] : [tmp, INDEX], rename: !exists }])
    .waitTask();
  if (swap.status !== "succeeded") throw new Error(`Index swap failed: ${swap.error?.message}`);
  if (exists) await meili.deleteIndexIfExists(tmp);
  // Clean any leftovers from crashed runs.
  const { results } = await meili.getIndexes({ limit: 100 });
  for (const i of results) if (i.uid.startsWith(`${INDEX}_`) && i.uid !== tmp) await meili.deleteIndexIfExists(i.uid);
  return `${sent.toLocaleString()} events searchable`;
}
