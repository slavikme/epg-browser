import type { NextRequest } from "next/server";
import { pool } from "@/lib/server/db";

/** Full guide for one channel (optionally a specific alternative variant). */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const cid = decodeURIComponent(id);
  const variant = req.nextUrl.searchParams.get("variant");
  const { rows } = await pool.query(
    `SELECT (extract(epoch from p.start_at)*1000)::bigint s, (extract(epoch from p.stop_at)*1000)::bigint e,
            p.title t, p.descr d, p.category c
       FROM programmes p
      WHERE p.variant_id = coalesce($2::bigint, (SELECT primary_variant FROM channels WHERE id=$1))
        AND ($2::bigint IS NULL OR EXISTS (SELECT 1 FROM src_channels v WHERE v.id=$2::bigint AND v.canonical_id=$1))
      ORDER BY p.start_at LIMIT 5000`,
    [cid, variant],
  );
  return Response.json(rows.map((r) => ({ ...r, s: Number(r.s), e: Number(r.e) })));
}
