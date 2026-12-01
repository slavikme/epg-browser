import type { NextRequest } from "next/server";
import { sign } from "@/lib/server/storage";
import { safeFetch } from "@/lib/server/safefetch";

/** Signed image proxy for search-result thumbnails (the browser never loads third-party images). */
export async function GET(req: NextRequest) {
  const u = req.nextUrl.searchParams.get("u") ?? "";
  if (!u || req.nextUrl.searchParams.get("s") !== sign(u)) return new Response("Bad signature", { status: 403 });
  try {
    const { body, type } = await safeFetch(u, { accept: /^image\// });
    if (/svg/i.test(type)) return new Response("SVG not proxied", { status: 415 });
    return new Response(new Uint8Array(body), {
      headers: { "content-type": type, "cache-control": "private, max-age=86400", "content-security-policy": "default-src 'none'" },
    });
  } catch (e) {
    return new Response((e as Error).message, { status: 502 });
  }
}
