import { migrate, pool, seed } from "./db.js";
import { Cancelled, TaskCtx, claimNext, enqueue, finish, publish } from "./tasks.js";
import { ingest } from "./jobs/ingest.js";
import { merge } from "./jobs/merge.js";
import { reindex, reindexChannels } from "./jobs/reindex.js";
import { mirrorLogos, setLogo } from "./jobs/logos.js";
import { enrich } from "./jobs/enrich.js";
import { ensureBucket } from "./storage.js";
import { env } from "./env.js";

async function run(task: { id: number; type: string; source_id: number | null; force: boolean; payload: Record<string, unknown> | null }) {
  const ctx = new TaskCtx(task.id, task.source_id);
  const t0 = Date.now();
  try {
    let msg: string;
    switch (task.type) {
      case "ingest":
        msg = await ingest(ctx, task.force);
        break;
      case "merge":
        msg = await merge(ctx, { diff: !!task.payload?.diff });
        break;
      case "reindex":
        msg = task.payload?.cids
          ? await reindexChannels(ctx, task.payload.cids as string[], (task.payload.removed as string[]) ?? [])
          : await reindex(ctx);
        break;
      case "logos":
        msg = await mirrorLogos(ctx);
        break;
      case "logo":
        msg = await setLogo(ctx, task.payload as never);
        break;
      case "enrich":
        msg = await enrich(ctx);
        break;
      case "prune":
        msg = await prune(ctx);
        break;
      case "delete-source":
        msg = await deleteSource(ctx);
        break;
      default:
        throw new Error(`Unknown task type ${task.type}`);
    }
    await finish(task.id, "done", `${msg} · ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  } catch (e) {
    if (e instanceof Cancelled) await finish(task.id, "cancelled", "Cancelled");
    else {
      console.error(`[task ${task.id} ${task.type}]`, e);
      await finish(task.id, "failed", "Failed", String((e as Error)?.stack ?? e));
    }
  }
}

async function prune(ctx: TaskCtx) {
  await ctx.stage("prune", "Removing old programmes");
  const { rowCount } = await pool.query(`DELETE FROM programmes WHERE stop_at < now() - $1::interval`, [
    `${env.retainPastH} hours`,
  ]);
  await pool.query(`DELETE FROM tasks WHERE finished_at < now() - interval '7 days'`);
  return `Removed ${(rowCount ?? 0).toLocaleString()} programmes`;
}

async function deleteSource(ctx: TaskCtx) {
  await ctx.stage("delete", "Deleting source");
  const id = ctx.sourceId!;
  const part = `programmes_s${id}`;
  const { rows } = await pool.query(`SELECT to_regclass($1) t`, [part]);
  if (rows[0].t) {
    await pool.query(`ALTER TABLE programmes DETACH PARTITION ${part}`);
    await pool.query(`DROP TABLE ${part}`);
  }
  await pool.query(`DELETE FROM sources WHERE id=$1`, [id]);
  await enqueue("merge", null, "Queued after source removal");
  return "Source deleted";
}

/** Enqueue periodic work: due source refreshes, sliding search window, pruning. */
async function schedule() {
  const { rows: due } = await pool.query(
    `SELECT id FROM sources WHERE enabled AND (last_ingested_at IS NULL OR last_ingested_at < now() - make_interval(hours => refresh_hours))
       AND (last_error IS NULL OR NOT EXISTS (SELECT 1 FROM tasks t WHERE t.source_id=sources.id AND t.type='ingest' AND t.finished_at > now() - interval '1 hour'))`,
  );
  for (const s of due) await enqueue("ingest", s.id, "Scheduled refresh");
  const last = async (type: string) =>
    (await pool.query(`SELECT max(finished_at) t FROM tasks WHERE type=$1 AND status='done'`, [type])).rows[0].t as
      | Date
      | null;
  const reindexAt = await last("reindex");
  if (!reindexAt || Date.now() - +reindexAt > 6 * 3600_000) await enqueue("reindex", null, "Sliding search window");
  const enrichAt = await last("enrich");
  if (!enrichAt || Date.now() - +enrichAt > 7 * 24 * 3600_000) await enqueue("enrich", null, "Weekly channel metadata");
  // Retry failed logo downloads now and then (a few attempts max).
  const { rowCount } = await pool.query(
    `UPDATE images SET status='pending' WHERE status='failed' AND tries < 3 AND updated_at < now() - interval '1 day'`,
  );
  if (rowCount) await enqueue("logos", null, "Retry failed logos");
  const pruneAt = await last("prune");
  if (!pruneAt || Date.now() - +pruneAt > 24 * 3600_000) await enqueue("prune", null, "Daily cleanup");
}

async function main() {
  await migrate();
  await ensureBucket();
  if (await seed()) console.log("Seeded default sources");
  // Crash recovery: anything left "running" belonged to a dead worker.
  const { rows: stale } = await pool.query(
    `UPDATE tasks SET status='failed', message='Worker restarted', finished_at=now() WHERE status='running' RETURNING *`,
  );
  for (const r of stale) {
    await publish(r);
    // Don't immediately retry a source whose ingest may have crashed the worker.
    if (r.source_id) await pool.query("UPDATE sources SET last_error='Worker restarted during ingest' WHERE id=$1", [r.source_id]);
  }

  // Wake up immediately when the web tier enqueues something.
  let wake: (() => void) | null = null;
  const listener = await pool.connect();
  await listener.query("LISTEN epg_tasks");
  listener.on("notification", () => wake?.());

  await schedule();
  setInterval(() => schedule().catch((e) => console.error("schedule", e)), 5 * 60_000);
  console.log("worker ready");

  for (;;) {
    const task = await claimNext().catch((e) => {
      console.error("claim", e);
      return null;
    });
    if (task) {
      console.log(`[task ${task.id}] ${task.type} source=${task.source_id ?? "-"}`);
      await run(task);
      continue;
    }
    await new Promise<void>((r) => {
      wake = r;
      setTimeout(r, 10_000);
    });
    wake = null;
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
