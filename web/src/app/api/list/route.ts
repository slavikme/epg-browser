import type { NextRequest } from "next/server";
import { meili, INDEX } from "@/lib/server/meili";
import { pool } from "@/lib/server/db";
import { imgUrl } from "@/lib/server/storage";
import { channelSql, meiliFilter, meiliSort, parseFilters, vendorOrder } from "@/lib/server/filters";
import { eventFilterCount, type BrandRow, type ChannelRow, type SortKey } from "@/lib/types";

type Hit = {
  cid: string; bid: string; ch: string; bname: string; title: string; start: number; stop: number;
  _formatted?: { ch?: string; bname?: string; title?: string; desc?: string };
};

/**
 * The guide list: one row per brand, each with only the country lanes that match.
 *  - text query or programme filters → Meilisearch (page by brand, then fetch the page's lanes)
 *  - otherwise                        → Postgres (channel-level filters only, incl. "no EPG")
 */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const q = (sp.get("q") ?? "").trim();
  const mode = sp.get("mode") === "all" ? "all" : "now";
  const sort = (sp.get("sort") ?? "default") as SortKey;
  const f = parseFilters(sp.get("f"));
  const offset = Math.max(0, Number(sp.get("offset") ?? 0));
  const limit = Math.min(100, Math.max(1, Number(sp.get("limit") ?? 50)));
  const t0 = performance.now();
  try {
    const useSearch = (q || eventFilterCount(f) > 0) && f.hasEpg !== "no";
    const res = useSearch ? await viaSearch(q, mode, sort, f, offset, limit) : await viaSql(q, sort, f, offset, limit);
    return Response.json({ ...res, ms: Math.round(performance.now() - t0), engine: useSearch ? "search" : "sql" });
  } catch (e) {
    const msg = (e as Error).message;
    if (/not found/i.test(msg)) return Response.json({ items: [], total: 0, ms: 0, note: "index not built yet" });
    return Response.json({ error: msg }, { status: 500 });
  }
}

async function brandInfo(bids: string[]) {
  const { rows } = await pool.query(
    `SELECT b.id, b.name, b.logo, b.category, b.grp, b.countries, be.grp vendor
       FROM brands b LEFT JOIN brand_edits be ON be.brand_id = b.id AND be.grp IS NOT NULL
      WHERE b.id = ANY($1::text[])`,
    [bids],
  );
  return new Map(rows.map((r) => [r.id as string, r]));
}
async function channelInfo(cids: string[]) {
  const { rows } = await pool.query(
    `SELECT id, name, logo, country, variant_count, brand_id FROM channels WHERE id = ANY($1::text[])`,
    [cids],
  );
  return new Map(rows.map((r) => [r.id as string, r]));
}
const lane = (c: Record<string, unknown>, extra: Partial<ChannelRow> = {}): ChannelRow => ({
  id: c.id as string,
  name: c.name as string,
  icon: imgUrl(c.logo as string | null),
  country: c.country as string,
  variants: c.variant_count as number,
  ...extra,
});
const brandRow = (b: Record<string, unknown>, lanes: ChannelRow[]): BrandRow => ({
  id: b.id as string,
  name: b.name as string,
  icon: imgUrl(b.logo as string | null),
  category: b.category as string | null,
  grp: b.grp as string | null,
  vendor: (b.vendor as string | null) ?? null,
  countries: b.countries as string[],
  lanes,
});

async function viaSearch(q: string, mode: string, sort: SortKey, f: ReturnType<typeof parseFilters>, offset: number, limit: number) {
  // "On now" is taken per minute, so consecutive pages share one cached order instead of a new one per second.
  const nowS = Math.floor(Date.now() / 60_000) * 60;
  const filter = meiliFilter(f, mode, nowS);
  const idx = meili.index(INDEX);
  // 1) the full ordered brand list (cached briefly), vendor blocks gathered, then this page cut from it
  const ordered = await orderedBrands(q, filter, meiliSort(sort, q));
  const bids = ordered.slice(offset, offset + limit);
  if (!bids.length) return { items: [], total: ordered.length };
  // 2) the matching country lanes of just those brands (search applies to lanes too)
  const lanesRes = await idx.search<Hit>(q, {
    filter: `${filter} AND bid IN [${bids.map((b) => JSON.stringify(b)).join(",")}]`,
    distinct: "cid",
    limit: 1000,
    attributesToRetrieve: ["cid", "bid", "ch", "bname", "title", "start", "stop"],
    attributesToHighlight: q ? ["ch", "bname", "title", "desc"] : [],
    attributesToCrop: q ? ["desc"] : [],
    cropLength: 18,
    highlightPreTag: "\u0001",
    highlightPostTag: "\u0002",
  });
  const [brands, chans] = await Promise.all([brandInfo(bids), channelInfo(lanesRes.hits.map((h) => h.cid))]);
  const byBrand = new Map<string, ChannelRow[]>();
  const brandHl = new Map<string, string | undefined>();
  for (const h of lanesRes.hits) {
    const c = chans.get(h.cid);
    if (!c) continue;
    const l = byBrand.get(h.bid) ?? [];
    l.push(
      lane(c, {
        hl: q ? { ch: h._formatted?.ch, title: h._formatted?.title, desc: h._formatted?.desc } : undefined,
        ev: { start: h.start * 1000, stop: h.stop * 1000, title: h.title },
      }),
    );
    byBrand.set(h.bid, l);
    if (q && !brandHl.has(h.bid)) brandHl.set(h.bid, h._formatted?.bname);
  }
  const items = bids
    .map((bid) => brands.get(bid) && brandRow(brands.get(bid)!, byBrand.get(bid) ?? []))
    .filter((b): b is BrandRow => !!b && b.lanes.length > 0)
    .map((b) => ({ ...b, hl: brandHl.get(b.id) }));
  return { items, total: ordered.length };
}

/**
 * Every brand matching a search, in result order, with each hand-set vendor's brands gathered into one block
 * at its first member's position. Pages are cut from this list, so a vendor block is never split across pages,
 * whatever the order (relevance included). Ids only; cached for a short while per query.
 */
const ORDER_TTL = 300_000; // sliding: refreshed on every use, so an order stays stable while someone is scrolling it
const orderCache = new Map<string, { at: number; ids: Promise<string[]> }>();
async function orderedBrands(q: string, filter: string, sort: string[] | undefined) {
  // Keyed by the latest edit too, so a vendor change shows up at once.
  const { rows: ev } = await pool.query(`SELECT max(updated_at)::text v FROM brand_edits`);
  const key = JSON.stringify([q, filter, sort, ev[0]?.v]);
  const hit = orderCache.get(key);
  if (hit && Date.now() - hit.at < ORDER_TTL) {
    hit.at = Date.now();
    return hit.ids;
  }
  for (const [k, v] of orderCache) if (Date.now() - v.at >= ORDER_TTL || orderCache.size > 200) orderCache.delete(k);
  const ids = (async () => {
    const [res, ven] = await Promise.all([
      meili.index(INDEX).search<Hit>(q, { filter, distinct: "bid", offset: 0, limit: 50_000, sort, attributesToRetrieve: ["bid"] }),
      pool.query(`SELECT brand_id, grp FROM brand_edits WHERE grp IS NOT NULL`),
    ]);
    const vendorOf = new Map(ven.rows.map((r) => [r.brand_id as string, r.grp as string]));
    const bids = [...new Set(res.hits.map((h) => h.bid))]; // a channel can hit twice under some sorts
    const members = new Map<string, string[]>();
    for (const b of bids) {
      const v = vendorOf.get(b);
      if (v) members.set(v, [...(members.get(v) ?? []), b]);
    }
    const out: string[] = [];
    const placed = new Set<string>();
    for (const b of bids) {
      const v = vendorOf.get(b);
      if (!v) out.push(b);
      else if (!placed.has(v)) { placed.add(v); out.push(...members.get(v)!); }
    }
    return out;
  })();
  ids.catch(() => orderCache.delete(key));
  orderCache.set(key, { at: Date.now(), ids });
  return ids;
}

async function viaSql(q: string, sort: SortKey, f: ReturnType<typeof parseFilters>, offset: number, limit: number) {
  const [where, params] = channelSql(f, q, 3);
  const { rows } = await pool.query(
    `WITH m AS (SELECT DISTINCT c.brand_id FROM channels c JOIN brands b ON b.id=c.brand_id WHERE ${where}),
     r AS (SELECT b.id, b.name, b.logo, b.category, b.grp, b.countries, b.rank, be.grp vendor
             FROM brands b JOIN m ON m.brand_id = b.id
             LEFT JOIN brand_edits be ON be.brand_id = b.id AND be.grp IS NOT NULL),
     k AS (SELECT r.*, count(*) OVER () total,
                  min(lower(name)) OVER w gname, min(rank) OVER w grank, min(category) OVER w gcat
             FROM r WINDOW w AS (PARTITION BY coalesce(vendor, chr(1) || id)))
     SELECT * FROM k ORDER BY ${vendorOrder(sort)} OFFSET $1 LIMIT $2`,
    [offset, limit, ...params],
  );
  const bids = rows.map((r) => r.id as string);
  const total = rows.length ? Number(rows[0].total) : offset > 0 ? offset : 0;
  if (!bids.length) return { items: [], total };
  const [w2, p2] = channelSql(f, q, 2);
  const { rows: lanes } = await pool.query(
    `SELECT c.id, c.name, c.logo, c.country, c.variant_count, c.brand_id
       FROM channels c JOIN brands b ON b.id=c.brand_id
      WHERE c.brand_id = ANY($1::text[]) AND ${w2}
      ORDER BY c.rank, c.country`,
    [bids, ...p2],
  );
  const byBrand = new Map<string, ChannelRow[]>();
  for (const c of lanes) {
    const l = byBrand.get(c.brand_id) ?? [];
    l.push(lane(c));
    byBrand.set(c.brand_id, l);
  }
  return { items: rows.map((b) => brandRow(b, byBrand.get(b.id) ?? [])), total };
}
