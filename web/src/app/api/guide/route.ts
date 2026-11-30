import type { NextRequest } from "next/server";
import { pool } from "@/lib/server/db";

/**
 * Batched time-tile fetch for the main grid: { ids: string[], from: ms, to: ms }
 * → { [channelId]: Prog[] } using each channel's primary variant.
 */
export async function POST(req: NextRequest) {
  const { ids, from, to } = (await req.json()) as { ids: string[]; from: number; to: number };
  if (!Array.isArray(ids) || !ids.length) return Response.json({});
  const { rows } = await pool.query(
    `SELECT c.id cid, (extract(epoch from p.start_at)*1000)::bigint s, (extract(epoch from p.stop_at)*1000)::bigint e, p.title t
       FROM channels c JOIN programmes p ON p.variant_id = c.primary_variant
      WHERE c.id = ANY($1::text[]) AND p.start_at < to_timestamp($3/1000.0) AND p.stop_at > to_timestamp($2/1000.0)
      ORDER BY c.id, p.start_at`,
    [ids.slice(0, 200), from, to],
  );
  const out: Record<string, { s: number; e: number; t: string }[]> = {};
  for (const id of ids) out[id] = [];
  for (const r of rows) out[r.cid].push({ s: Number(r.s), e: Number(r.e), t: r.t });
  return Response.json(out, { headers: { "cache-control": "private, max-age=60" } });
}
