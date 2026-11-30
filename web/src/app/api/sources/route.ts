import { pool } from "@/lib/server/db";
import { requireAdmin } from "@/lib/server/auth";
import { enqueue } from "@/lib/server/tasks";
import { connection } from "next/server";

export async function GET() {
  await connection();
  const { rows } = await pool.query(`SELECT * FROM sources ORDER BY priority, id`);
  return Response.json(rows);
}

export async function POST(req: Request) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  const b = (await req.json()) as { name?: string; url?: string; country?: string | null; priority?: number };
  const url = String(b.url ?? "").trim();
  if (!/^https?:\/\//i.test(url)) return Response.json({ error: "A http(s) URL is required" }, { status: 400 });
  const country = b.country
    ? String(b.country).trim().toLowerCase().slice(0, 2)
    : (url.match(/epg[-_]([a-z]{2})[._]/i)?.[1]?.toLowerCase() ?? null);
  const { rows } = await pool.query(
    `INSERT INTO sources(name, url, country, priority) VALUES ($1,$2,$3,$4)
     ON CONFLICT (url) DO UPDATE SET enabled=true RETURNING *`,
    [b.name?.trim() || new URL(url).hostname + (country ? ` ${country.toUpperCase()}` : ""), url, country, b.priority ?? 100],
  );
  await enqueue("ingest", rows[0].id, "New source");
  return Response.json(rows[0], { status: 201 });
}
