import { requireAdmin } from "@/lib/server/auth";
import { enqueue } from "@/lib/server/tasks";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  const { id } = await ctx.params;
  const task = await enqueue("ingest", Number(id), "Manual refresh", true);
  return Response.json({ task, deduped: !task });
}
