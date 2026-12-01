import { getObject } from "@/lib/server/storage";

/** Logos from object storage, content-addressed → cache forever. */
export async function GET(_req: Request, ctx: { params: Promise<{ key: string[] }> }) {
  const key = (await ctx.params).key.join("/");
  if (!/^logos\/[a-f0-9]{32}\.webp$/.test(key)) return new Response("Not found", { status: 404 });
  try {
    const obj = await getObject(key);
    return new Response(obj.Body!.transformToWebStream(), {
      headers: { "content-type": "image/webp", "cache-control": "public, max-age=31536000, immutable" },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
