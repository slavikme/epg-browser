import type { NextRequest } from "next/server";
import { pool } from "@/lib/server/db";

/**
 * Details for one programme of a channel's primary variant: ?cid=…&s=<start ms>.
 * The grid tiles carry titles only (kept small); the details card asks for the rest on tap.
 */
export async function GET(req: NextRequest) {
  const cid = req.nextUrl.searchParams.get("cid") ?? "";
  const s = Number(req.nextUrl.searchParams.get("s"));
  if (!cid || !Number.isFinite(s)) return Response.json({ error: "cid and s required" }, { status: 400 });
  const { rows } = await pool.query(
    `SELECT p.descr d, p.category c, p.sub_title sub, p.year, p.kind, p.genres
       FROM channels c JOIN programmes p ON p.variant_id = c.primary_variant
      WHERE c.id = $1 AND p.start_at = to_timestamp($2/1000.0) LIMIT 1`,
    [cid, s],
  );
  return Response.json(rows[0] ?? {}, { headers: { "cache-control": "private, max-age=300" } });
}
