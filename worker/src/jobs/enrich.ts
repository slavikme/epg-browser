import { pool } from "../db.js";
import { normName } from "../normalize.js";
import { enqueue, type TaskCtx } from "../tasks.js";
import { env } from "../env.js";

type OrgChannel = { id: string; name: string; alt_names: string[]; network: string | null; country: string; categories: string[] };
type OrgLogo = { channel: string; feed: string | null; format: string | null; width: number; height: number; url: string };

/** Load the open iptv-org channel database: categories, network and logos for known channels. */
export async function enrich(ctx: TaskCtx) {
  await ctx.stage("enrich", "Downloading iptv-org channel database");
  const get = async <T>(f: string) =>
    (await (await fetch(`https://iptv-org.github.io/api/${f}`, { headers: { "user-agent": env.userAgent } })).json()) as T;
  const [chans, logos] = await Promise.all([get<OrgChannel[]>("channels.json"), get<OrgLogo[]>("logos.json")]);
  await ctx.progress(0.5, `${chans.length.toLocaleString()} channels`, true);
  const best = new Map<string, OrgLogo>();
  const score = (l: OrgLogo) => (l.feed ? 0 : 1e9) + (l.format === "SVG" ? 0 : 1e8) + Math.min(l.width, 512) * Math.min(l.height, 512);
  for (const l of logos) if (!best.has(l.channel) || score(l) > score(best.get(l.channel)!)) best.set(l.channel, l);
  const rows = chans.map((c) => {
    const cc = c.country.toLowerCase();
    return [c.id, cc, c.name, [...new Set([c.name, ...c.alt_names].map((n) => `${cc}|${normName(n, cc)}`))], c.categories, c.network, best.get(c.id)?.url ?? null] as const;
  });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("TRUNCATE iptvorg");
    for (let i = 0; i < rows.length; i += 5000) {
      const b = rows.slice(i, i + 5000);
      await client.query(
        `INSERT INTO iptvorg (id, country, name, keys, categories, network, logo)
         SELECT x.id, x.cc, x.name, string_to_array(x.keys, chr(31)), string_to_array(x.cats, chr(31)), x.net, x.logo
           FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[]) x(id, cc, name, keys, cats, net, logo)
         ON CONFLICT DO NOTHING`,
        [b.map((r) => r[0]), b.map((r) => r[1]), b.map((r) => r[2]), b.map((r) => r[3].join("\u001f")),
         b.map((r) => (r[4].length ? r[4].join("\u001f") : null)), b.map((r) => r[5]), b.map((r) => r[6])],
      );
    }
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
  await enqueue("merge", null, "Apply iptv-org metadata");
  return `${rows.length.toLocaleString()} reference channels`;
}
