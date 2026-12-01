import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, stat, open } from "node:fs/promises";
import { createGunzip } from "node:zlib";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { once } from "node:events";
import path from "node:path";
import { SaxesParser } from "saxes";
import copyStreams from "pg-copy-streams";
import { pool } from "../db.js";
import { env } from "../env.js";
import { canonicalId, guessCountry, normName } from "../normalize.js";
import { parseXmltvTime } from "../xmltv.js";
import { canonGenres, kindOf } from "../genres.js";
import { enqueue, type TaskCtx } from "../tasks.js";

const { from: copyFrom } = copyStreams;

type Source = {
  id: number;
  name: string;
  url: string;
  country: string | null;
  etag: string | null;
  last_modified: string | null;
  programme_count: number;
};

export async function ingest(ctx: TaskCtx, force: boolean) {
  const { rows } = await pool.query<Source>("SELECT * FROM sources WHERE id=$1", [ctx.sourceId]);
  const src = rows[0];
  if (!src) throw new Error(`Source ${ctx.sourceId} not found`);
  try {
    const file = await download(ctx, src, force || src.programme_count === 0);
    if (!file) {
      // 304: record the check so the scheduler doesn't re-request it every cycle.
      await pool.query("UPDATE sources SET last_ingested_at=now(), last_error=NULL WHERE id=$1", [src.id]);
      return "Source unchanged since last refresh";
    }
    const stats = await parseAndLoad(ctx, src, file);
    await pool.query(
      `UPDATE sources SET last_ingested_at=now(), last_error=NULL, channel_count=$2, programme_count=$3 WHERE id=$1`,
      [src.id, stats.channels, stats.programmes],
    );
    await enqueue("merge", null, `Queued after ${src.name}`);
    return `${stats.channels.toLocaleString()} channels, ${stats.programmes.toLocaleString()} programmes`;
  } catch (e) {
    await pool.query("UPDATE sources SET last_error=$2 WHERE id=$1", [src.id, String((e as Error).message ?? e)]);
    throw e;
  }
}

// ---------------------------------------------------------------- download

async function download(ctx: TaskCtx, src: Source, force: boolean): Promise<string | null> {
  await ctx.stage("download", `Downloading ${src.url}`);
  await mkdir(env.dataDir, { recursive: true });
  const file = path.join(env.dataDir, `source-${src.id}.xml.raw`);
  const headers: Record<string, string> = { "user-agent": env.userAgent, "accept-encoding": "identity" };
  if (!force) {
    if (src.etag) headers["if-none-match"] = src.etag;
    if (src.last_modified) headers["if-modified-since"] = src.last_modified;
  }
  const ac = new AbortController();
  const res = await fetch(src.url, { headers, redirect: "follow", signal: ac.signal });
  if (res.status === 304) return null;
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} for ${src.url}`);
  const total = Number(res.headers.get("content-length") ?? 0);
  let got = 0;
  const counter = new Transform({
    transform: (chunk: Buffer, _enc, cb) => {
      got += chunk.length;
      const mb = (got / 1048576).toFixed(1);
      const msg = total ? `${mb} / ${(total / 1048576).toFixed(1)} MB` : `${mb} MB`;
      Promise.all([ctx.progress(total ? got / total : 0, `Downloading · ${msg}`), ctx.checkCancel()]).then(
        () => cb(null, chunk),
        (e) => {
          ac.abort();
          cb(e);
        },
      );
    },
  });
  await pipeline(Readable.fromWeb(res.body as never), counter, createWriteStream(file + ".part"));
  await rename(file + ".part", file);
  await pool.query("UPDATE sources SET etag=$2, last_modified=$3 WHERE id=$1", [
    src.id,
    res.headers.get("etag"),
    res.headers.get("last-modified"),
  ]);
  return file;
}

// ---------------------------------------------------------------- parse + load

const esc = (v: string | null | undefined) =>
  v == null ? "\\N" : v.replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\n/g, "\\n").replace(/\r/g, "\\r");

async function isGzip(file: string) {
  const fh = await open(file, "r");
  try {
    const buf = Buffer.alloc(2);
    await fh.read(buf, 0, 2, 0);
    return buf[0] === 0x1f && buf[1] === 0x8b;
  } finally {
    await fh.close();
  }
}

async function parseAndLoad(ctx: TaskCtx, src: Source, file: string) {
  await ctx.stage("parse", "Parsing XMLTV");
  const size = (await stat(file)).size;
  const gz = await isGzip(file);
  const country = src.country ?? guessCountry(src.url);
  const minT = Date.now() - env.retainPastH * 3600_000;
  const maxT = Date.now() + env.retainFutureH * 3600_000;
  const stage = `stage_s${src.id}`;

  const client = await pool.connect();
  try {
    await client.query(`DROP TABLE IF EXISTS ${stage}`);
    await client.query(
      `CREATE UNLOGGED TABLE ${stage} (xml_id text, start_at timestamptz, stop_at timestamptz, title text, descr text, category text, genres text[], year int, kind text, sub_title text)`,
    );
    const copy = client.query(copyFrom(`COPY ${stage} FROM STDIN`));
    let copyErr: Error | null = null;
    copy.on("error", (e: Error) => (copyErr = e));

    const channels = new Map<string, { name: string; icon: string | null }>();
    let programmes = 0;
    let skipped = 0;

    // --- streaming SAX state machine (child order is not assumed)
    const parser = new SaxesParser();
    let cur: null | { kind: "channel" | "programme"; attrs: Record<string, string> } = null;
    let field: string | null = null;
    let text = "";
    let rec: {
      title?: string; desc?: string; cats?: string[]; name?: string; icon?: string;
      sub?: string; date?: string; episode?: boolean;
    } = {};
    let out: string[] = [];

    parser.on("opentag", (tag) => {
      const a = tag.attributes as Record<string, string>;
      if (tag.name === "channel") {
        cur = { kind: "channel", attrs: a };
        rec = {};
      } else if (tag.name === "programme") {
        cur = { kind: "programme", attrs: a };
        rec = {};
      } else if (cur) {
        if (tag.name === "icon" && cur.kind === "channel" && a.src && !rec.icon) rec.icon = a.src;
        if (tag.name === "episode-num") rec.episode = true;
        if (["title", "desc", "category", "display-name", "sub-title", "date"].includes(tag.name)) {
          field = tag.name;
          text = "";
        }
      }
    });
    parser.on("text", (t) => {
      if (field) text += t;
    });
    parser.on("cdata", (t) => {
      if (field) text += t;
    });
    parser.on("closetag", (tag) => {
      if (field && tag.name === field) {
        const v = text.trim();
        if (field === "title" && !rec.title) rec.title = v;
        else if (field === "desc" && !rec.desc) rec.desc = v;
        else if (field === "category" && v) (rec.cats ??= []).push(v);
        else if (field === "sub-title" && !rec.sub) rec.sub = v;
        else if (field === "date" && !rec.date) rec.date = v;
        else if (field === "display-name" && !rec.name) rec.name = v;
        field = null;
        return;
      }
      if (!cur || tag.name !== cur.kind) return;
      if (cur.kind === "channel") {
        const id = cur.attrs.id;
        if (id) channels.set(id, { name: rec.name || id, icon: rec.icon ?? null });
      } else {
        const start = parseXmltvTime(cur.attrs.start);
        const stop = parseXmltvTime(cur.attrs.stop);
        const ch = cur.attrs.channel;
        if (start == null || !ch || (stop ?? start) < minT || start > maxT) {
          skipped++;
        } else {
          programmes++;
          const cats = rec.cats ?? [];
          const genres = canonGenres(cats);
          const y = Number(rec.date?.slice(0, 4));
          const year = y > 1880 && y < 2100 ? y : null;
          const kind = kindOf(genres, !!rec.episode, !!rec.sub, year, stop ? (stop - start) / 60_000 : 0);
          out.push(
            `${esc(ch)}\t${new Date(start).toISOString()}\t${stop == null ? "\\N" : new Date(stop).toISOString()}\t${esc(
              rec.title || "(untitled)",
            )}\t${esc(rec.desc)}\t${esc(cats[0])}\t{${genres.join(",")}}\t${year ?? "\\N"}\t${kind}\t${esc(rec.sub)}\n`,
          );
        }
      }
      cur = null;
    });

    let read = 0;
    const raw = createReadStream(file, { highWaterMark: 1 << 20 });
    raw.on("data", (c) => (read += c.length));
    const input = gz ? raw.pipe(createGunzip()) : raw;
    input.setEncoding("utf8");
    for await (const chunk of input) {
      parser.write(chunk as string);
      if (out.length) {
        const ok = copy.write(out.join(""));
        out = [];
        if (!ok) await once(copy, "drain"); // backpressure: let Postgres catch up
      }
      if (copyErr) throw copyErr;
      await ctx.checkCancel();
      await ctx.progress(
        read / size,
        `Parsing · ${channels.size.toLocaleString()} channels · ${programmes.toLocaleString()} programmes`,
      );
    }
    parser.close();
    if (out.length) copy.write(out.join(""));
    copy.end();
    await new Promise<void>((res, rej) => {
      if (copyErr) return rej(copyErr);
      copy.on("finish", () => res());
      copy.on("error", rej);
    });

    // ------------------------------------------------------------ build new partition, swap atomically
    await ctx.stage("load", "Building guide tables");
    await ctx.progress(0.1, "Upserting channels", true);
    // Channels referenced by programmes but never declared get their xml id as name.
    const { rows: undeclared } = await client.query(`SELECT DISTINCT xml_id FROM ${stage}`);
    for (const r of undeclared) if (!channels.has(r.xml_id)) channels.set(r.xml_id, { name: r.xml_id, icon: null });

    const ids: string[] = [];
    const names: string[] = [];
    const icons: (string | null)[] = [];
    const keys: string[] = [];
    for (const [id, c] of channels) {
      ids.push(id);
      names.push(c.name);
      icons.push(c.icon);
      keys.push(normName(c.name, country));
    }
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO src_channels(source_id, xml_id, name, icon, country, norm_key, canonical_id)
       SELECT $1, x.id, x.name, x.icon, $2, x.k, $2::text || '|' || x.k
         FROM unnest($3::text[], $4::text[], $5::text[], $6::text[]) AS x(id, name, icon, k)
       ON CONFLICT (source_id, xml_id) DO UPDATE
         SET name=excluded.name, icon=excluded.icon, country=excluded.country,
             norm_key=excluded.norm_key, canonical_id=excluded.canonical_id`,
      [src.id, country ?? "xx", ids, names, icons, keys],
    );
    await client.query(`DELETE FROM src_channels WHERE source_id=$1 AND NOT (xml_id = ANY($2::text[]))`, [src.id, ids]);
    await client.query("COMMIT");
    void canonicalId; // canonical id format is `${country}|${normName}` — kept in sync with normalize.ts

    await ctx.progress(0.3, "Building programme partition", true);
    const part = `programmes_s${src.id}`;
    await client.query(`DROP TABLE IF EXISTS ${part}_new`);
    await client.query(`CREATE TABLE ${part}_new (LIKE programmes INCLUDING DEFAULTS)`);
    await client.query(
      `INSERT INTO ${part}_new (source_id, variant_id, start_at, stop_at, title, descr, category, genres, year, kind, sub_title)
       SELECT $1, c.id, s.start_at,
              coalesce(s.stop_at, lead(s.start_at) OVER w, s.start_at + interval '30 minutes'),
              s.title, s.descr, s.category, s.genres, s.year, s.kind, s.sub_title
         FROM ${stage} s JOIN src_channels c ON c.source_id=$1 AND c.xml_id=s.xml_id
       WINDOW w AS (PARTITION BY s.xml_id ORDER BY s.start_at)`,
      [src.id],
    );
    await ctx.progress(0.7, "Indexing guide", true);
    await client.query(`CREATE INDEX ON ${part}_new (variant_id, start_at)`);
    await client.query(`ALTER TABLE ${part}_new ADD CONSTRAINT ${part}_src CHECK (source_id = ${src.id})`);

    await ctx.progress(0.85, "Swapping partitions", true);
    await client.query("BEGIN");
    const { rows: exists } = await client.query(`SELECT to_regclass($1) AS t`, [part]);
    if (exists[0].t) {
      await client.query(`ALTER TABLE programmes DETACH PARTITION ${part}`);
      await client.query(`DROP TABLE ${part}`);
    }
    await client.query(`ALTER TABLE ${part}_new RENAME TO ${part}`);
    await client.query(`ALTER TABLE programmes ATTACH PARTITION ${part} FOR VALUES IN (${src.id})`);
    await client.query("COMMIT");
    await client.query(`DROP TABLE IF EXISTS ${stage}`);

    await ctx.progress(0.92, "Computing coverage", true);
    await client.query(
      `UPDATE src_channels c SET coverage = coalesce(p.n, 0)
         FROM src_channels c2 LEFT JOIN (
           SELECT variant_id, count(*)::int n FROM ${part}
            WHERE stop_at > now() AND start_at < now() + interval '24 hours' GROUP BY variant_id
         ) p ON p.variant_id = c2.id
        WHERE c.id = c2.id AND c2.source_id = $1`,
      [src.id],
    );
    await ctx.progress(0.96, "Detecting channel genres", true);
    await client.query(
      `UPDATE src_channels c SET top_genre = g.top
         FROM (SELECT variant_id, mode() WITHIN GROUP (ORDER BY g) top
                 FROM ${part}, unnest(genres) g
                WHERE start_at < now() + interval '48 hours' AND stop_at > now() - interval '24 hours'
                GROUP BY variant_id) g
        WHERE c.id = g.variant_id`,
    );
    void skipped;
    return { channels: channels.size, programmes };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    await client.query(`DROP TABLE IF EXISTS ${stage}`).catch(() => {});
    await client.query(`DROP TABLE IF EXISTS programmes_s${src.id}_new`).catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
