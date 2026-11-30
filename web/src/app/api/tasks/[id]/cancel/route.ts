import { pool } from "@/lib/server/db";
import { requireAdmin } from "@/lib/server/auth";
import { TASKS_CHANNEL, publish } from "@/lib/server/tasks";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  const { id } = await ctx.params;
  // Queued tasks are cancelled immediately; running ones stop at their next checkpoint.
  const { rows } = await pool.query(
    `UPDATE tasks SET cancel_requested=true,
        status = CASE WHEN status='queued' THEN 'cancelled' ELSE status END,
        finished_at = CASE WHEN status='queued' THEN now() ELSE finished_at END,
        message = CASE WHEN status='queued' THEN 'Cancelled' ELSE 'Cancelling…' END
      WHERE id=$1 RETURNING *`,
    [Number(id)],
  );
  if (rows[0]) await publish(TASKS_CHANNEL, rows[0]);
  return Response.json(rows[0] ?? null);
}
