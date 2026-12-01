import type { NextRequest } from "next/server";
import { pool } from "@/lib/server/db";
import { proxied } from "@/lib/server/storage";
import { requireAdmin } from "@/lib/server/auth";

type Result = { url: string; thumb: string; title: string; w?: number; h?: number; provider: string };
const UA = "epg-browser/0.1 (https://github.com/slavikme/epg-browser)";
const get = async (u: string, init: RequestInit = {}) => {
  const r = await fetch(u, { ...init, headers: { "user-agent": UA, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
};

// Official APIs only. Keyed providers are listed but disabled until their env vars are set.
const PROVIDERS: Record<string, { label: string; enabled: () => boolean; search: (q: string) => Promise<Result[]> }> = {
  iptvorg: {
    label: "iptv-org",
    enabled: () => true,
    async search(q) {
      const { rows } = await pool.query(
        `SELECT name, logo, country FROM iptvorg WHERE logo IS NOT NULL AND name ILIKE $1 ORDER BY length(name) LIMIT 24`,
        [`%${q.replace(/[%_\\]/g, (m) => "\\" + m)}%`],
      );
      return rows.map((r) => ({ url: r.logo, thumb: r.logo, title: `${r.name} (${String(r.country).toUpperCase()})`, provider: "iptvorg" }));
    },
  },
  wikipedia: {
    label: "Wikipedia",
    enabled: () => true,
    async search(q) {
      const d = await get(
        `https://en.wikipedia.org/w/api.php?action=query&format=json&generator=search&gsrlimit=12&prop=pageimages&piprop=thumbnail&pithumbsize=512&gsrsearch=${encodeURIComponent(q + " channel")}`,
      );
      return Object.values(d.query?.pages ?? {})
        .filter((p: any) => p.thumbnail) // eslint-disable-line @typescript-eslint/no-explicit-any
        .map((p: any) => ({ url: p.thumbnail.source, thumb: p.thumbnail.source, title: p.title, w: p.thumbnail.width, h: p.thumbnail.height, provider: "wikipedia" })); // eslint-disable-line @typescript-eslint/no-explicit-any
    },
  },
  commons: {
    label: "Wikimedia Commons",
    enabled: () => true,
    async search(q) {
      const d = await get(
        `https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrnamespace=6&gsrlimit=24&prop=imageinfo&iiprop=url%7Csize&iiurlwidth=512&gsrsearch=${encodeURIComponent(q + " logo")}`,
      );
      return Object.values(d.query?.pages ?? {})
        .sort((a: any, b: any) => a.index - b.index) // eslint-disable-line @typescript-eslint/no-explicit-any
        .map((p: any) => p.imageinfo?.[0] && ({ url: p.imageinfo[0].thumburl, thumb: p.imageinfo[0].thumburl, title: p.title.replace(/^File:/, ""), w: p.imageinfo[0].width, h: p.imageinfo[0].height, provider: "commons" })) // eslint-disable-line @typescript-eslint/no-explicit-any
        .filter(Boolean) as Result[];
    },
  },
  google: {
    label: "Google",
    enabled: () => !!(process.env.GOOGLE_CSE_KEY && process.env.GOOGLE_CSE_CX),
    async search(q) {
      const d = await get(
        `https://www.googleapis.com/customsearch/v1?searchType=image&num=10&key=${process.env.GOOGLE_CSE_KEY}&cx=${process.env.GOOGLE_CSE_CX}&q=${encodeURIComponent(q + " logo")}`,
      );
      return (d.items ?? []).map((i: any) => ({ url: i.link, thumb: i.image?.thumbnailLink ?? i.link, title: i.title, w: i.image?.width, h: i.image?.height, provider: "google" })); // eslint-disable-line @typescript-eslint/no-explicit-any
    },
  },
  brave: {
    label: "Brave",
    enabled: () => !!process.env.BRAVE_API_KEY,
    async search(q) {
      const d = await get(`https://api.search.brave.com/res/v1/images/search?count=20&q=${encodeURIComponent(q + " logo")}`, {
        headers: { "x-subscription-token": process.env.BRAVE_API_KEY!, accept: "application/json" },
      });
      return (d.results ?? []).map((i: any) => ({ url: i.properties?.url ?? i.url, thumb: i.thumbnail?.src ?? i.properties?.url, title: i.title, w: i.properties?.width, h: i.properties?.height, provider: "brave" })); // eslint-disable-line @typescript-eslint/no-explicit-any
    },
  },
};

/** ?q=…&provider=all|iptvorg|wikipedia|commons|google|brave. Thumbnails come back as signed same-origin proxy URLs. */
export async function GET(req: NextRequest) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  const q = (req.nextUrl.searchParams.get("q") ?? "").trim();
  const only = req.nextUrl.searchParams.get("provider") ?? "all";
  const providers = Object.entries(PROVIDERS).map(([id, p]) => ({ id, label: p.label, enabled: p.enabled() }));
  if (!q) return Response.json({ providers, results: [] });
  const run = Object.entries(PROVIDERS).filter(([id, p]) => p.enabled() && (only === "all" || only === id));
  const settled = await Promise.allSettled(run.map(([, p]) => p.search(q)));
  const errors: Record<string, string> = {};
  const results: Result[] = [];
  settled.forEach((s, i) => {
    if (s.status === "fulfilled") results.push(...s.value);
    else errors[run[i][0]] = String(s.reason?.message ?? s.reason);
  });
  return Response.json({
    providers,
    errors,
    results: results.filter((r) => /^https?:\/\//.test(r.url)).map((r) => ({ ...r, thumb: proxied(r.thumb) })),
  });
}
