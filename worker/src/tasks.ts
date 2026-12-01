import { Redis } from "ioredis";
import { pool } from "./db.js";
import { env } from "./env.js";

// The tasks table *is* the queue (SELECT … FOR UPDATE SKIP LOCKED); Redis only fans out
// progress events to the web tier's SSE endpoint so the UI updates live.
export const redis = new Redis(env.redisUrl, { maxRetriesPerRequest: null });
export const CHANNEL = "epg:tasks";

export type TaskType = "ingest" | "merge" | "reindex" | "prune" | "delete-source" | "logos" | "logo" | "enrich";

export class Cancelled extends Error {}

export async function enqueue(type: TaskType, sourceId: number | null = null, message = "Queued", payload?: unknown) {
  const { rows } = await pool.query(
    `INSERT INTO tasks(type, source_id, message, payload) VALUES ($1,$2,$3,$4)
     ON CONFLICT DO NOTHING RETURNING *`,
    [type, sourceId, message, payload == null ? null : JSON.stringify(payload)],
  );
  if (rows[0]) {
    await publish(rows[0]);
    await pool.query("NOTIFY epg_tasks");
  }
  return rows[0] ?? null;
}

export async function publish(row: unknown) {
  await redis.publish(CHANNEL, JSON.stringify(row));
}

/** Handle passed to every job: throttled progress reporting + cooperative cancellation. */
export class TaskCtx {
  private lastFlush = 0;
  private lastCancelCheck = 0;
  constructor(public readonly id: number, public readonly sourceId: number | null) {}

  async stage(stage: string, message?: string) {
    await this.update({ stage, progress: 0, message: message ?? stage }, true);
  }

  /** progress 0..1 within the current stage. Cheap to call often; flushes at most ~4x/s. */
  async progress(progress: number, message?: string, force = false) {
    await this.update({ progress: Math.max(0, Math.min(1, progress)), ...(message ? { message } : {}) }, force);
  }

  async checkCancel() {
    const now = Date.now();
    if (now - this.lastCancelCheck < 1000) return;
    this.lastCancelCheck = now;
    const { rows } = await pool.query("SELECT cancel_requested FROM tasks WHERE id=$1", [this.id]);
    if (rows[0]?.cancel_requested) throw new Cancelled("Cancelled by user");
  }

  private async update(fields: Record<string, unknown>, force = false) {
    const now = Date.now();
    if (!force && now - this.lastFlush < 250) return;
    this.lastFlush = now;
    const keys = Object.keys(fields);
    const sets = keys.map((k, i) => `${k}=$${i + 2}`).join(",");
    const { rows } = await pool.query(`UPDATE tasks SET ${sets} WHERE id=$1 RETURNING *`, [
      this.id,
      ...keys.map((k) => fields[k]),
    ]);
    if (rows[0]) await publish(rows[0]);
  }
}

export async function claimNext() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `SELECT * FROM tasks WHERE status='queued'
        ORDER BY CASE type WHEN 'delete-source' THEN 0 WHEN 'ingest' THEN 1 WHEN 'merge' THEN 2 WHEN 'reindex' THEN 3 ELSE 4 END,
                 (payload IS NULL), id
        FOR UPDATE SKIP LOCKED LIMIT 1`,
    );
    if (!rows[0]) {
      await client.query("COMMIT");
      return null;
    }
    const { rows: upd } = await client.query(
      `UPDATE tasks SET status='running', started_at=now(), message='Starting' WHERE id=$1 RETURNING *`,
      [rows[0].id],
    );
    await client.query("COMMIT");
    await publish(upd[0]);
    return upd[0];
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}

export async function finish(id: number, status: "done" | "failed" | "cancelled", message: string, error?: string) {
  const { rows } = await pool.query(
    `UPDATE tasks SET status=$2::text, message=$3, error=$4, finished_at=now(),
       progress=CASE WHEN $2::text='done' THEN 1 ELSE progress END WHERE id=$1 RETURNING *`,
    [id, status, message, error ?? null],
  );
  if (rows[0]) await publish(rows[0]);
}
