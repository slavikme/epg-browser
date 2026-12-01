import type { NextRequest } from "next/server";
import { pool } from "@/lib/server/db";
import { imgUrl } from "@/lib/server/storage";
import { requireAdmin } from "@/lib/server/auth";

/**
 * Admin tree: brands → country channels → source variants, searchable by any name.
 * ?q=cnn  ?ids=a,b (exact brand ids)  ?offset
 */
export async function GET(req: NextRequest) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  const sp = req.nextUrl.searchParams;
  const q = (sp.get("q") ?? "").trim();
  const ids = sp.get("ids")?.split(",").filter(Boolean) ?? null;
  const offset = Math.max(0, Number(sp.get("offset") ?? 0));
  const like = `%${q.replace(/[%_\\]/g, (m) => "\\" + m)}%`;
  const { rows: brands } = await pool.query(
    ids
      ? `SELECT b.*, count(*) OVER () total FROM brands b WHERE b.id = ANY($1::text[]) ORDER BY b.name OFFSET $2 LIMIT 30`
      : `SELECT b.*, count(*) OVER () total FROM brands b
          WHERE $1 = '%%' OR b.name ILIKE $1 OR b.id ILIKE $1
             OR EXISTS (SELECT 1 FROM channels c WHERE c.brand_id=b.id AND c.name ILIKE $1)
             OR EXISTS (SELECT 1 FROM channels c JOIN src_channels v ON v.canonical_id=c.id
                         WHERE c.brand_id=b.id AND (v.name ILIKE $1 OR v.xml_id ILIKE $1))
          ORDER BY (lower(b.name) = lower($3)) DESC, b.rank, length(b.name), b.name OFFSET $2 LIMIT 30`,
    ids ? [ids, offset] : [like, offset, q],
  );
  const bids = brands.map((b) => b.id);
  const [{ rows: chans }, { rows: vars }, { rows: bEdits }, { rows: cEdits }] = await Promise.all([
    pool.query(`SELECT * FROM channels WHERE brand_id = ANY($1::text[]) ORDER BY country, name`, [bids]),
    pool.query(
      `SELECT v.id::text, v.source_id, v.xml_id, v.name, v.coverage, v.canonical_id, s.name source, i.key icon,
              EXISTS (SELECT 1 FROM variant_moves m WHERE m.source_id=v.source_id AND m.xml_id=v.xml_id) moved
         FROM src_channels v JOIN sources s ON s.id=v.source_id
         LEFT JOIN images i ON i.src_url=v.icon AND i.status='ok'
        WHERE v.canonical_id IN (SELECT id FROM channels WHERE brand_id = ANY($1::text[]))
        ORDER BY v.coverage DESC`,
      [bids],
    ),
    pool.query(`SELECT * FROM brand_edits WHERE brand_id = ANY($1::text[])`, [bids]),
    pool.query(`SELECT * FROM channel_edits WHERE channel_id IN (SELECT id FROM channels WHERE brand_id = ANY($1::text[]))`, [bids]),
  ]);
  const be = new Map(bEdits.map((e) => [e.brand_id, e]));
  const ce = new Map(cEdits.map((e) => [e.channel_id, e]));
  const items = brands.map((b) => ({
    id: b.id,
    name: b.name,
    category: b.category,
    grp: b.grp,
    icon: imgUrl(b.logo),
    countries: b.countries,
    edited: be.get(b.id) ?? null,
    channels: chans
      .filter((c) => c.brand_id === b.id)
      .map((c) => ({
        id: c.id,
        name: c.name,
        country: c.country,
        category: c.category,
        grp: c.grp,
        icon: imgUrl(c.logo),
        hasEpg: c.has_epg,
        edited: ce.get(c.id) ?? null,
        variants: vars
          .filter((v) => v.canonical_id === c.id)
          .map((v) => ({ id: v.id, sourceId: v.source_id, xmlId: v.xml_id, name: v.name, source: v.source, coverage: v.coverage, icon: imgUrl(v.icon), moved: v.moved })),
      })),
  }));
  return Response.json({ items, total: brands.length ? Number(brands[0].total) : 0 });
}
