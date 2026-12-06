import type { NextRequest } from "next/server";
import { pool } from "@/lib/server/db";
import { requireAdmin } from "@/lib/server/auth";
import { enqueue } from "@/lib/server/tasks";

type Op =
  | { op: "merge-brands"; target: string; brands: string[] }
  | { op: "split-channel"; channel: string }
  | { op: "move-channel"; channel: string; brand: string }
  | { op: "move-variant"; sourceId: number; xmlId: string; channel: string | null }
  | { op: "brand"; id: string; name?: string | null; category?: string | null; grp?: string | null; logo?: null }
  | { op: "channel"; id: string; name?: string | null; category?: string | null; grp?: string | null; logo?: null }
  | { op: "reset"; kind: "brand" | "channel" | "variant"; id: string; sourceId?: number; xmlId?: string };
type Req = Op | { op: "bulk"; ops: Op[] };

const setBrand = (channel: string, brand: string) =>
  pool.query(
    `INSERT INTO channel_edits (channel_id, brand_id) VALUES ($1,$2)
     ON CONFLICT (channel_id) DO UPDATE SET brand_id=excluded.brand_id, updated_at=now()`,
    [channel, brand],
  );

const clean = (v: unknown) => (typeof v === "string" ? v.trim() || null : v === null ? null : undefined);

/**
 * Every admin fix is stored as an edit keyed on stable ids, then a quick incremental merge
 * re-applies it (and re-indexes only the channels that changed).
 */
export async function POST(req: NextRequest) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  const b = (await req.json()) as Req;
  let label: string;
  try {
    if (b.op === "bulk") {
      if (!Array.isArray(b.ops) || !b.ops.length || b.ops.length > 5000) return Response.json({ error: "1–5000 ops required" }, { status: 400 });
      for (const o of b.ops) await apply(o);
      label = `Bulk edit (${b.ops.length})`;
    } else label = await apply(b);
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
  const task = await enqueue("merge", null, label, false, { diff: true });
  return Response.json({ ok: true, task });
}

/** Store one edit; returns a label for the merge task. */
async function apply(b: Op): Promise<string> {
  let label: string;
  switch (b.op) {
    case "merge-brands": {
      const { rows } = await pool.query(`SELECT id FROM channels WHERE brand_id = ANY($1::text[])`, [b.brands.filter((x) => x !== b.target)]);
      for (const r of rows) await setBrand(r.id, b.target);
      label = `Merge ${b.brands.length} brands`;
      break;
    }
    case "split-channel":
      await setBrand(b.channel, `own:${b.channel}`);
      label = "Split channel into its own brand";
      break;
    case "move-channel":
      await setBrand(b.channel, b.brand);
      label = "Move channel to brand";
      break;
    case "move-variant": {
      let target = b.channel;
      if (!target) {
        // Split out into a new channel of the same country.
        const { rows } = await pool.query(`SELECT canonical_id FROM src_channels WHERE source_id=$1 AND xml_id=$2`, [b.sourceId, b.xmlId]);
        if (!rows[0]) throw new Error("Variant not found");
        const cc = String(rows[0].canonical_id).split("|")[0];
        target = `${cc}|${String(rows[0].canonical_id).split("|")[1]}~${b.sourceId}.${b.xmlId}`;
      }
      await pool.query(
        `INSERT INTO variant_moves (source_id, xml_id, channel_id) VALUES ($1,$2,$3)
         ON CONFLICT (source_id, xml_id) DO UPDATE SET channel_id=excluded.channel_id, created_at=now()`,
        [b.sourceId, b.xmlId, target],
      );
      label = b.channel ? "Move source channel" : "Split source channel";
      break;
    }
    case "brand":
    case "channel": {
      const table = b.op === "brand" ? "brand_edits" : "channel_edits";
      const key = b.op === "brand" ? "brand_id" : "channel_id";
      const fields = (["name", "category", "grp", "logo"] as const).filter((k) => k in b);
      if (!fields.length) throw new Error("Nothing to change");
      const vals = fields.map((k) => clean((b as Record<string, unknown>)[k]));
      await pool.query(
        `INSERT INTO ${table} (${key}, ${fields.join(",")}) VALUES ($1, ${fields.map((_, i) => `$${i + 2}`).join(",")})
         ON CONFLICT (${key}) DO UPDATE SET ${fields.map((f) => `${f}=excluded.${f}`).join(",")}, updated_at=now()`,
        [b.id, ...vals],
      );
      label = `Edit ${b.op} ${fields.join(", ")}`;
      break;
    }
    case "reset":
      if (b.kind === "variant") await pool.query(`DELETE FROM variant_moves WHERE source_id=$1 AND xml_id=$2`, [b.sourceId, b.xmlId]);
      else if (b.kind === "brand") await pool.query(`DELETE FROM brand_edits WHERE brand_id=$1`, [b.id]);
      else await pool.query(`DELETE FROM channel_edits WHERE channel_id=$1`, [b.id]);
      label = `Undo ${b.kind} edits`;
      break;
    default:
      throw new Error("Unknown op");
  }
  return label;
}
