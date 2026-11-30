import { pool } from "@/lib/server/db";
import { requireAdmin } from "@/lib/server/auth";
import { enqueue } from "@/lib/server/tasks";

const EDITABLE = ["name", "country", "priority", "enabled", "refresh_hours"] as const;

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  const { id } = await ctx.params;
  const b = (await req.json()) as Record<string, unknown>;
  const keys = EDITABLE.filter((k) => k in b);
  if (!keys.length) return Response.json({ error: "Nothing to update" }, { status: 400 });
  const { rows } = await pool.query(
    `UPDATE sources SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(",")} WHERE id=$1 RETURNING *`,
    [Number(id), ...keys.map((k) => b[k])],
  );
  // Membership/priority/country changes affect merging.
  if (keys.some((k) => k !== "refresh_hours" && k !== "name")) await enqueue("merge", null, "Source settings changed");
  return Response.json(rows[0] ?? null);
}

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  const { id } = await ctx.params;
  const task = await enqueue("delete-source", Number(id), "Delete requested");
  return Response.json({ task });
}
