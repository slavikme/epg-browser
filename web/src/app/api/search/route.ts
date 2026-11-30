import type { NextRequest } from "next/server";
import { meili, INDEX } from "@/lib/server/meili";
import { pool } from "@/lib/server/db";

type Hit = {
  cid: string; ch: string; title: string; desc?: string; start: number; stop: number;
  country: string | null; icon: string | null;
  _formatted?: { ch?: string; title?: string; desc?: string };
};

/**
 * Search pages are evaluated lazily as the user scrolls: each request asks Meilisearch for
 * one window (offset/limit) with distinct-per-channel, so nothing is filtered up front.
 * mode=now → only programmes airing right now; mode=all → anything in the indexed window.
 */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const q = (sp.get("q") ?? "").trim();
  const offset = Math.max(0, Number(sp.get("offset") ?? 0));
  const limit = Math.min(100, Math.max(1, Number(sp.get("limit") ?? 40)));
  const now = Math.floor(Date.now() / 1000);
  const filter = sp.get("mode") === "all" ? `stop > ${now}` : `start <= ${now} AND stop > ${now}`;
  try {
    const res = await meili.index(INDEX).search<Hit>(q, {
      filter,
      distinct: "cid",
      offset,
      limit,
      attributesToHighlight: ["ch", "title", "desc"],
      attributesToCrop: ["desc"],
      cropLength: 18,
      highlightPreTag: "\u0001",
      highlightPostTag: "\u0002",
    });
    const { rows } = await pool.query(`SELECT id, variant_count FROM channels WHERE id = ANY($1::text[])`, [
      res.hits.map((h) => h.cid),
    ]);
    const variants = new Map(rows.map((r) => [r.id as string, r.variant_count as number]));
    const items = res.hits.map((h) => ({
      id: h.cid,
      name: h.ch,
      icon: h.icon,
      country: h.country,
      variants: variants.get(h.cid) ?? 1,
      hl: { ch: h._formatted?.ch, title: h._formatted?.title, desc: h._formatted?.desc },
      ev: { start: h.start * 1000, stop: h.stop * 1000, title: h.title },
    }));
    return Response.json({ items, total: res.estimatedTotalHits ?? items.length, ms: res.processingTimeMs });
  } catch (e) {
    const msg = (e as Error).message;
    if (/not found/i.test(msg)) return Response.json({ items: [], total: 0, ms: 0, note: "index not built yet" });
    return Response.json({ error: msg }, { status: 500 });
  }
}
