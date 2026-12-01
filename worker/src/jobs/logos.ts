import { pool } from "../db.js";
import { deleteObject, getObject, storeLogo } from "../storage.js";
import { safeFetch } from "../lib/safefetch.js";
import { enqueue, type TaskCtx } from "../tasks.js";

const IMAGE = /^image\/|application\/octet-stream|binary/i;

/** Mirror every pending remote logo into object storage (the client never loads remote images). */
export async function mirrorLogos(ctx: TaskCtx) {
  await ctx.stage("logos", "Mirroring channel logos");
  const { rows: cnt } = await pool.query(`SELECT count(*)::int n FROM images WHERE status='pending'`);
  const total = cnt[0].n;
  let done = 0, ok = 0, failed = 0;
  for (;;) {
    const { rows } = await pool.query<{ src_url: string }>(
      `SELECT src_url FROM images WHERE status='pending' ORDER BY src_url LIMIT 400`,
    );
    if (!rows.length) break;
    const queue = [...rows];
    await Promise.all(
      Array.from({ length: 16 }, async () => {
        for (let r = queue.shift(); r; r = queue.shift()) {
          try {
            const { body } = await safeFetch(r.src_url, { accept: IMAGE });
            const key = await storeLogo(body);
            await pool.query(`UPDATE images SET status='ok', key=$2, error=NULL, updated_at=now() WHERE src_url=$1`, [r.src_url, key]);
            ok++;
          } catch (e) {
            await pool.query(
              `UPDATE images SET status='failed', error=$2, tries=tries+1, updated_at=now() WHERE src_url=$1`,
              [r.src_url, String((e as Error).message).slice(0, 200)],
            );
            failed++;
          }
          done++;
          await ctx.progress(done / Math.max(total, 1), `${done.toLocaleString()} / ${total.toLocaleString()} · ${ok} ok · ${failed} failed`);
        }
      }),
    );
    await ctx.checkCancel();
  }
  if (ok) await enqueue("merge", null, "Apply mirrored logos");
  return `${ok.toLocaleString()} logos stored, ${failed.toLocaleString()} failed`;
}

type LogoPayload = { url?: string; raw?: string; target: { kind: "brand" | "channel"; id: string } };

/** Admin picked a logo (search result, URL or upload): normalise, store, assign, apply. */
export async function setLogo(ctx: TaskCtx, p: LogoPayload) {
  await ctx.stage("logo", p.url ? "Downloading logo" : "Processing upload");
  const input = p.raw ? await getObject(p.raw) : (await safeFetch(p.url!, { accept: IMAGE })).body;
  await ctx.progress(0.5, "Resizing", true);
  const key = await storeLogo(input);
  if (p.raw) await deleteObject(p.raw).catch(() => {});
  const table = p.target.kind === "brand" ? "brand_edits" : "channel_edits";
  const col = p.target.kind === "brand" ? "brand_id" : "channel_id";
  await pool.query(
    `INSERT INTO ${table} (${col}, logo) VALUES ($1,$2) ON CONFLICT (${col}) DO UPDATE SET logo=excluded.logo, updated_at=now()`,
    [p.target.id, key],
  );
  await enqueue("merge", null, "Apply logo", { diff: true });
  return `Logo saved (${key})`;
}
