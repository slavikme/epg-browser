import "server-only";
import { DEFAULT_FILTERS, eventFilterCount, type Filters, type SortKey } from "../types";

export function parseFilters(raw: string | null): Filters {
  if (!raw) return DEFAULT_FILTERS;
  try {
    const f = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    return { ...DEFAULT_FILTERS, ...f, dur: { ...DEFAULT_FILTERS.dur, ...f.dur }, year: { ...DEFAULT_FILTERS.year, ...f.year } };
  } catch {
    return DEFAULT_FILTERS;
  }
}

const list = (xs: string[]) => `[${xs.map((x) => JSON.stringify(String(x))).join(",")}]`;
const int = (n: unknown, d = 0) => (Number.isFinite(Number(n)) ? Math.round(Number(n)) : d);

/** Meilisearch filter. Event filters (and "On now") apply to the programme airing now. */
export function meiliFilter(f: Filters, mode: string, nowS: number) {
  const p: string[] = [];
  if (mode === "now" || eventFilterCount(f)) p.push(`start <= ${nowS} AND stop > ${nowS}`);
  else p.push(`stop > ${nowS}`);
  const m = Math.max(1, int(f.posMin, 5)) * 60;
  if (f.position === "ending") p.push(`stop <= ${nowS + m}`);
  if (f.position === "started") p.push(`start >= ${nowS - m}`);
  if (f.dur.op === "lt") p.push(`dur < ${int(f.dur.a)}`);
  if (f.dur.op === "gt") p.push(`dur > ${int(f.dur.a)}`);
  if (f.dur.op === "between")
    p.push(`dur ${Math.min(int(f.dur.a), int(f.dur.b))} TO ${Math.max(int(f.dur.a), int(f.dur.b))}`);
  if (f.hasDesc !== "any") p.push(`hasDesc = ${f.hasDesc === "yes"}`);
  if (f.genres.length) p.push(`genres IN ${list(f.genres)}`);
  if (f.kinds.length) p.push(`kind IN ${list(f.kinds)}`);
  if (f.year.from != null) p.push(`year >= ${int(f.year.from)}`);
  if (f.year.to != null) p.push(`year <= ${int(f.year.to)}`);
  if (f.countries.length) p.push(`country IN ${list(f.countries)}`);
  if (f.categories.length) p.push(`chCat IN ${list(f.categories)}`);
  if (f.groups.length) p.push(`chGrp IN ${list(f.groups)}`);
  if (f.hasLogo !== "any") p.push(`hasLogo = ${f.hasLogo === "yes"}`);
  return p.join(" AND ");
}

/** Search sort. Vendor rows share vName/vCat (their vendor's first name / category), so a vendor stays together. */
export function meiliSort(sort: SortKey, q: string) {
  const v = ["vName:asc", "ven:asc", "bname:asc"];
  if (sort === "name") return v;
  if (sort === "category") return ["vCat:asc", ...v];
  if (sort === "group") return ["chGrp:asc", ...v];
  return q ? undefined : v;
}
/** The same sorts without the vendor keys: used until the index has been rebuilt with them. */
export function meiliSortLegacy(sort: SortKey, q: string) {
  if (sort === "name") return ["bname:asc"];
  if (sort === "category") return ["chCat:asc", "bname:asc"];
  if (sort === "group") return ["chGrp:asc", "bname:asc"];
  return q ? undefined : ["bname:asc"];
}

/** SQL predicate over `channels c JOIN brands b` for channel-level filters. Returns [sql, params]. */
export function channelSql(f: Filters, q: string, start = 1): [string, unknown[]] {
  const w: string[] = [];
  const params: unknown[] = [];
  const add = (sql: (n: string) => string, v: unknown) => {
    params.push(v);
    w.push(sql(`$${start + params.length - 1}`));
  };
  if (f.countries.length) add((n) => `c.country = ANY(${n}::text[])`, f.countries);
  if (f.categories.length) add((n) => `coalesce(c.category,'none') = ANY(${n}::text[])`, f.categories);
  if (f.groups.length) add((n) => `coalesce(c.grp,'none') = ANY(${n}::text[])`, f.groups);
  if (f.hasEpg !== "any") w.push(f.hasEpg === "yes" ? "c.has_epg" : "NOT c.has_epg");
  if (f.hasLogo !== "any") w.push(f.hasLogo === "yes" ? "c.logo IS NOT NULL" : "c.logo IS NULL");
  if (q) add((n) => `(c.name ILIKE ${n} OR b.name ILIKE ${n})`, `%${q.replace(/[%_\\]/g, (m) => "\\" + m)}%`);
  return [w.length ? w.join(" AND ") : "true", params];
}

export function sqlOrder(sort: SortKey) {
  if (sort === "name") return "lower(b.name), b.id";
  if (sort === "category") return "b.category NULLS LAST, lower(b.name), b.id";
  if (sort === "group") return "b.grp NULLS LAST, lower(b.name), b.id";
  return "b.rank, lower(b.name), b.id";
}
/** Order over the vendor-keyed rows of /api/list (columns gname, grank, gcat, vendor, name, grp, rank, id):
 *  a vendor's rows sort as one block, placed where its first member would be, and stay contiguous. */
export function vendorOrder(sort: SortKey) {
  const tail = "vendor NULLS FIRST, lower(name), id";
  if (sort === "name") return `gname, ${tail}`;
  if (sort === "category") return `gcat NULLS LAST, gname, ${tail}`;
  if (sort === "group") return `grp NULLS LAST, gname, ${tail}`;
  return `grank, vendor NULLS FIRST, rank, lower(name), id`;
}
