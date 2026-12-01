import type { NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { requireAdmin } from "@/lib/server/auth";
import { enqueue } from "@/lib/server/tasks";
import { putObject } from "@/lib/server/storage";

const MAX = 8 * 1024 * 1024;

/** Upload a logo file: stored raw, then the worker converts it to the standard format. */
export async function POST(req: NextRequest) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  const form = await req.formData();
  const file = form.get("file");
  const kind = String(form.get("kind") ?? "");
  const id = String(form.get("id") ?? "");
  if (!(file instanceof File) || !id || !["brand", "channel"].includes(kind))
    return Response.json({ error: "Need a file and a target" }, { status: 400 });
  if (file.size > MAX) return Response.json({ error: "File too large (8 MB max)" }, { status: 413 });
  if (!/^image\//.test(file.type)) return Response.json({ error: "Not an image" }, { status: 415 });
  const raw = `raw/${randomUUID()}`;
  await putObject(raw, Buffer.from(await file.arrayBuffer()), file.type);
  const task = await enqueue("logo", null, `Logo upload for ${id}`, false, { raw, target: { kind, id } });
  return Response.json({ ok: true, task });
}
