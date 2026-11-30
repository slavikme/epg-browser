import { pool } from "@/lib/server/db";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const cid = decodeURIComponent(id);
  const { rows } = await pool.query(`SELECT id, name, icon, country, primary_variant FROM channels WHERE id=$1`, [cid]);
  if (!rows[0]) return Response.json({ error: "Not found" }, { status: 404 });
  const { rows: variants } = await pool.query(
    `SELECT v.id::int id, v.name, v.icon, s.name source, s.id "sourceId", v.coverage
       FROM src_channels v JOIN sources s ON s.id=v.source_id
      WHERE v.canonical_id=$1 AND s.enabled ORDER BY v.coverage DESC, s.priority, v.id`,
    [cid],
  );
  const c = rows[0];
  return Response.json({
    id: c.id, name: c.name, icon: c.icon, country: c.country,
    variants: variants.map((v) => ({ ...v, primary: String(v.id) === String(c.primary_variant) })),
  });
}
