import { pool } from "@/lib/server/db";
import { meili, INDEX } from "@/lib/server/meili";
import type { Facet } from "@/lib/types";

/** Values (with counts) for the filter sheet. Channel facets from Postgres, programme facets from search. */
export async function GET() {
  const nowS = Math.floor(Date.now() / 1000);
  const facet = (sql: string) => pool.query<Facet>(sql).then((r) => r.rows.map((x) => ({ v: x.v, n: Number(x.n) })));
  const [countries, categories, groups, ev] = await Promise.all([
    facet(`SELECT country v, count(*) n FROM channels GROUP BY 1 ORDER BY 2 DESC`),
    facet(`SELECT coalesce(category,'none') v, count(*) n FROM channels GROUP BY 1 ORDER BY 2 DESC`),
    facet(`SELECT coalesce(grp,'none') v, count(*) n FROM brands GROUP BY 1 ORDER BY (coalesce(grp,'none')='none'), 2 DESC LIMIT 400`),
    meili
      .index(INDEX)
      .search("", { filter: `start <= ${nowS} AND stop > ${nowS}`, limit: 0, facets: ["genres", "kind", "year"] })
      .catch(() => null),
  ]);
  const dist = (k: string): Facet[] =>
    Object.entries(ev?.facetDistribution?.[k] ?? {})
      .map(([v, n]) => ({ v, n }))
      .sort((a, b) => b.n - a.n);
  const ys = ev?.facetStats?.year;
  return Response.json(
    { countries, categories, groups, genres: dist("genres"), kinds: dist("kind"), years: ys ? { min: ys.min, max: ys.max } : null },
    { headers: { "cache-control": "private, max-age=60" } },
  );
}
