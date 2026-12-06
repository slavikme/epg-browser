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
const SETTINGS = {
  searchableAttributes: ["bname", "ch", "title", "sub", "desc"],
  filterableAttributes: [
    "start", "stop", "cid", "bid", "country", "genres", "kind", "year", "hasDesc", "dur", "chCat", "chGrp", "hasLogo",
  ],
  sortableAttributes: ["start", "bname", "chCat", "chGrp", "vName", "vCat", "ven"],
  displayedAttributes: ["cid", "bid", "ch", "bname", "title", "desc", "start", "stop"],
  rankingRules: ["words", "typo", "proximity", "attribute", "sort", "exactness", "start:asc"],
  pagination: { maxTotalHits: 50000 },
  faceting: { maxValuesPerFacet: 300 },
};

// Hand-set vendors (brand_edits.grp): every row of a vendor gets the vendor's first name / category as its sort key.
const SELECT = `
  WITH v AS (SELECT brand_id, grp FROM brand_edits WHERE grp IS NOT NULL),
       vk AS (SELECT v.grp, min(lower(b.name)) vname, min(b.category) vcat FROM v JOIN brands b ON b.id = v.brand_id GROUP BY v.grp)
  SELECT v.grp ven, coalesce(vk.vname, lower(b.name)) vname, coalesce(vk.vcat, b.category) vcat, p.variant_id, extract(epoch from p.start_at)::bigint s, extract(epoch from p.stop_at)::bigint e,
         p.title, p.sub_title sub, left(p.descr, 300) d, p.genres, p.kind, p.year,
         c.id cid, c.brand_id bid, c.name ch, b.name bname, c.country, c.category, c.grp, c.logo
    FROM programmes p JOIN channels c ON c.primary_variant = p.variant_id JOIN brands b ON b.id = c.brand_id
    LEFT JOIN v ON v.brand_id = b.id LEFT JOIN vk ON vk.grp = v.grp
   WHERE p.stop_at > now() - $1::interval AND p.start_at < now() + $2::interval`;

type Row = Record<string, unknown> & { s: string; e: string };
const toDoc = (r: Row) => ({
  id: `${r.variant_id}_${r.s}`,
  cid: r.cid,
  bid: r.bid,
  ch: r.ch,
  bname: r.bname,
  title: r.title,
  sub: r.sub,
  desc: r.d,
  hasDesc: !!r.d,
  start: Number(r.s),
  stop: Number(r.e),
  dur: Math.round((Number(r.e) - Number(r.s)) / 60),
  country: r.country,
  genres: r.genres ?? [],
  kind: r.kind ?? "other",
  year: r.year,
  chCat: r.category ?? "none",
  chGrp: r.grp ?? "none",
  hasLogo: !!r.logo,
  ven: (r.ven as string | null) ?? "",
  vName: r.vname,
  vCat: (r.vcat as string | null) ?? "~",
});

async function waitAll(ctx: TaskCtx, uids: number[], base: number, label: string) {
  for (;;) {
    const open = uids.length ? (await meili.tasks.getTasks({ uids, statuses: ["enqueued", "processing"], limit: 1 })).total : 0;
    const failed = uids.length ? await meili.tasks.getTasks({ uids, statuses: ["failed"], limit: 1 }) : null;
    if (failed?.results[0]) throw new Error(`Meilisearch: ${failed.results[0].error?.message}`);
    const done = uids.length - open;
    await ctx.progress(base + (1 - base) * (done / Math.max(uids.length, 1)), `Indexed ${done} / ${uids.length} batches (${label})`);
    if (open === 0) return;
    await ctx.checkCancel();
    await new Promise((r) => setTimeout(r, 1000));
  }
}

/** Incremental: replace the documents of a few channels after an admin edit. */
export async function reindexChannels(ctx: TaskCtx, cids: string[], removed: string[]) {
  await ctx.stage("index", `Updating ${cids.length + removed.length} channels in search`);
  const idx = meili.index(INDEX);
  const all = [...cids, ...removed];
  const uids: number[] = [];
  for (let i = 0; i < all.length; i += 200) {
    const part = all.slice(i, i + 200).map((c) => JSON.stringify(c)).join(",");
    uids.push((await idx.deleteDocuments({ filter: `cid IN [${part}]` })).taskUid);
  }
  const { rows } = await pool.query<Row>(`${SELECT} AND c.id = ANY($3::text[])`, [
    `${env.indexPastH} hours`, `${env.indexFutureH} hours`, cids,
  ]);
  for (let i = 0; i < rows.length; i += 20000) uids.push((await idx.addDocuments(rows.slice(i, i + 20000).map(toDoc))).taskUid);
  await waitAll(ctx, uids, 0.2, `${rows.length.toLocaleString()} events`);
  return `${rows.length.toLocaleString()} events updated for ${all.length} channels`;
}

export async function reindex(ctx: TaskCtx) {
  await ctx.stage("index", "Preparing search index");
  const tmp = `${INDEX}_${Date.now()}`;
  await meili.createIndex(tmp, { primaryKey: "id" }).waitTask();
  const idx = meili.index(tmp);
  await idx.updateSettings(SETTINGS).waitTask();

  const client = await pool.connect();
  let sent = 0;
  const pending: Promise<number>[] = [];
  try {
    await client.query("BEGIN READ ONLY");
    const window = [`${env.indexPastH} hours`, `${env.indexFutureH} hours`];
    const { rows: cnt } = await client.query(
      `SELECT count(*)::int n FROM (${SELECT}) x`,
      window,
    );
    const total = cnt[0].n || 1;
    await client.query(`DECLARE cur NO SCROLL CURSOR FOR ${SELECT}`, window);
    for (;;) {
      const { rows } = await client.query<Row>("FETCH 20000 FROM cur");
      if (!rows.length) break;
      const docs = rows.map(toDoc);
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

  await ctx.stage("index", "Indexing in Meilisearch");
  try {
    await waitAll(ctx, uids, 0.3, `${sent.toLocaleString()} events`);
  } catch (e) {
    await meili.deleteIndexIfExists(tmp);
    throw e;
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
