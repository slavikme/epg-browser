import type { NextRequest } from "next/server";
import { pool } from "@/lib/server/db";

// Browse mode: merged channels, offset-paged so the virtual list can fetch any window.
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const offset = Math.max(0, Number(sp.get("offset") ?? 0));
  const limit = Math.min(200, Math.max(1, Number(sp.get("limit") ?? 60)));
  const t0 = performance.now();
  const [{ rows }, { rows: cnt }] = await Promise.all([
    pool.query(
      `SELECT id, name, icon, country, variant_count AS variants FROM channels
        ORDER BY rank, country, name, id OFFSET $1 LIMIT $2`,
      [offset, limit],
    ),
    pool.query(`SELECT count(*)::int n FROM channels`),
  ]);
  return Response.json({ items: rows, total: cnt[0].n, ms: Math.round(performance.now() - t0) });
}
