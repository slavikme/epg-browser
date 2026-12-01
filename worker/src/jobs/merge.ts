import { pool } from "../db.js";
import { cleanName, isBrandable, normName } from "../normalize.js";
import { enqueue, type TaskCtx } from "../tasks.js";

/** Genre (from programme data) → channel category (iptv-org vocabulary). */
const GENRE_CAT: Record<string, string> = {
  movie: "movies", series: "series", news: "news", sports: "sports", kids: "kids", documentary: "documentary",
  music: "music", comedy: "comedy", drama: "series", crime: "series", scifi: "series", animation: "animation",
  reality: "entertainment", entertainment: "entertainment", lifestyle: "lifestyle", religion: "religious",
  education: "education", adult: "xxx",
};
// First words that never identify a channel group.
const NOT_GROUP = new Set(
  "the tv channel canal kanal chaine radio sport sports news kids music movie movies cinema film live one two de la le el das die der il al my a 1 2 3 4 5 6 7 8 9 10 hd plus".split(" "),
);

type V = {
  id: string; source_id: number; xml_id: string; name: string; icon: string | null; cc: string;
  coverage: number; top_genre: string | null; priority: number; enabled: boolean;
};
type Ch = {
  id: string; country: string; name: string; icon: string | null; primary: V; variants: V[];
  brand: string; category: string | null; grp: string | null; logo: string | null; has_epg: boolean; rank: number;
};

/**
 * Rebuild channels and brands from source variants, then re-apply admin edits:
 *   variant  — one <channel> in one source
 *   channel  — same channel in one country (variants merged by country + normalised name)
 *   brand    — same channel across countries (strict auto-match, admin can split/merge)
 * With `diff`, only channels whose visible fields changed are re-indexed.
 */
export async function merge(ctx: TaskCtx, opts: { diff?: boolean } = {}) {
  await ctx.stage("merge", "Merging channels across sources");
  const client = await pool.connect();
  try {
    await ctx.progress(0.05, "Loading variants", true);
    const [{ rows: vs }, { rows: moves }, { rows: chEdits }, { rows: brEdits }, { rows: imgs }, { rows: org }, { rows: old }] =
      await Promise.all([
        pool.query<V>(
          `SELECT c.id::text id, c.source_id, c.xml_id, c.name, c.icon, coalesce(s.country,'xx') cc, c.coverage, c.top_genre,
                  s.priority, s.enabled
             FROM src_channels c JOIN sources s ON s.id=c.source_id`,
        ),
        pool.query(`SELECT source_id, xml_id, channel_id FROM variant_moves`),
        pool.query(`SELECT * FROM channel_edits`),
        pool.query(`SELECT * FROM brand_edits`),
        pool.query(`SELECT src_url, key FROM images WHERE status='ok'`),
        pool.query(`SELECT id, country, keys, categories, network, logo FROM iptvorg`),
        pool.query(
          `SELECT c.id, c.brand_id, c.name, c.category, c.grp, c.logo, c.primary_variant::text pv, b.name bname
             FROM channels c LEFT JOIN brands b ON b.id=c.brand_id`,
        ),
      ]);
    const moved = new Map(moves.map((m) => [`${m.source_id}|${m.xml_id}`, m.channel_id as string]));
    const chEdit = new Map(chEdits.map((e) => [e.channel_id as string, e]));
    const brEdit = new Map(brEdits.map((e) => [e.brand_id as string, e]));
    const img = new Map(imgs.map((i) => [i.src_url as string, i.key as string]));
    const orgById = new Map<string, (typeof org)[number]>();
    const orgByKey = new Map<string, (typeof org)[number]>();
    for (const o of org) {
      orgById.set(String(o.id).toLowerCase(), o);
      for (const k of o.keys ?? []) orgByKey.set(k, o);
    }

    // ---- variant → channel (canonical id), honouring manual moves
    await ctx.progress(0.15, `Normalising ${vs.length.toLocaleString()} variants`, true);
    const ids: string[] = [], keys: string[] = [], ccs: string[] = [], canon: string[] = [];
    const byChannel = new Map<string, V[]>();
    for (const v of vs) {
      const k = normName(v.name, v.cc);
      const cid = moved.get(`${v.source_id}|${v.xml_id}`) ?? `${v.cc}|${k}`;
      ids.push(v.id); keys.push(k); ccs.push(v.cc); canon.push(cid);
      if (!v.enabled) continue;
      let list = byChannel.get(cid);
      if (!list) byChannel.set(cid, (list = []));
      list.push(v);
    }

    // ---- channels
    await ctx.progress(0.3, "Choosing primary variants", true);
    const channels: Ch[] = [];
    for (const [cid, list] of byChannel) {
      list.sort(
        (a, b) => b.coverage - a.coverage || +!!b.icon - +!!a.icon || a.priority - b.priority || a.source_id - b.source_id,
      );
      const p = list[0];
      const country = cid.split("|")[0];
      const key = cid.slice(country.length + 1);
      const o =
        list.map((v) => orgById.get(v.xml_id.toLowerCase().replace(/@.*$/, ""))).find(Boolean) ??
        orgByKey.get(`${country}|${key}`);
      const e = chEdit.get(cid);
      const icon = p.icon ?? list.find((v) => v.icon)?.icon ?? null;
      const logo =
        e?.logo ??
        list.map((v) => (v.icon ? img.get(v.icon) : undefined)).find(Boolean) ??
        (o?.logo ? img.get(o.logo) : undefined) ??
        null;
      channels.push({
        id: cid,
        country,
        name: e?.name ?? cleanName(p.name, country),
        icon,
        primary: p,
        variants: list,
        brand: e?.brand_id ?? (isBrandable(key) ? key : cid),
        category: e?.category ?? o?.categories?.[0] ?? (p.top_genre ? GENRE_CAT[p.top_genre] ?? null : null),
        grp: e?.grp ?? o?.network ?? null,
        logo,
        has_epg: list.some((v) => v.coverage > 0),
        rank: list.some((v) => v.coverage > 0) ? 0 : 1,
      });
    }

    // ---- brands
    await ctx.progress(0.45, "Grouping brands across countries", true);
    const brandMap = new Map<string, Ch[]>();
    for (const c of channels) {
      let l = brandMap.get(c.brand);
      if (!l) brandMap.set(c.brand, (l = []));
      l.push(c);
    }
    // Group heuristic: a first word shared by ≥3 brands ("BBC One", "BBC Two", "BBC News").
    const firstWord = (n: string) => n.trim().split(/\s+/)[0] ?? "";
    const wordCount = new Map<string, number>();
    for (const l of brandMap.values()) {
      const w = firstWord(l[0].name).toLowerCase();
      if (w.length >= 2 && !NOT_GROUP.has(w) && /\p{L}/u.test(w)) wordCount.set(w, (wordCount.get(w) ?? 0) + 1);
    }
    const mostCommon = (xs: (string | null)[]) => {
      const m = new Map<string, number>();
      for (const x of xs) if (x) m.set(x, (m.get(x) ?? 0) + 1);
      return [...m].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    };
    const brands: { id: string; name: string; category: string | null; grp: string | null; logo: string | null; countries: string[]; rank: number }[] = [];
    for (const [bid, l] of brandMap) {
      l.sort((a, b) => a.rank - b.rank || b.primary.coverage - a.primary.coverage);
      const e = brEdit.get(bid);
      const name = e?.name ?? l[0].name;
      const w = firstWord(name);
      const grp =
        e?.grp ?? mostCommon(l.map((c) => c.grp)) ?? ((wordCount.get(w.toLowerCase()) ?? 0) >= 3 ? w : null);
      const b = {
        id: bid,
        name,
        category: e?.category ?? mostCommon(l.map((c) => c.category)),
        grp,
        logo: e?.logo ?? l.find((c) => c.logo)?.logo ?? null,
        countries: [...new Set(l.map((c) => c.country))].sort(),
        rank: l[0].rank,
      };
      brands.push(b);
      for (const c of l) {
        c.grp ??= b.grp;
        c.category ??= b.category;
        c.logo ??= b.logo;
      }
    }

    // ---- write
    await ctx.progress(0.6, "Writing channels", true);
    await client.query("BEGIN");
    await client.query(
      `UPDATE src_channels c SET norm_key=x.k, country=x.cc, canonical_id = x.cid
         FROM unnest($1::bigint[], $2::text[], $3::text[], $4::text[]) AS x(id, k, cc, cid)
        WHERE c.id = x.id AND c.canonical_id IS DISTINCT FROM x.cid`,
      [ids, keys, ccs, canon],
    );
    await client.query("TRUNCATE channels, brands");
    const col = <T>(f: (c: Ch) => T) => channels.map(f);
    await client.query(
      `INSERT INTO channels (id, name, icon, country, primary_variant, variant_count, rank, brand_id, category, grp, logo, has_epg)
       SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::bigint[], $6::int[], $7::int[],
                            $8::text[], $9::text[], $10::text[], $11::text[], $12::bool[])`,
      [
        col((c) => c.id), col((c) => c.name), col((c) => c.icon), col((c) => c.country), col((c) => c.primary.id),
        col((c) => c.variants.length), col((c) => c.rank), col((c) => c.brand), col((c) => c.category),
        col((c) => c.grp), col((c) => c.logo), col((c) => c.has_epg),
      ],
    );
    await client.query(
      `INSERT INTO brands (id, name, category, grp, logo, countries, rank)
       SELECT b.id, b.name, b.category, b.grp, b.logo, string_to_array(b.cc, ','), b.rank
         FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::int[])
              AS b(id, name, category, grp, logo, cc, rank)`,
      [
        brands.map((b) => b.id), brands.map((b) => b.name), brands.map((b) => b.category), brands.map((b) => b.grp),
        brands.map((b) => b.logo), brands.map((b) => b.countries.join(",")), brands.map((b) => b.rank),
      ],
    );
    // Queue every icon we have not mirrored yet (source icons + iptv-org logos as fallback).
    const { rowCount: newIcons } = await client.query(
      `INSERT INTO images (src_url)
       SELECT DISTINCT icon FROM src_channels WHERE icon ~ '^https?://'
       UNION SELECT DISTINCT logo FROM iptvorg o WHERE logo ~ '^https?://'
         AND EXISTS (SELECT 1 FROM channels c WHERE c.logo IS NULL AND c.icon IS NULL AND c.id = ANY(o.keys))
       ON CONFLICT DO NOTHING`,
    );
    await client.query("COMMIT");

    // ---- what changed (for incremental re-indexing)
    const brandName = new Map(brands.map((b) => [b.id, b.name]));
    const sig = (r: { brand_id: string; name: string; category: string | null; grp: string | null; logo: string | null; pv: string; bname: string | null }) =>
      [r.brand_id, r.name, r.category, r.grp, r.logo, r.pv, r.bname].join("\u0000");
    const before = new Map(old.map((r) => [r.id as string, sig(r as never)]));
    const changed: string[] = [];
    for (const c of channels) {
      const s = sig({ brand_id: c.brand, name: c.name, category: c.category, grp: c.grp, logo: c.logo, pv: c.primary.id, bname: brandName.get(c.brand) ?? null });
      if (before.get(c.id) !== s) changed.push(c.id);
      before.delete(c.id);
    }
    const removed = [...before.keys()];
    if (opts.diff && changed.length + removed.length <= 3000) {
      if (changed.length + removed.length)
        await enqueue("reindex", null, `Update ${changed.length + removed.length} channels`, { cids: changed, removed });
    } else await enqueue("reindex", null, "Queued after merge");

    const { rows: pend } = await pool.query(`SELECT count(*)::int n FROM images WHERE status='pending'`);
    if (pend[0].n) await enqueue("logos", null, `Mirror ${pend[0].n.toLocaleString()} logos`);
    void newIcons;
    return `${channels.length.toLocaleString()} channels in ${brands.length.toLocaleString()} brands · ${changed.length.toLocaleString()} changed`;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
