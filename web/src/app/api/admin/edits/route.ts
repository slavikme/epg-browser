import type { NextRequest } from "next/server";
import { pool } from "@/lib/server/db";
import { requireAdmin } from "@/lib/server/auth";

/** Recent admin edits (newest first) so any of them can be undone. */
export async function GET(req: NextRequest) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  const { rows } = await pool.query(`
    SELECT * FROM (
      SELECT 'brand' kind, brand_id id, NULL::int "sourceId", NULL "xmlId", updated_at at,
             concat_ws(' · ', 'name: '||name, 'category: '||category, 'group: '||grp, CASE WHEN logo IS NOT NULL THEN 'logo' END) what
        FROM brand_edits
      UNION ALL
      SELECT 'channel', channel_id, NULL, NULL, updated_at,
             concat_ws(' · ', 'name: '||name, 'category: '||category, 'group: '||grp, CASE WHEN logo IS NOT NULL THEN 'logo' END,
                       'brand → '||brand_id)
        FROM channel_edits
      UNION ALL
      SELECT 'variant', channel_id, source_id, xml_id, created_at, 'source channel '||xml_id||' → '||channel_id
        FROM variant_moves
    ) e ORDER BY at DESC LIMIT 100`);
  return Response.json(rows);
}
