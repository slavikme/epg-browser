import { pool } from "@/lib/server/db";
import { requireAdmin } from "@/lib/server/auth";
import { enqueue } from "@/lib/server/tasks";
import { connection } from "next/server";

export async function GET() {
  await connection();
  const { rows } = await pool.query(
    `SELECT * FROM tasks WHERE status IN ('queued','running') OR created_at > now() - interval '1 day'
      ORDER BY id DESC LIMIT 60`,
  );
  return Response.json(rows);
}

const GLOBAL = new Set(["merge", "reindex", "prune"]);

export async function POST(req: Request) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  const { type } = (await req.json()) as { type: string };
  if (!GLOBAL.has(type)) return Response.json({ error: "Unknown task type" }, { status: 400 });
  return Response.json({ task: await enqueue(type, null, "Manual") });
}
