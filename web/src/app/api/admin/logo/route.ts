import type { NextRequest } from "next/server";
import { requireAdmin } from "@/lib/server/auth";
import { enqueue } from "@/lib/server/tasks";

type Target = { kind: "brand" | "channel"; id: string };

/** Set a logo from a URL (search result or pasted). The worker downloads, normalises and assigns it. */
export async function POST(req: NextRequest) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  const { url, target } = (await req.json()) as { url: string; target: Target };
  if (!/^https?:\/\//i.test(url ?? "") || !target?.id || !["brand", "channel"].includes(target.kind))
    return Response.json({ error: "Need an http(s) URL and a target" }, { status: 400 });
  const task = await enqueue("logo", null, `Logo for ${target.id}`, false, { url, target });
  return Response.json({ ok: true, task });
}
