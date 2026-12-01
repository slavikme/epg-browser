import type { NextRequest } from "next/server";
import { pool } from "@/lib/server/db";
import { imgUrl } from "@/lib/server/storage";
import { requireAdmin } from "@/lib/server/auth";

/**
 * Likely matches the strict auto-merge skipped: the same normalised name in several countries
 * but split across brands. One tap merges them (or dismisses the suggestion).
 */
export async function GET(req: NextRequest) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  const { rows } = await pool.query(
    `SELECT split_part(c.id, '|', 2) AS key,
            json_agg(json_build_object('brand', c.brand_id, 'channel', c.id, 'name', c.name, 'country', c.country, 'logo', c.logo)
                     ORDER BY c.country) AS items
       FROM channels c
      WHERE split_part(c.id, '|', 2) NOT IN (SELECT key FROM dismissed_suggestions)
      GROUP BY 1
     HAVING count(DISTINCT c.brand_id) > 1 AND count(DISTINCT c.country) > 1
      ORDER BY count(*) DESC, 1
      LIMIT 60`,
  );
  return Response.json(
    rows.map((r) => ({ key: r.key, items: r.items.map((i: { logo: string | null }) => ({ ...i, logo: imgUrl(i.logo) })) })),
  );
}

export async function POST(req: NextRequest) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  const { dismiss } = (await req.json()) as { dismiss: string };
  await pool.query(`INSERT INTO dismissed_suggestions (key) VALUES ($1) ON CONFLICT DO NOTHING`, [dismiss]);
  return Response.json({ ok: true });
}
